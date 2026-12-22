import type { StatsClassInterface } from './stats.class.interface';
import { DataStrokeRateAvg } from '../data/data.stroke-rate-avg';
import type { DataJSONInterface } from '../data/data.json.interface';
import { generatedStatOwnership, generatedStatTypes } from './generated-stat-ownership';
import { DynamicDataLoader } from '../data/data.store';
import { requireJSONArray, requireJSONRecord } from '../streams/recording-json';

/** Native JSON preserves summary authority and explicit nonfinite scalar values without putting non-JSON numbers in stats. */
export interface NativeStatMetadata {
  generatedStatTypes?: string[];
  /** Generated stroke rate from active-lap cycles or activity lap rates. */
  strokeRateMethod?: 'cycles' | 'laps';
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

  if (nonFinite.length) metadata.nonFiniteStats = nonFinite;

  return metadata;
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
