import type { ActivityInterface } from './activity.interface';
import type { DataInterface } from '../data/data.interface';
import type { RecordingWindow } from '../streams/recording-transform';
import { readActivityState, ensureActivityState, isGeneratedActivityStream, type ActivityState, type PendingScoreAttachment } from './activity-calculation-state';
import { hasPendingTimerSupport } from './activity-calculation-timing';
import { currentRollingEvidence, omittedPaceInputs, ownsRollingStat } from './activity-rolling-evidence';
import { retainsMovementOutput } from './activity-movement-ownership';
import { activeRecordingDurationMs } from './active-recording-timeline';
import { hasNativeRecording } from '../streams/stream-views';
import { journalWeakMap } from '../streams/recording-edits';
import { DataPower } from '../data/data.power';
import { DataPowerNormalized } from '../data/data.power-normalized';
import { DataHeartRate } from '../data/data.heart-rate';
import { DataIBI } from '../data/data.ibi';
import { DataSpeed } from '../data/data.speed';
import { DataTrainingStressScore } from '../data/data.training-stress-score';
import { DataTrainingStressScoreMethod, TrainingStressScoreMethod } from '../data/data.training-stress-score-method';
import { importedTrainingStressScore, isGeneratedStat, isGeneratingStats, removeGeneratedStat } from '../stats/generated-stat-ownership';
import { hasUnresolvedPaceInputs, prepareRunningPaceSupport, type RunningPaceSupport } from '../events/utilities/native-running-pace';
import { legacyMovementOriginalAvailable } from '../events/utilities/native-movement-source';
import type { NativeMovementGeneration } from '../events/utilities/native-movement';
import { nativeRunningPaceThreshold } from '../events/utilities/native-running-pace-score';
import { supportsRunningPaceTrainingStressScore } from '../events/utilities/tss/tss-eligibility';
import { hasResolvedTimingReconstruction, resolvedScoringTiming, sameScoringDuration, type ScoringDuration } from '../events/utilities/tss/scoring-duration';
import { trainingStressScoreEvaluations } from '../events/utilities/tss/tss-evaluation';

export function requestedPaceFallbacks(activity: ActivityInterface): boolean {
  return activity.parseOptions?.tss?.enableHeuristicFallbacks ?? true;
}

/** A direct public option edit can precede recalculation or native saving. */
export function pendingPacePolicy(activity: ActivityInterface, owner: Pick<ActivityState, 'appliedPaceFallbacks'> | undefined = readActivityState(activity)): boolean {
  return owner?.appliedPaceFallbacks !== undefined && owner.appliedPaceFallbacks !== requestedPaceFallbacks(activity);
}

/** Record only the public policy used by real file-only evaluation. */
export function recordPacePolicy(activity: ActivityInterface): void {
  if (supportsRunningPaceTrainingStressScore(activity.type)) ensureActivityState(activity).appliedPaceFallbacks = requestedPaceFallbacks(activity);
}

/** An explicitly changed observable calibration may request a new calculation.
 * The baseline is transient: it does not assert an unknown earlier file threshold. */
export function recordPaceCalibration(activity: ActivityInterface): void {
  ensureActivityState(activity).observedPaceThreshold = nativeRunningPaceThreshold(activity);
}

export function pendingPaceCalibration(activity: ActivityInterface): boolean {
  const previous = readActivityState(activity)?.observedPaceThreshold;

  return previous != null && previous !== nativeRunningPaceThreshold(activity);
}

/** Pace policy can also determine whether the automatic score falls back to MET. */
export function pacePolicyScorePresent(activity: ActivityInterface): boolean {
  const method = activity.getStat(DataTrainingStressScoreMethod.type)?.getValue();

  return supportsRunningPaceTrainingStressScore(activity.type) && calculatedScorePresent(activity) &&
    (method === TrainingStressScoreMethod.PACE || method === TrainingStressScoreMethod.MET);
}

/** Genuine selection retains the generated result until its support changes. */
export function retainsDetachedPaceScore(activity: ActivityInterface, support?: RunningPaceSupport | null, movement?: Pick<NativeMovementGeneration, 'retainedTypes' | 'rateSupported'>, inspect = false): boolean {
  if (movement?.rateSupported === false || !ownsRollingStat(activity, 'pace')) return false;
  const score = activity.getStat<number>(DataTrainingStressScore.type)?.getValue();

  if (score === undefined || !Number.isFinite(score) || score < 0) return false;
  const speed = activity.getAllStreams().find(stream => stream.type === DataSpeed.type);

  if (!speed) return true;

  if (isGeneratedActivityStream(activity, DataSpeed.type) && !hasNativeRecording(speed) &&
    (movement?.retainedTypes.has(DataSpeed.type) ?? (retainsMovementOutput(activity, DataSpeed.type) || !legacyMovementOriginalAvailable(activity, DataSpeed.type)))) return true;
  const evidence = currentRollingEvidence(activity, 'pace');

  if (evidence?.windows === undefined) return false;
  const omitted = omittedPaceInputs(activity);

  return omitted.length > 0 && hasUnresolvedPaceInputs(support === undefined ? prepareRunningPaceSupport(activity, undefined, inspect ? { readOnly: true } : undefined) : support, omitted);
}

/** A saved generated score whose original recording is unavailable remains a
 * candidate for its original method until that method's actual inputs change. */
export function detachedTrainingStressMethod(activity: ActivityInterface, movement?: Pick<NativeMovementGeneration, 'retainedTypes' | 'rateSupported'>, inspect = false) {
  const value = activity.getStat<number>(DataTrainingStressScore.type)?.getValue();
  const method = activity.getStat(DataTrainingStressScoreMethod.type)?.getValue();

  if (value === undefined || !Number.isFinite(value) || value < 0 || !isGeneratedStat(activity, DataTrainingStressScore.type)) return;

  const streams = activity.getAllStreams();
  const attached = (type: string) => streams.some(stream => stream.type === type);

  if (method === TrainingStressScoreMethod.POWER && !attached(DataPower.type) &&
    (!activity.getStat(DataPowerNormalized.type) || isGeneratedStat(activity, DataPowerNormalized.type))) return method;

  if (method === TrainingStressScoreMethod.HR && !attached(DataHeartRate.type) && !attached(DataIBI.type)) return method;

  if (method === TrainingStressScoreMethod.PACE && supportsRunningPaceTrainingStressScore(activity.type) && !pendingPacePolicy(activity) && !pendingPaceCalibration(activity) &&
    retainsDetachedPaceScore(activity, undefined, movement, inspect)) return method;
}

export function attachmentFieldType(field: PendingScoreAttachment['field']): string {
  return field === 'score' ? DataTrainingStressScore.type : DataTrainingStressScoreMethod.type;
}

/** A partial publication belongs to the evaluated pair only while its first
 * explicitly written field remains present. The alternative field may still
 * contain the previous result. */
export function currentScoreAttachment(activity: ActivityInterface, owner: Pick<ActivityState, 'pendingScoreAttachment'> | undefined = readActivityState(activity)): PendingScoreAttachment | undefined {
  const pending = owner?.pendingScoreAttachment;

  if (pending && activity.getStat(attachmentFieldType(pending.field))?.getValue() === pending[pending.field]) return pending;
}

function settleScoreAttachment(owner: ActivityState, attachment: PendingScoreAttachment): void {
  owner.appliedScoringDuration = { seconds: attachment.seconds, ...(attachment.nativeMs !== undefined && { nativeMs: attachment.nativeMs }) };
  owner.changed.delete(DataTrainingStressScoreMethod.type);
  owner.pendingScoreAttachment = undefined;
}

/** A matching pair can use its evaluated basis for this view without
 * consuming the partial attachment or changing the published calculation. */
export function matchingScoreAttachment(activity: ActivityInterface, owner: Pick<ActivityState, 'pendingScoreAttachment'> | undefined): PendingScoreAttachment | undefined {
  const pending = owner?.pendingScoreAttachment;

  if (pending && activity.getStat(DataTrainingStressScore.type)?.getValue() === pending.score &&
    activity.getStat(DataTrainingStressScoreMethod.type)?.getValue() === pending.method) return pending;
}

/** A consumer score edit retires a stale owned label. Retain the former
 * calculation and any matching partial publication independently of the
 * current imported-score view. */
export function trainingStressSummaryEdited(activity: ActivityInterface, type?: string, stat?: DataInterface<unknown>): void {
  if (type !== undefined && type !== DataTrainingStressScore.type && type !== DataTrainingStressScoreMethod.type || isGeneratingStats(activity)) return;
  const owner = readActivityState(activity), pending = owner?.pendingScoreAttachment;
  const attached = currentScoreAttachment(activity, owner);

  if (type !== undefined) {
    const previous = activity.getStat(type);

    if (previous === stat) return;

    if (type === DataTrainingStressScore.type && previous) {
      if ((!stat || !Object.is(previous.getValue(), stat.getValue())) && owner) {
        if (hasPendingStoredScore(activity)) owner.changed.add(DataTrainingStressScoreMethod.type);
        owner.appliedScoringDuration = undefined;
      }

      removeGeneratedStat(activity, DataTrainingStressScoreMethod.type);
    }
  }

  const cached = trainingStressScoreEvaluations.get(activity), evaluation = cached?.automatic;

  if (stat) {
    const field = type === DataTrainingStressScore.type ? 'score' : 'method';
    const score = field === 'score' ? stat.getValue() : activity.getStat(DataTrainingStressScore.type)?.getValue();
    const method = field === 'method' ? stat.getValue() : activity.getStat(DataTrainingStressScoreMethod.type)?.getValue();
    const duration = owner?.evaluatedScoringDuration;
    let attachment = pending && (field === pending.field || attached) && stat.getValue() === pending[field] ? pending : undefined;

    if (evaluation?.provenance === 'calculated' && evaluation.score !== null && evaluation.method !== null && evaluation.method !== TrainingStressScoreMethod.IMPORTED &&
      stat.getValue() === evaluation[field] && duration && !duration.inputsChanged && !pendingPacePolicy(activity, owner) && !hasPendingTimerSupport(activity) &&
      sameScoringDuration(duration, resolvedScoringTiming(activity)))
      attachment = { field, score: evaluation.score, method: evaluation.method, seconds: duration.seconds, ...(duration.nativeMs !== undefined && { nativeMs: duration.nativeMs }) };

    if (attachment && owner) {
      if (score === attachment.score && method === attachment.method) settleScoreAttachment(owner, attachment);
      else owner.pendingScoreAttachment = attachment;

      return;
    }

    if (owner) owner.pendingScoreAttachment = undefined;

    if (evaluation?.provenance === 'calculated' && stat.getValue() === evaluation[field]) return;
  } else if (owner) owner.pendingScoreAttachment = undefined;

  if (cached) {
    journalWeakMap(trainingStressScoreEvaluations, activity);
    trainingStressScoreEvaluations.set(activity, null);
  }
}

export interface ScoreDurationChange {
  current: ScoringDuration;
  stored?: ScoringDuration;
  cached?: ScoringDuration;
}

export function calculatedScorePresent(activity: ActivityInterface): boolean {
  const score = activity.getStat<number>(DataTrainingStressScore.type)?.getValue();
  const method = activity.getStat(DataTrainingStressScoreMethod.type)?.getValue();

  return score !== undefined && Number.isFinite(score) && score >= 0 && importedTrainingStressScore(activity) === undefined &&
    (isGeneratedStat(activity, DataTrainingStressScore.type) || Object.values(TrainingStressScoreMethod).some(value => value === method));
}

/** A score can temporarily stand alone while its prior calculation method is edited. */
export function scoreAwaitingMethod(activity: ActivityInterface): boolean {
  return importedTrainingStressScore(activity) !== undefined && !activity.getStat(DataTrainingStressScoreMethod.type);
}

/** A stored HR score integrates the observations; scoring duration only gates
 * eligibility. The other calculated methods also depend on its magnitude. */
export function scoreDurationAffectsMethod(activity: ActivityInterface, change: ScoreDurationChange): boolean {
  if (!change.stored || importedTrainingStressScore(activity) !== undefined) return false;
  const method = activity.getStat(DataTrainingStressScoreMethod.type)?.getValue();

  return method !== TrainingStressScoreMethod.HR || (change.stored.seconds > 0) !== (change.current.seconds > 0);
}

export function pendingScoringDurationChange(activity: ActivityInterface, owner: Pick<ActivityState, 'appliedScoringDuration' | 'evaluatedScoringDuration'> | undefined = readActivityState(activity), includeCached = true, active?: readonly RecordingWindow[], effectiveDuration?: ScoringDuration): ScoreDurationChange | undefined {
  const stored = effectiveDuration ?? owner?.appliedScoringDuration;
  const cached = includeCached && trainingStressScoreEvaluations.get(activity) ? owner?.evaluatedScoringDuration : undefined;

  if (!stored && !cached) return;
  const current = resolvedScoringTiming(activity, active && hasResolvedTimingReconstruction(activity) ? activeRecordingDurationMs(active) : undefined);
  const changedStored = stored && !sameScoringDuration(stored, current) ? stored : undefined;
  const changedCached = cached && !sameScoringDuration(cached, current) ? cached : undefined;

  if (changedStored || changedCached) return { current, stored: changedStored, cached: changedCached };
}

export function hasPendingScoringEvaluation(activity: ActivityInterface): boolean {
  if (importedTrainingStressScore(activity) !== undefined) return false;
  const owner = readActivityState(activity), cached = trainingStressScoreEvaluations.get(activity);
  const change = pendingScoringDurationChange(activity, owner, true, undefined, matchingScoreAttachment(activity, owner));

  if (!change) return false;

  if (cached && owner?.evaluatedScoringDuration) return !!change.cached;

  return calculatedScorePresent(activity) && scoreDurationAffectsMethod(activity, change);
}

export function hasPendingStoredScore(activity: ActivityInterface): boolean {
  if (!calculatedScorePresent(activity)) return false;
  const owner = readActivityState(activity), attachment = matchingScoreAttachment(activity, owner);

  if (!attachment && owner?.changed.has(DataTrainingStressScoreMethod.type) || pendingPacePolicy(activity) && pacePolicyScorePresent(activity)) return true;
  const change = pendingScoringDurationChange(activity, owner, false, undefined, attachment);

  return !!change && scoreDurationAffectsMethod(activity, change);
}

/** A standalone cached evaluation updates its transient duration. Publication
 * explicitly establishes or clears the applied duration and attachment. */
export function recordScoringEvaluation(activity: ActivityInterface, duration?: ScoringDuration, published?: ScoringDuration | null): void {
  const owner = ensureActivityState(activity);
  owner.evaluatedScoringDuration = duration;

  if (published !== undefined) {
    owner.appliedScoringDuration = published ?? undefined;
    owner.pendingScoreAttachment = undefined;
  }
}
