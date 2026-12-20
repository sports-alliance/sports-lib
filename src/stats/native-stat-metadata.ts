import type { StatsClassInterface } from './stats.class.interface';
import type { DataJSONInterface } from '../data/data.json.interface';
import { generatedStatTypes } from './generated-stat-ownership';
import { DynamicDataLoader } from '../data/data.store';
import { requireJSONArray, requireJSONRecord } from '../streams/recording-json';

/** Native JSON preserves summary authority and explicit nonfinite scalar values without putting non-JSON numbers in stats. */
export interface NativeStatMetadata {
  generatedStatTypes?: string[];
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

  if (nonFinite.length) metadata.nonFiniteStats = nonFinite;

  return metadata;
}

export function restoreNativeNonFiniteStats(target: StatsClassInterface, metadata: NativeStatMetadata): void {
  if (metadata.nonFiniteStats === undefined) return;
  requireJSONArray(metadata.nonFiniteStats, 10000);
  const types = new Set<string>();

  for (const entry of metadata.nonFiniteStats) {
    requireJSONRecord(entry);
    const { type, value } = entry;

    if (String(type) !== type || types.has(type) || target.getStat(type) || !['NaN', 'Infinity', '-Infinity'].includes(value)) throw new RangeError('Invalid native nonfinite summary evidence');
    const numeric = Number(value);
    const stat = DynamicDataLoader.getDataInstanceFromDataType(type, numeric);

    if (stat.getType() !== type || !stat.isValueTypeValid(numeric) || !Object.is(stat.getValue(), numeric)) throw new RangeError('Invalid native nonfinite summary type');
    types.add(type);
    target.addStat(stat);
  }
}
