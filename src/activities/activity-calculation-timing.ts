import type { ActivityInterface } from './activity.interface';
import type { LapInterface } from '../laps/lap.interface';
import type { StatsClassInterface } from '../stats/stats.class.interface';
import { readActivityState, ensureActivityState, type ActivityState, type AppliedTimerClock } from './activity-calculation-state';
import { appliedDateWindow, pendingRowRecordingBounds, recordingTimeline, type AppliedRecordingWindow } from './activity-recording-timeline';
import { activeRecordingDurationMs, activeRecordingSegments, activityTimerSupportKey, readAppliedTimerSupport, inheritedTimerStops, changedRecordingSupport, changedTimerEndpoints } from './active-recording-timeline';
import { currentPowerRollingTails, currentRollingEvidence, missingPaceInputs } from './activity-rolling-evidence';
import { independentMovementConversion } from './activity-movement-ownership';
import { retireEditedTimerMetadata } from './timer-event-clock';
import { millisecondsFromSeconds, shiftRecordingTime } from '../streams/recording-clock';
import type { RecordingWindow } from '../streams/recording-transform';
import { activeObservation } from '../events/utilities/native-measurement-support';
import { powerIntervals } from '../events/utilities/power-intervals';
import { rollingTailStopsChanged, rollingTimerStopsChanged } from '../events/utilities/normalized-intervals';
import { runningPaceSupport } from '../events/utilities/native-running-pace';
import { supportsRunningPaceTrainingStressScore } from '../events/utilities/tss/tss-eligibility';
import { DataPowerNormalized } from '../data/data.power-normalized';
import { DataPower } from '../data/data.power';
import { DataSpeed } from '../data/data.speed';
import { DataTrainingStressScore } from '../data/data.training-stress-score';
import { DataTrainingStressScoreMethod, TrainingStressScoreMethod } from '../data/data.training-stress-score-method';
import { generatedStatOwnership, isGeneratedStat, importedTrainingStressScore } from '../stats/generated-stat-ownership';

export function appliedTimerClock(activity: ActivityInterface, key = activityTimerSupportKey(activity), bounds: AppliedRecordingWindow = appliedDateWindow(activity), knownBounds = true): AppliedTimerClock {
  return { key, bounds, knownBounds };
}

function sameRecordingWindow(left: RecordingWindow, right: RecordingWindow): boolean {
  return left.start === right.start && left.end === right.end;
}

function sameAppliedWindow(left: AppliedRecordingWindow, right: AppliedRecordingWindow): boolean {
  return sameRecordingWindow(left, right) && (left.dateAssociation?.originFractionMs ?? 0) === (right.dateAssociation?.originFractionMs ?? 0);
}

export interface RecordingClockChange {
  before: AppliedRecordingWindow;
  after: AppliedRecordingWindow;
  points: readonly number[];
}

export function elapsedClockChanged(change?: RecordingClockChange): boolean {
  if (!change) return false;
  const before = change.before.dateAssociation, after = change.after.dateAssociation;

  return shiftRecordingTime(change.before.end, -change.before.start) !== shiftRecordingTime(change.after.end, -change.after.start) ||
    !!(before && after && before.dateEnd - before.dateStart !== after.dateEnd - after.dateStart);
}

export interface TimerSupportChange {
  clock?: RecordingClockChange;
  duration?: readonly [string, string];
  endpoints?: readonly number[];
  power: boolean;
  pace: boolean;
}

/** Duration, retained observation endpoints and rolling tails use different aspects of timer
 * evidence. Resolve rolling support only after a located stop set changes. */
export function timerSupportChange(activity: ActivityInterface, previous: AppliedTimerClock | undefined, current: AppliedTimerClock | undefined): TimerSupportChange | undefined {
  if (previous === undefined || current === undefined) return undefined;
  let clock: RecordingClockChange | undefined;

  if (!sameAppliedWindow(previous.bounds, current.bounds)) {
    const before = readAppliedTimerSupport(previous.key).active, after = readAppliedTimerSupport(current.key).active;

    const points = [...new Set([previous.bounds.start, previous.bounds.end, current.bounds.start, current.bounds.end])].filter(time =>
      activeObservation(time, before, previous.bounds.end) !== activeObservation(time, after, current.bounds.end));

    clock = { before: previous.bounds, after: current.bounds, points };
  }

  if (previous.key === current.key && !clock) return undefined;
  const [previousDuration, previousPoints = '', previousStops = ''] = previous.key.split('|');
  const [currentDuration, currentPoints = '', currentStops = ''] = current.key.split('|');

  const change: TimerSupportChange = {
    clock,
    duration: previousDuration !== currentDuration || clock?.points.length ? [previousDuration, currentDuration] : undefined,
    endpoints: previousPoints !== currentPoints ? changedTimerEndpoints(previousPoints, currentPoints) : undefined, power: false, pace: false
  };

  if (change.duration || previousStops === currentStops) return change;
  const before = previousStops ? previousStops.split(',').map(Number) : [];
  const after = currentStops ? currentStops.split(',').map(Number) : [];
  const withInherited = (stops: readonly number[], inherited: readonly number[]) => [...stops, ...inherited].sort((a, b) => a - b);
  const normalized = activity.getStat<number>(DataPowerNormalized.type);
  const suppliedPower = normalized && !isGeneratedStat(activity, DataPowerNormalized.type) && normalized.getValue() > 0;

  if (!suppliedPower && activity.hasStreamData(DataPower.type)) {
    const power = powerIntervals(activity);
    const inherited = inheritedTimerStops(power.timing.sourceTiming, power.bounds);
    change.power = rollingTimerStopsChanged(power.timing.intervals, withInherited(before, inherited), withInherited(after, inherited));
  } else if (!suppliedPower && isGeneratedStat(activity, DataPowerNormalized.type)) {
    const tails = currentPowerRollingTails(activity);

    // Earlier native payloads can lack both the measurements and the proof.
    // In that case a stop change must conservatively retire the generated value.
    change.power = tails ? rollingTailStopsChanged(tails, before, after) : true;
  }

  const scoreMethod = activity.getStat(DataTrainingStressScoreMethod.type)?.getValue();

  const importedScore = importedTrainingStressScore(activity) !== undefined;

  if (supportsRunningPaceTrainingStressScore(activity.type) && !importedScore) {
    const evidence = currentRollingEvidence(activity, 'pace');

    if (evidence?.windows) change.pace = rollingTailStopsChanged(evidence.windows, before, after);
    else if (evidence && missingPaceInputs(activity, evidence.inputs ?? [DataSpeed.type]).length) change.pace = true;
    else {
      const pace = runningPaceSupport(activity);
      change.pace = pace ? rollingTimerStopsChanged(pace.intervals, withInherited(before, pace.inheritedStops), withInherited(after, pace.inheritedStops)) :
        scoreMethod === TrainingStressScoreMethod.PACE && isGeneratedStat(activity, DataTrainingStressScore.type);
    }
  }

  return change;
}

export function changesTimerSupport(change?: TimerSupportChange): boolean {
  return !!(change && (change.clock || change.duration || change.endpoints?.length || change.power || change.pace));
}

/** The last calculation association survives a pending change to active
 * duration, retained point eligibility or an effective rolling stop. */
export function pendingTimerSupport(activity: ActivityInterface, owner: Pick<ActivityState, 'lastTimerSupport'> | undefined): AppliedTimerClock | undefined {
  if (owner?.lastTimerSupport === undefined) return undefined;
  const change = timerSupportChange(activity, owner.lastTimerSupport, appliedTimerClock(activity));

  return changesTimerSupport(change) ? owner.lastTimerSupport : undefined;
}

export function hasPendingTimerSupport(activity: ActivityInterface): boolean {
  return pendingTimerSupport(activity, readActivityState(activity)) !== undefined;
}

/** The event schedule needs the prior elapsed window without resolving
 * measurement or rolling-window changes on an otherwise disjoint leg. */
export function pendingEventRecordingWindow(activity: ActivityInterface) {
  const priorBounds = readActivityState(activity)?.lastTimerSupport?.bounds;

  if (!priorBounds) return;

  if (!sameAppliedWindow(priorBounds, appliedDateWindow(activity))) return priorBounds;
}

/** A held timer edit can change measured duration, rolling windows or retained HR endpoints. */
export function pendingAggregationSupport(activity: ActivityInterface) {
  const prior = readActivityState(activity)?.lastTimerSupport;
  const change = prior === undefined ? undefined : timerSupportChange(activity, prior, appliedTimerClock(activity));

  const observationEndpoints = !change?.clock && change?.endpoints?.length ? activeRecordingSegments(activity) : undefined;
  const endpointsChanged = observationEndpoints && change?.endpoints?.some(time => !activeObservation(time, observationEndpoints, time));
  const observations = !!(change?.clock || change?.duration || endpointsChanged);
  const points = !!(change?.clock || endpointsChanged || change?.duration && changedRecordingSupport(...change.duration).observationsChanged(recordingTimeline(activity), true));

  return { clock: !!change?.clock, mean: !!(change?.clock || change?.duration), normalized: !!(change?.clock || change?.duration || change?.power), heartRate: !!(change?.clock || change?.duration || change?.endpoints?.length), observations, points,
    priorTimer: change ? prior?.key : undefined, priorBounds: change ? prior?.bounds : undefined };
}

/** Only generated row-dependent fields make a previous row window necessary. */
export function hasGeneratedLapSupport(lap: StatsClassInterface): boolean {
  for (const type of generatedStatOwnership(lap)?.keys() ?? []) {
    if (isGeneratedStat(lap, type) && !independentMovementConversion(lap, type)) return true;
  }

  return false;
}

export function pendingLapRecordingBounds(activity: ActivityInterface, lap: LapInterface) {
  const pending = pendingRowRecordingBounds(activity, lap);

  return pending && hasGeneratedLapSupport(lap) ? pending : undefined;
}

/** A cache-only evaluation needs a timer association for subsequent edits,
 * without committing a reconstruction or retiring observed event evidence. */
export function recordTimerEvaluationSupport(activity: ActivityInterface): void {
  const owner = ensureActivityState(activity);

  owner.lastTimerSupport ??= appliedTimerClock(activity);
}

/** Standalone evaluation can persist generated NP/IF and score evidence. */
export function recordTimerCalculation(activity: ActivityInterface, support: string, bounds?: AppliedRecordingWindow, knownBounds = true): void {
  retireEditedTimerMetadata(activity.getAllEvents());
  ensureActivityState(activity).lastTimerSupport = appliedTimerClock(activity, support, bounds, knownBounds);
}

/** The diagnostic reader observes the last applied clock without creating owner state. */
export function appliedCalculationTiming(activity: ActivityInterface) {
  const owner = readActivityState(activity), timer = owner?.lastTimerSupport, scoring = owner?.appliedScoringDuration;

  return {
    activeDurationMs: timer ? activeRecordingDurationMs(readAppliedTimerSupport(timer.key).active) : null,
    elapsedDurationMs: timer?.knownBounds ? shiftRecordingTime(timer.bounds.end, -timer.bounds.start) : null,
    scoringDurationMs: scoring ? scoring.nativeMs ?? millisecondsFromSeconds(scoring.seconds) : null
  };
}
