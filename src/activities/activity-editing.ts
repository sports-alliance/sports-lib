import { appliedDateWindow, copyAppliedDateWindow, forgetAppliedRowBounds, pendingRowRecordingBounds, recordAppliedRowBounds, recordingRowBounds, recordingTimeline, restoreAppliedDateWindow, settleRowDateBounds, type AppliedRecordingWindow } from './activity-recording-timeline';
import type { LapInterface } from '../laps/lap.interface';
import { counterMovementAssociation, validateCounterMovementAssociation, type CounterMovementAssociation, type CounterMovementSource } from '../events/utilities/native-counter-association';
import { millisecondsFromSeconds, shiftRecordingTime } from '../streams/recording-clock';
import type { RecordingTransform, RecordingWindow } from '../streams/recording-transform';
import type { SampleValidity } from '../streams/native-stream';
import type { ActivityInterface } from './activity.interface';
import { Stream, type StreamJSONInterface } from '../streams/stream';
import type { EventInterface } from '../events/event.interface';
import type { StatsClassInterface } from '../stats/stats.class.interface';
import type { DurationClassInterface } from '../duration/duration.class.interface';
import { DataPowerCurve, type DataPowerCurvePoint } from '../data/data.power-curve';
import { DataPower } from '../data/data.power';
import { DataPowerNormalized } from '../data/data.power-normalized';
import { DataPowerIntensityFactor } from '../data/data.power-intensity-factor';
import { powerIntervals, type PowerIntervals } from '../events/utilities/power-intervals';
import { rollingTailsWithinMeasurementSupport, rollingTailStopsChanged, rollingTailWindows, rollingTimerStopsChanged, type RollingTailWindow } from '../events/utilities/normalized-intervals';
import { excludeRunningPaceSupport, hasUnresolvedPaceInputs, prepareRunningPaceSupport, runningPaceSupport, runningPaceInputTypes, validPaceRollingTails, type RunningPaceSupport } from '../events/utilities/native-running-pace';
import { awaitsUnitConversion, replayUnitFromParent, unitConversionParent } from '../events/utilities/activity-unit-streams';
import type { DataInterface } from '../data/data.interface';
import type { StreamInterface } from '../streams/stream.interface';
import { hasNativeRecording, isInternalStream, isNativeStream } from '../streams/stream-views';
import type { GeographicSmoothing } from './activity-parsing-options';
import { GEOGRAPHIC_OUTPUT_TYPES, geographicStreamPolicy, validGeographicSmoothing } from './geographic-policy';
import { DataLatitudeDegrees } from '../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../data/data.longitude-degrees';
import { DataGNSSDistance } from '../data/data.gnss-distance';
import { DataDistance } from '../data/data.distance';
import { DataAltitude } from '../data/data.altitude';
import { DataAltitudeSmooth } from '../data/data.altitude-smooth';
import { DataGrade } from '../data/data.grade';
import { DataGradeSmooth } from '../data/data.grade-smooth';
import { DataGradeAdjustedSpeed } from '../data/data.grade-adjusted-speed';
import { DataMovingTime } from '../data/data.moving-time';
import { DataPause } from '../data/data.pause';
import { currentLapMovingSummary, lapMovingMethod, lapMovingSummary, type LapMovingSummary } from '../events/utilities/lap-moving-time';
import { DataSpeed } from '../data/data.speed';
import { DataActiveLap } from '../data/data-active-lap';
import { DataStrokeRateAvg } from '../data/data.stroke-rate-avg';
import { DataCadence } from '../data/data.cadence';
import { DataStrokeRate } from '../data/data.stroke-rate';
import { competingRateRecordings, competingStrokeRateInputs } from './activity.metric-semantics';
import { ActivityTypesHelper } from './activity.types';
import { currentEdit, assertActivityEditOwner, setEditJournal, journalWeakMap, sharedWeakMap, streamSnapshot, streamUnitConversionParent, membershipSnapshot, watchRecording, markGeneratedGrid, EditJournal, type RecordingOwner } from '../streams/recording-edits';
import { affectedStreamAndStatTypes, isAffectedGeneratedStat } from './activity-edit-dependencies';
import { getStreamDerivationRule, powerBalanceSides, powerBalanceSummaryTypes } from '../streams/stream.derivation.registry';
import { generatedPowerBalanceSummaryTypes, hasIndependentPowerBalanceSummary, pairedPowerEndpointAffected, potentialBalanceBounds, powerBalanceAverage } from '../events/utilities/native-power-balance';
import type { NativeMeasurementTiming } from '../events/utilities/native-measurement-timing';
import { activeObservation } from '../events/utilities/native-measurement-support';
import { altitudeSummaryTargets, detachedNativeSummaries, gradeSummarySourceChanged, hasGeneratedGradeSummary, hasGeneratedAltitudeSummary, hasExposedOmittedStrokeRateFields, hasUnresolvedStrokeRateSummary, isOrdinaryObservationSummarySource, nativePointSummaryDependencies, nativeSummarySourceName, needsAltitudeProfile, recordSelectedStrokeRateFields, transformOmittedStrokeRateSupport, requireSelectedStrokeRateFields, requireCompetingStrokeRateSource } from '../events/utilities/stream-summary-policies';
import { altitudeSummarySourceInputs, missingAltitudeSummarySource, type AltitudeSummarySource } from '../events/utilities/native-altitude';
import { dependentMovementStream, isGradeAdjustedOutput, movementFamilies, movementFamilyOfStream, movementFamilyOfSummary, movementSummaryFields } from './activity-movement-families';
import { counterMovementForWire, counterMovementSourceOf, declaredIndependentInputs, editedMovementOwnership, generatedMovementFamilies, generatedMovementOutputs, geographicFamilies, gradeAdjustedInputsChanged, hasRecordingDerivedAdjustment, independentMovementConversion, independentMovementInputs, movementSourceDecisions, ownsMovementSource, reconcileMovementOwnership, movingTimeSource, independentLapMoving, transferredGeneratedMovementFamilies, transferredMovementOwnership, type MovementBeforeEdit, type MovementOwnership } from './activity-movement-ownership';
import { trainingStressScoreEvaluations, fileActiveDuration, fileFunctionalThresholdPower, fileHeartRateCalibration } from '../events/utilities/tss/tss-evaluation';
import { snapshotImportedSensorFillTimes } from '../events/utilities/imported-sensor-fill-times';
import { snapshotImportedSourceEvidence } from '../events/utilities/imported-source-evidence';
import { DataIBI } from '../data/data.ibi';
import { DataHeartRate } from '../data/data.heart-rate';
import { DataFTP } from '../data/data.ftp';
import { DataTimerTime } from '../data/data.timer-time';
import { supportsRunningPaceTrainingStressScore } from '../events/utilities/tss/tss-eligibility';
import { hasResolvedTimingReconstruction, refreshGeneratedElapsedTiming, refreshReconstructedTiming, resolvedScoringTiming, sameScoringDuration, TIMING_STAT_TYPES, type ScoringDuration } from '../events/utilities/tss/scoring-duration';
import { DataTrainingStressScoreMethod, TrainingStressScoreMethod, type TrainingStressScoreMethodType } from '../data/data.training-stress-score-method';
import { canonicalRecordingType } from '../streams/activity-stream-json';
import { hasUnresolvedAltitudeSource, altitudeMeanSourceAssociation, type NativeAggregationEvidence, type EvidenceRecordingRevision, calculationEvidence, confirmedPaceExclusions, invalidateCalculationEvidence, retireCalculationAggregations, storeGeneratedAggregation, storeConfirmedPaceExclusions, gradeMeanRecording, prepareCalculationInstructions, retireCalculatedEvidence, strokeMeanRecording, type ConfirmedPaceExclusion } from './activity-calculation-evidence';
import { DataTrainingStressScore } from '../data/data.training-stress-score';
import { DataDurabilityEvidence, type DurabilityEvidenceValue } from '../data/data.durability-evidence';
import { DataThreeDimensionalStrainEvidence, type ThreeDimensionalStrainEvidenceValue } from '../data/data.three-dimensional-strain-evidence';
import { activityTimeGrid } from './activity-time-grid';
import { activeRecordingDurationMs, activeRecordingSegments, activityTimerSupportKey, appliedRecordingWindow, readAppliedTimerSupport, inheritedTimerStops, retainedTimerEndpoints, changedRecordingSupport, changedTimerEndpoints } from './active-recording-timeline';
import { sameGrid } from '../streams/stream-internal';
import { adjustedSpeedFromGrade } from '../events/utilities/distance-intervals';
import { gradeSummaryRecording, historicalGradeSummaryRecording } from '../events/utilities/native-terrain-overlap';
import { legacyMovementOriginalAvailable } from '../events/utilities/native-movement-source';
import type { NativeMovementGeneration } from '../events/utilities/native-movement';
import { nativeRunningPaceThreshold } from '../events/utilities/native-running-pace-score';
import { retireEditedTimerMetadata } from './timer-event-clock';
import { refreshSuuntoHeartRate } from '../events/utilities/suunto-heart-rate';
import { snapshotHeartRateCoverage } from '../events/utilities/tss/hr-observation-coverage';
import { withGeneratedStats, generatedStatOwnership, importedTrainingStressScore, forgetGeneratedStat, isGeneratedStat, isGeneratingStats, markGeneratedStat, removeGeneratedStat, addGeneratedStat, omittedStrokeRateSupport, storeOmittedStrokeRateSupport } from '../stats/generated-stat-ownership';

export interface ImportedHeartRateBoundary {
  time?: number;
  index: number;
  independentEligible: boolean;
  closing?: { value: number | null; validity: SampleValidity };
}

type OmittedBalanceInput = Readonly<RecordingWindow & { type: string }>;

interface AppliedTimerClock {
  key: string;
  bounds: AppliedRecordingWindow;
  knownBounds: boolean;
}

function appliedTimerClock(activity: ActivityInterface, key = activityTimerSupportKey(activity), bounds: AppliedRecordingWindow = appliedDateWindow(activity), knownBounds = true): AppliedTimerClock {
  return { key, bounds, knownBounds };
}

function sameRecordingWindow(left: RecordingWindow, right: RecordingWindow): boolean {
  return left.start === right.start && left.end === right.end;
}

function sameAppliedWindow(left: AppliedRecordingWindow, right: AppliedRecordingWindow): boolean {
  return sameRecordingWindow(left, right) && (left.dateAssociation?.originFractionMs ?? 0) === (right.dateAssociation?.originFractionMs ?? 0);
}

interface ActivityState {
  depth: number;
  tracking: boolean;
  initialized: boolean;
  stale: boolean;
  changed: Set<string>;
  generatedStreams: Set<string>;
  rrHeartRateSelected?: boolean;
  heartRateBoundary?: ImportedHeartRateBoundary;
  lastTimerSupport?: AppliedTimerClock;
  movement?: MovementOwnership;
  summaryOnlySpeed?: true;
  gradeAdjustmentSource?: 'terrain' | 'supplied';
  gradeSummarySource?: string | null;
  altitudeSummarySource?: AltitudeSummarySource;
  powerBalanceSource?: string;
  powerBalanceOmittedInput?: OmittedBalanceInput;
  powerRollingTails?: RollingTailEvidence;
  paceRollingTails?: RollingTailEvidence;
  paceOmittedInputs?: readonly string[];
  strokeRateOmittedInputs?: readonly string[];
  strokeRateUnresolvedInputs?: readonly string[];
  appliedPaceFallbacks?: boolean;
  observedPaceThreshold?: number | null;
  appliedScoringDuration?: ScoringDuration;
  evaluatedScoringDuration?: ScoringDuration & { inputsChanged?: true };
  pendingScoreAttachment?: PendingScoreAttachment;
}

const states = sharedWeakMap<ActivityInterface, ActivityState>('activity-calculation-state');
const eventParents = sharedWeakMap<ActivityInterface, readonly EventInterface[]>('activity-event-ownership');
const eventStale = sharedWeakMap<EventInterface, boolean>('event-calculation-state');
const ownerRefs = sharedWeakMap<ActivityInterface, RecordingOwner>('recording-owner-refs');

function state(activity: ActivityInterface): ActivityState {
  let value = states.get(activity);

  if (!value) {
    value = { depth: 0, tracking: false, initialized: false, stale: false, changed: new Set(), generatedStreams: new Set() };
    states.set(activity, value);
  }

  return value;
}

/** Explicit membership owns its back-reference until removal. Weak-map keys
 * let unreachable object cycles be collected without pinning WeakRef targets
 * for the whole JavaScript job during repeated asynchronous imports. */
function parents(activity: ActivityInterface): readonly EventInterface[] {
  return eventParents.get(activity) ?? [];
}

export { parents as activityEventParents };

export function setEventMembership(activity: ActivityInterface, event: EventInterface, attached: boolean): void {
  journalWeakMap(eventParents, activity);
  const previous = parents(activity).filter(current => current !== event);

  if (attached) previous.push(event);

  if (previous.length) eventParents.set(activity, previous);
  else eventParents.delete(activity);
}

function staleCalculationState(activity: ActivityInterface, owner?: ActivityState): boolean {
  const journal = currentEdit(), requested = activity.parseOptions?.streams?.smooth?.geographicSmoothing;

  return !!owner?.stale || !!owner?.strokeRateOmittedInputs?.length && hasExposedOmittedStrokeRateFields(activity, owner.strokeRateOmittedInputs, owner.changed, strokeMeanRecording(activity)) ||
    !!owner?.strokeRateUnresolvedInputs?.length && hasUnresolvedStrokeRateSummary(activity, owner.strokeRateUnresolvedInputs, strokeMeanRecording(activity)) || journal?.activity === activity && journal.changes.size > 0 ||
    pendingPacePolicy(activity, owner) && pacePolicyScorePresent(activity) ||
    !!owner?.movement?.policy && geographicFamilies(owner.movement).length > 0 && requested !== undefined && requested !== owner.movement.policy;
}

function requestedPaceFallbacks(activity: ActivityInterface): boolean {
  return activity.parseOptions?.tss?.enableHeuristicFallbacks ?? true;
}

/** A direct public option edit can precede recalculation or native saving. */
export function pendingPacePolicy(activity: ActivityInterface, owner = states.get(activity)): boolean {
  return owner?.appliedPaceFallbacks !== undefined && owner.appliedPaceFallbacks !== requestedPaceFallbacks(activity);
}

/** Record only the public policy used by real file-only evaluation. */
export function recordPacePolicy(activity: ActivityInterface): void {
  if (supportsRunningPaceTrainingStressScore(activity.type)) state(activity).appliedPaceFallbacks = requestedPaceFallbacks(activity);
}

/** An explicitly changed observable calibration may request a new calculation.
 * The baseline is transient: it does not assert an unknown earlier file threshold. */
export function recordPaceCalibration(activity: ActivityInterface): void {
  state(activity).observedPaceThreshold = nativeRunningPaceThreshold(activity);
}

export function pendingPaceCalibration(activity: ActivityInterface): boolean {
  const previous = states.get(activity)?.observedPaceThreshold;

  return previous != null && previous !== nativeRunningPaceThreshold(activity);
}

interface RollingTailEvidence { stat: DataInterface<unknown>; windows?: readonly RollingTailWindow[]; inputs?: readonly string[] }

type RollingMetric = 'power' | 'pace';

const rollingTailFields = { power: 'powerRollingTails', pace: 'paceRollingTails' } as const;
const rollingStatTypes = { power: DataPowerNormalized.type, pace: DataTrainingStressScore.type };

function ownsRollingStat(activity: ActivityInterface, metric: RollingMetric): boolean {
  return isGeneratedStat(activity, rollingStatTypes[metric]) && (metric === 'power' ||
    activity.getStat(DataTrainingStressScoreMethod.type)?.getValue() === TrainingStressScoreMethod.PACE);
}

/** Pace policy can also determine whether the automatic score falls back to MET. */
function pacePolicyScorePresent(activity: ActivityInterface): boolean {
  const method = activity.getStat(DataTrainingStressScoreMethod.type)?.getValue();

  return supportsRunningPaceTrainingStressScore(activity.type) && calculatedScorePresent(activity) &&
    (method === TrainingStressScoreMethod.PACE || method === TrainingStressScoreMethod.MET);
}

function currentRollingEvidence(activity: ActivityInterface, metric: RollingMetric, owner = states.get(activity)): RollingTailEvidence | undefined {
  const witness = owner?.[rollingTailFields[metric]];

  return witness && activity.getStat(rollingStatTypes[metric]) === witness.stat && ownsRollingStat(activity, metric) ? witness : undefined;
}

function currentRollingTails(activity: ActivityInterface, metric: RollingMetric, owner = states.get(activity)): readonly RollingTailWindow[] | undefined {
  return currentRollingEvidence(activity, metric, owner)?.windows;
}

/** Known terminal-window evidence for the current generated normalized power. */
export function currentPowerRollingTails(activity: ActivityInterface): readonly RollingTailWindow[] | undefined {
  return currentRollingTails(activity, 'power');
}

/** A computed rolling result owns its actual eligible terminal windows and
 * the pace inputs supporting them. Independent replacements retire the evidence. */
export function recordRollingTails(activity: ActivityInterface, metric: RollingMetric, windows?: readonly RollingTailWindow[], inputs?: readonly string[]): void {
  const owner = state(activity), stat = activity.getStat(rollingStatTypes[metric]);
  owner[rollingTailFields[metric]] = stat && ownsRollingStat(activity, metric) ? {
    stat, windows: windows && Object.freeze(windows.map(window => Object.freeze({ ...window }))),
    inputs: inputs && Object.freeze(inputs.slice())
  } : undefined;
}

function missingPaceInputs(activity: ActivityInterface, inputs: readonly string[]): string[] {
  const streams = activity.getAllStreams();

  return inputs.filter(type => !streams.some(stream => stream.type === type));
}

/** Original pace inputs omitted from a selection, independent of the saved
 * Automatic method. Actual recording edits can supply or retire these inputs. */
export function omittedPaceInputs(activity: ActivityInterface): string[] {
  const owner = states.get(activity), rolling = currentRollingEvidence(activity, 'pace', owner);
  const inputs = runningPaceInputTypes.filter(type => owner?.paceOmittedInputs?.includes(type) || rolling?.inputs?.includes(type));

  return inputs.length ? missingPaceInputs(activity, inputs) : [];
}

function rememberPaceOmissions(owner: ActivityState, types: readonly string[]): void {
  const omitted = runningPaceInputTypes.filter(type => types.includes(type));
  owner.paceOmittedInputs = omitted.length ? Object.freeze(omitted) : undefined;
}

/** Read the original pace recordings only when validating retained proof. */
function paceInputRecordings(activity: ActivityInterface, original: readonly StreamJSONInterface[]): StreamInterface[] {
  const recordings = activity.getAllStreams().filter(stream => runningPaceInputTypes.includes(stream.type));

  for (const source of original) if (source.role === undefined && runningPaceInputTypes.includes(source.type) && !recordings.some(stream => stream.type === source.type))
    recordings.push(Stream.fromNativeJSON(source));

  return recordings;
}

/** Remember omitted recording identities even when a higher-priority terrain
 * layer covers them now. Later edits can expose their support again. */
export function recordPaceSelectionOmissions(activity: ActivityInterface, retained: ReadonlySet<string>, original?: readonly StreamJSONInterface[]): void {
  const previous = omittedPaceInputs(activity);

  const attached = activity.getAllStreams();

  const present = runningPaceInputTypes.filter(type => attached.some(stream => stream.type === type) ||
    original?.some(stream => stream.role === undefined && stream.type === type));

  const removed = present.filter(type => {
    if (retained.has(type)) return false;
    const source = original?.find(stream => stream.type === type && stream.role === undefined);

    return type === DataSpeed.type || !source || source.data.some(Number.isFinite);
  });

  if (!removed.length || !present.includes(DataSpeed.type) && !previous.includes(DataSpeed.type)) return;

  rememberPaceOmissions(state(activity), [...previous, ...removed]);
}

/** Selection records omitted competitors, not copies of their measurements. */
export function omittedStrokeRateInputs(activity: ActivityInterface): readonly string[] {
  return states.get(activity)?.strokeRateOmittedInputs ?? [];
}

export function hasCompetingStrokeRateInputs(activity: ActivityInterface): boolean {
  return states.get(activity)?.strokeRateOmittedInputs !== undefined;
}

function rememberStrokeRateOmissions(activity: ActivityInterface, types: readonly string[] | undefined, unresolved?: readonly string[]): void {
  const owner = state(activity);
  owner.strokeRateOmittedInputs = types === undefined ? undefined : Object.freeze(competingStrokeRateInputs.filter(type => types.includes(type)));
  const pending = owner.strokeRateOmittedInputs?.filter(type => (unresolved ?? owner.strokeRateUnresolvedInputs)?.includes(type));

  owner.strokeRateUnresolvedInputs = pending?.length ? Object.freeze(pending) : undefined;

  for (const target of [activity, ...activity.getLaps()]) {
    const support = omittedStrokeRateSupport(target);

    if (support?.length) {
      const retained = support.filter(item => types?.includes(item.source));

      if (retained.length !== support.length) storeOmittedStrokeRateSupport(target, retained);
    }
  }
}

export function recordStrokeRateCompetition(activity: ActivityInterface): void {
  if (!hasCompetingStrokeRateInputs(activity) && competingRateRecordings(activity)) rememberStrokeRateOmissions(activity, []);
}

export function recordStrokeRateSelectionOmissions(activity: ActivityInterface, retained: ReadonlySet<string>, original?: readonly StreamJSONInterface[], prepared?: ReadonlyMap<string, NativeMeasurementTiming>): void {
  const previous = omittedStrokeRateInputs(activity);

  const present = original ? original.filter(stream => stream.role === undefined && competingStrokeRateInputs.includes(stream.type)) :
    activity.getAllStreams().filter(stream => competingStrokeRateInputs.includes(stream.type));

  if (!hasCompetingStrokeRateInputs(activity) && !competingRateRecordings(activity, original)) return;

  const owner = state(activity), removed = present.filter(stream => !retained.has(stream.type)).map(stream => stream.type);

  if (removed.length) {
    const recordings = activity.getAllStreams().filter(stream => competingStrokeRateInputs.includes(stream.type));

    for (const wire of original ?? []) if (wire.role === undefined && competingStrokeRateInputs.includes(wire.type) && !recordings.some(stream => stream.type === wire.type))
      recordings.push(Stream.fromNativeJSON(wire));
    const timing = pendingAggregationSupport(activity);
    const changed = timing.mean || timing.observations ? new Set([...owner.changed, DataTimerTime.type]) : owner.changed;

    recordSelectedStrokeRateFields(activity, recordings, removed, changed, strokeMeanRecording(activity), timing.mean || timing.observations ? undefined : prepared);

    // The affected fields now own the missing input. An omitted source no
    // longer needs a blanket pending recording change for every summary.
    for (const type of removed) owner.changed.delete(type);
  }

  rememberStrokeRateOmissions(activity, [...previous, ...removed]);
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

interface RecordingClockChange {
  before: AppliedRecordingWindow;
  after: AppliedRecordingWindow;
  points: readonly number[];
}

function elapsedClockChanged(change?: RecordingClockChange): boolean {
  if (!change) return false;
  const before = change.before.dateAssociation, after = change.after.dateAssociation;

  return shiftRecordingTime(change.before.end, -change.before.start) !== shiftRecordingTime(change.after.end, -change.after.start) ||
    !!(before && after && before.dateEnd - before.dateStart !== after.dateEnd - after.dateStart);
}

interface TimerSupportChange {
  clock?: RecordingClockChange;
  duration?: readonly [string, string];
  endpoints?: readonly number[];
  power: boolean;
  pace: boolean;
}

/** Duration, retained observation endpoints and rolling tails use different aspects of timer
 * evidence. Resolve rolling support only after a located stop set changes. */
function timerSupportChange(activity: ActivityInterface, previous: AppliedTimerClock | undefined, current: AppliedTimerClock | undefined): TimerSupportChange | undefined {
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
    const tails = currentRollingTails(activity, 'power');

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

function changesTimerSupport(change?: TimerSupportChange): boolean {
  return !!(change && (change.clock || change.duration || change.endpoints?.length || change.power || change.pace));
}

/** The last calculation association survives a pending change to active
 * duration, retained point eligibility or an effective rolling stop. */
function pendingTimerSupport(activity: ActivityInterface, owner?: ActivityState): AppliedTimerClock | undefined {
  if (owner?.lastTimerSupport === undefined) return undefined;
  const change = timerSupportChange(activity, owner.lastTimerSupport, appliedTimerClock(activity));

  return changesTimerSupport(change) ? owner.lastTimerSupport : undefined;
}

export function hasPendingTimerSupport(activity: ActivityInterface): boolean {
  return pendingTimerSupport(activity, states.get(activity)) !== undefined;
}

/** The event schedule needs the prior elapsed window without resolving
 * measurement or rolling-window changes on an otherwise disjoint leg. */
export function pendingEventRecordingWindow(activity: ActivityInterface) {
  const priorBounds = states.get(activity)?.lastTimerSupport?.bounds;

  if (!priorBounds) return;

  if (!sameAppliedWindow(priorBounds, appliedDateWindow(activity))) return priorBounds;
}

/** A held timer edit can change measured duration, rolling windows or retained HR endpoints. */
export function pendingAggregationSupport(activity: ActivityInterface) {
  const prior = states.get(activity)?.lastTimerSupport;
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

export function hasStaleCalculations(activity: ActivityInterface): boolean {
  const owner = states.get(activity);

  return staleCalculationState(activity, owner) || pendingTimerSupport(activity, owner) !== undefined || hasPendingScoringDuration(activity) ||
    activity.getLaps().some(lap => pendingLapRecordingBounds(activity, lap) !== undefined);
}

export function hasStaleEventCalculations(event: EventInterface, activities?: readonly ActivityInterface[]): boolean {
  return !!eventStale.get(event) || (activities ?? event.getActivities()).some(hasStaleCalculations);
}

/** Keep the actual source of a generated complementary percentage pair. */
export function currentPowerBalanceSource(activity: ActivityInterface): string | undefined {
  const owner = states.get(activity);

  if (!owner?.powerBalanceSource || hasIndependentPowerBalanceSummary(activity)) return undefined;

  return generatedPowerBalanceSummaryTypes(activity).length || owner.stale && powerBalanceSummaryTypes.some(type => owner.changed.has(type)) ?
    owner.powerBalanceSource : undefined;
}

function omittedPowerBalanceInput(activity: ActivityInterface): OmittedBalanceInput | undefined {
  const omitted = states.get(activity)?.powerBalanceOmittedInput;

  return omitted && !activity.getAllStreams().some(stream => stream.type === omitted.type) ? omitted : undefined;
}

export function recordPowerBalanceSource(activity: ActivityInterface, source?: string): void {
  const owner = state(activity);
  const omitted = omittedPowerBalanceInput(activity);
  owner.powerBalanceSource = source;
  owner.powerBalanceOmittedInput = source && omitted?.type !== source ? omitted : undefined;
}

/** Selection retains an omitted competing recording only while a generated
 * pair has a known source and the alternative could furnish an observation. */
export function recordPowerBalanceSelectionOmission(activity: ActivityInterface, retained: ReadonlySet<string>, original?: readonly StreamJSONInterface[]): void {
  const source = currentPowerBalanceSource(activity);

  if (!source) return;
  const other = powerBalanceSummaryTypes.find(type => type !== source)!;

  if (retained.has(other)) return;
  const attached = activity.getAllStreams().find(stream => stream.type === other);
  const wire = original?.find(stream => stream.type === other && stream.role === undefined);
  const recording = attached ?? (wire?.data.some(Number.isFinite) ? Stream.fromNativeJSON(wire) : undefined);

  const bounds = recording && potentialBalanceBounds(activity, recording);

  if (bounds) state(activity).powerBalanceOmittedInput = { type: other, ...bounds };
}

type PendingScoreAttachment = NonNullable<ActivityCalculationStateJSON['pendingScoreAttachment']>;

function attachmentFieldType(field: PendingScoreAttachment['field']): string {
  return field === 'score' ? DataTrainingStressScore.type : DataTrainingStressScoreMethod.type;
}

/** A partial publication belongs to the evaluated pair only while its first
 * explicitly written field remains present. The alternative field may still
 * contain the previous result. */
function currentScoreAttachment(activity: ActivityInterface, owner = states.get(activity)): PendingScoreAttachment | undefined {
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
function matchingScoreAttachment(activity: ActivityInterface, owner?: ActivityState): PendingScoreAttachment | undefined {
  const pending = owner?.pendingScoreAttachment;

  if (pending && activity.getStat(DataTrainingStressScore.type)?.getValue() === pending.score &&
    activity.getStat(DataTrainingStressScoreMethod.type)?.getValue() === pending.method) return pending;
}

/** A consumer score edit retires a stale owned label. Retain the former
 * calculation and any matching partial publication independently of the
 * current imported-score view. */
export function trainingStressSummaryEdited(activity: ActivityInterface, type?: string, stat?: DataInterface<unknown>): void {
  if (type !== undefined && type !== DataTrainingStressScore.type && type !== DataTrainingStressScoreMethod.type || isGeneratingStats(activity)) return;
  const owner = states.get(activity), pending = owner?.pendingScoreAttachment;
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

interface ScoreDurationChange {
  current: ScoringDuration;
  stored?: ScoringDuration;
  cached?: ScoringDuration;
}

function calculatedScorePresent(activity: ActivityInterface): boolean {
  const score = activity.getStat<number>(DataTrainingStressScore.type)?.getValue();
  const method = activity.getStat(DataTrainingStressScoreMethod.type)?.getValue();

  return score !== undefined && Number.isFinite(score) && score >= 0 && importedTrainingStressScore(activity) === undefined &&
    (isGeneratedStat(activity, DataTrainingStressScore.type) || Object.values(TrainingStressScoreMethod).some(value => value === method));
}

/** A score can temporarily stand alone while its prior calculation method is edited. */
function scoreAwaitingMethod(activity: ActivityInterface): boolean {
  return importedTrainingStressScore(activity) !== undefined && !activity.getStat(DataTrainingStressScoreMethod.type);
}

/** A stored HR score integrates the observations; scoring duration only gates
 * eligibility. The other calculated methods also depend on its magnitude. */
function scoreDurationAffectsMethod(activity: ActivityInterface, change: ScoreDurationChange): boolean {
  if (!change.stored || importedTrainingStressScore(activity) !== undefined) return false;
  const method = activity.getStat(DataTrainingStressScoreMethod.type)?.getValue();

  return method !== TrainingStressScoreMethod.HR || (change.stored.seconds > 0) !== (change.current.seconds > 0);
}

function pendingScoringDurationChange(activity: ActivityInterface, owner = states.get(activity), includeCached = true, active?: readonly RecordingWindow[], effectiveDuration?: ScoringDuration): ScoreDurationChange | undefined {
  const stored = effectiveDuration ?? owner?.appliedScoringDuration;
  const cached = includeCached && trainingStressScoreEvaluations.get(activity) ? owner?.evaluatedScoringDuration : undefined;

  if (!stored && !cached) return;
  const current = resolvedScoringTiming(activity, active && hasResolvedTimingReconstruction(activity) ? activeRecordingDurationMs(active) : undefined);
  const changedStored = stored && !sameScoringDuration(stored, current) ? stored : undefined;
  const changedCached = cached && !sameScoringDuration(cached, current) ? cached : undefined;

  if (changedStored || changedCached) return { current, stored: changedStored, cached: changedCached };
}

/** The stored score and cached automatic/alternate evaluations have independent
 * lifetimes. A standalone evaluation can settle the cache without publishing a stat. */
export function hasPendingScoringDuration(activity: ActivityInterface, includeCachedAlternatives = true): boolean {
  if (importedTrainingStressScore(activity) !== undefined) return false;
  const owner = states.get(activity);
  const change = pendingScoringDurationChange(activity, owner, includeCachedAlternatives, undefined, matchingScoreAttachment(activity, owner));

  return !!change && (!!change.cached || calculatedScorePresent(activity) && scoreDurationAffectsMethod(activity, change));
}

export function hasPendingScoringEvaluation(activity: ActivityInterface): boolean {
  if (importedTrainingStressScore(activity) !== undefined) return false;
  const owner = states.get(activity), cached = trainingStressScoreEvaluations.get(activity);
  const change = pendingScoringDurationChange(activity, owner, true, undefined, matchingScoreAttachment(activity, owner));

  if (!change) return false;

  if (cached && owner?.evaluatedScoringDuration) return !!change.cached;

  return calculatedScorePresent(activity) && scoreDurationAffectsMethod(activity, change);
}

/** An input edit retires the calculation even while its score and method
 * are being replaced independently. Current imported authority is resolved
 * when reading the summary, not when invalidating its previous calculation. */
function invalidateStoredScore(activity: ActivityInterface): void {
  const owner = state(activity);

  if (owner.appliedScoringDuration || owner.pendingScoreAttachment || calculatedScorePresent(activity) || trainingStressScoreEvaluations.get(activity)?.automatic.provenance === 'calculated')
    owner.changed.add(DataTrainingStressScoreMethod.type);
  owner.pendingScoreAttachment = undefined;
}

export function hasPendingStoredScore(activity: ActivityInterface): boolean {
  if (!calculatedScorePresent(activity)) return false;
  const owner = states.get(activity), attachment = matchingScoreAttachment(activity, owner);

  if (!attachment && owner?.changed.has(DataTrainingStressScoreMethod.type) || pendingPacePolicy(activity) && pacePolicyScorePresent(activity)) return true;
  const change = pendingScoringDurationChange(activity, owner, false, undefined, attachment);

  return !!change && scoreDurationAffectsMethod(activity, change);
}

/** Only generation publishes a score; standalone and read-only evaluations
 * update the transient evaluated duration without changing the saved pair. */
export function recordScoringEvaluation(activity: ActivityInterface, duration?: ScoringDuration, published?: ScoringDuration | null): void {
  const owner = state(activity);
  owner.evaluatedScoringDuration = duration;

  if (published !== undefined) {
    owner.appliedScoringDuration = published ?? undefined;
    owner.pendingScoreAttachment = undefined;
  }
}

/** Recording and clock edits invalidate calculated evaluations, while an
 * independent imported score can still be resolved without those inputs. */
function invalidateTrainingStressEvaluation(activity: ActivityInterface, inputsChanged = true): void {
  const cached = trainingStressScoreEvaluations.get(activity);

  if (cached === undefined) return;
  const owner = states.get(activity);

  // A legacy disposal read may still expose its old evaluation, but changed
  // inputs can no longer establish a newly attached current calculated pair.
  if (inputsChanged && cached?.automatic.provenance === 'calculated' && owner?.evaluatedScoringDuration)
    owner.evaluatedScoringDuration = { ...owner.evaluatedScoringDuration, inputsChanged: true };

  if (importedTrainingStressScore(activity) === undefined) trainingStressScoreEvaluations.delete(activity);
  else if (cached && cached.automatic.provenance !== 'imported') trainingStressScoreEvaluations.set(activity, null);
}

/** Explicit withdrawal of the last owned percentage discards its recording
 * association. Internal invalidation keeps it until the pending generation. */
export function retirePowerBalanceSource(activity: ActivityInterface, type?: string): void {
  const owner = states.get(activity);

  if (!owner?.powerBalanceSource || isGeneratingStats(activity)) return;

  if (type === undefined || powerBalanceSummaryTypes.includes(type) && !generatedPowerBalanceSummaryTypes(activity).length)
    recordPowerBalanceSource(activity);
}

/** Reconsider precedence when eligible support or the preferred input changes.
 * An omitted alternative is required only if it could determine the result. */
function reconsiderPowerBalanceSource(activity: ActivityInterface, source: string, omitted?: OmittedBalanceInput, omittedMayChange = true): string {
  const preferred = powerBalanceSummaryTypes[0];
  const stream = activity.getAllStreams().find(item => item.type === preferred);

  if (omitted?.type === preferred && omittedMayChange && balanceOmissionMayContribute(activity, omitted) ||
    omitted && source === preferred && (!stream || powerBalanceAverage(activity, stream) === undefined))
    throw new RangeError(`Changing power balance support requires the original ${omitted.type} recording`);

  if (source !== preferred && stream && powerBalanceAverage(activity, stream) !== undefined) return preferred;

  return source;
}

function balanceOmissionMayContribute(activity: ActivityInterface, omitted: RecordingWindow): boolean {
  const overlaps = (window: RecordingWindow) => window.start <= omitted.end && window.end >= omitted.start;

  return activeRecordingSegments(activity).some(overlaps) || [...retainedTimerEndpoints(activity)].some(time => time >= omitted.start && time <= omitted.end);
}

function powerBalanceRecordingEdit(activity: ActivityInterface, changed: ReadonlySet<string>, timingChanged: boolean,
  omissionsChanged?: (range: RecordingWindow, includesEnd: boolean) => boolean) {
  const source = currentPowerBalanceSource(activity), preferred = powerBalanceSummaryTypes[0];
  const owner = state(activity);
  const omitted = omittedPowerBalanceInput(activity);
  const withdrawing = source && (currentEdit()?.clearedStreams || changed.has(source) && !activity.hasStreamData(source));

  if (withdrawing || owner.powerBalanceOmittedInput && changed.has(owner.powerBalanceOmittedInput.type)) owner.powerBalanceOmittedInput = undefined;

  const next = source && !withdrawing && (timingChanged || changed.has(preferred)) ?
    reconsiderPowerBalanceSource(activity, source, omitted && !changed.has(omitted.type) ? omitted : undefined,
      timingChanged && (!omitted || !omissionsChanged || omissionsChanged(omitted, true))) : source;

  const edited = source ? changed.has(source) : powerBalanceSummaryTypes.some(type => changed.has(type));
  const retain = !timingChanged && !edited && source === next && generatedPowerBalanceSummaryTypes(activity).length > 0;

  return { source: next, retain };
}

/** A pending percentage pair needs its actual source and any competing input
 * that could now supply the result. Check before generating other outputs. */
export function requirePendingPowerBalanceInputs(activity: ActivityInterface): void {
  const source = currentPowerBalanceSource(activity);

  if (!source || generatedPowerBalanceSummaryTypes(activity).length) return;

  if (!activity.hasStreamData(source)) throw new RangeError(`Recalculating balance requires the original ${source} recording`);
  const omitted = omittedPowerBalanceInput(activity);

  // Effective timer changes have already reconsidered the preferred source.
  // Selection during a pending edit can still hide a needed fallback.
  if (omitted) reconsiderPowerBalanceSource(activity, source, omitted, false);
}

/** Reproducing an altitude profile requires its retained summary source. */
export function unavailableAltitudeSummarySource(activity: ActivityInterface): string | undefined {
  const source = states.get(activity)?.altitudeSummarySource;
  const attached = new Set(activity.getAllStreams().map(stream => stream.type));

  return missingAltitudeSummarySource(source, attached) ?? (unresolvedAltitudeProfile(activity, attached) ? DataAltitudeSmooth.type : undefined);
}

function unresolvedAltitudeProfile(activity: ActivityInterface, attached: ReadonlySet<string>): boolean {
  return hasUnresolvedAltitudeSource(activity) && (!attached.has(DataAltitudeSmooth.type) || isGeneratedActivityStream(activity, DataAltitudeSmooth.type));
}

export function currentAltitudeSummarySource(activity: ActivityInterface): AltitudeSummarySource | undefined {
  return states.get(activity)?.altitudeSummarySource;
}

export function recordAltitudeSummarySource(activity: ActivityInterface, source?: AltitudeSummarySource): void {
  state(activity).altitudeSummarySource = source;
}

/** Grade extrema and means share the same selected source. The mean proof
 * already establishes this association whenever that field is generated. */
export function currentGradeSummarySource(activity: ActivityInterface): string | null | undefined {
  return gradeMeanRecording(activity) ?? (hasGeneratedGradeSummary(activity) ? states.get(activity)?.gradeSummarySource : undefined);
}

function resolveGradeSummarySource(activity: ActivityInterface, known: string | null | undefined, recordings?: readonly { type: string }[]): string | null | undefined {
  if (known !== undefined) return known;
  const streams = recordings ?? activity.getAllStreams();

  return hasGeneratedGradeSummary(activity) ? historicalGradeSummaryRecording(activity, streams)?.type ?? null : gradeSummaryRecording(streams)?.type;
}

export function gradeSummarySourceForCalculation(activity: ActivityInterface, recordings?: readonly { type: string }[]): string | null | undefined {
  return resolveGradeSummarySource(activity, currentGradeSummarySource(activity), recordings);
}

export function recordGradeSummarySource(activity: ActivityInterface, source?: string | null): void {
  state(activity).gradeSummarySource = hasGeneratedGradeSummary(activity) ? source : undefined;
}

/** Whether the current attached stream is owned by library generation. */
export function isGeneratedActivityStream(activity: ActivityInterface, type: string): boolean {
  return states.get(activity)?.generatedStreams.has(type) ?? false;
}

/** The active generation pass can establish source ownership before its
 * generated stream set is finalized. */
export function ownsGeographicOutput(activity: ActivityInterface, type: string): boolean {
  if (ownsMovementSource(states.get(activity)?.movement, type) !== 'coordinates') return false;

  const attached = activity.getAllStreams().find(stream => stream.type === type);

  return !attached || isNativeStream(attached) && geographicStreamPolicy(attached.getNativeTimingEvidence()?.sourceId) !== undefined || isGeneratedActivityStream(activity, type);
}

function assignMovementSource(owner: ActivityState, type: string, source: string): void {
  const sources = new Map(owner.movement?.sources);
  sources.set(type, source);
  owner.movement = { ...owner.movement, sources };
}

/** Remember a generated counter-derived speed source even when selection
 * retains only one of its dependent unit streams. */
export function recordCounterSpeedCalculation(activity: ActivityInterface): void {
  const owner = state(activity);
  assignMovementSource(owner, DataSpeed.type, DataDistance.type);
  owner.movement = { ...owner.movement, counter: owner.movement?.counter ?? { kind: 'counter' } };
}

/** Once assessed, the raw source decision survives timer changes and lifecycle
 * clipping. Only independent source changes permit a new assessment. */
export function counterMovementSource(activity: ActivityInterface): CounterMovementSource | undefined {
  return counterMovementSourceOf(states.get(activity)?.movement);
}

export function recordCounterAssessment(activity: ActivityInterface, rejected: boolean, retained?: true): void {
  const owner = state(activity);
  assignMovementSource(owner, DataDistance.type, rejected ? 'coordinates' : DataDistance.type);
  owner.movement = { ...owner.movement, counter: { kind: rejected ? 'geographic' : 'counter', retained } };
}

/** Deliberate selection retains independent source requirements even when
 * their recording columns are detached. */
export function recordIndependentMovementSources(activity: ActivityInterface, omitted: readonly string[]): void {
  const owner = state(activity);
  const actualInputs = independentMovementInputs(activity.getAllStreams(), owner.generatedStreams);

  for (const type of omitted) if (movementFamilies.includes(type) && !owner.generatedStreams.has(type)) actualInputs.add(type);
  const independent = declaredIndependentInputs(owner.movement);

  for (const type of actualInputs) independent.add(type);

  owner.movement = reconcileMovementOwnership(owner.movement, { families: generatedMovementFamilies(activity, owner), independent, actualInputs, summaryOnlySpeed: owner.summaryOnlySpeed });
}

/** An import with no original movement can derive an activity speed from
 * its independent supplied lap summaries across later regenerations. */
export function recordSummaryOnlySpeedSource(activity: ActivityInterface): void {
  state(activity).summaryOnlySpeed = true;
}

export function canHydrateSummaryOnlySpeed(activity: ActivityInterface): boolean {
  const owner = states.get(activity);

  // Selection leaves the source association intact. Actual replacement edits
  // may restore the lap fallback, even if a separate moving-time result still
  // needs the preceding source association.
  return owner?.summaryOnlySpeed === true && (!ownsMovementSource(owner.movement, DataSpeed.type) ||
    [...owner.changed].some(type => dependentMovementStream(DataSpeed.type, type)));
}

/** An absent override retains the applied path of an imported or transferred recording. */
export function selectedGeographicPolicy(activity: ActivityInterface): GeographicSmoothing {
  const policy = activity.parseOptions?.streams?.smooth?.geographicSmoothing ?? states.get(activity)?.movement?.policy ?? 'raw';

  if (!validGeographicSmoothing(policy)) throw new RangeError('Invalid geographic smoothing policy');

  return policy;

}

function appliedGeographicPolicy(activity: ActivityInterface, generated: ReadonlySet<string>): ActivityCalculationStateJSON['geographic'] {
  let policy: GeographicSmoothing | undefined;
  const outputs: string[] = [];

  for (const stream of activity.getAllStreams()) {
    if (!generated.has(stream.type) || !GEOGRAPHIC_OUTPUT_TYPES.includes(stream.type) || !isNativeStream(stream)) continue;
    const source = geographicStreamPolicy(stream.getNativeTimingEvidence()?.sourceId);

    if (source === undefined) continue;

    if (policy !== undefined && policy !== source) throw new RangeError('Inconsistent generated geographic policy');

    policy = source;
    outputs.push(stream.type);
  }

  if (policy !== undefined) return { policy, outputs };

  // Legacy calculated GNSS streams predate geographic path provenance.
  return generated.has(DataGNSSDistance.type) ? { policy: 'raw', outputs: GEOGRAPHIC_OUTPUT_TYPES.filter(type => generated.has(type)) } : undefined;
}

/** Read the saved geographic source association without initializing owner state. */
export function geographicCalculationProvenance(activity: ActivityInterface) {
  const owner = states.get(activity);
  const policy = owner?.movement?.policy;

  return { policy: policy ?? null, outputs: GEOGRAPHIC_OUTPUT_TYPES.filter(type => ownsGeographicOutput(activity, type)) };
}

function restoreGeographicSources(owner: ActivityState, applied?: ActivityCalculationStateJSON['geographic']): void {
  if (!applied) return;
  const sources = new Map(owner.movement?.sources);

  for (const type of applied.outputs) sources.set(type, 'coordinates');
  owner.movement = { ...owner.movement, sources, policy: applied.policy };
}

/** A path change owns only generated geographic outputs and their dependants.
 * Retained summaries without original coordinates cannot be recomputed. */
export function prepareGeographicCalculation(activity: ActivityInterface): GeographicSmoothing {
  const owner = state(activity);

  if (!owner.movement?.policy && owner.initialized) restoreGeographicSources(owner, appliedGeographicPolicy(activity, owner.generatedStreams));
  const policy = selectedGeographicPolicy(activity), applied = owner.movement?.policy;

  if (!applied || policy === applied) return policy;
  const attached = new Map(activity.getAllStreams().map(stream => [stream.type, stream]));
  const affected = geographicFamilies(owner.movement);

  if (affected.length) {
    const latitude = attached.get(DataLatitudeDegrees.type), longitude = attached.get(DataLongitudeDegrees.type);

    if (!latitude || !longitude || !hasNativeRecording(latitude) || !hasNativeRecording(longitude))
      throw new RangeError('Changing geographic smoothing requires the original native coordinates');
    withCalculationPreparation(activity, () => {
      for (const type of affected) {
        const stream = attached.get(type);

        if (stream && owner.generatedStreams.has(type)) activity.removeStream(stream);
      }

      invalidate(activity, new Set(affected), { sourceChanges: new Set() });
    });
  }

  owner.movement = { ...owner.movement, policy: undefined };

  return policy;
}

export function recordGeographicCalculation(activity: ActivityInterface, policy: GeographicSmoothing, outputs: readonly string[]): void {
  const owner = state(activity);

  if (!outputs.length && !geographicFamilies(owner.movement).length) return;
  restoreGeographicSources(owner, { policy, outputs: [...outputs] });

  if (outputs.includes(DataDistance.type) && owner.movement?.counter?.kind === 'counter' && owner.movement.sources?.get(DataSpeed.type) !== DataDistance.type) owner.movement = { ...owner.movement, counter: undefined };
}

/** Preparation may add derived values but never reports those writes as consumer edits. */
export function withCalculationPreparation<T>(activity: ActivityInterface, work: () => T): T {
  const owner = state(activity);
  owner.depth++;

  try {
    return work();
  } finally {
    owner.depth--;
  }
}

export function trackActivityGeneration<T>(activity: ActivityInterface, work: () => T, prepare?: () => void): T {
  const owner = state(activity);

  if (owner.tracking) return work();

  if (currentEdit() && !currentEdit()?.recalculating) throw new Error('Recalculation inside an edit batch is coordinated automatically');

  owner.tracking = true;

  try {
    return withCalculationPreparation(activity, () => {
      prepare?.();
      const streams = new Map(activity.getAllStreams().map(stream => [stream.type, stream]));
      const previouslyGenerated = new Set(owner.generatedStreams);
      const previousOutputs = owner.movement?.sources?.size ? new Set(Array.from(generatedMovementOutputs(activity, owner), ([, output]) => output)) : undefined;
      const targets = [activity, ...activity.getLaps()];
      const result = withGeneratedStats(targets, work);
      const currentStreams = activity.getAllStreams();

      for (const stream of currentStreams) {
        if (!streams.has(stream.type) || previouslyGenerated.has(stream.type) && streams.get(stream.type) !== stream) {
          markGeneratedGrid(stream);
          owner.generatedStreams.add(stream.type);

          // A newly generated associated conversion is current even when the
          // rest of an activity still awaits summary recalculation.
          if (unitConversionParent(stream) && !awaitsUnitConversion(stream)) owner.changed.delete(stream.type);
        }
      }

      // Once regenerated from current measurements, the duration uses the
      // normal speed-family source instead of its former transferred source.
      if (owner.movement?.sources?.has(DataMovingTime.type) && !previousOutputs?.has(activity.getStat(DataMovingTime.type)!)) {
        const sources = new Map(owner.movement.sources);

        sources.delete(DataMovingTime.type);
        owner.movement = { ...owner.movement, sources };
      }

      const currentFamilies = new Set<string>(), retainedFamilies = new Set<string>();

      for (const [family, output] of generatedMovementOutputs(activity, owner)) {
        currentFamilies.add(family);

        if (previousOutputs?.has(output)) retainedFamilies.add(family);
      }

      const actualInputs = independentMovementInputs(currentStreams, owner.generatedStreams);
      const independent = new Set(actualInputs);

      for (const type of retainedFamilies) if (owner.movement?.sources?.get(type) === type) independent.add(type);

      owner.movement = reconcileMovementOwnership(owner.movement, { families: currentFamilies, independent, actualInputs, summaryOnlySpeed: owner.summaryOnlySpeed });

      if (owner.gradeAdjustmentSource && !hasRecordingDerivedAdjustment(activity, owner)) owner.gradeAdjustmentSource = undefined;
      owner.initialized = true;

      return result;
    });
  } finally {
    owner.tracking = false;
  }
}

/** Track event summaries independently of source-owned device statistics. */
export function trackEventGeneration<T>(event: EventInterface, work: () => T): T {
  const result = withGeneratedStats([event], work);
  eventStale.set(event, event.getActivities().some(hasStaleCalculations));

  return result;
}

function retainedMovementStat(type: string, families: readonly string[], separateMovingTime: boolean): boolean {
  return separateMovingTime && type === DataMovingTime.type ? families.includes(DataMovingTime.type) : families.some(family => movementSummaryFields(family).includes(type));
}

function removeGeneratedStats(target: StatsClassInterface, affected: ReturnType<typeof affectedStreamAndStatTypes>, { removed, retain }: { removed?: Set<string>; retain?: (type: string) => boolean } = {}): void {
  for (const [type, witness] of generatedStatOwnership(target) ?? []) {
    const lapDependentStrokeRate = type === DataStrokeRateAvg.type && witness.method !== undefined && affected.types.has(DataActiveLap.type);

    if (retain?.(type)) continue;

    if (affected && !lapDependentStrokeRate && !isAffectedGeneratedStat(type, affected)) continue;
    const current = target.getStat(type);

    if (removeGeneratedStat(target, type)) {
      removed?.add(type);

      if ('powerCurve' in target && target.powerCurve === current) target.powerCurve = undefined;
    }
  }
}

function removeGeneratedTiming(event: EventInterface): void {
  for (const type of TIMING_STAT_TYPES) removeGeneratedStat(event, type);
}

/** Both duration and endpoint-only clock changes use the same timing authority. */
function refreshChangedClockTiming(activity: ActivityInterface, change: RecordingClockChange | undefined, activeChanged: boolean): void {
  const elapsedChanged = elapsedClockChanged(change);

  if (!activeChanged && !elapsedChanged) return;
  const reconstructed = refreshReconstructedTiming(activity);
  const refreshed = reconstructed || elapsedChanged && refreshGeneratedElapsedTiming(activity);

  if (!refreshed) return;
  state(activity).stale = true;

  for (const event of parents(activity)) {
    if (reconstructed) removeGeneratedTiming(event);
    eventStale.set(event, true);
  }
}

/** Calculation and lifecycle callers use the same current dependency decision. */
export function retainedMovementOutputs(activity: ActivityInterface, attached?: Pick<ReadonlySet<string>, 'has'>): ReadonlySet<string> {
  const owner = states.get(activity);

  return new Set(owner?.movement?.sources?.size ? movementSourceDecisions(activity, owner, { attached }).families.flatMap(item => item.retain ? [item.family] : []) : []);
}

export function retainsMovementOutput(activity: ActivityInterface, type: string, attached?: Pick<ReadonlySet<string>, 'has'>): boolean {
  return retainedMovementOutputs(activity, attached).has(type);
}

interface CroppedMovementDecision {
  readonly replaceStreams: ReadonlySet<string>;
  readonly refreshFamilies: ReadonlySet<string>;
  readonly retainFamilies: readonly string[];
}

/** Resolve all detached output families against the usable support selected
 * for this range. A retained calculated interval may be clipped without
 * changing its source association. */
export function croppedMovementOutputs(activity: ActivityInterface,
  { replacementSupport, retainedSupport }: { replacementSupport: ReadonlySet<string>; retainedSupport: ReadonlySet<string> }): CroppedMovementDecision | undefined {
  const owner = states.get(activity);

  if (!owner) return undefined;
  const detached = movementSourceDecisions(activity, owner).families.flatMap(item => item.retain ? [item.family] : []);
  const replacements = new Set(detached.filter(type => replacementSupport.has(type)));
  const refreshFamilies = new Set(detached.filter(type => replacements.has(type) || retainedSupport.has(type)));
  const retainFamilies = detached.filter(type => !refreshFamilies.has(type));
  const attached = new Set(activity.getAllStreams().map(stream => stream.type));

  if (retainFamilies.includes(DataSpeed.type) && !attached.has(DataSpeed.type)) {
    // Supported adjusted values can be clipped in their own units. They do
    // not supply the missing unadjusted speed or its duration summaries.
    const hasAdjusted = attached.has(DataGradeAdjustedSpeed.type);

    if ([...owner.generatedStreams].some(type => dependentMovementStream(DataSpeed.type, type) && attached.has(type) && !(hasAdjusted && isGradeAdjustedOutput(type))))
      throw new RangeError('Cropping movement support requires an original native speed source');
  }

  const replaceStreams = new Set([...owner.generatedStreams].filter(type => !isGradeAdjustedOutput(type) && [...replacements].some(family => dependentMovementStream(family, type))));

  return { replaceStreams, refreshFamilies, retainFamilies };
}

/** Invalidate exactly the affected generated summaries for a replacement
 * family, respecting other retained movement dependencies. */
function invalidateMovementSummaries(targets: readonly StatsClassInterface[], { refreshFamilies, retainFamilies }: Pick<CroppedMovementDecision, 'refreshFamilies' | 'retainFamilies'>, separateMovingTime?: ActivityInterface): void {
  if (!refreshFamilies.size) return;
  const affected = affectedStreamAndStatTypes(refreshFamilies).types;

  for (const target of targets) for (const type of affected) {
    if (!retainedMovementStat(type, retainFamilies, target === separateMovingTime)) removeGeneratedStat(target, type);
  }
}

export function hasGeneratedGradeAdjustedOutput(activity: ActivityInterface): boolean {
  for (const type of states.get(activity)?.generatedStreams ?? []) if (isGradeAdjustedOutput(type)) return true;

  return false;
}

export function currentGradeAdjustmentSource(activity: ActivityInterface): ActivityState['gradeAdjustmentSource'] {
  const owner = states.get(activity);

  return owner?.gradeAdjustmentSource && hasRecordingDerivedAdjustment(activity, owner) ? owner.gradeAdjustmentSource : undefined;
}

export function recordGradeAdjustmentSource(activity: ActivityInterface, source: NonNullable<ActivityState['gradeAdjustmentSource']>): void {
  state(activity).gradeAdjustmentSource = source;
}

/** Decide whether the generated movement can use the current complete lap
 * aggregate. Reads and activity regeneration share this basis. */
export function attachedLapMovingDecision(activity: ActivityInterface, timer?: number) {
  const owner = states.get(activity);
  const method = generatedStatOwnership(activity)?.get(DataMovingTime.type)?.method;

  if (!owner || !isGeneratedStat(activity, DataMovingTime.type) || owner.movement?.sources?.has(DataMovingTime.type) || method === 'laps') return;
  const summary = timer === undefined ? currentLapMovingSummary(activity) : lapMovingSummary(activity, timer);

  return { summary, method, formerlyAttached: method === 'attached-laps' || method === 'recording-laps' };
}

/** Refresh the current complete aggregate. A mixed aggregate remains
 * recording-dependent and independent attached laps keep their own method. */
export function refreshAttachedLapMovingTime(activity: ActivityInterface): LapMovingSummary | null | undefined {
  const decision = attachedLapMovingDecision(activity);

  if (!decision) return;
  const { summary, method: previousMethod, formerlyAttached } = decision;

  if (summary) {
    const stat = activity.getStat(DataMovingTime.type)!;

    const method = lapMovingMethod(summary);

    if (stat.getValue() === summary.seconds) {
      if (previousMethod !== method) markGeneratedStat(activity, DataMovingTime.type, stat, method);

      return summary;
    }

    addGeneratedStat(activity, new DataMovingTime(summary.seconds), method);
  } else {
    if (!formerlyAttached) return summary;

    if (previousMethod === 'recording-laps' && !activity.getAllStreams().some(stream => stream.type === DataSpeed.type))
      throw new RangeError(unavailableMovementSource(activity, state(activity)) ?? 'Changing movement support requires the original native speed');
    removeGeneratedStat(activity, DataMovingTime.type);
  }

  removeGeneratedStat(activity, DataPause.type);

  for (const event of parents(activity)) {
    removeGeneratedStat(event, DataMovingTime.type);
    removeGeneratedStat(event, DataPause.type);
    eventStale.set(event, true);
  }

  return summary;
}

/** Retire a reassessed generated movement group, including its unit streams
 * and summaries. An already reconciled whole-transfer duration keeps authority. */
export function retireGeneratedMovementOutputs(activity: ActivityInterface, type: string): void {
  const owner = state(activity), adjusted = isGradeAdjustedOutput(type);
  const family = adjusted ? DataSpeed.type : type;
  const matchesAdjustment = (output: string) => family !== DataSpeed.type || isGradeAdjustedOutput(output) === adjusted;

  if (adjusted) owner.gradeAdjustmentSource = undefined;

  for (const stream of activity.getAllStreams()) {
    if (owner.generatedStreams.has(stream.type) && dependentMovementStream(family, stream.type) && matchesAdjustment(stream.type)) activity.removeStream(stream);
  }

  const fields = movementSummaryFields(family).filter(matchesAdjustment);
  const journal = currentEdit();
  const moving = journal?.activity === activity ? journal.receivingMovementSupport?.movingTime : undefined;

  for (const target of [activity, ...activity.getLaps(), ...parents(activity)]) for (const field of fields) {
    if (field === DataMovingTime.type && target === activity && moving && target.getStat(field) === moving) continue;
    removeGeneratedStat(target, field);
  }
}

/** A whole replacement changes the destination timer even when the incoming
 * recording retains its exact support. Keep the incoming decision separate. */
export function recordTransferredMovementSupport(activity: ActivityInterface, changed: boolean, movingTime?: DataInterface<unknown>): void {
  const journal = currentEdit();

  if (journal?.activity === activity && journal.recalculating) journal.receivingMovementSupport = { changed, movingTime };
}

export function movementSupportChanged(activity: ActivityInterface): boolean {
  const journal = currentEdit();
  const incoming = journal?.activity === activity && journal.recalculating ? journal.receivingMovementSupport : undefined;

  return incoming?.changed ?? !!states.get(activity)?.changed.has(DataTimerTime.type);
}

/** A crop also replaces generated summaries on complete retained laps. */
export function invalidateCroppedMovementSummaries(activity: ActivityInterface, decision: CroppedMovementDecision): void {
  invalidateMovementSummaries(activity.getLaps(), decision);
}

function unavailableMovementSource(activity: ActivityInterface, owner: ActivityState): string | undefined {
  return movementSourceDecisions(activity, owner).missing;
}

/** A whole crop needs the same original sources as a located timer change. */
export function requireWholeMovementCropSources(activity: ActivityInterface): void {
  const owner = states.get(activity);
  const unavailable = owner && unavailableMovementSource(activity, owner);

  if (unavailable) throw new RangeError(unavailable);
}

interface InvalidationOptions {
  clearSharedFill?: boolean;
  before?: MovementBeforeEdit;
  /** Actual input edits can differ from invalidated output families. */
  sourceChanges?: ReadonlySet<string>;
  durationKeys?: TimerSupportChange['duration'];
  clockChange?: RecordingClockChange;
}

/** Refresh only the actual altitude summary source and its path dependency. */
function updateAltitudeSummaryDependencies(activity: ActivityInterface, owner: ActivityState, attached: ReadonlySet<string>,
  sourceChanges: ReadonlySet<string>, affected: Set<string>, timingChanged: boolean): boolean {
  const altitudeSource = owner.altitudeSummarySource;
  const omittedAltitude = missingAltitudeSummarySource(altitudeSource, attached);

  const generatedAltitudeProfile = altitudeSource !== 'supplied-smooth' && (altitudeSource !== undefined || owner.generatedStreams.has(DataAltitudeSmooth.type) ||
    attached.has(DataAltitude.type) && !attached.has(DataAltitudeSmooth.type) && !!activity.parseOptions?.streams?.smooth?.altitudeSmooth);

  const suppliedSmooth = sourceChanges.has(DataAltitudeSmooth.type) && attached.has(DataAltitudeSmooth.type);

  const withdrewHeights = altitudeSource !== 'supplied-smooth' && (sourceChanges.has(DataAltitude.type) || sourceChanges.has(DataAltitudeSmooth.type)) &&
    !attached.has(DataAltitude.type) && (!attached.has(DataAltitudeSmooth.type) || owner.generatedStreams.has(DataAltitudeSmooth.type));

  const withdrewSmoothing = sourceChanges.has(DataAltitudeSmooth.type) && !attached.has(DataAltitudeSmooth.type) && !activity.parseOptions?.streams?.smooth?.altitudeSmooth;

  const sourceInputs = altitudeSource ? altitudeSummarySourceInputs(altitudeSource) : [];
  const withdrewSource = sourceInputs.some(type => sourceChanges.has(type) && !attached.has(type));
  const editedSource = sourceInputs.some(type => sourceChanges.has(type));

  if (suppliedSmooth || withdrewHeights || withdrewSmoothing || withdrewSource || currentEdit()?.clearedStreams && !hasGeneratedAltitudeSummary(activity))
    owner.altitudeSummarySource = undefined;
  const pathChanged = affected.has(DataDistance.type) && (!omittedAltitude || editedSource);

  if (generatedAltitudeProfile && pathChanged) for (const type of altitudeSummaryTargets) affected.add(type);

  if (owner.altitudeSummarySource === 'supplied-smooth' && !timingChanged && !sourceChanges.has(DataAltitudeSmooth.type))
    for (const type of altitudeSummaryTargets) affected.delete(type);

  return editedSource || sourceChanges.has(DataAltitudeSmooth.type) || altitudeSource !== 'supplied-smooth' && sourceChanges.has(DataAltitude.type);
}

function invalidate(activity: ActivityInterface, changes: ReadonlySet<string>, { clearSharedFill = false, before, sourceChanges = changes, durationKeys, clockChange }: InvalidationOptions = {}): void {
  if (!changes.size) return;
  const owner = state(activity);
  const attached = new Set(activity.getAllStreams().map(stream => stream.type));
  const movement = movementSourceDecisions(activity, owner, { changed: sourceChanges, before, attached });
  const timingChanged = changes.has(DataTimerTime.type);

  if (timingChanged && movement.missing) throw new RangeError(movement.missing);

  for (const { powerType } of powerBalanceSides) {
    if (!attached.has(powerType) || !owner.generatedStreams.has(powerType) || sourceChanges.has(powerType)) continue;
    const sources = getStreamDerivationRule(powerType)?.requiresAll ?? [];

    if (!timingChanged && !sources.some(type => sourceChanges.has(type))) continue;
    const missing = sources.find(type => !attached.has(type));

    if (missing && !sources.some(type => !attached.has(type) && sourceChanges.has(type)))
      throw new RangeError(`Changing paired power support requires the original ${missing} recording`);
  }

  const retainMovement = movement.families.flatMap(item => item.retain ? [item.family] : []);
  const separateMovingTime = owner.movement?.sources?.has(DataMovingTime.type);
  const affected = affectedStreamAndStatTypes(new Set([...changes, ...movement.families.flatMap(item => item.disposed ? [item.family] : [])]), supportsRunningPaceTrainingStressScore(activity.type));

  const altitudeInputEdited = updateAltitudeSummaryDependencies(activity, owner, attached, sourceChanges, affected.types, timingChanged);
  const support = timingChanged && durationKeys ? changedRecordingSupport(...durationKeys) : undefined;
  const clock = timingChanged ? recordingTimeline(activity) : undefined;
  const previousBalance = currentPowerBalanceSource(activity);
  const balance = powerBalanceRecordingEdit(activity, sourceChanges, !!clock && (!support || support.observationsChanged(clock, true)), support?.observationsChanged);
  const strokeMeanSource = strokeMeanRecording(activity);
  const priorOmittedRates = omittedStrokeRateInputs(activity);
  const cleared = currentEdit()?.clearedStreams;
  const omittedRates = cleared ? [] : priorOmittedRates.filter(type => !attached.has(type));
  const summaryChanges = cleared && priorOmittedRates.length ? new Set([...sourceChanges, ...priorOmittedRates]) : sourceChanges;
  const gradeSource = currentGradeSummarySource(activity);
  const unresolvedAltitude = unresolvedAltitudeProfile(activity, attached) && !(sourceChanges.has(DataAltitude.type) && !attached.has(DataAltitude.type));
  const detachedSummaries = detachedNativeSummaries(activity, attached, summaryChanges, owner.altitudeSummarySource, balance.source, strokeMeanSource, undefined, gradeSource, unresolvedAltitude);

  if (gradeSummarySourceChanged(gradeSource, attached, sourceChanges)) owner.gradeSummarySource = undefined;

  if (omittedRates.length) {
    requireCompetingStrokeRateSource(activity, omittedRates, sourceChanges, detachedSummaries, clock && (target => {
      const bounds = target === activity ? { start: Math.min(clockChange?.before.start ?? clock.start, clock.start), end: Math.max(clockChange?.before.end ?? clock.end, clock.end) } : recordingRowBounds(activity, target, clock);
      const includesEnd = bounds.end === clock.end || bounds.end === clockChange?.before.end;
      const boundaryChanged = clockChange?.points.some(time => time >= bounds.start && (time < bounds.end || includesEnd && time === bounds.end));

      return !support || !!boundaryChanged || support.observationsChanged(bounds, includesEnd);
    }));
    const journal = currentEdit();

    if (journal && sourceChanges.has(DataStrokeRate.type)) journal.checkedStrokeRateSource = true;
  }

  if (previousBalance && sourceChanges.has(previousBalance) && !attached.has(previousBalance)) owner.powerBalanceSource = undefined;
  else owner.powerBalanceSource = balance.source;

  const inputChanges = timingChanged ? new Set([...sourceChanges].filter(type => type !== DataTimerTime.type)) : sourceChanges;
  let inputAffected: ReadonlySet<string> = affected.types;

  if (timingChanged) inputAffected = inputChanges.size ? affectedStreamAndStatTypes(inputChanges).types : inputChanges;

  const editedAdjustment = gradeAdjustedInputsChanged(owner, { changed: inputChanges, affected: inputAffected, attached,
    speed: movement.families.find(item => item.family === DataSpeed.type) });

  if (!timingChanged && !editedAdjustment) for (const type of affected.types) if (isGradeAdjustedOutput(type)) affected.types.delete(type);

  const retainLapMoving = !timingChanged && affected.types.has(DataMovingTime.type) && independentLapMoving(activity, owner)?.detached === true;

  const retainSummary = (type: string, activityMovingTime: boolean) =>
    !isGradeAdjustedOutput(type) && retainedMovementStat(type, retainMovement, activityMovingTime);

  // Native terrain is filtered over its original section. A retained derived
  // recording cannot be recomputed after an input edit using detached sources.
  if ([DataGrade.type, DataGradeSmooth.type].some(type => owner.generatedStreams.has(type) && affected.types.has(type) &&
    !sourceChanges.has(type) && activity.getAllStreams().some(stream => stream.type === type && hasNativeRecording(stream)))) {
    const altitudeInputs = [DataAltitude.type, DataAltitudeSmooth.type];
    const distanceInputs = [DataDistance.type, DataLatitudeDegrees.type, DataLongitudeDegrees.type];
    const hasAltitude = altitudeInputs.some(type => attached.has(type));
    const hasDistance = attached.has(DataDistance.type) || attached.has(DataLatitudeDegrees.type) && attached.has(DataLongitudeDegrees.type);

    const disposingInput = !hasAltitude && altitudeInputs.some(type => sourceChanges.has(type)) ||
      !hasDistance && distanceInputs.some(type => sourceChanges.has(type) && !attached.has(type));

    if ((!hasAltitude || !hasDistance) && !disposingInput) throw new RangeError('Changing terrain support requires the original altitude and distance recording');
  }

  if (clock && detachedSummaries.size) {
    for (const [target, fields] of detachedSummaries) {
      let bounds = target === activity ? clock : recordingRowBounds(activity, target, clock);

      if (target === activity && clockChange) bounds = { start: Math.min(clockChange.before.start, clock.start), end: Math.max(clockChange.before.end, clock.end) };
      const includesEnd = bounds.end === clock.end || bounds.end === clockChange?.before.end;
      const boundaryChanged = clockChange?.points.some(time => time >= bounds.start && (time < bounds.end || includesEnd && time === bounds.end));

      for (const source of new Set(fields.values())) {
        if (support && !boundaryChanged && !(isOrdinaryObservationSummarySource(source) ? support.observationsChanged(bounds, includesEnd) :
          support.sections.some(section => section.start < bounds.end && section.end > bounds.start))) continue;

        if (unresolvedAltitude && source === DataAltitudeSmooth.type && attached.has(DataAltitude.type)) continue;

        if (source === DataGrade.type || source === DataGradeSmooth.type) {
          const retainedGrade = attached.has(DataGrade.type) || attached.has(DataGradeSmooth.type);

          // Historical grade with an unresolved origin cannot be refreshed from
          // the remaining alternative. With all grade omitted, continue to
          // retire only the rows whose support changed.
          if (gradeSource === null && retainedGrade) continue;

          if (!retainedGrade) {
            for (const [type, fieldSource] of fields) if (fieldSource === source) fields.delete(type);
            continue;
          }
        }

        throw new RangeError(`Changing native summary support requires the original ${nativeSummarySourceName(source)} recording`);
      }
    }
  }

  if ((!timingChanged || altitudeInputEdited) && owner.altitudeSummarySource) {
    for (const fields of detachedSummaries.values()) for (const [type, source] of fields) {
      if (unresolvedAltitude && source === DataAltitudeSmooth.type && attached.has(DataAltitude.type)) continue;

      if (altitudeSummaryTargets.includes(type) && affected.types.has(type)) throw new RangeError(`Changing altitude support requires the original ${source} recording`);
    }
  }

  // Keep the historical intervals until actual receiving speed and grade
  // can replace them. Their summaries are refreshed on the edited support.
  const retainAdjusted = timingChanged && owner.generatedStreams.has(DataGradeAdjustedSpeed.type) &&
    activity.getAllStreams().some(stream => stream.type === DataGradeAdjustedSpeed.type && hasNativeRecording(stream)) && !editedAdjustment;

  const retainedMovementStream = (type: string) => retainAdjusted && isGradeAdjustedOutput(type) ||
    !isGradeAdjustedOutput(type) && retainMovement.some(source => dependentMovementStream(source, type));

  const generatedBefore = before?.generated ?? new Set(owner.generatedStreams);

  owner.movement = editedMovementOwnership(owner, movement, attached, sourceChanges, before);

  withCalculationPreparation(activity, () => {
    rememberPaceOmissions(owner, currentEdit()?.clearedStreams ? [] : omittedPaceInputs(activity).filter(type => !sourceChanges.has(type)));
    const rateSources = competingStrokeRateInputs.every(type => attached.has(type) || omittedRates.includes(type));

    rememberStrokeRateOmissions(activity, !cleared && rateSources && owner.strokeRateOmittedInputs !== undefined ? omittedRates : undefined);

    for (const type of changes) owner.changed.add(type);

    const canonicalTypes = new Set(Array.from(affected.types, canonicalRecordingType));
    const retainedStrokeMean = strokeMeanSource !== undefined && detachedSummaries.get(activity)?.get(DataStrokeRateAvg.type) === strokeMeanSource;
    invalidateCalculationEvidence(activity, canonicalTypes, timingChanged, retainedStrokeMean, detachedSummaries.get(activity));

    if (timingChanged) refreshChangedClockTiming(activity, clockChange, true);

    for (const stream of activity.getAllStreams()) {
      const type = stream.type;

      if (!owner.generatedStreams.has(type)) continue;
      const parent = unitConversionParent(stream);

      // A declared conversion follows its actual parent, even when the sport
      // would generate the same unit from a competing recording. Keep the
      // old result until the final generation pass can use current inputs.
      if (parent && !changes.has(type)) {
        const parentEdited = sourceChanges.has(parent);
        const upstreamChanged = generatedBefore.has(parent) && affected.types.has(parent) && !retainedMovementStream(parent);

        if (attached.has(parent) && (parentEdited || upstreamChanged) && isInternalStream(stream)) {
          stream[streamUnitConversionParent] = { parent, pending: true };
          owner.changed.add(type);
        } else if (parentEdited && !attached.has(parent)) activity.removeStream(stream);
        continue;
      }

      if (!affected.types.has(type) && !isAffectedGeneratedStat(type, affected)) continue;
      const retainGrade = timingChanged && (type === DataGrade.type || type === DataGradeSmooth.type) && !inputAffected.has(type) && hasNativeRecording(stream);

      if (!changes.has(type) && (retainGrade || retainedMovementStream(type))) continue;

      if (!changes.has(type)) activity.removeStream(stream);
      owner.generatedStreams.delete(type);
    }

    for (const stream of activity.getAllStreams()) if ((clearSharedFill || affected.types.has(stream.type)) && isInternalStream(stream)) stream.clearCompatibilityFill(true);
    invalidateSuuntoHeartRate(activity, owner, changes);
    const calibratedFtp = activity.getStat(DataFTP.type);

    if (calibratedFtp && calibratedFtp.getValue() === fileFunctionalThresholdPower.get(activity)) forgetGeneratedStat(activity, DataFTP.type);
    const detachedScore = detachedTrainingStressMethod(activity);
    const paceInputsChanged = editedAdjustment || runningPaceInputTypes.some(type => sourceChanges.has(type) || generatedBefore.has(type) && inputAffected.has(type));

    const retainScore = !timingChanged && (detachedScore === TrainingStressScoreMethod.POWER && !affected.types.has(DataPower.type) ||
      detachedScore === TrainingStressScoreMethod.HR && !affected.types.has(DataHeartRate.type) || detachedScore === TrainingStressScoreMethod.PACE && !paceInputsChanged);

    // Detached summaries in unaffected sections retain the same proven support.
    removeGeneratedStats(activity, affected, { removed: owner.changed, retain: type => retainScore && (type === DataTrainingStressScore.type || type === DataTrainingStressScoreMethod.type) || detachedSummaries.get(activity)?.has(type) ||
      balance.retain && powerBalanceSummaryTypes.includes(type) || type === DataMovingTime.type && retainLapMoving || retainSummary(type, !!separateMovingTime) });

    if (affected.types.has(DataThreeDimensionalStrainEvidence.type)) activity.removeStat(DataThreeDimensionalStrainEvidence.type);

    if (affected.types.has(DataDurabilityEvidence.type)) activity.removeStat(DataDurabilityEvidence.type);
    activity.getLaps().forEach(lap => removeGeneratedStats(lap, affected, { retain: type => detachedSummaries.get(lap)?.has(type) || retainSummary(type, false) }));

    if (owner.gradeAdjustmentSource && !hasRecordingDerivedAdjustment(activity, owner)) owner.gradeAdjustmentSource = undefined;

    if (affected.types.has(DataTrainingStressScore.type)) {
      if (!retainScore) invalidateStoredScore(activity);
      invalidateTrainingStressEvaluation(activity);
    }

    owner.stale = true;

    for (const event of parents(activity)) {
      removeGeneratedStats(event, affected);

      if (owner.changed.has(DataStrokeRateAvg.type)) removeGeneratedStat(event, DataStrokeRateAvg.type);

      eventStale.set(event, true);
    }
  });
}

/** Retire only affected generated point summaries, with an atomic missing
 * source guard even when the effective active duration has not changed. */
function invalidateObservedSummaryEndpoints(activity: ActivityInterface, points: readonly number[], changed: ReadonlySet<string>): void {
  const prior = states.get(activity);
  const active = activeRecordingSegments(activity);
  const effective = points.filter(time => !activeObservation(time, active, time));
  const balance = powerBalanceRecordingEdit(activity, changed, effective.length > 0, range => effective.some(time => time >= range.start && time <= range.end));
  const dependencies = nativePointSummaryDependencies(activity, points, changed, prior?.altitudeSummarySource, prior?.generatedStreams.has(DataAltitudeSmooth.type), balance.source, active);
  const available = new Set(activity.getAllStreams().map(stream => stream.type));

  const unresolvedAltitude = unresolvedAltitudeProfile(activity, available) && available.has(DataAltitude.type) && !missingAltitudeSummarySource(prior?.altitudeSummarySource, available);

  for (const [target, fields] of dependencies) {
    for (const [type, source] of fields) {
      if (unresolvedAltitude && altitudeSummaryTargets.includes(type)) {
        fields.delete(type);
        continue;
      }

      if (!available.has(source)) throw new RangeError(`Changing native summary support requires the original ${nativeSummarySourceName(source)} recording`);
    }

    if (!fields.size) dependencies.delete(target);
  }

  if (!dependencies.size) return;

  const owner = state(activity), events = parents(activity);

  if (balance.source && powerBalanceSummaryTypes.some(type => dependencies.get(activity)?.has(type))) owner.powerBalanceSource = balance.source;

  for (const [target, fields] of dependencies) for (const type of fields.keys()) {
    if (removeGeneratedStat(target, type) && target === activity) {
      owner.changed.add(type);

      for (const event of events) removeGeneratedStat(event, type);
    }
  }

  owner.stale = true;

  for (const event of events) eventStale.set(event, true);
}

/** A retained zero-duration endpoint can affect HR statistics and scoring,
 * without changing any recording or the active duration for other families. */
function invalidateObservedHeartRateEndpoints(activity: ActivityInterface): void {
  const owner = state(activity), inputs = new Set([DataHeartRate.type]);
  const affected = affectedStreamAndStatTypes(inputs).types;
  const events = parents(activity);

  invalidateCalculationEvidence(activity, inputs, false);

  for (const target of [activity, ...activity.getLaps(), ...events]) for (const type of affected) {
    if (removeGeneratedStat(target, type) && target === activity) owner.changed.add(type);
  }

  invalidateStoredScore(activity);
  invalidateTrainingStressEvaluation(activity);
  owner.stale = true;

  for (const event of events) eventStale.set(event, true);
}

/** A score-duration or rolling-window change leaves unrelated measurement
 * integrals, ordinary summaries and detached movement results intact. */
function invalidateRollingAndScoreResults(activity: ActivityInterface, change: Pick<TimerSupportChange, 'power' | 'pace'>, scoreDuration?: ScoreDurationChange): void {
  if (!change.power && !change.pace && !scoreDuration) return;
  const owner = state(activity), events = parents(activity);

  const remove = (target: StatsClassInterface, type: string) => {
    if (removeGeneratedStat(target, type) && target === activity) owner.changed.add(type);
  };

  const method = activity.getStat<TrainingStressScoreMethodType>(DataTrainingStressScoreMethod.type)?.getValue();

  const rollingScoreAffected = (value: TrainingStressScoreMethodType | null | undefined) => change.power && value === TrainingStressScoreMethod.POWER ||
    change.pace && supportsRunningPaceTrainingStressScore(activity.type) && (value === TrainingStressScoreMethod.PACE || value === TrainingStressScoreMethod.MET);

  const affectsRollingScore = rollingScoreAffected(method);
  const affectsScore = affectsRollingScore || !!scoreDuration && scoreDurationAffectsMethod(activity, scoreDuration);

  for (const target of [activity, ...events]) {
    if (change.power) {
      remove(target, DataPowerNormalized.type);
      remove(target, DataPowerIntensityFactor.type);
    }

    if (affectsScore) {
      remove(target, DataTrainingStressScore.type);
      remove(target, DataTrainingStressScoreMethod.type);
    }
  }

  const sources = new Set([...(change.power ? [DataPower.type] : []), ...(change.pace ? [DataSpeed.type] : [])]);

  if (sources.size) retireCalculationAggregations(activity, item => item.weighting === 'rolling-window-fourth-power' &&
    item.recordings.some(recording => sources.has(canonicalRecordingType(recording.type))));

  const retainedScore = scoreDuration?.stored && calculatedScorePresent(activity);
  const pendingScore = scoreDuration?.stored && scoreAwaitingMethod(activity) || retainedScore && affectsScore;

  // A reattached calculated pair can survive generated-stat retirement. Its
  // former duration still governs the stored result until reconciliation.
  const evaluated = trainingStressScoreEvaluations.get(activity)?.automatic;

  if (affectsRollingScore || rollingScoreAffected(owner.pendingScoreAttachment?.method) || evaluated?.provenance === 'calculated' && rollingScoreAffected(evaluated.method) ||
    method === undefined && owner.appliedScoringDuration && (change.power || change.pace)) invalidateStoredScore(activity);

  if (change.power || change.pace || scoreDuration?.cached && !pendingScore) invalidateTrainingStressEvaluation(activity, change.power || change.pace);

  if (scoreDuration?.stored && !pendingScore) owner.appliedScoringDuration = retainedScore ? scoreDuration.current : undefined;
  owner.stale = true;

  for (const event of events) eventStale.set(event, true);
}

/** Refresh display-only paired observations when a retained endpoint loses or
 * gains eligibility independently of the active duration. */
function invalidatePowerSideEndpoints(activity: ActivityInterface, points: readonly number[]): void {
  const owner = state(activity), active = activeRecordingSegments(activity);
  const affected = points.filter(time => !activeObservation(time, active, time));

  if (!affected.length) return;
  const streams = new Map(activity.getAllStreams().map(stream => [stream.type, stream]));
  const power = streams.get(DataPower.type), bounds = recordingTimeline(activity);

  for (const { powerType, balanceType } of powerBalanceSides) {
    const side = streams.get(powerType), balance = streams.get(balanceType);

    if (!side || !owner.generatedStreams.has(powerType)) continue;

    if (!power || !balance) {
      if (isInternalStream(side) && side.getClosingDisplayPoints()?.some(point => affected.includes(point.time)))
        throw new RangeError(`Changing paired power support requires the original ${power ? balanceType : DataPower.type} recording`);

      continue;
    }

    if (!pairedPowerEndpointAffected(power, balance, active, bounds, affected)) continue;

    withCalculationPreparation(activity, () => activity.removeStream(side));
    owner.generatedStreams.delete(powerType);
    owner.changed.add(powerType);
  }
}

/** Duration invalidation runs first. Dispatch the remaining support changes
 * identically after immediate edits and pending calculation restoration. */
function invalidateTimerSpecificResults(activity: ActivityInterface, change: TimerSupportChange | undefined, scoreDuration: ScoreDurationChange | undefined, changed: ReadonlySet<string> = new Set()): void {
  if (!change?.duration) refreshChangedClockTiming(activity, change?.clock, false);

  if (change?.endpoints?.length) {
    invalidateObservedSummaryEndpoints(activity, change.endpoints, changed);

    if (!change.duration) {
      invalidatePowerSideEndpoints(activity, change.endpoints);
      invalidateObservedHeartRateEndpoints(activity);
    }
  }

  if (!change?.duration) invalidateRollingAndScoreResults(activity, change ?? { power: false, pace: false }, scoreDuration);
  else if (!calculatedScorePresent(activity)) state(activity).appliedScoringDuration = undefined;

  // Once the recording clock itself is committed, only the previous scoring
  // time is still needed for a surviving calculated pair. Do not retain an
  // association with a native window which no longer exists.
  const owner = state(activity), prior = owner.appliedScoringDuration, attachment = owner.pendingScoreAttachment;

  if ((prior?.nativeMs !== undefined || attachment?.nativeMs !== undefined) && (change?.clock || change?.duration)) {
    const bounds = recordingTimeline(activity), elapsedMs = shiftRecordingTime(bounds.end, -bounds.start);
    const activeMs = activeRecordingDurationMs(activeRecordingSegments(activity));
    const retiredClock = (duration?: ScoringDuration) => duration?.nativeMs !== undefined && duration.nativeMs !== elapsedMs && duration.nativeMs !== activeMs;

    if (prior && retiredClock(prior)) owner.appliedScoringDuration = { seconds: prior.seconds };

    if (attachment && retiredClock(attachment)) owner.pendingScoreAttachment = { ...attachment, nativeMs: undefined };
  }
}

/** Recorded and derived HR are independent source authorities. Requalify derived HR only when the raw source is edited. */
function invalidateSuuntoHeartRate(activity: ActivityInterface, owner: ActivityState, changes: ReadonlySet<string>): void {
  if (changes.has(DataHeartRate.type)) {
    owner.rrHeartRateSelected = false;

    return;
  }

  if (!changes.has(DataIBI.type) || !owner.rrHeartRateSelected) return;
  const heart = activity.getAllStreams().find(stream => stream.type === DataHeartRate.type);

  if (!heart || !isInternalStream(heart)) return;
  const source = heart.getNativeTimingEvidence()?.sourceId;

  if (!source?.startsWith('suunto:') || heart.getSamples().some(sample => sample.origin === 'edited')) {
    owner.rrHeartRateSelected = false;

    return;
  }

  if (source === 'suunto:RR:heart-rate') activity.removeStream(heart);
}

/** Retain the source-specific HR selection intent independently of active stream membership. */
export function registerSuuntoHeartRateRefresh(activity: ActivityInterface, selected: boolean, boundary: ImportedHeartRateBoundary): void {
  const owner = state(activity);
  owner.rrHeartRateSelected = selected;
  owner.heartRateBoundary = boundary;
}

export function refreshEditedSuuntoHeartRate(activity: ActivityInterface): void {
  const owner = states.get(activity);

  if (!owner?.rrHeartRateSelected || !owner.changed.has(DataIBI.type) || !owner.heartRateBoundary) return;
  const heart = activity.getAllStreams().find(stream => stream.type === DataHeartRate.type);

  if (heart && isInternalStream(heart) && heart.getNativeTimingEvidence()?.sourceId === 'suunto:RR:heart-rate')
    withCalculationPreparation(activity, () => activity.removeStream(heart));
  refreshSuuntoHeartRate(activity, owner.heartRateBoundary);
}

function transformedBalanceOmission(omitted: OmittedBalanceInput | undefined, transform?: RecordingTransform): OmittedBalanceInput | undefined {
  if (!omitted || !transform) return omitted;
  const start = shiftRecordingTime(Math.max(omitted.start, transform.window?.start ?? -Infinity), transform.shift);
  const end = shiftRecordingTime(Math.min(omitted.end, transform.window?.end ?? Infinity), transform.shift);
  const clipped = { type: omitted.type, start: Math.max(start, transform.targetBounds?.start ?? -Infinity), end: Math.min(end, transform.targetBounds?.end ?? Infinity) };

  return clipped.start <= clipped.end ? clipped : undefined;
}

/** Copy calculation ownership without sharing mutable state or retaining source activity objects. */
export function prepareLifecycleCalculationState(source: ActivityInterface, transform?: RecordingTransform, { wholeTransfer = false, receivingSupportChanged = false, readMoving }: {
  wholeTransfer?: boolean; receivingSupportChanged?: boolean; readMoving?: () => number | undefined;
} = {}) {
  const prior = states.get(source);
  const retainInstructions = prepareCalculationInstructions(source, transform);
  const generated = new Set(prior?.generatedStreams);
  const refreshFamilies = transferredGeneratedMovementFamilies(source.getAllStreams(), generated);
  const changed = new Set(prior?.changed);
  const initialized = prior?.initialized ?? false, stale = prior?.stale ?? false;
  const selected = prior?.rrHeartRateSelected;
  const appliedPaceFallbacks = prior?.appliedPaceFallbacks, observedPaceThreshold = prior?.observedPaceThreshold;
  const paceOmissions = omittedPaceInputs(source);
  const rateOmissions = prior?.strokeRateOmittedInputs;
  const boundary = prior?.heartRateBoundary;
  const powerEvidence = currentRollingEvidence(source, 'power', prior), paceEvidence = currentRollingEvidence(source, 'pace', prior);
  const adjustmentSource = currentGradeAdjustmentSource(source), altitudeSummarySource = prior?.altitudeSummarySource;
  const gradeSummarySource = currentGradeSummarySource(source);
  const balanceSource = currentPowerBalanceSource(source);
  const balanceOmission = balanceSource ? transformedBalanceOmission(omittedPowerBalanceInput(source), transform) : undefined;
  const altitudeMissing = unavailableAltitudeSummarySource(source);
  const requiresAltitude = altitudeMissing && (source.hasStreamData(DataAltitude.type) || source.hasStreamData(DataAltitudeSmooth.type));
  const sourceClock = recordingTimeline(source);
  const clipped = !!transform?.targetBounds || !!transform?.window && (transform.window.start !== sourceClock.start || transform.window.end !== sourceClock.end);
  const balanceMissing = !!balanceSource && !source.hasStreamData(balanceSource);
  const requiresBalance = balanceMissing && clipped;
  const pendingBalance = balanceMissing && !generatedPowerBalanceSummaryTypes(source).length;
  const movement = prior?.movement && { ...prior.movement, counter: prior.movement.counter && { ...prior.movement.counter, retained: clipped ? true as const : prior.movement.counter.retained } };
  const summaryOnlySpeed = prior?.summaryOnlySpeed;
  const unavailable = prior && unavailableMovementSource(source, prior);

  const transferring = wholeTransfer || !!transform?.targetBounds;

  const pendingSupport = transferring || unavailable ? timerSupportChange(source, prior?.lastTimerSupport, appliedTimerClock(source)) : undefined;
  const pendingActiveSupportChange = !!(pendingSupport?.duration || pendingSupport?.clock);

  const pending = pendingActiveSupportChange ? unavailable : undefined;
  const incomingSupportChanged = transferring && (pendingActiveSupportChange || !!prior?.changed.has(DataTimerTime.type));
  const movingSource = wholeTransfer && prior && !incomingSupportChanged ? movingTimeSource(source, prior, readMoving) : undefined;

  const retireBalanceSelection = (target: ActivityInterface) => {
    const changed = currentEdit()?.changes;

    if (source === target || changed && powerBalanceSummaryTypes.some(type => changed.has(type))) state(target).powerBalanceOmittedInput = undefined;
  };

  const retireTransferred = (target: ActivityInterface, geographicSupport?: () => boolean) => {
    retireBalanceSelection(target);
    const owner = state(target);

    if (owner.strokeRateOmittedInputs !== undefined) {
      for (const type of owner.strokeRateOmittedInputs) currentEdit()?.changes.add(type);
      rememberStrokeRateOmissions(target, undefined);
    }

    if (!refreshFamilies.size) return;
    const decisions = movementSourceDecisions(target, owner).families;
    const refresh = new Set(refreshFamilies);
    const distance = decisions.find(item => item.family === DataDistance.type);

    if (geographicSupport && (distance?.source === 'coordinates' || !distance?.source && geographicSupport())) refresh.add(DataDistance.type);
    const retainFamilies = decisions.flatMap(item => item.retain && !refresh.has(item.family) ? [item.family] : []);

    invalidateMovementSummaries([target, ...target.getLaps(), ...parents(target)], { refreshFamilies: refresh, retainFamilies }, owner.movement?.sources?.has(DataMovingTime.type) ? target : undefined);
    const replacements = [...refresh];

    for (const type of owner.generatedStreams) if (replacements.some(family => dependentMovementStream(family, type))) owner.generatedStreams.delete(type);
  };

  const restore = (target: ActivityInterface, terminal: number, clone: boolean) => {
    if (!clone && pending) throw new RangeError(pending);

    if (!clone && requiresAltitude && needsAltitudeProfile(target)) throw new RangeError(`Changing altitude support requires the original ${altitudeMissing} recording`);

    if (!clone && (pendingBalance || source === target && requiresBalance)) throw new RangeError(`Changing balance support requires the original ${balanceSource} recording`);
    const owner = state(target);
    retainInstructions(target, clone);
    rememberPaceOmissions(owner, missingPaceInputs(target, paceOmissions));
    const streams = target.getAllStreams();
    const incomingGenerated = new Set(streams.filter(stream => generated.has(stream.type)).map(stream => stream.type));
    owner.movement = clone || source === target ? movement : transferredMovementOwnership(target, owner, movement, incomingGenerated, refreshFamilies, { wholeTransfer, movingSource: movingSource?.kind === 'recording' ? movingSource.source : undefined });
    owner.generatedStreams = incomingGenerated;
    const incomingAltitude = streams.some(stream => stream.type === DataAltitude.type || stream.type === DataAltitudeSmooth.type);

    if (incomingAltitude || (clone || source === target) && hasGeneratedAltitudeSummary(target)) owner.altitudeSummarySource = altitudeSummarySource;
    else if (!hasGeneratedAltitudeSummary(target)) owner.altitudeSummarySource = undefined;

    if (clone || source === target) owner.gradeSummarySource = gradeSummarySource;

    if (clone || source === target || [...incomingGenerated].some(isGradeAdjustedOutput)) owner.gradeAdjustmentSource = adjustmentSource;
    else if (streams.some(stream => stream.type === DataGradeAdjustedSpeed.type) || owner.gradeAdjustmentSource && !hasRecordingDerivedAdjustment(target, owner)) owner.gradeAdjustmentSource = undefined;

    for (const stream of streams) if (incomingGenerated.has(stream.type)) markGeneratedGrid(stream);

    if (clone || source === target) {
      owner.summaryOnlySpeed = summaryOnlySpeed;
      rememberStrokeRateOmissions(target, rateOmissions?.filter(type => !streams.some(stream => stream.type === type)), prior?.strokeRateUnresolvedInputs);

      if (!clone && transform && rateOmissions?.length) transformOmittedStrokeRateSupport(target, transform);
      owner.appliedPaceFallbacks = appliedPaceFallbacks;
      owner.observedPaceThreshold = observedPaceThreshold;
      owner.powerBalanceSource = balanceSource;
      owner.powerBalanceOmittedInput = balanceOmission;

      for (const [metric, evidence] of [['power', powerEvidence], ['pace', paceEvidence]] as const) {
        if (evidence && !clipped) {
          const shift = transform?.shift ?? 0;
          recordRollingTails(target, metric, evidence.windows?.map(tail => ({ start: shiftRecordingTime(tail.start, shift),
            end: shiftRecordingTime(tail.end, shift), scheduledEnd: shiftRecordingTime(tail.scheduledEnd, shift) })), evidence.inputs);
        } else if (clipped) owner[rollingTailFields[metric]] = undefined;
      }
    }

    if (!clone && source !== target && rateOmissions !== undefined && competingStrokeRateInputs.every(type => streams.some(stream => stream.type === type)))
      rememberStrokeRateOmissions(target, []);

    if (!clone && balanceOmission && balanceSource && !hasIndependentPowerBalanceSummary(target) && streams.some(stream => stream.type === balanceSource)) {
      if ((source === target ? clipped : receivingSupportChanged || incomingSupportChanged) || balanceOmission.type === powerBalanceSummaryTypes[1])
        reconsiderPowerBalanceSource(target, balanceSource, balanceOmission);
      owner.powerBalanceOmittedInput = balanceOmission;
    }

    owner.rrHeartRateSelected = selected;
    const time = boundary?.time === undefined ? undefined : shiftRecordingTime(boundary.time, transform?.shift ?? 0);
    owner.heartRateBoundary = boundary && (time === terminal || !transform ? { ...boundary, time, index: time === undefined ? boundary.index : Math.round(time / 1000) } : {
      index: -1, independentEligible: false
    });

    if (clone) {
      owner.lastTimerSupport = prior?.lastTimerSupport;
      owner.appliedScoringDuration = prior?.appliedScoringDuration;
      owner.evaluatedScoringDuration = prior?.evaluatedScoringDuration;
      owner.pendingScoreAttachment = prior?.pendingScoreAttachment;

      if (owner.lastTimerSupport) restoreAppliedDateWindow(target, owner.lastTimerSupport.bounds);
      owner.initialized = initialized;
      owner.stale = stale;
      owner.changed = new Set(changed);
    }
  };

  return { retireTransferred, retireBalanceSelection, restore, incomingSupportChanged, movingSource };
}

/** A changed cropped interval must requalify the importer-selected HR source. */
export function requalifyCroppedHeartRate(activity: ActivityInterface): void {
  const owner = states.get(activity);

  if (owner?.rrHeartRateSelected) owner.changed.add(DataIBI.type);
}

function hasCalculatedState(activity: ActivityInterface, owner = states.get(activity)): boolean {
  return !!(owner?.initialized || owner?.stale || owner?.pendingScoreAttachment || generatedStatOwnership(activity)?.size || trainingStressScoreEvaluations.has(activity) || activity.getStat(DataDurabilityEvidence.type) || activity.getStat(DataThreeDimensionalStrainEvidence.type) || calculationEvidence(activity) || confirmedPaceExclusions(activity).length);
}

function recordingEdited(activity: ActivityInterface, type: string, recording = true): void {
  const owner = state(activity);

  if (owner.depth) return;
  const journal = currentEdit();

  if (journal?.activity === activity) {
    journal.changes.add(type);
    journal.recordingChanged ||= recording && type !== DataIBI.type;

    return;
  }

  if (hasCalculatedState(activity, owner)) {
    atomicActivityEdit(activity, () => {
      invalidate(activity, new Set([type]), { clearSharedFill: recording && type !== DataIBI.type });
    }, undefined, false);
  }
}

export function attachEditingOwner(activity: ActivityInterface, stream: StreamInterface): void {
  let reference = ownerRefs.get(activity);

  if (!reference) {
    reference = { activity: () => activity, changed: type => recordingEdited(activity, type) };
    ownerRefs.set(activity, reference);
  }

  watchRecording(stream, reference);
}

/** Membership is the sole owner of stream objects. Removing a stream also ends its generated ownership. */
export function detachEditingOwner(activity: ActivityInterface, stream: StreamInterface): void {
  watchRecording(stream);
  states.get(activity)?.generatedStreams.delete(stream.type);
}

export function membershipEdited(activity: ActivityInterface, type: string): void {
  const owner = states.get(activity);

  if (hasCalculatedState(activity, owner) || currentEdit()?.activity === activity) recordingEdited(activity, type, false);
  else if (owner && !owner.depth) {
    if (owner.paceOmittedInputs) rememberPaceOmissions(owner, owner.paceOmittedInputs.filter(omitted => omitted !== type));

    if (owner.strokeRateOmittedInputs && competingStrokeRateInputs.includes(type)) {
      const remaining = owner.strokeRateOmittedInputs.filter(omitted => !activity.hasStreamData(omitted));

      rememberStrokeRateOmissions(activity, competingStrokeRateInputs.every(input => activity.hasStreamData(input) || remaining.includes(input)) ? remaining : undefined);
    }
  }
}

/** Membership operations join a batch or obtain their own rollback boundary once calculations exist. */
export function atomicMembershipEdit<T>(
  activity: ActivityInterface, work: () => T,
  { libraryOwned = true, batch = false, disposal = false, clear = false }: { libraryOwned?: boolean; batch?: boolean; disposal?: boolean; clear?: boolean } = {}
): T {
  const journal = currentEdit();
  const owner = states.get(activity);

  assertActivityEditOwner(activity);

  let memberEdit: EditJournal | undefined;

  const perform = () => {
    const edit = currentEdit();
    memberEdit = edit;

    if (clear && !owner?.depth && activity.getAllStreams().length) {
      if (edit) edit.clearedStreams = true;
      else if (owner) {
        owner.paceOmittedInputs = undefined;
        rememberStrokeRateOmissions(activity, undefined);
      }
    }

    return work();
  };

  if (!journal && libraryOwned && !owner?.depth && activity.getAllStreams().every(isInternalStream)) {
    if (hasCalculatedState(activity, owner)) {
      // Legacy stream disposal preserves the last file-only evaluation for summary-only callers.
      // A replacement or explicit recalculation still computes from the actual current inputs.
      const cached = disposal ? trainingStressScoreEvaluations.get(activity) : undefined;
      const result = atomicActivityEdit(activity, perform, undefined, false);

      if (cached && !memberEdit?.timerSupportChanged &&
        (cached.automatic.provenance === 'imported' || importedTrainingStressScore(activity) === undefined)) trainingStressScoreEvaluations.set(activity, cached);

      return result;
    }

    if (batch) return atomicActivityEdit(activity, () => withCalculationPreparation(activity, perform), undefined, false);
  }

  return perform();
}

/** Restore explicitly captured library containers and scalar state in place. */
function makeJournal(activity: ActivityInterface): EditJournal {
  const undo: (() => void)[] = [];
  const seen = new WeakSet<object>();

  const capture = <T extends object>(target: T): void => {
    if (seen.has(target) || Object.isFrozen(target)) return;
    seen.add(target);

    if (streamSnapshot in target && target[streamSnapshot] instanceof Function) {
      undo.push(target[streamSnapshot]());

      return;
    }

    if (target instanceof WeakMap || target instanceof WeakSet || ArrayBuffer.isView(target)) return;

    if (target instanceof Map || target instanceof Set) {
      const entries = Array.from(target.entries());
      undo.push(() => {
        target.clear();

        for (const [key, value] of entries) {
          if (target instanceof Map) target.set(key, value);
          else target.add(key);
        }
      });


      return;
    }

    if (target instanceof Date) {
      const time = +target;
      undo.push(() => target.setTime(time));

      return;
    }

    const properties = Object.getOwnPropertyDescriptors(target);
    undo.push(() => {
      for (const key of Reflect.ownKeys(target)) if (!Object.prototype.hasOwnProperty.call(properties, key)) Reflect.deleteProperty(target, key);
      Object.defineProperties(target, properties);
    });

  };

  return { activity, changes: new Set(), undo, capture, recalculating: false, recordingChanged: false };
}

function rememberEntry<K extends object, V>(journal: EditJournal, map: WeakMap<K, V>, key: K): void {
  journalWeakMap(map, key);
  const value = map.get(key);

  if (value instanceof Object) journal.capture(value);
}

/** Capture only the explicitly named mutable children of library calculation evidence. */
function captureEvidence(journal: EditJournal, ...values: (object | null | undefined)[]): void {
  for (const value of values) if (value) journal.capture(value);
}

function snapshotPowerCurve(journal: EditJournal, curve?: DataInterface<DataPowerCurvePoint[]> | void): void {
  if (!curve) return;
  journal.capture(curve);
  const points = curve.getValue();

  if (!Array.isArray(points)) return;
  journal.capture(points);

  for (const point of points) {
    if (!point) continue;
    journal.capture(point);
    journal.capture(point.duration);
    journal.capture(point.power);

    if (point.wattsPerKg) journal.capture(point.wattsPerKg);
  }
}

function snapshotStats(journal: EditJournal, target: StatsClassInterface & DurationClassInterface & { powerCurve?: DataPowerCurve }): void {
  journal.capture(target);
  journal.capture(target.startDate);
  journal.capture(target.endDate);
  journal.capture(target.getStats());

  for (const stat of target.getStats().values()) {
    journal.capture(stat);
    const value = stat.getValue();

    if (value instanceof Object) journal.capture(value);
  }

  snapshotPowerCurve(journal, target.getStat<DataPowerCurvePoint[]>(DataPowerCurve.type));
  snapshotPowerCurve(journal, target.powerCurve);
  const durability = target.getStat<DurabilityEvidenceValue>(DataDurabilityEvidence.type)?.getValue();
  const strain = target.getStat<ThreeDimensionalStrainEvidenceValue>(DataThreeDimensionalStrainEvidence.type)?.getValue();

  captureEvidence(journal, durability?.context, durability?.eligibility, durability?.evidence,
    strain?.eligibility, strain?.input, strain?.fit, strain?.evidence);
}

function snapshotMembership(journal: EditJournal, target: ActivityInterface | EventInterface): void {
  if (membershipSnapshot in target && target[membershipSnapshot] instanceof Function) target[membershipSnapshot](journal);
}

function snapshotActivity(journal: EditJournal, activity: ActivityInterface): void {
  snapshotStats(journal, activity);
  snapshotMembership(journal, activity);
  rememberEntry(journal, states, activity);
  const owner = states.get(activity);

  if (owner) {
    journal.capture(owner.changed);
    journal.capture(owner.generatedStreams);
  }

  for (const stream of activity.getAllStreams()) journal.capture(stream);
  const laps = activity.getLaps(), events = activity.getAllEvents(), lengths = activity.getSwimLengths();
  journal.capture(laps);
  journal.capture(events);
  journal.capture(lengths);
  laps.forEach(lap => snapshotStats(journal, lap));
  events.forEach(event => journal.capture(event));
  lengths.forEach(length => {
    journal.capture(length);
    journal.capture(length.startDate);
    journal.capture(length.endDate);

    for (const value of [length.elapsedTime, length.timerTime, length.distance, length.poolLength, length.avgSpeed, length.avgCadence,
      length.avgHeartRate, length.maxHeartRate, length.calories]) if (value) journal.capture(value);
  });

  // These are the persisted instructions and activity-owned metadata used by existing calculations.
  const options = activity.parseOptions;

  for (const value of [options, options?.streams, options?.streams?.smooth, options?.streams?.fixAbnormal,
    options?.streams?.includeTypes, options?.tcx, options?.tss, options?.tss?.overrides, activity.creator,
    activity.creator?.devices, ...activity.creator?.devices ?? [], activity.intensityZones, ...activity.intensityZones]) if (value) journal.capture(value);

  for (const event of parents(activity)) {
    snapshotStats(journal, event);
    snapshotMembership(journal, event);
    rememberEntry(journal, eventStale, event);
  }

  rememberEntry(journal, trainingStressScoreEvaluations, activity);
  const score = trainingStressScoreEvaluations.get(activity);

  for (const evaluation of [score?.automatic, score?.hr, score?.met, score?.swimPace, score?.runningPace])
    captureEvidence(journal, evaluation, evaluation?.reasons);
  rememberEntry(journal, fileActiveDuration, activity);
  rememberEntry(journal, fileFunctionalThresholdPower, activity);
  rememberEntry(journal, fileHeartRateCalibration, activity);
  snapshotImportedSensorFillTimes(activity);
  snapshotImportedSourceEvidence(activity);
  snapshotHeartRateCoverage(activity);
}

/** Coordinate synchronous consumer edits and one recalculation; any failure restores the original observable state. */
export function atomicActivityEdit<T>(activity: ActivityInterface, work: () => T, recalculate?: () => void, requireOwnedStreams = true): T {
  if (currentEdit()) throw new Error('Nested coordinated edits are not supported');

  if (Object.prototype.toString.call(work) === '[object AsyncFunction]') throw new TypeError('An editing callback must be synchronous');

  if (requireOwnedStreams && activity.getAllStreams().some(stream => !isInternalStream(stream)))
    throw new Error('Coordinated edits require library-owned streams');
  const journal = makeJournal(activity);
  setEditJournal(journal);

  try {
    snapshotActivity(journal, activity);
    const occupancy = activityTimeGrid(activity, 0, [], true);
    // Snapshot effective timer support before any in-place event edits. An
    // uncalculated import has no generated results to invalidate.
    const previous = states.get(activity);

    const movementBefore: MovementBeforeEdit | undefined = previous?.movement ? {
      attached: new Set(activity.getAllStreams().map(stream => stream.type)), generated: new Set(previous.generatedStreams)
    } : undefined;

    const timerSupport = previous?.lastTimerSupport ?? (hasCalculatedState(activity, previous) ? appliedTimerClock(activity) : undefined);
    const result = work();

    if (result && 'then' in Object(result)) {
      void Promise.resolve(result).catch(() => undefined);
      throw new TypeError('An editing callback must be synchronous');
    }

    retireEditedTimerMetadata(activity.getAllEvents());
    const occupancyChanged = journal.changes.size > 0 && !sameGrid(occupancy, activityTimeGrid(activity, 0, [], true));

    const currentTimerSupport = timerSupport === undefined ? undefined : appliedTimerClock(activity);
    const timingChange = timerSupportChange(activity, timerSupport, currentTimerSupport);
    const scoreDuration = pendingScoringDurationChange(activity);

    if (changesTimerSupport(timingChange) || scoreDuration) journal.timerSupportChanged = true;

    if (timingChange?.duration) journal.changes.add(DataTimerTime.type);

    if (movementBefore) movementBefore.cleared = journal.clearedStreams;
    invalidate(activity, journal.changes, { clearSharedFill: journal.recordingChanged || occupancyChanged, before: movementBefore, durationKeys: timingChange?.duration, clockChange: timingChange?.clock });

    if (timingChange || scoreDuration) {
      invalidateTimerSpecificResults(activity, timingChange, scoreDuration, journal.changes);

      if (timingChange) state(activity).lastTimerSupport = currentTimerSupport;
    }

    journal.changes.clear();
    journal.recalculating = true;
    recalculate?.();

    return result;
  } catch (error) {
    for (let index = journal.undo.length - 1; index >= 0; index--) journal.undo[index]();
    throw error;
  } finally {
    setEditJournal();
  }
}

/** Only an explicit recalculation without pending recording or timing edits
 * requests a fresh comparison of all available generated summaries. */
export function recalculateActivity(activity: ActivityInterface, calculate: () => void): void {
  atomicActivityEdit(activity, () => {
    if (!states.get(activity)?.changed.size && !hasStaleCalculations(activity))
      currentEdit()!.refreshGeneratedSummaries = true;
  }, calculate);
}

export function refreshesGeneratedSummaries(activity: ActivityInterface): boolean {
  const edit = currentEdit();

  return edit?.activity === activity && edit.recalculating && edit.refreshGeneratedSummaries === true;
}

/** Record an explicit calculation instruction without changing measurements or timer ownership. */
export function confirmPaceExclusions(activity: ActivityInterface, ranges: readonly ConfirmedPaceExclusion[]): void {
  const apply = () => {
    if (!storeConfirmedPaceExclusions(activity, ranges, () => {
      const pace = currentRollingEvidence(activity, 'pace');
      const missing = pace && omittedPaceInputs(activity).filter(type => !currentEdit()?.changes.has(type));

      if (missing?.length && hasUnresolvedPaceInputs(missing.includes(DataSpeed.type) ? null : runningPaceSupport(activity), missing))
        throw new RangeError(`Changing pace exclusions requires the original ${missing[0]} recording`);
    })) return;
    recordTimerEvaluationSupport(activity);
    const owner = state(activity);
    owner.stale = true;
    owner.changed.add(DataTrainingStressScore.type);
    retireCalculatedEvidence(activity, new Set(['pace', 'running-pace', 'running pace', 'pace-tss', DataTrainingStressScore.type.toLowerCase(), 'average pace', 'minimum pace', 'maximum pace']));

    if (supportsRunningPaceTrainingStressScore(activity.type)) invalidateRollingAndScoreResults(activity, { power: false, pace: true });
    else invalidateTrainingStressEvaluation(activity);

    for (const event of parents(activity)) eventStale.set(event, true);
  };

  const journal = currentEdit();

  assertActivityEditOwner(activity);

  if (journal) apply();
  else atomicActivityEdit(activity, apply, undefined, false);
}

/** Standalone timer writes and coordinated edits share the same effective
 * support comparison and rollback boundary. Initial attachment needs no edit. */
export function editActivityTimerEvents(activity: ActivityInterface, work: () => void): void {
  assertActivityEditOwner(activity);
  const owner = states.get(activity);

  if (currentEdit() || owner?.depth || !hasCalculatedState(activity, owner)) work();
  else atomicActivityEdit(activity, work, undefined, false);
}

export function pendingRecordingChanges(activity: ActivityInterface): ReadonlySet<string> {
  return state(activity).changed;
}

/** Capture the actual parent of each pending conversion before default generation
 * can fill a missing edited source from a competing recording. */
export function pendingUnitConversions(activity: ActivityInterface): StreamInterface[] {
  const owner = states.get(activity);

  if (!owner?.generatedStreams.size) return [];
  const streams = activity.getAllStreams();
  const pending = streams.filter(stream => owner.generatedStreams.has(stream.type) && awaitsUnitConversion(stream));

  for (const stream of pending) {
    const parent = unitConversionParent(stream)!;

    if (owner.changed.has(parent) && !streams.some(item => item.type === parent))
      throw new RangeError(`Recalculating ${stream.type} requires its original ${parent} recording`);
  }

  return pending;
}

/** Refresh associated units after movement and missing base generation. */
export function refreshPendingUnitConversions(activity: ActivityInterface, pending: readonly StreamInterface[]): void {
  const owner = state(activity);

  for (const stream of pending) {
    const parent = unitConversionParent(stream)!;
    const replacement = replayUnitFromParent(activity.getAllStreams(), stream.type, parent);

    if (!replacement) throw new RangeError(`Recalculating ${stream.type} requires its original ${parent} recording`);
    activity.removeStream(stream);
    activity.addStream(replacement);
    owner.changed.delete(stream.type);
  }
}

/** Reads during the consumer callback must not commit calculations from its
 * unfinished inputs. The later recalculation phase can generate normally. */
export function isActivityEditPending(activity: ActivityInterface): boolean {
  const journal = currentEdit();

  return journal?.activity === activity && !journal.recalculating;
}

/** Mutating calculations run outside an edit callback or during its final
 * reconciliation, never while the consumer is still changing its inputs. */
export function requireActivityCalculationBoundary(activity: ActivityInterface): void {
  assertActivityEditOwner(activity);

  if (isActivityEditPending(activity)) throw new Error('Cannot calculate during an unfinished coordinated edit');
}

export function isEditingRecalculation(activity: ActivityInterface): boolean {
  const journal = currentEdit();

  return journal?.activity === activity && journal.recalculating || !!states.get(activity)?.changed.size;
}

/** A Date edit moves only this summary row. Use the same dependencies as
 * timer invalidation, without invalidating the activity's actual streams. */
function prepareChangedLapSummaries(activity: ActivityInterface, owner: ActivityState): void {
  const changedRows = activity.getLaps().filter(lap => pendingLapRecordingBounds(activity, lap) !== undefined);

  if (!changedRows.length) return;
  const changes = new Set([DataTimerTime.type]), affected = affectedStreamAndStatTypes(changes);
  const attached = new Set(activity.getAllStreams().map(stream => stream.type));
  const detached = detachedNativeSummaries(activity, attached, changes, owner.altitudeSummarySource, owner.powerBalanceSource, strokeMeanRecording(activity), changedRows, currentGradeSummarySource(activity), unresolvedAltitudeProfile(activity, attached));
  const movement = movementSourceDecisions(activity, owner, { attached }).families;

  const invalidateRows = () => {
    for (const lap of changedRows) {
      for (const source of detached.get(lap)?.values() ?? []) throw new RangeError(`Changing native summary support requires the original ${nativeSummarySourceName(source)} recording`);

      for (const decision of movement) {
        if (!decision.retain || attached.has(decision.family)) continue;

        const needsSource = movementSummaryFields(decision.family).some(type => isGeneratedStat(lap, type) && !independentMovementConversion(lap, type) &&
          !(isGradeAdjustedOutput(type) && attached.has(DataGradeAdjustedSpeed.type)));

        if (needsSource) throw new RangeError(decision.missing);
      }

      removeGeneratedStats(lap, affected, { retain: type => independentMovementConversion(lap, type) });
    }
  };

  if (currentEdit()) invalidateRows();
  else atomicActivityEdit(activity, invalidateRows, undefined, false);
}

/** Detect out-of-band timer edits before any calculation can advance its
 * effective support association. Normal generation reuses this single key. */
export function prepareTimerCalculation(activity: ActivityInterface): string {
  requireActivityCalculationBoundary(activity);
  const owner = state(activity), segments = activeRecordingSegments(activity), support = activityTimerSupportKey(activity, segments);

  const current = appliedTimerClock(activity, support);
  const change = timerSupportChange(activity, owner.lastTimerSupport, current);
  const scoreDuration = pendingScoringDurationChange(activity, owner, true, segments);

  if (change || scoreDuration) {
    if (currentEdit()) {
      if (change?.duration) invalidate(activity, new Set([DataTimerTime.type]), { durationKeys: change.duration, clockChange: change.clock });
      invalidateTimerSpecificResults(activity, change, scoreDuration);

      if (change) owner.lastTimerSupport = current;
    } else atomicActivityEdit(activity, () => undefined, undefined, false);
  }

  // Selection may remove a fallback after a full recording edit was staged.
  const omittedRates = omittedStrokeRateInputs(activity);

  if (ActivityTypesHelper.usesStrokeRate(activity.type) && omittedRates.length) {
    const latent = owner.strokeRateUnresolvedInputs, meanSource = strokeMeanRecording(activity);
    const preparedTiming = requireSelectedStrokeRateFields(activity, omittedRates, owner.changed, meanSource);

    if (meanSource && !isGeneratedStat(activity, DataStrokeRateAvg.type)) storeGeneratedAggregation(activity, DataStrokeRateAvg.type);

    const exposed = latent && (owner.changed.has(DataTimerTime.type) || competingStrokeRateInputs.some(type => owner.changed.has(type)) ||
      hasUnresolvedStrokeRateSummary(activity, latent, meanSource));

    const rateChanges = exposed ? new Set([...owner.changed, ...latent]) : owner.changed;
    const unresolvedRate = omittedRates.some(type => rateChanges.has(type));

    if (unresolvedRate || rateChanges.has(DataStrokeRate.type) && !currentEdit()?.checkedStrokeRateSource) {
      const attached = new Set(activity.getAllStreams().map(stream => stream.type));
      const detached = detachedNativeSummaries(activity, attached, rateChanges, undefined, undefined, meanSource);

      requireCompetingStrokeRateSource(activity, omittedRates, rateChanges, detached, unresolvedRate && rateChanges.has(DataTimerTime.type) ? () => true : undefined, preparedTiming);
    }
  }

  prepareChangedLapSummaries(activity, owner);

  if (pendingPacePolicy(activity, owner)) {
    invalidateRollingAndScoreResults(activity, { power: false, pace: true });

    owner.appliedPaceFallbacks = undefined;
  }

  if (fileActiveDuration.get(activity) === null) refreshReconstructedTiming(activity, segments);

  return support;
}

/** A cache-only evaluation needs a timer association for subsequent edits,
 * without committing a reconstruction or retiring observed event evidence. */
export function recordTimerEvaluationSupport(activity: ActivityInterface): void {
  const owner = state(activity);

  owner.lastTimerSupport ??= appliedTimerClock(activity);
}

/** An accepted first proof is already associated with the current recording. */
export function recordRetainedEvidenceSupport(activity: ActivityInterface): void {
  const evidence = calculationEvidence(activity);

  if (evidence?.aggregations?.length || evidence?.powerCapacityWitness) recordTimerEvaluationSupport(activity);
  else {
    const owner = states.get(activity);

    if (owner && !owner.generatedStreams.size && !hasCalculatedState(activity, owner)) owner.lastTimerSupport = undefined;
  }
}

/** Standalone evaluation can persist generated NP/IF and score evidence. */
export function recordTimerCalculation(activity: ActivityInterface, support: string, bounds?: AppliedRecordingWindow, knownBounds = true): void {
  retireEditedTimerMetadata(activity.getAllEvents());
  state(activity).lastTimerSupport = appliedTimerClock(activity, support, bounds, knownBounds);
}

/** The recorded results retain their actual elapsed window until an edit settles. */
export function appliedAggregationBounds(activity: ActivityInterface): AppliedRecordingWindow {
  return states.get(activity)?.lastTimerSupport?.bounds ?? appliedDateWindow(activity);
}

/** The diagnostic reader observes the last applied clock without creating owner state. */
export function appliedCalculationTiming(activity: ActivityInterface) {
  const owner = states.get(activity), timer = owner?.lastTimerSupport, scoring = owner?.appliedScoringDuration;

  return {
    activeDurationMs: timer ? activeRecordingDurationMs(readAppliedTimerSupport(timer.key).active) : null,
    elapsedDurationMs: timer?.knownBounds ? shiftRecordingTime(timer.bounds.end, -timer.bounds.start) : null,
    scoringDurationMs: scoring ? scoring.nativeMs ?? millisecondsFromSeconds(scoring.seconds) : null
  };
}

export function finishActivityCalculation(activity: ActivityInterface, support?: string): void {
  const owner = state(activity);
  owner.stale = false;

  // A calculation in another sport or with supplied rate fields can be
  // current without recovering the omitted input for a future withdrawal.
  if (owner.strokeRateOmittedInputs?.length)
    rememberStrokeRateOmissions(activity, owner.strokeRateOmittedInputs, [...(owner.strokeRateUnresolvedInputs ?? []), ...owner.changed]);

  owner.changed.clear();

  for (const metric of ['power', 'pace'] as const) if (owner[rollingTailFields[metric]] && !currentRollingEvidence(activity, metric, owner))
    owner[rollingTailFields[metric]] = undefined;

  for (const lap of activity.getLaps()) {
    settleRowDateBounds(activity, lap);

    if (hasGeneratedLapSupport(lap)) recordAppliedRowBounds(activity, lap);
    else forgetAppliedRowBounds(lap);
  }

  recordTimerCalculation(activity, support ?? activityTimerSupportKey(activity));
}

/** Whole-event summary authority has the former activity window as its scope. */
export function invalidateCroppedParentSummaries(activity: ActivityInterface, retainedTypes: ReadonlySet<string>): void {
  for (const event of parents(activity)) {
    for (const type of event.getStats().keys()) if (!retainedTypes.has(type)) event.removeStat(type);
    event.powerCurve = undefined;
    eventStale.set(event, true);
  }
}

/** Whole-recording transfer installs independent source timing even if no
 * timer marker or stream changed. Refresh the generated parent timing too. */
export function invalidateTransferredParentTiming(activity: ActivityInterface): void {
  for (const event of parents(activity)) {
    removeGeneratedTiming(event);
    eventStale.set(event, true);
  }
}

/** Event aggregation is explicit, preserving independently supplied summary objects. */
export function refreshParentEvents(activity: ActivityInterface, generate: (event: EventInterface) => void): void {
  for (const event of parents(activity)) {
    if (event.getActivities().some(hasStaleCalculations)) continue;
    generate(event);
  }
}

/** Serializable ownership is independent of cached evaluations and private parser calibration. */
export interface ActivityCalculationStateJSON {
  initialized: boolean;
  stale: boolean;
  changed: string[];
  generatedStreams: string[];
  /** Applied geographic policy and its independently generated output families. */
  geographic?: { policy: GeographicSmoothing; outputs: string[] };
  /** Independent counter-source assessment and any dependent speed ownership. */
  counterMovement?: CounterMovementAssociation;
  /** Prior support is retained only when an unsupported direct timer mutation is pending. */
  pendingTimerSupport?: string;
  /** Former elapsed window and Date association of pending timer or Date edits.
   * Independent invalidation remains stale even if the Date edit is undone. */
  pendingRecordingBounds?: AppliedRecordingWindow & { independentlyStale?: true };
  /** Applied scoring time awaiting timing reconciliation or restoration of the calculated score's method. */
  pendingScoringDuration?: { seconds: number; nativeMs?: number; independentlyStale?: true };
  /** Known calculated pair after only one matching field has been published. */
  pendingScoreAttachment?: { field: 'score' | 'method'; score: number; method: TrainingStressScoreMethodType; seconds: number; nativeMs?: number };
  /** Only otherwise eligible shifted windows of a generated normalized power. */
  powerRollingTails?: (RecordingWindow & { scheduledEnd: number })[];
  /** Eligible shifted windows of a generated running-pace score, including known empty support. */
  paceRollingTails?: (RecordingWindow & { scheduledEnd: number })[];
  /** Omitted or historically unresolved input types needed for pace support, independent of the saved score method. */
  paceOmittedInputs?: string[];
  /** Known competing original rate recordings: an empty list retains both inputs; otherwise these inputs were omitted by selection. */
  strokeRateOmittedInputs?: string[];
  /** Omitted competing inputs still required after a calculation under another sport. */
  strokeRateUnresolvedInputs?: string[];
  /** Public heuristic policy of an owned pace or MET score awaiting recalculation. */
  appliedPaceFallbacks?: boolean;
  /** Grade source used by the retained library-generated adjusted outputs. */
  gradeAdjustmentSource?: 'terrain' | 'supplied';
  /** Preferred recording of retained generated grade fields when the mean proof cannot carry it. */
  gradeSummarySource?: string | null;
  /** Independent smooth heights or original path used for generated altitude summaries. */
  altitudeSummarySource?: 'counter' | 'coordinates' | 'supplied-smooth' | 'generated-smooth';
  /** Height mean source association when numerical evidence cannot be retained. */
  altitudeMeanSource?: { readonly altitudeProfile: NonNullable<NativeAggregationEvidence['altitudeProfile']>; readonly recordings: readonly EvidenceRecordingRevision[] };
  /** Original percentage recording used for the retained generated balance summaries. */
  powerBalanceSource?: string;
  /** Competing original percentage recording omitted by selection. */
  powerBalanceOmittedInput?: OmittedBalanceInput;
  /** Original file had independent lap speed summaries and no movement stream. */
  summaryOnlySpeed?: true;
  /** Independent recording sources of current generated movement results. */
  movementSources?: string[];
  /** Current attached lap origin or original source of a transferred generated moving duration. */
  movingTimeSource?: string;
}

export interface SuuntoHeartRateSelectionJSON {
  selected: boolean;
  boundary: ImportedHeartRateBoundary;
}

export function activityCalculationStateToJSON(activity: ActivityInterface, streams?: readonly StreamJSONInterface[]): ActivityCalculationStateJSON | undefined {
  const owner = states.get(activity);

  if (!owner) return undefined;

  const scoreDuration = pendingScoringDurationChange(activity, owner, false);

  const priorScore = scoreAwaitingMethod(activity) ? owner.appliedScoringDuration :
    scoreDuration?.stored && calculatedScorePresent(activity) && scoreDurationAffectsMethod(activity, scoreDuration) ? scoreDuration.stored : undefined;

  const pendingScore = priorScore && priorScore.seconds > 0 ? priorScore : undefined;
  const pendingAttachment = currentScoreAttachment(activity, owner);

  // A cache-only timer association need not be persisted in an activity
  // without generated results or other calculation ownership.
  const dormant = !owner.initialized && !owner.stale && !owner.changed.size && !owner.generatedStreams.size && !owner.paceOmittedInputs?.length && owner.strokeRateOmittedInputs === undefined &&
    (owner.lastTimerSupport === undefined || !owner.movement && !owner.summaryOnlySpeed &&
      [...generatedStatOwnership(activity)?.keys() ?? []].every(type => independentMovementConversion(activity, type)));

  if (dormant && !pendingScore && !pendingAttachment && (owner.lastTimerSupport === undefined || !calculationEvidence(activity))) return undefined;

  const prior = owner.lastTimerSupport;
  const priorDates = prior?.bounds.dateAssociation;

  // A relative clock can be unchanged even though its absolute origin moved.
  // Pending lap coordinates still belong to the previous Date association.
  const pendingRowOrigin = priorDates && priorDates.dateStart !== +activity.startDate &&
    activity.getLaps().some(lap => pendingLapRecordingBounds(activity, lap)?.activityDateStart === priorDates.dateStart);

  const pending = pendingTimerSupport(activity, owner) ?? (pendingRowOrigin ? prior : undefined);

  if (dormant && !pending && !pendingScore && !pendingAttachment) return undefined;

  const json: ActivityCalculationStateJSON = { initialized: owner.initialized, stale: staleCalculationState(activity, owner) || pending !== undefined || pendingScore !== undefined && scoreDuration?.stored !== undefined,
    changed: Array.from(owner.changed), generatedStreams: Array.from(owner.generatedStreams) };

  const ownership = owner.movement && reconcileMovementOwnership(owner.movement, {
    families: generatedMovementFamilies(activity, owner), independent: declaredIndependentInputs(owner.movement),
    actualInputs: independentMovementInputs(activity.getAllStreams(), owner.generatedStreams), summaryOnlySpeed: owner.summaryOnlySpeed
  });

  const counter = counterMovementForWire(ownership);

  if (streams && counter) json.counterMovement = counterMovementAssociation(streams, counter, owner.generatedStreams);

  const adjustmentSource = currentGradeAdjustmentSource(activity);

  if (adjustmentSource) json.gradeAdjustmentSource = adjustmentSource;
  const gradeSource = currentGradeSummarySource(activity);
  const gradeStreams: readonly { type: string }[] = streams?.filter(stream => stream.role === undefined) ?? activity.getAllStreams();
  const inferredGrade = historicalGradeSummaryRecording(activity, gradeStreams)?.type;

  if (gradeSource !== undefined && !gradeMeanRecording(activity) && (gradeSource === null ? inferredGrade !== undefined : inferredGrade !== gradeSource))
    json.gradeSummarySource = gradeSource;

  if (owner.altitudeSummarySource && (owner.stale || owner.generatedStreams.has(DataAltitudeSmooth.type) || hasGeneratedAltitudeSummary(activity)))
    json.altitudeSummarySource = owner.altitudeSummarySource;

  const altitudeMeanSource = altitudeMeanSourceAssociation(activity);

  if (altitudeMeanSource) json.altitudeMeanSource = { altitudeProfile: altitudeMeanSource.altitudeProfile, recordings: altitudeMeanSource.recordings.map(recording => ({ ...recording })) };
  const balanceSource = currentPowerBalanceSource(activity);

  if (balanceSource) {
    json.powerBalanceSource = balanceSource;
    const omitted = omittedPowerBalanceInput(activity);

    if (omitted) json.powerBalanceOmittedInput = { ...omitted };
  }

  if (owner.summaryOnlySpeed) json.summaryOnlySpeed = true;

  if (owner.strokeRateOmittedInputs !== undefined) json.strokeRateOmittedInputs = [...owner.strokeRateOmittedInputs];

  if (owner.strokeRateOmittedInputs?.length) {
    const unresolvedRateSources = new Set(owner.strokeRateUnresolvedInputs);

    for (const target of [activity, ...activity.getLaps()]) for (const proof of omittedStrokeRateSupport(target) ?? []) {
      if (proof.fields.some(type => !proof.retained?.includes(type) || !isGeneratedStat(target, type))) unresolvedRateSources.add(proof.source);
    }

    if (unresolvedRateSources.size) json.strokeRateUnresolvedInputs = competingStrokeRateInputs.filter(type => unresolvedRateSources.has(type));
  }

  const independent = declaredIndependentInputs(ownership);

  if (independent.size) json.movementSources = [...independent];

  const movingMethod = isGeneratedStat(activity, DataMovingTime.type) ? generatedStatOwnership(activity)?.get(DataMovingTime.type)?.method : undefined;
  const movingSource = movingMethod === 'laps' || movingMethod === 'attached-laps' || movingMethod === 'recording-laps' ? movingMethod : ownsMovementSource(ownership, DataMovingTime.type);

  if (movingSource) json.movingTimeSource = movingSource;

  if (pendingAttachment) json.pendingScoreAttachment = { ...pendingAttachment };

  if (pendingScore) {
    const journal = currentEdit();
    json.pendingScoringDuration = { ...pendingScore };

    if (owner.stale || journal?.activity === activity && journal.changes.size > 0) json.pendingScoringDuration.independentlyStale = true;
  }

  if (pending !== undefined) {
    json.pendingTimerSupport = pending.key;

    if (pending.knownBounds) {
      json.pendingRecordingBounds = copyAppliedDateWindow(pending.bounds);
      const journal = currentEdit();

      if (owner.stale || journal?.activity === activity && journal.changes.size > 0) json.pendingRecordingBounds.independentlyStale = true;
    }
  }

  const powerTails = currentRollingTails(activity, 'power', owner), pace = currentRollingEvidence(activity, 'pace', owner);

  if (powerTails && (powerTails.length || !activity.getAllStreams().some(stream => stream.type === DataPower.type)))
    json.powerRollingTails = powerTails.map(tail => ({ ...tail }));

  if (pace?.windows) json.paceRollingTails = pace.windows.map(tail => ({ ...tail }));

  const omitted = omittedPaceInputs(activity);

  // An empty list identifies a known complete selection of a generated pace
  // score even when earlier payloads with the same types had uncertain omissions.
  if (omitted.length || pace?.inputs && activity.parseOptions.streams.includeTypes?.length && missingPaceInputs(activity, runningPaceInputTypes).length)
    json.paceOmittedInputs = omitted;

  if (pacePolicyScorePresent(activity) && pendingPacePolicy(activity, owner)) json.appliedPaceFallbacks = owner.appliedPaceFallbacks;

  if (ownership?.policy) {
    const outputs = geographicFamilies(ownership);

    if (outputs.length) json.geographic = { policy: ownership.policy, outputs };
  }

  return json;
}

export function suuntoHeartRateSelectionToJSON(activity: ActivityInterface): SuuntoHeartRateSelectionJSON | undefined {
  const owner = states.get(activity);

  if (owner?.rrHeartRateSelected === undefined || !owner.heartRateBoundary) return undefined;

  const boundary = owner.heartRateBoundary;

  return { selected: owner.rrHeartRateSelected, boundary: { ...boundary, closing: boundary.closing && { ...boundary.closing } } };
}

/** Display reconstruction uses the ownership of hydrated streams before
 * reproducible unit streams are rebuilt. Final restoration validates membership. */
export function restoreGeneratedActivityStreamOwnership(activity: ActivityInterface, generated: readonly string[], allowMissing: boolean): ReadonlySet<string> {
  const streams = activity.getAllStreams(), available = new Set(streams.map(stream => stream.type));

  if (!allowMissing && generated.some(type => !available.has(type))) throw new RangeError('Native generated stream has no corresponding recording');
  const selected = new Set(generated.filter(type => available.has(type)));

  for (const stream of streams) if (selected.has(stream.type)) markGeneratedGrid(stream);
  state(activity).generatedStreams = selected;

  return available;
}

function sameRollingTails(actual: readonly RollingTailWindow[], declared: readonly RollingTailWindow[]): boolean {
  return actual.length === declared.length && actual.every((tail, index) => {
    const expected = declared[index];

    return tail.start === expected.start && tail.end === expected.end && tail.scheduledEnd === expected.scheduledEnd;
  });
}

type AppliedRollingSupport = ReturnType<typeof readAppliedTimerSupport> & { bounds: RecordingWindow };

/** Restore sparse rolling evidence. Full recordings normally need no empty
 * marker, while a genuine selection can derive it from its available input. */
function restorePowerRollingTails(activity: ActivityInterface, json: ActivityCalculationStateJSON, streams: readonly StreamJSONInterface[] | undefined,
  hasPower: boolean, summaryOnly: boolean, applied?: AppliedRollingSupport): PowerIntervals | undefined {
  const generated = isGeneratedStat(activity, DataPowerNormalized.type), declared = json.powerRollingTails;

  if (declared && !generated) throw new RangeError('Native rolling power evidence requires generated normalized power');

  if (!generated) return;

  const omitted = !hasPower ? streams?.find(stream => stream.type === DataPower.type && stream.role === undefined) : undefined;
  let actual: RollingTailWindow[] | undefined, power: PowerIntervals | undefined;

  if (omitted || hasPower && (summaryOnly || declared !== undefined)) {
    power = powerIntervals(activity, omitted ? Stream.fromNativeJSON(omitted) : undefined, applied);
    const inherited = inheritedTimerStops(power.timing.sourceTiming, power.bounds).sort((a, b) => a - b);
    actual = rollingTailWindows(power.timing.intervals, inherited);

    if (declared && !sameRollingTails(actual, declared)) throw new RangeError('Invalid native rolling power evidence');
  }

  const tails = declared ?? actual;

  if (tails) recordRollingTails(activity, 'power', tails);

  return power;
}

/** Selection can omit any of the pace inputs. Validate a known full original
 * from its actual streams and retain detached proof without guessing terrain. */
function restorePaceRollingTails(activity: ActivityInterface, json: ActivityCalculationStateJSON, streams: readonly StreamJSONInterface[] | undefined,
  summaryOnly: boolean, appliedTimer?: AppliedRollingSupport): void {
  const generated = ownsRollingStat(activity, 'pace'), declared = json.paceRollingTails, omitted = json.paceOmittedInputs;
  const dependent = pacePolicyScorePresent(activity);
  const requested = requestedPaceFallbacks(activity), applied = json.appliedPaceFallbacks ?? requested;

  if (declared !== undefined && !generated) throw new RangeError('Native rolling pace evidence requires generated pace score');

  if (omitted !== undefined && !generated && !omitted.length) throw new RangeError('Invalid native omitted pace input');

  if (json.appliedPaceFallbacks !== undefined && (!dependent || !json.stale || applied === requested))
    throw new RangeError('Invalid native applied pace fallback policy');

  if (dependent) state(activity).appliedPaceFallbacks = applied;
  const present = runningPaceInputTypes.filter(type => streams?.some(stream => stream.type === type && stream.role === undefined));

  if (omitted?.some(type => present.includes(type))) throw new RangeError('Invalid native omitted pace input');

  if (omitted?.length) rememberPaceOmissions(state(activity), omitted);

  if (!generated) return;
  recordPaceCalibration(activity);

  if (declared?.length && !validPaceRollingTails(activity, declared, appliedTimer)) throw new RangeError('Invalid native rolling pace evidence');

  // Old partial payloads cannot establish which otherwise eligible inputs
  // were omitted. Keep their unresolved input scope conservative.
  const unknownScope = !present.includes(DataSpeed.type) || !!activity.parseOptions.streams.includeTypes?.length;
  let inputs = streams && omitted !== undefined ? [...present, ...omitted] : unknownScope ? runningPaceInputTypes : present;

  if (!inputs.includes(DataSpeed.type)) throw new RangeError('Invalid native omitted pace input');
  let actual: RollingTailWindow[] | undefined;

  if (streams && present.includes(DataSpeed.type) && (summaryOnly || declared !== undefined)) {
    const prepared = prepareRunningPaceSupport(activity, undefined, { streams: paceInputRecordings(activity, streams), allowFlat: applied, applied: appliedTimer });
    const missing = inputs.filter(type => !present.includes(type));

    if (prepared && !hasUnresolvedPaceInputs(prepared, missing)) {
      const pace = excludeRunningPaceSupport(prepared);
      actual = rollingTailWindows(pace.intervals, pace.inheritedStops);
      inputs = pace.inputs;

      if (declared && !sameRollingTails(actual, declared)) throw new RangeError('Invalid native rolling pace evidence');
    } else if (prepared && declared?.length && !rollingTailsWithinMeasurementSupport(declared, prepared.timing.intervals,
      inheritedTimerStops(prepared.timing.sourceTiming, prepared.bounds).sort((a, b) => a - b))) throw new RangeError('Invalid native rolling pace evidence');
  }

  recordRollingTails(activity, 'pace', declared ?? actual, inputs);
}

/** Complete earlier recordings establish their available altitude inputs. An
 * already detached historical recording cannot recover a missing association. */
function historicalAltitudeSummarySource(activity: ActivityInterface, json: ActivityCalculationStateJSON,
  streams?: readonly StreamJSONInterface[]): AltitudeSummarySource | undefined {
  if (!streams || !hasGeneratedAltitudeSummary(activity)) return undefined;
  const inputs = [DataAltitude.type, DataAltitudeSmooth.type, ...altitudeSummarySourceInputs('counter'), ...altitudeSummarySourceInputs('coordinates')];

  if (json.stale && (json.changed.some(type => inputs.includes(type)) || !json.changed.length && !json.pendingTimerSupport)) return undefined;
  const types = new Set(streams.flatMap(stream => stream.role === undefined ? [stream.type] : []));

  if (!types.has(DataAltitudeSmooth.type)) return undefined;

  if (!json.generatedStreams.includes(DataAltitudeSmooth.type)) return 'supplied-smooth';

  const scope = activity.parseOptions.streams.includeTypes;

  if (!types.has(DataAltitude.type) || scope?.length && inputs.some(type => !scope.includes(type))) return undefined;
  const counter = types.has(DataDistance.type), coordinates = types.has(DataLatitudeDegrees.type) && types.has(DataLongitudeDegrees.type);

  if (counter && !coordinates) return 'counter';

  if (coordinates && (!counter || json.counterMovement?.kind === 'geographic' || json.generatedStreams.includes(DataDistance.type))) return 'coordinates';

  return counter && json.counterMovement?.kind === 'counter' ? 'counter' : undefined;
}

/** Older complete recordings identify their adjustment grade before selection
 * can hide it. A generated legacy intermediate must also reproduce the saved
 * adjustment before establishing its role. */
function historicalGradeAdjustmentSource(activity: ActivityInterface, json: ActivityCalculationStateJSON,
  streams?: readonly StreamJSONInterface[]): ActivityState['gradeAdjustmentSource'] {
  if (!streams || !json.generatedStreams.includes(DataGradeAdjustedSpeed.type)) return undefined;
  const required = [DataSpeed.type, DataGradeSmooth.type, DataGradeAdjustedSpeed.type];
  const scope = activity.parseOptions.streams.includeTypes;

  if (scope?.length && required.some(type => !scope.includes(type))) return undefined;

  const source = (type: string) => streams.find(stream => stream.role === undefined && stream.type === type);
  const speed = source(DataSpeed.type), smooth = source(DataGradeSmooth.type), adjusted = source(DataGradeAdjustedSpeed.type);

  if (!speed || !smooth || !adjusted) return undefined;
  const gradeAdjustmentSource = json.generatedStreams.includes(DataGradeSmooth.type) ? 'terrain' : 'supplied';

  // A pending unrelated source edit does not retire the earlier grade role.
  // Unknown stale state or an actual movement/adjustment change cannot prove it.
  if (json.stale || json.changed.length) {
    // Earlier invalidation journals included retired generated unit summaries
    // even when the underlying recording itself had not changed.
    const changed = new Set(json.changed.filter(type => !movementFamilyOfSummary(type) || movementFamilyOfStream(type)));

    if (!changed.size || changed.has(DataTimerTime.type) || json.pendingTimerSupport !== undefined) return undefined;
    const affected = affectedStreamAndStatTypes(changed).types;
    const generatedStreams = new Set(json.generatedStreams);

    if (gradeAdjustedInputsChanged({ generatedStreams, gradeAdjustmentSource }, { changed, affected, attached: new Set(required) })) return undefined;
  }

  if (gradeAdjustmentSource === 'supplied') return gradeAdjustmentSource;

  if (smooth.recording?.kind !== 'grid' || adjusted.recording?.kind !== 'grid') return undefined;
  const originals = activity.getAllStreams();
  const recording = (wire: StreamJSONInterface) => originals.find(stream => stream.type === wire.type) ?? Stream.fromNativeJSON(wire);
  const replay = adjustedSpeedFromGrade(recording(speed), recording(smooth));

  return sameGrid(recording(adjusted).getData(), replay.getData()) ? 'terrain' : undefined;
}

function requireFormerScoringClock(activity: ActivityInterface, prior: ScoringDuration, json?: ActivityCalculationStateJSON, applied?: AppliedRecordingWindow): void {
  if (prior.nativeMs === undefined) return;
  const bounds = applied ?? recordingTimeline(activity);
  const elapsedMs = shiftRecordingTime(bounds.end, -bounds.start);
  const active = json?.pendingTimerSupport !== undefined ? readAppliedTimerSupport(json.pendingTimerSupport).active : activeRecordingSegments(activity);

  if (prior.nativeMs !== elapsedMs && prior.nativeMs !== activeRecordingDurationMs(active)) throw new RangeError('Invalid native pending scoring clock');
}

function restoreScoreAttachment(activity: ActivityInterface, json: ActivityCalculationStateJSON, applied?: AppliedRecordingWindow): void {
  const attachment = json.pendingScoreAttachment;

  if (!attachment) return;
  const { field, score, method, seconds, nativeMs } = attachment;
  const type = attachmentFieldType(field);

  if (isGeneratedStat(activity, type) || activity.getStat(type)?.getValue() !== attachment[field]) throw new RangeError('Invalid native pending score attachment');
  requireFormerScoringClock(activity, attachment, json, applied);
  state(activity).pendingScoreAttachment = { field, score, method, seconds, ...(nativeMs !== undefined && { nativeMs }) };
}

function restoreAppliedScoringDuration(activity: ActivityInterface, json?: ActivityCalculationStateJSON, applied?: AppliedRecordingWindow): void {
  const pending = json?.pendingScoringDuration;

  const calculated = calculatedScorePresent(activity);

  if (!calculated && !(pending && scoreAwaitingMethod(activity))) {
    if (pending !== undefined) throw new RangeError('Pending scoring duration requires a calculated score');

    return;
  }

  const current = resolvedScoringTiming(activity);

  if (pending) {
    const prior: ScoringDuration = { seconds: pending.seconds, ...(pending.nativeMs !== undefined && { nativeMs: pending.nativeMs }) };

    const unchanged = sameScoringDuration(prior, current);

    if (calculated && (unchanged || !scoreDurationAffectsMethod(activity, { stored: prior, current })) ||
      !json?.stale && (!unchanged || pending.independentlyStale)) throw new RangeError('Invalid native pending scoring duration');

    requireFormerScoringClock(activity, prior, json, applied);

    state(activity).appliedScoringDuration = prior;

    return;
  }

  // Earlier writers retained the former recording clock but did not record
  // a prior independent scoring-duration authority which had been replaced.
  state(activity).appliedScoringDuration = applied && json?.pendingTimerSupport !== undefined ? resolvedScoringTiming(activity,
    activeRecordingDurationMs(readAppliedTimerSupport(json.pendingTimerSupport).active), shiftRecordingTime(applied.end, -applied.start)) : current;
}

export function restoreActivityCalculationState(activity: ActivityInterface, json: ActivityCalculationStateJSON | undefined, streams: readonly StreamJSONInterface[] | undefined, summaryOnly = false): PowerIntervals | undefined {
  const fieldSources = new Set<string>();

  for (const target of [activity, ...activity.getLaps()]) {
    for (const field of omittedStrokeRateSupport(target) ?? []) {
      if (!json?.strokeRateOmittedInputs?.includes(field.source)) throw new RangeError('Invalid native omitted stroke-rate field');
      fieldSources.add(field.source);
    }
  }

  if (!json) {
    if (summaryOnly && streams) recordIndependentMovementSources(activity, streams.filter(stream => stream.role === undefined && !activity.getAllStreams().some(item => item.type === stream.type)).map(stream => stream.type));

    if (hasCalculatedState(activity)) recordTimerCalculation(activity, activityTimerSupportKey(activity));

    if (hasGeneratedGradeSummary(activity)) recordGradeSummarySource(activity,
      resolveGradeSummarySource(activity, gradeMeanRecording(activity), streams?.filter(stream => stream.role === undefined) ?? []));
    restoreAppliedScoringDuration(activity);

    return;
  }

  const owner = state(activity);
  owner.initialized = json.initialized;
  // Pending timing and public pace policy edits remain independently
  // reversible unless another change already made the calculation stale.

  const independentlyStale = json.pendingRecordingBounds || json.pendingScoringDuration ?
    json.pendingRecordingBounds?.independentlyStale === true || json.pendingScoringDuration?.independentlyStale === true : json.appliedPaceFallbacks === undefined;

  owner.stale = json.stale && (json.changed.length > 0 || independentlyStale);
  owner.changed = new Set(json.changed);

  if (json.strokeRateOmittedInputs !== undefined) {
    const present = new Set(streams?.filter(stream => stream.role === undefined).map(stream => stream.type));

    if (json.strokeRateOmittedInputs.some(type => present.has(type)) || competingStrokeRateInputs.some(type => !present.has(type) && !json.strokeRateOmittedInputs!.includes(type)))
      throw new RangeError('Invalid native omitted stroke-rate input');
    rememberStrokeRateOmissions(activity, json.strokeRateOmittedInputs, json.strokeRateUnresolvedInputs?.filter(type => !fieldSources.has(type)));
  }


  if (json.altitudeSummarySource && (json.altitudeSummarySource === 'supplied-smooth' && json.generatedStreams.includes(DataAltitudeSmooth.type) ||
    !json.stale && !json.generatedStreams.includes(DataAltitudeSmooth.type) && !hasGeneratedAltitudeSummary(activity)))
    throw new RangeError('Invalid native altitude summary source');

  owner.altitudeSummarySource = json.altitudeSummarySource ?? historicalAltitudeSummarySource(activity, json, streams);
  const gradeProof = gradeMeanRecording(activity), gradeStreams = streams?.filter(stream => stream.role === undefined) ?? [];
  const declaredGrade = json.gradeSummarySource, generatedGrade = hasGeneratedGradeSummary(activity);
  const knownGrade = gradeProof ?? declaredGrade;

  if (declaredGrade !== undefined && (!generatedGrade || gradeProof && gradeProof !== declaredGrade) ||
    knownGrade !== undefined && gradeSummaryRecording(gradeStreams)?.type === DataGradeSmooth.type && knownGrade !== DataGradeSmooth.type)
    throw new RangeError('Invalid native grade summary source');
  owner.gradeSummarySource = generatedGrade ? resolveGradeSummarySource(activity, knownGrade, gradeStreams) : undefined;

  if (json.powerBalanceSource !== undefined) {
    if (!powerBalanceSummaryTypes.includes(json.powerBalanceSource) || hasIndependentPowerBalanceSummary(activity) ||
      !generatedPowerBalanceSummaryTypes(activity).length && (!json.stale || !powerBalanceSummaryTypes.some(type => json.changed.includes(type))))
      throw new RangeError('Invalid native power balance source');
    owner.powerBalanceSource = json.powerBalanceSource;

    if (json.powerBalanceOmittedInput !== undefined) {
      const omitted = json.powerBalanceOmittedInput;
      const bounds = recordingTimeline(activity);

      if (streams?.some(stream => stream.role === undefined && stream.type === omitted.type) ||
        !json.pendingTimerSupport && (omitted.start < bounds.start || omitted.end > bounds.end))
        throw new RangeError('Invalid native omitted power balance input');
      owner.powerBalanceOmittedInput = { ...omitted };
    }
  }

  const clock = recordingTimeline(activity);
  const applied = json.pendingTimerSupport === undefined ? undefined : appliedRecordingWindow(json.pendingTimerSupport, clock, json.pendingRecordingBounds);

  recordTimerCalculation(activity, json.pendingTimerSupport ?? activityTimerSupportKey(activity), applied, json.pendingTimerSupport === undefined || json.pendingRecordingBounds !== undefined);

  if (applied) restoreAppliedDateWindow(activity, applied);
  const available = restoreGeneratedActivityStreamOwnership(activity, json.generatedStreams, summaryOnly);
  const rolling = applied && json.pendingTimerSupport !== undefined ? { ...readAppliedTimerSupport(json.pendingTimerSupport), bounds: applied } : undefined;

  const power = restorePowerRollingTails(activity, json, streams, available.has(DataPower.type), summaryOnly, rolling);
  restorePaceRollingTails(activity, json, streams, summaryOnly, rolling);

  if (json.gradeAdjustmentSource !== undefined) {
    if (!json.generatedStreams.some(isGradeAdjustedOutput) && !hasRecordingDerivedAdjustment(activity, owner)) throw new RangeError('Invalid native grade adjustment source');
    owner.gradeAdjustmentSource = json.gradeAdjustmentSource;
  } else owner.gradeAdjustmentSource = historicalGradeAdjustmentSource(activity, json, streams);

  const declaredCounter = json.counterMovement && validateCounterMovementAssociation(streams ?? [], json.counterMovement, new Set(json.generatedStreams), streams === undefined);

  if (json.movingTimeSource !== undefined) {
    if (!isGeneratedStat(activity, DataMovingTime.type) || ![DataSpeed.type, DataDistance.type, 'coordinates', 'laps', 'attached-laps', 'recording-laps'].includes(json.movingTimeSource))
      throw new RangeError('Invalid native moving-time source association');

    if (json.movingTimeSource === 'laps' || json.movingTimeSource === 'attached-laps' || json.movingTimeSource === 'recording-laps') {
      const stat = activity.getStat<number>(DataMovingTime.type)!;
      const value = stat.getValue();

      if (!Number.isFinite(value) || value < 0) throw new RangeError('Invalid native moving-time source association');
      markGeneratedStat(activity, DataMovingTime.type, stat, json.movingTimeSource);
    } else assignMovementSource(owner, DataMovingTime.type, json.movingTimeSource);
  } else if (isGeneratedStat(activity, DataMovingTime.type)) {
    const summary = currentLapMovingSummary(activity);
    const method = summary && lapMovingMethod(summary);

    // Older payloads can establish a current complete local aggregate from
    // their retained rows. An incomplete history cannot establish its origin.
    if (method) markGeneratedStat(activity, DataMovingTime.type, activity.getStat(DataMovingTime.type)!, method);
  }

  const families = generatedMovementFamilies(activity, owner);
  const inferred = appliedGeographicPolicy(activity, owner.generatedStreams);

  const canAssessCounter = () => [DataDistance.type, DataLatitudeDegrees.type, DataLongitudeDegrees.type].every(type =>
    activity.getAllStreams().some(stream => stream.type === type && hasNativeRecording(stream)));

  if (!!json.geographic?.outputs.includes(DataMovingTime.type) !== (json.movingTimeSource === 'coordinates')) throw new RangeError('Invalid native moving-time source association');

  if (json.geographic && (inferred && (json.geographic.policy !== inferred.policy || inferred.outputs.some(type => !json.geographic!.outputs.includes(type))) ||
    json.geographic.outputs.some(type => available.has(type) && !owner.generatedStreams.has(type) &&
      !(type === DataDistance.type && families.has(type) && (declaredCounter?.kind === 'geographic' || !declaredCounter && canAssessCounter()))))) throw new RangeError('Invalid native geographic calculation association');

  restoreGeographicSources(owner, json.geographic ?? inferred);
  const speed = activity.getAllStreams().find(stream => stream.type === DataSpeed.type);
  const speedSource = speed && isNativeStream(speed) && owner.generatedStreams.has(DataSpeed.type) ? speed.getNativeTimingEvidence()?.sourceId : undefined;

  const inferredCounter = speedSource === 'calculated:cumulative-distance' ? 'counter-speed' :
    speedSource?.startsWith('calculated:geographic-speed:counter-fallback') && geographicStreamPolicy(speedSource) !== undefined ? 'geographic' : undefined;

  if (declaredCounter && inferredCounter && declaredCounter.kind !== inferredCounter || declaredCounter?.kind === 'counter-speed' && speed && !inferredCounter)
    throw new RangeError('Invalid native counter movement association');

  if (!declaredCounter && inferredCounter === 'geographic' && !canAssessCounter()) throw new RangeError('Missing native counter movement association');
  const counter = declaredCounter ?? (inferredCounter === 'counter-speed' ? { kind: inferredCounter } : undefined);
  const sources = new Map(owner.movement?.sources);

  if (counter?.kind === 'counter-speed' && !sources.has(DataSpeed.type)) sources.set(DataSpeed.type, DataDistance.type);

  const actualInputs = independentMovementInputs(activity.getAllStreams(), owner.generatedStreams);
  const independent = new Set(actualInputs);

  for (const type of json.movementSources ?? []) {
    if (!movementFamilies.includes(type)) throw new RangeError('Invalid native movement source');
    independent.add(type);
  }

  const originalTypes = streams === undefined ? json.counterMovement?.inputs.map(input => input.type) ?? [] : streams.filter(stream => stream.role === undefined).map(stream => stream.type);

  for (const type of originalTypes) if (movementFamilies.includes(type) && !json.generatedStreams.includes(type)) {
    actualInputs.add(type);
    independent.add(type);
  }

  owner.movement = reconcileMovementOwnership({ ...owner.movement, sources, counter: counter && { kind: counter.kind === 'geographic' ? 'geographic' : 'counter', retained: counter.retained } }, { families, independent, actualInputs, summaryOnlySpeed: json.summaryOnlySpeed });
  owner.summaryOnlySpeed = json.summaryOnlySpeed;
  restoreAppliedScoringDuration(activity, json, applied);
  restoreScoreAttachment(activity, json, applied);
  recordRetainedEvidenceSupport(activity);

  return power;
}

export function restoreEventStaleState(event: EventInterface, stale: boolean): void {
  eventStale.set(event, stale);
}
