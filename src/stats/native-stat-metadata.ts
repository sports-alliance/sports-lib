import type { StatsClassInterface } from './stats.class.interface';
import { DataStrokeRateAvg } from '../data/data.stroke-rate-avg';
import { DataStrokeRateMin } from '../data/data.stroke-rate-min';
import { DataStrokeRateMax } from '../data/data.stroke-rate-max';
import type { DataJSONInterface } from '../data/data.json.interface';
import { generatedStatOwnership, generatedStatTypes, generatedStrokeRateSource, markGeneratedStrokeRateSource, isGeneratedStat, omittedStrokeRateSupport, storeOmittedStrokeRateSupport, type OmittedStrokeRateSupport, strokeRateFields, type StrokeRateSource } from './generated-stat-ownership';
import { DynamicDataLoader } from '../data/data.store';
import { requireJSONArray, requireJSONRecord } from '../streams/recording-json';
import { readAppliedTimerSupport, recordingSupportKey, continuousCoverage } from '../activities/active-recording-timeline';

/** Native JSON preserves summary authority and explicit nonfinite scalar values without putting non-JSON numbers in stats. */
export interface NativeStatMetadata {
  generatedStatTypes?: string[];
  /** Generated stroke rate from active-lap cycles or activity lap rates. */
  strokeRateMethod?: 'cycles' | 'laps';
  /** Original recording behind each ambiguous generated stroke-rate extremum. */
  strokeRateExtremaSources?: { minimum?: StrokeRateSource; maximum?: StrokeRateSource };
  /** Original recording behind an ambiguous generated stroke-rate mean. */
  strokeRateMeanSource?: StrokeRateSource;
  /** Actual omitted recording behind each affected activity or lap rate field. */
  strokeRateOmittedFields?: { type: string; source: StrokeRateSource; pending?: true }[];
  /** Actual omitted input eligibility at the selected row support. */
  strokeRateOmittedSupport?: readonly {
    source: StrokeRateSource;
    scope?: { start: number; end: number; support: string; sectionSupport?: string; sectionFields?: readonly string[]; terminal?: true };
    fields: readonly string[];
    retained?: readonly string[];
  }[];
  nonFiniteStats?: { type: string; value: 'NaN' | 'Infinity' | '-Infinity' }[];
}

export function nativeStatMetadata(target: StatsClassInterface, serialized: DataJSONInterface): NativeStatMetadata {
  const metadata: NativeStatMetadata = {};
  const nonFinite: NonNullable<NativeStatMetadata['nonFiniteStats']> = [];

  for (const [type, stat] of target.getStats()) {
    const value = stat.getValue();
    const tag = Number.isNaN(value) ? 'NaN' : value === Infinity ? 'Infinity' : value === -Infinity ? '-Infinity' : undefined;

    if (tag) nonFinite.push({ type, value: tag });
  }

  const omitted = new Set(nonFinite.map(entry => entry.type));
  const generated = generatedStatTypes(target).filter(type => type in serialized || omitted.has(type));

  if (generated.length) metadata.generatedStatTypes = generated;

  if (generated.includes(DataStrokeRateAvg.type)) {
    const method = generatedStatOwnership(target)?.get(DataStrokeRateAvg.type)?.method;

    if (method === 'cycles' || method === 'laps') metadata.strokeRateMethod = method;
  }

  const minimum = generatedStrokeRateSource(target, DataStrokeRateMin.type), maximum = generatedStrokeRateSource(target, DataStrokeRateMax.type);

  if (minimum || maximum) metadata.strokeRateExtremaSources = { ...(minimum && { minimum }), ...(maximum && { maximum }) };
  const mean = generatedStrokeRateSource(target, DataStrokeRateAvg.type);

  if (mean) metadata.strokeRateMeanSource = mean;

  const omittedSupport = omittedStrokeRateSupport(target);
  const legacy = omittedSupport?.filter(item => item.legacy), scoped = omittedSupport?.filter(item => !item.legacy);

  if (legacy?.length) metadata.strokeRateOmittedFields = strokeRateFields.flatMap(type => legacy.filter(item => item.fields.includes(type)).map(item => ({
    type, source: item.source, ...(!item.retained?.includes(type) && { pending: true as const })
  })));

  if (scoped?.length) metadata.strokeRateOmittedSupport = scoped.map(item => ({ ...item, ...(item.scope && { scope: { ...item.scope,
    ...(item.scope.sectionFields && { sectionFields: [...item.scope.sectionFields] }) } }), fields: [...item.fields], ...(item.retained && { retained: [...item.retained] }) }));

  if (nonFinite.length) metadata.nonFiniteStats = nonFinite;

  return metadata;
}

/** Validate the declared role even when its original recording was selected away. */
export function nativeStrokeRateSources(metadata: NativeStatMetadata): readonly { field: string; source: StrokeRateSource }[] {
  const sources = metadata.strokeRateExtremaSources;
  const roles: { field: string; source: StrokeRateSource }[] = [];

  if (sources !== undefined) {
    requireJSONRecord(sources);
    const entries = Object.entries(sources);

    if (!entries.length || entries.some(([key]) => key !== 'minimum' && key !== 'maximum')) throw new RangeError('Invalid native stroke-rate extremum source');

    for (const [key, source] of entries) {
      const field = key === 'minimum' ? DataStrokeRateMin.type : DataStrokeRateMax.type;

      if (source !== 'Cadence' && source !== 'Stroke Rate' || !metadata.generatedStatTypes?.includes(field)) throw new RangeError('Invalid native stroke-rate extremum source');
      roles.push({ field, source });
    }
  }

  const mean = metadata.strokeRateMeanSource;

  if (mean !== undefined) {
    if (mean !== 'Cadence' && mean !== 'Stroke Rate' || !metadata.generatedStatTypes?.includes(DataStrokeRateAvg.type) || metadata.strokeRateMethod !== undefined)
      throw new RangeError('Invalid native stroke-rate mean source');
    roles.push({ field: DataStrokeRateAvg.type, source: mean });
  }

  return roles;
}

export function nativeOmittedStrokeRateFields(metadata: NativeStatMetadata): readonly OmittedStrokeRateSupport[] | undefined {
  const entries = metadata.strokeRateOmittedFields;

  if (entries === undefined) return;
  requireJSONArray(entries, strokeRateFields.length);
  const seen = new Set<string>();
  const fields = new Map<StrokeRateSource, { fields: string[]; retained: string[] }>();

  for (const entry of entries) {
    requireJSONRecord(entry);
    const { type, source, pending } = entry;

    if (!strokeRateFields.includes(type) || seen.has(type) || source !== 'Cadence' && source !== 'Stroke Rate' || pending !== undefined && pending !== true)
      throw new RangeError('Invalid native omitted stroke-rate field');
    const group = fields.get(source) ?? { fields: [], retained: [] };

    group.fields.push(type);

    if (!pending) group.retained.push(type);
    seen.add(type);
    fields.set(source, group);
  }

  if (!fields.size) throw new RangeError('Invalid native omitted stroke-rate field');

  return [...fields].map(([source, { fields, retained }]) => ({ source, legacy: true, fields, ...(retained.length && { retained }) }));
}

export function nativeOmittedStrokeRateSupport(metadata: NativeStatMetadata): readonly OmittedStrokeRateSupport[] | undefined {
  const entries = metadata.strokeRateOmittedSupport;

  if (entries === undefined) return;
  requireJSONArray(entries, 2);
  const seen = new Set<string>();

  for (const entry of entries) {
    requireJSONRecord(entry);
    const { source, scope, fields, retained } = entry;

    if (source !== 'Cadence' && source !== 'Stroke Rate' || seen.has(source)) throw new RangeError('Invalid native omitted stroke-rate support');
    requireJSONArray(fields, strokeRateFields.length);

    if (scope === undefined) {
      if (fields.length || retained !== undefined) throw new RangeError('Invalid native omitted stroke-rate support');
    } else {
      requireJSONRecord(scope);
      const { start, end, support, terminal, sectionSupport, sectionFields } = scope;

      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || String(support) !== support ||
        support.split('|').length > 2 || terminal !== undefined && terminal !== true) throw new RangeError('Invalid native omitted stroke-rate support');
      const { active, endpoints } = readAppliedTimerSupport(support);
      const sections = recordingSupportKey(continuousCoverage(active));

      if (support !== (endpoints.length ? `${sections}|${endpoints.join(',')}` : sections) ||
        active.some(section => section.start < start || section.end > end) || endpoints.some(point => point < start || point > end))
        throw new RangeError('Invalid native omitted stroke-rate support');

      if (sectionFields !== undefined) {
        requireJSONArray(sectionFields, strokeRateFields.length);

        if (new Set(sectionFields).size !== sectionFields.length || sectionFields.some(type => !strokeRateFields.includes(type))) throw new RangeError('Invalid native omitted stroke-rate section support');
      }

      if (sectionSupport !== undefined) {
        if (String(sectionSupport) !== sectionSupport || !sectionFields?.length || sectionSupport.includes('|')) throw new RangeError('Invalid native omitted stroke-rate section support');
        const exact = readAppliedTimerSupport(sectionSupport).active;

        if (exact.some(section => section.start >= end || section.end <= start) || recordingSupportKey(exact) !== sectionSupport ||
          recordingSupportKey(continuousCoverage(exact).map(section => ({ start: Math.max(section.start, start), end: Math.min(section.end, end) }))) !== sections)
          throw new RangeError('Invalid native omitted stroke-rate section support');
      } else if (sectionFields?.length) throw new RangeError('Invalid native omitted stroke-rate section support');
    }

    if (new Set(fields).size !== fields.length || fields.some(type => !strokeRateFields.includes(type))) throw new RangeError('Invalid native omitted stroke-rate support');

    if (retained !== undefined) {
      requireJSONArray(retained, strokeRateFields.length);

      if (!retained.length || new Set(retained).size !== retained.length || retained.some(type => !fields.includes(type))) throw new RangeError('Invalid native omitted stroke-rate support');
    }

    seen.add(source);
  }

  if (!entries.length) throw new RangeError('Invalid native omitted stroke-rate support');

  return entries.map(({ source, scope, fields, retained }) => ({ source, fields: [...fields], ...(retained && { retained: [...retained] }), ...(scope && { scope: {
    start: scope.start, end: scope.end, support: scope.support, ...(scope.terminal && { terminal: true }),
    ...(scope.sectionFields && { sectionFields: [...scope.sectionFields] }), ...(scope.sectionSupport !== undefined && { sectionSupport: scope.sectionSupport })
  } }) }));
}

export function restoreNativeStrokeRateSources(target: StatsClassInterface, metadata: NativeStatMetadata) {
  const roles = nativeStrokeRateSources(metadata);

  for (const { field, source } of roles) {
    if (!isGeneratedStat(target, field) || !Number.isFinite(target.getStat(field)?.getValue())) throw new RangeError('Invalid native stroke-rate source');
    markGeneratedStrokeRateSource(target, field, source);
  }

  const legacy = nativeOmittedStrokeRateFields(metadata), support = nativeOmittedStrokeRateSupport(metadata);

  if (legacy && support?.some(item => legacy.some(field => field.source === item.source))) throw new RangeError('Conflicting native omitted stroke-rate support');
  storeOmittedStrokeRateSupport(target, [...legacy ?? [], ...support ?? []]);

  return roles;
}

/** Validate tagged values independently of whether a summary will be hydrated or retained as original source metadata. */
export function nativeNonFiniteStatEntries(metadata: NativeStatMetadata): NonNullable<NativeStatMetadata['nonFiniteStats']> {
  const entries = metadata.nonFiniteStats === undefined ? [] : metadata.nonFiniteStats;
  requireJSONArray(entries, 10000);
  const types = new Set<string>();

  for (const entry of entries) {
    requireJSONRecord(entry);
    const { type, value } = entry;

    if (String(type) !== type || types.has(type) || !['NaN', 'Infinity', '-Infinity'].includes(value)) throw new RangeError('Invalid native nonfinite summary evidence');
    types.add(type);
  }

  return entries;
}

export function restoreNativeNonFiniteStats(target: StatsClassInterface, metadata: NativeStatMetadata): void {
  for (const { type, value } of nativeNonFiniteStatEntries(metadata)) {
    if (target.getStat(type)) throw new RangeError('Invalid native nonfinite summary evidence');
    const numeric = Number(value);
    const stat = DynamicDataLoader.getDataInstanceFromDataType(type, numeric);

    if (stat.getType() !== type || !stat.isValueTypeValid(numeric) || !Object.is(stat.getValue(), numeric)) throw new RangeError('Invalid native nonfinite summary type');
    target.addStat(stat);
  }
}
