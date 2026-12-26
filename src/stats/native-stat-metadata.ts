import type { StatsClassInterface } from './stats.class.interface';
import { DataStrokeRateAvg } from '../data/data.stroke-rate-avg';
import { DataStrokeRateMin } from '../data/data.stroke-rate-min';
import { DataStrokeRateMax } from '../data/data.stroke-rate-max';
import type { DataJSONInterface } from '../data/data.json.interface';
import { generatedStatOwnership, generatedStatTypes, generatedStrokeExtremumSource, markGeneratedStrokeExtremumSource, isGeneratedStat, type StrokeExtremumSource } from './generated-stat-ownership';
import { DynamicDataLoader } from '../data/data.store';
import { requireJSONArray, requireJSONRecord } from '../streams/recording-json';

/** Native JSON preserves summary authority and explicit nonfinite scalar values without putting non-JSON numbers in stats. */
export interface NativeStatMetadata {
  generatedStatTypes?: string[];
  /** Generated stroke rate from active-lap cycles or activity lap rates. */
  strokeRateMethod?: 'cycles' | 'laps';
  /** Original recording behind each ambiguous generated stroke-rate extremum. */
  strokeRateExtremaSources?: { minimum?: StrokeExtremumSource; maximum?: StrokeExtremumSource };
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

  const minimum = generatedStrokeExtremumSource(target, DataStrokeRateMin.type), maximum = generatedStrokeExtremumSource(target, DataStrokeRateMax.type);

  if (minimum || maximum) metadata.strokeRateExtremaSources = { ...(minimum && { minimum }), ...(maximum && { maximum }) };

  if (nonFinite.length) metadata.nonFiniteStats = nonFinite;

  return metadata;
}

/** Validate the declared role even when its original recording was selected away. */
export function nativeStrokeExtremumSources(metadata: NativeStatMetadata): readonly { field: string; source: StrokeExtremumSource }[] {
  const sources = metadata.strokeRateExtremaSources;

  if (sources === undefined) return [];
  requireJSONRecord(sources);
  const entries = Object.entries(sources);

  if (!entries.length || entries.some(([key]) => key !== 'minimum' && key !== 'maximum')) throw new RangeError('Invalid native stroke-rate extremum source');

  return entries.map(([key, source]) => {
    const field = key === 'minimum' ? DataStrokeRateMin.type : DataStrokeRateMax.type;

    if (source !== 'Cadence' && source !== 'Stroke Rate' || !metadata.generatedStatTypes?.includes(field)) throw new RangeError('Invalid native stroke-rate extremum source');

    return { field, source };
  });
}

export function restoreNativeStrokeExtremumSources(target: StatsClassInterface, metadata: NativeStatMetadata) {
  const roles = nativeStrokeExtremumSources(metadata);

  for (const { field, source } of roles) {
    if (!isGeneratedStat(target, field) || !Number.isFinite(target.getStat(field)?.getValue())) throw new RangeError('Invalid native stroke-rate extremum source');
    markGeneratedStrokeExtremumSource(target, field, source);
  }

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
