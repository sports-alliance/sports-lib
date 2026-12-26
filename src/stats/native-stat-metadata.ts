import type { StatsClassInterface } from './stats.class.interface';
import { DataStrokeRateAvg } from '../data/data.stroke-rate-avg';
import { DataStrokeRateMin } from '../data/data.stroke-rate-min';
import { DataStrokeRateMax } from '../data/data.stroke-rate-max';
import type { DataJSONInterface } from '../data/data.json.interface';
import { generatedStatOwnership, generatedStatTypes, generatedStrokeRateSource, markGeneratedStrokeRateSource, isGeneratedStat, omittedStrokeRateFields, storeOmittedStrokeRateFields, omittedStrokeRateSupport, storeOmittedStrokeRateSupport, type OmittedStrokeRateSupport, strokeRateFields, type StrokeRateFieldDependency, type StrokeRateSource } from './generated-stat-ownership';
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
    scope?: { start: number; end: number; support: string; terminal?: true };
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

  const omittedFields = omittedStrokeRateFields(target);

  if (omittedFields?.size) metadata.strokeRateOmittedFields = [...omittedFields].map(([type, field]) => ({ type, ...field }));

  const omittedSupport = omittedStrokeRateSupport(target);

  if (omittedSupport?.length) metadata.strokeRateOmittedSupport = omittedSupport.map(item => ({ ...item, ...(item.scope && { scope: { ...item.scope } }), fields: [...item.fields], ...(item.retained && { retained: [...item.retained] }) }));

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

export function nativeOmittedStrokeRateFields(metadata: NativeStatMetadata): ReadonlyMap<string, StrokeRateFieldDependency> | undefined {
  const entries = metadata.strokeRateOmittedFields;

  if (entries === undefined) return;
  requireJSONArray(entries, strokeRateFields.length);
  const fields = new Map<string, StrokeRateFieldDependency>();

  for (const entry of entries) {
    requireJSONRecord(entry);
    const { type, source, pending } = entry;

    if (!strokeRateFields.includes(type) || fields.has(type) || source !== 'Cadence' && source !== 'Stroke Rate' || pending !== undefined && pending !== true)
      throw new RangeError('Invalid native omitted stroke-rate field');
    fields.set(type, { source, ...(pending && { pending }) });
  }

  if (!fields.size) throw new RangeError('Invalid native omitted stroke-rate field');

  return fields;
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
      const { start, end, support, terminal } = scope;

      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || String(support) !== support ||
        support.split('|').length > 2 || terminal !== undefined && terminal !== true) throw new RangeError('Invalid native omitted stroke-rate support');
      const { active, endpoints } = readAppliedTimerSupport(support);
      const sections = recordingSupportKey(continuousCoverage(active));

      if (support !== (endpoints.length ? `${sections}|${endpoints.join(',')}` : sections) ||
        active.some(section => section.start < start || section.end > end) || endpoints.some(point => point < start || point > end))
        throw new RangeError('Invalid native omitted stroke-rate support');
    }

    if (new Set(fields).size !== fields.length || fields.some(type => !strokeRateFields.includes(type))) throw new RangeError('Invalid native omitted stroke-rate support');

    if (retained !== undefined) {
      requireJSONArray(retained, strokeRateFields.length);

      if (!retained.length || new Set(retained).size !== retained.length || retained.some(type => !fields.includes(type))) throw new RangeError('Invalid native omitted stroke-rate support');
    }

    seen.add(source);
  }

  if (!entries.length) throw new RangeError('Invalid native omitted stroke-rate support');

  return entries;
}

export function restoreNativeStrokeRateSources(target: StatsClassInterface, metadata: NativeStatMetadata) {
  const roles = nativeStrokeRateSources(metadata);

  for (const { field, source } of roles) {
    if (!isGeneratedStat(target, field) || !Number.isFinite(target.getStat(field)?.getValue())) throw new RangeError('Invalid native stroke-rate source');
    markGeneratedStrokeRateSource(target, field, source);
  }

  storeOmittedStrokeRateFields(target, nativeOmittedStrokeRateFields(metadata));
  storeOmittedStrokeRateSupport(target, nativeOmittedStrokeRateSupport(metadata));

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
