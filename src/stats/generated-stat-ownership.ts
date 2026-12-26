import { DataStrokeRateAvg } from '../data/data.stroke-rate-avg';
import { DataStrokeRateMin } from '../data/data.stroke-rate-min';
import { DataStrokeRateMax } from '../data/data.stroke-rate-max';
import type { DataInterface } from '../data/data.interface';
import type { StatsClassInterface } from './stats.class.interface';
import { currentEdit, journalWeakMap, sharedWeakMap } from '../streams/recording-edits';
import { captureEventStatValue, matchesEventStatValue } from './stat-value';

interface GeneratedStat {
  stat: DataInterface<unknown>;
  value: unknown;
  method?: 'cycles' | 'laps' | 'attached-laps';
  structured?: ReturnType<typeof captureEventStatValue>;
  strokeRateSource?: StrokeRateSource;
}

export type StrokeRateSource = 'Cadence' | 'Stroke Rate';

export type StrokeExtremumSource = StrokeRateSource;

/** An actual omitted winner for one summary field. Pending means its saved
 * generated value, if any, did not establish the selected current support. */
export interface StrokeRateFieldDependency {
  readonly source: StrokeRateSource;
  readonly pending?: true;
}

export const strokeRateFields = [DataStrokeRateMin.type, DataStrokeRateMax.type, DataStrokeRateAvg.type];

const generated = sharedWeakMap<StatsClassInterface, Map<string, GeneratedStat>>('generated-stat-ownership');
const generating = sharedWeakMap<StatsClassInterface, number>('generated-stat-scope');
const omittedRateFields = sharedWeakMap<StatsClassInterface, ReadonlyMap<string, StrokeRateFieldDependency>>('omitted-stroke-rate-fields');

export function omittedStrokeRateFields(target: StatsClassInterface): ReadonlyMap<string, StrokeRateFieldDependency> | undefined {
  return omittedRateFields.get(target);
}

export function storeOmittedStrokeRateFields(target: StatsClassInterface, fields: ReadonlyMap<string, StrokeRateFieldDependency> | undefined): void {
  if (!fields?.size && !omittedRateFields.has(target)) return;
  const ordered = new Map<string, StrokeRateFieldDependency>();

  for (const type of strokeRateFields) {
    const field = fields?.get(type);

    if (field) ordered.set(type, Object.freeze({ ...field }));
  }

  journalWeakMap(omittedRateFields, target);

  if (ordered.size) omittedRateFields.set(target, ordered);
  else omittedRateFields.delete(target);
}

/** Existing generators identify their activity/lap/event targets once. Writes then mark their own results. */
export function withGeneratedStats<T>(targets: readonly StatsClassInterface[], generate: () => T): T {
  for (const target of targets) generating.set(target, (generating.get(target) ?? 0) + 1);

  try {
    return generate();
  } finally {
    for (const target of targets) {
      const remaining = generating.get(target)! - 1;

      if (remaining) generating.set(target, remaining);
      else generating.delete(target);
    }
  }
}

/** Library generation and retirement must not look like a consumer withdrawing
 * an existing generated parent. */
export function isGeneratingStats(target: StatsClassInterface): boolean {
  return generating.has(target);
}

export function generatedStatOwnership(target: StatsClassInterface): ReadonlyMap<string, GeneratedStat> | undefined {
  return generated.get(target);
}

export function markGeneratedStat(target: StatsClassInterface, type: string, stat: DataInterface<unknown>, method?: GeneratedStat['method'], strokeRateSource?: StrokeRateSource): void {
  let ownership = generated.get(target);

  if (!ownership) {
    journalWeakMap(generated, target);
    generated.set(target, (ownership = new Map()));
  }

  currentEdit()?.capture(ownership);
  const value = stat.getValue();
  const structured = 'getActivities' in target && value instanceof Object ? captureEventStatValue(stat) : undefined;
  ownership.set(type, { stat, value, method, structured, ...(strokeRateSource && { strokeRateSource }) });
}

export function generatedStrokeRateSource(target: StatsClassInterface, type: string): StrokeRateSource | undefined {
  return isGeneratedStat(target, type) ? generated.get(target)?.get(type)?.strokeRateSource : undefined;
}

export function markGeneratedStrokeRateSource(target: StatsClassInterface, type: string, source: StrokeRateSource): void {
  const ownership = generated.get(target), witness = ownership?.get(type);

  if (!ownership || !witness || !isGeneratedStat(target, type) || witness.strokeRateSource === source) return;
  currentEdit()?.capture(ownership);
  ownership.set(type, { ...witness, strokeRateSource: source });
}

export function forgetGeneratedStat(target: StatsClassInterface, type?: string): void {
  const ownership = generated.get(target);

  if (!ownership) return;
  currentEdit()?.capture(ownership);

  if (type === undefined) ownership.clear();
  else ownership.delete(type);
}

/** An independent replacement wins even when its numeric value happens to be unchanged. */
export function recordStatWrite(target: StatsClassInterface, type: string, stat: DataInterface<unknown>, previous?: DataInterface<unknown>): void {
  if (previous === stat) return;

  if (generating.has(target)) markGeneratedStat(target, type, stat);
  else forgetGeneratedStat(target, type);
}

export function isGeneratedStat(target: StatsClassInterface, type: string): boolean {
  const witness = generated.get(target)?.get(type);

  return !!witness && target.getStat(type) === witness.stat && Object.is(witness.stat.getValue(), witness.value) &&
    (!witness.structured || matchesEventStatValue(witness.stat, witness.structured));
}

export function removeGeneratedStat(target: StatsClassInterface, type: string): boolean {
  const owned = isGeneratedStat(target, type);

  if (owned) {
    if (isGeneratingStats(target)) target.removeStat(type);
    else withGeneratedStats([target], () => target.removeStat(type));
  }

  forgetGeneratedStat(target, type);

  return owned;
}

/** Direct calculation helpers can establish generated ownership outside a full generation pass. */
export function addGeneratedStat(target: StatsClassInterface, stat: DataInterface<unknown>, method?: GeneratedStat['method']): void {
  target.addStat(stat);
  markGeneratedStat(target, stat.getType(), stat, method);
}

/** Persist only current witnesses; an independent caller replacement retains its authority. */
export function generatedStatTypes(target: StatsClassInterface): string[] {
  return Array.from(generatedStatOwnership(target)?.keys() ?? []).filter(type => isGeneratedStat(target, type));
}

export function restoreGeneratedStatTypes(target: StatsClassInterface, types: readonly string[], strokeRateMethod?: 'cycles' | 'laps'): void {
  if (strokeRateMethod !== undefined && (!['cycles', 'laps'].includes(strokeRateMethod) || !types.includes(DataStrokeRateAvg.type))) throw new RangeError('Invalid native generated stroke rate method');

  for (const type of types) {
    const stat = target.getStat(type);

    if (!stat) throw new RangeError('Native generated stat has no corresponding value');
    markGeneratedStat(target, type, stat, type === DataStrokeRateAvg.type ? strokeRateMethod : undefined);
  }
}
