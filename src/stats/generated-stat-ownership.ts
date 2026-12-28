import type { ActivityRecordingJSON } from '../activities/activity.json.interface';
import { DataTrainingStressScore } from '../data/data.training-stress-score';
import { DataTrainingStressScoreMethod, TrainingStressScoreMethod } from '../data/data.training-stress-score-method';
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
  method?: 'cycles' | 'laps' | 'attached-laps' | 'recording-laps' | 'elapsed-date';
  structured?: ReturnType<typeof captureEventStatValue>;
  strokeRateSource?: StrokeRateSource;
  trainingStressStatus?: GeneratedTrainingStressStatus;
}

/** The private calibration is deliberately absent. Both generated summary fields
 * must retain their current ownership for this calculation status to apply. */
type SerializedTrainingStressStatus = NonNullable<ActivityRecordingJSON['trainingStressScoreStatus']>;

type GeneratedTrainingStressStatus = Omit<SerializedTrainingStressStatus, 'hrAlgorithm'>;

export type StrokeRateSource = 'Cadence' | 'Stroke Rate';

export type StrokeExtremumSource = StrokeRateSource;

/** Eligibility of a genuinely omitted source on one exact summary window.
 * Retained fields also had a current generated value from that source. */
export interface StrokeRateOmissionScope {
  readonly start: number;
  readonly end: number;
  readonly support: string;
  readonly sectionSupport?: string;
  readonly sectionFields?: readonly string[];
  readonly terminal?: true;
}

export interface OmittedStrokeRateSupport {
  readonly source: StrokeRateSource;
  readonly scope?: StrokeRateOmissionScope;
  /** Earlier field-only evidence could establish a dependency without a row scope. */
  readonly legacy?: true;
  readonly fields: readonly string[];
  readonly retained?: readonly string[];
}

export const strokeRateFields = [DataStrokeRateMin.type, DataStrokeRateMax.type, DataStrokeRateAvg.type];

const generated = sharedWeakMap<StatsClassInterface, Map<string, GeneratedStat>>('generated-stat-ownership');
const generating = sharedWeakMap<StatsClassInterface, number>('generated-stat-scope');
const omittedRateSupport = sharedWeakMap<StatsClassInterface, readonly OmittedStrokeRateSupport[]>('omitted-stroke-rate-support');

export function omittedStrokeRateSupport(target: StatsClassInterface): readonly OmittedStrokeRateSupport[] | undefined {
  return omittedRateSupport.get(target);
}

export function storeOmittedStrokeRateSupport(target: StatsClassInterface, support: readonly OmittedStrokeRateSupport[] | undefined): void {
  if (!support?.length && !omittedRateSupport.has(target)) return;

  journalWeakMap(omittedRateSupport, target);

  if (support?.length) omittedRateSupport.set(target, Object.freeze(support.map(item => Object.freeze({ source: item.source, ...(item.legacy && { legacy: true as const }),
    ...(item.scope && { scope: Object.freeze({ ...item.scope, ...(item.scope.sectionFields && { sectionFields: Object.freeze([...item.scope.sectionFields]) }) }) }), fields: Object.freeze([...item.fields]), ...(item.retained && { retained: Object.freeze([...item.retained]) }) }))));
  else omittedRateSupport.delete(target);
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

/** An independently supplied score wins over a stale generated method.
 * An unmarked historical calculation label retains its existing interpretation. */
export function importedTrainingStressScore(target: StatsClassInterface): number | undefined {
  const score = target.getStat<number>(DataTrainingStressScore.type)?.getValue();
  const method = target.getStat(DataTrainingStressScoreMethod.type)?.getValue();

  if (score === undefined || !Number.isFinite(score) || score < 0 || isGeneratedStat(target, DataTrainingStressScore.type)) return;

  if (method === undefined || method === TrainingStressScoreMethod.IMPORTED || isGeneratedStat(target, DataTrainingStressScoreMethod.type)) return score;
}

export function generatedTrainingStressStatus(target: StatsClassInterface): GeneratedTrainingStressStatus | undefined {
  const status = generated.get(target)?.get(DataTrainingStressScore.type)?.trainingStressStatus;

  return status && isGeneratedStat(target, DataTrainingStressScore.type) && isGeneratedStat(target, DataTrainingStressScoreMethod.type) &&
    status.score === target.getStat(DataTrainingStressScore.type)?.getValue() && status.method === target.getStat(DataTrainingStressScoreMethod.type)?.getValue() ? status : undefined;
}

/** Validate and bind the compact status to the current generated score and method. */
export function markGeneratedTrainingStressStatus(target: StatsClassInterface, status: SerializedTrainingStressStatus): boolean {
  const ownership = generated.get(target), witness = ownership?.get(DataTrainingStressScore.type);

  if (!ownership || !witness || !isGeneratedStat(target, DataTrainingStressScore.type) || !isGeneratedStat(target, DataTrainingStressScoreMethod.type) ||
    status.version !== 1 || status.estimated !== true && status.estimated !== false || !Number.isFinite(status.score) || status.score < 0 ||
    status.score !== witness.value || status.method !== target.getStat(DataTrainingStressScoreMethod.type)?.getValue() ||
    (status.method === TrainingStressScoreMethod.HR ? status.hrAlgorithm !== undefined && status.hrAlgorithm !== (status.estimated ? 'THRESHOLD' : 'BANISTER') :
      status.method !== TrainingStressScoreMethod.POWER || status.hrAlgorithm !== undefined)) return false;

  const powerCoverage = status.powerCoverage;

  if (powerCoverage !== undefined && (status.method !== TrainingStressScoreMethod.POWER ||
    powerCoverage !== 'supported-measurement' && powerCoverage !== 'reported-normalized-power' || status.estimated && powerCoverage !== 'supported-measurement')) return false;

  currentEdit()?.capture(ownership);
  ownership.set(DataTrainingStressScore.type, { ...witness, trainingStressStatus: Object.freeze({ version: 1, score: status.score,
    method: status.method, estimated: status.estimated, ...(powerCoverage && !status.estimated && { powerCoverage }) }) });

  return true;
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
