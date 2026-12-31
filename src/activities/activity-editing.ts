import {
  forgetAppliedRowBounds, recordAppliedRowBounds, recordingRowBounds, recordingTimeline,
  restoreAppliedDateWindow, settleRowDateBounds
} from './activity-recording-timeline';
import { explicitMeasurementBounds, shiftRecordingTime } from '../streams/recording-clock';
import type { RecordingTransform, RecordingWindow } from '../streams/recording-transform';
import type { ActivityInterface } from './activity.interface';
import {
  readActivityState, ensureActivityState, snapshotActivityState, isGeneratedActivityStream,
  type ActivityState, type ImportedHeartRateBoundary, type OmittedBalanceInput
} from './activity-calculation-state';
import type { EventInterface } from '../events/event.interface';
import type { StatsClassInterface } from '../stats/stats.class.interface';
import type { DurationClassInterface } from '../duration/duration.class.interface';
import { DataPowerCurve, type DataPowerCurvePoint } from '../data/data.power-curve';
import { DataPower } from '../data/data.power';
import { DataPowerNormalized } from '../data/data.power-normalized';
import { DataPowerIntensityFactor } from '../data/data.power-intensity-factor';
import { hasUnresolvedPaceInputs, runningPaceSupport, runningPaceInputTypes } from '../events/utilities/native-running-pace';
import {
  currentRollingEvidence, recordRollingTails, rememberPaceOmissions, omittedPaceInputs, missingPaceInputs,
  clearRollingTails, retireObsoleteRollingTails
} from './activity-rolling-evidence';
import { awaitsUnitConversion, isDetachedSparseAdjustedPaceConversion, matchesUnitConversionParent, replayUnitFromParent, unitConversionParent } from '../events/utilities/activity-unit-streams';
import type { DataInterface } from '../data/data.interface';
import type { StreamInterface } from '../streams/stream.interface';
import { hasNativeRecording, isInternalStream } from '../streams/stream-views';
import type { GeographicSmoothing } from './activity-parsing-options';
import { DataLatitudeDegrees } from '../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../data/data.longitude-degrees';
import { DataDistance } from '../data/data.distance';
import { DataGNSSDistance } from '../data/data.gnss-distance';
import { DataAltitude } from '../data/data.altitude';
import { DataAltitudeSmooth } from '../data/data.altitude-smooth';
import { DataGrade } from '../data/data.grade';
import { DataGradeSmooth } from '../data/data.grade-smooth';
import { DataGradeAdjustedSpeed } from '../data/data.grade-adjusted-speed';
import { DataMovingTime } from '../data/data.moving-time';
import { DataPause } from '../data/data.pause';
import { lapMovingMethod, type LapMovingSummary } from '../events/utilities/lap-moving-time';
import { DataSpeed } from '../data/data.speed';
import { DataActiveLap } from '../data/data-active-lap';
import { DataStrokeRateAvg } from '../data/data.stroke-rate-avg';
import { DataStrokeRate } from '../data/data.stroke-rate';
import { competingStrokeRateInputs } from './activity.metric-semantics';
import { ActivityTypesHelper } from './activity.types';
import {
  currentEdit, assertActivityEditOwner, runRecordingEdit, journalWeakMap, sharedWeakMap,
  streamUnitConversionParent, membershipSnapshot, watchRecording, markGeneratedGrid, EditJournal,
  type RecordingOwner
} from '../streams/recording-edits';
import { affectedStreamAndStatTypes, isAffectedGeneratedStat } from './activity-edit-dependencies';
import { getStreamDerivationRule, powerBalanceSides, powerBalanceSummaryTypes } from '../streams/stream.derivation.registry';
import {
  generatedPowerBalanceSummaryTypes, hasIndependentPowerBalanceSummary, pairedPowerEndpointAffected
} from '../events/utilities/native-power-balance';
import { activeObservation } from '../events/utilities/native-measurement-support';
import {
  altitudeSummaryTargets, detachedNativeSummaries, gradeSummarySourceChanged, hasGeneratedAltitudeSummary,
  hasUnresolvedStrokeRateSummary, isOrdinaryObservationSummarySource, nativePointSummaryDependencies,
  nativeSummarySourceName, needsAltitudeProfile, transformOmittedStrokeRateSupport,
  requireSelectedStrokeRateFields, requireCompetingStrokeRateSource
} from '../events/utilities/stream-summary-policies';
import {
  altitudeSummarySourceInputs, missingAltitudeSummarySource, type AltitudeSummarySource
} from '../events/utilities/native-altitude';
import { dependentMovementStream, isGradeAdjustedOutput, movementSummaryFields } from './activity-movement-families';
import {
  editedMovementOwnership, generatedMovementOutputs, geographicFamilies, gradeAdjustedInputsChanged,
  hasRecordingDerivedAdjustment, independentMovementConversion, independentMovementInputs,
  movementSourceDecisions, reconcileMovementOwnership, movingTimeSource, independentLapMoving,
  transferredGeneratedMovementFamilies, transferredMovementOwnership, selectedGeographicPolicy,
  appliedGeographicPolicy, restoreGeographicSources, currentGradeAdjustmentSource,
  attachedLapMovingDecision, type CroppedMovementDecision, type MovementBeforeEdit
} from './activity-movement-ownership';
import {
  trainingStressScoreEvaluations, fileActiveDuration, fileFunctionalThresholdPower,
  fileHeartRateCalibration
} from '../events/utilities/tss/tss-evaluation';
import { snapshotImportedSensorFillTimes } from '../events/utilities/imported-sensor-fill-times';
import { snapshotImportedSourceEvidence, clearStrictGnssCounterEvidence } from '../events/utilities/imported-source-evidence';
import { DataIBI } from '../data/data.ibi';
import { DataHeartRate } from '../data/data.heart-rate';
import { DataFTP } from '../data/data.ftp';
import { DataTimerTime } from '../data/data.timer-time';
import { supportsRunningPaceTrainingStressScore } from '../events/utilities/tss/tss-eligibility';
import {
  refreshGeneratedElapsedTiming, refreshReconstructedTiming, TIMING_STAT_TYPES, type ScoringDuration
} from '../events/utilities/tss/scoring-duration';
import {
  DataTrainingStressScoreMethod, TrainingStressScoreMethod, type TrainingStressScoreMethodType
} from '../data/data.training-stress-score-method';
import { canonicalRecordingType } from '../streams/activity-stream-json';
import {
  hasUnresolvedAltitudeSource, currentGradeSummarySource, invalidateCalculationEvidence,
  retireCalculationAggregations, storeGeneratedAggregation, storeConfirmedPaceExclusions,
  prepareCalculationInstructions, retireCalculatedEvidence, strokeMeanRecording,
  type ConfirmedPaceExclusion
} from './activity-calculation-evidence';
import { DataTrainingStressScore } from '../data/data.training-stress-score';
import { DataDurabilityEvidence, type DurabilityEvidenceValue } from '../data/data.durability-evidence';
import {
  DataThreeDimensionalStrainEvidence, type ThreeDimensionalStrainEvidenceValue
} from '../data/data.three-dimensional-strain-evidence';
import { activityTimeGrid } from './activity-time-grid';
import {
  activeRecordingDurationMs, activeRecordingSegments, activityTimerSupportKey, changedRecordingSupport, readAppliedTimerSupport, retainedTimerEndpoints
} from './active-recording-timeline';
import { sameGrid } from '../streams/stream-internal';
import { retireEditedTimerMetadata } from './timer-event-clock';
import {
  appliedTimerClock, elapsedClockChanged, timerSupportChange, changesTimerSupport, pendingTimerSupport,
  hasGeneratedLapSupport, pendingLapRecordingBounds, recordTimerEvaluationSupport, recordTimerCalculation,
  type RecordingClockChange, type TimerSupportChange
} from './activity-calculation-timing';
import {
  pendingPacePolicy, detachedTrainingStressMethod, matchingScoreAttachment, calculatedScorePresent,
  scoreAwaitingMethod, scoreDurationAffectsMethod, pendingScoringDurationChange, type ScoreDurationChange
} from './activity-calculation-scoring';
import { staleCalculationState, hasCalculatedState } from './activity-calculation-status';
import {
  omittedStrokeRateInputs, rememberStrokeRateOmissions, currentPowerBalanceSource,
  omittedPowerBalanceInput, reconsiderPowerBalanceSource
} from './activity-stream-metric-semantics';
import { refreshSuuntoHeartRate } from '../events/utilities/suunto-heart-rate';
import { snapshotHeartRateCoverage } from '../events/utilities/tss/hr-observation-coverage';
import {
  withGeneratedStats, generatedStatOwnership, importedTrainingStressScore, forgetGeneratedStat,
  isGeneratedStat, markGeneratedStat, removeGeneratedStat, addGeneratedStat
} from '../stats/generated-stat-ownership';

const eventParents = sharedWeakMap<ActivityInterface, readonly EventInterface[]>('activity-event-ownership');
const eventStale = sharedWeakMap<EventInterface, boolean>('event-calculation-state');
const ownerRefs = sharedWeakMap<ActivityInterface, RecordingOwner>('recording-owner-refs');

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

export function hasStaleCalculations(activity: ActivityInterface): boolean {
  const owner = readActivityState(activity);

  return staleCalculationState(activity, owner) || pendingTimerSupport(activity, owner) !== undefined || hasPendingScoringDuration(activity) ||
    activity.getLaps().some(lap => pendingLapRecordingBounds(activity, lap) !== undefined);
}

export function hasStaleEventCalculations(event: EventInterface, activities?: readonly ActivityInterface[]): boolean {
  return !!eventStale.get(event) || (activities ?? event.getActivities()).some(hasStaleCalculations);
}

/** The stored score and cached automatic/alternate evaluations have independent
 * lifetimes. A standalone evaluation can settle the cache without publishing a stat. */
export function hasPendingScoringDuration(activity: ActivityInterface, includeCachedAlternatives = true): boolean {
  if (importedTrainingStressScore(activity) !== undefined) return false;
  const owner = readActivityState(activity);
  const change = pendingScoringDurationChange(activity, owner, includeCachedAlternatives, undefined, matchingScoreAttachment(activity, owner));

  return !!change && (!!change.cached || calculatedScorePresent(activity) && scoreDurationAffectsMethod(activity, change));
}

/** An input edit retires the calculation even while its score and method
 * are being replaced independently. Current imported authority is resolved
 * when reading the summary, not when invalidating its previous calculation. */
function invalidateStoredScore(activity: ActivityInterface): void {
  const owner = ensureActivityState(activity);

  if (owner.appliedScoringDuration || owner.pendingScoreAttachment || calculatedScorePresent(activity) || trainingStressScoreEvaluations.get(activity)?.automatic.provenance === 'calculated')
    owner.changed.add(DataTrainingStressScoreMethod.type);
  owner.pendingScoreAttachment = undefined;
}

/** Recording and clock edits invalidate calculated evaluations, while an
 * independent imported score can still be resolved without those inputs. */
function invalidateTrainingStressEvaluation(activity: ActivityInterface, inputsChanged = true): void {
  const cached = trainingStressScoreEvaluations.get(activity);

  if (cached === undefined) return;
  const owner = readActivityState(activity);

  // A legacy disposal read may still expose its old evaluation, but changed
  // inputs can no longer establish a newly attached current calculated pair.
  if (inputsChanged && cached?.automatic.provenance === 'calculated' && owner?.evaluatedScoringDuration)
    owner.evaluatedScoringDuration = { ...owner.evaluatedScoringDuration, inputsChanged: true };

  if (importedTrainingStressScore(activity) === undefined) trainingStressScoreEvaluations.delete(activity);
  else if (cached && cached.automatic.provenance !== 'imported') trainingStressScoreEvaluations.set(activity, null);
}

function powerBalanceRecordingEdit(activity: ActivityInterface, changed: ReadonlySet<string>, timingChanged: boolean,
  omissionsChanged?: (range: RecordingWindow, includesEnd: boolean) => boolean) {
  const source = currentPowerBalanceSource(activity), preferred = powerBalanceSummaryTypes[0];
  const owner = ensureActivityState(activity);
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

/** Reproducing an altitude profile requires its retained summary source. */
export function unavailableAltitudeSummarySource(activity: ActivityInterface): string | undefined {
  const source = readActivityState(activity)?.altitudeSummarySource;
  const attached = new Set(activity.getAllStreams().map(stream => stream.type));

  return missingAltitudeSummarySource(source, attached) ?? (unresolvedAltitudeProfile(activity, attached) ? DataAltitudeSmooth.type : undefined);
}

function unresolvedAltitudeProfile(activity: ActivityInterface, attached: ReadonlySet<string>): boolean {
  return hasUnresolvedAltitudeSource(activity) && (!attached.has(DataAltitudeSmooth.type) || isGeneratedActivityStream(activity, DataAltitudeSmooth.type));
}

export function currentAltitudeSummarySource(activity: ActivityInterface): AltitudeSummarySource | undefined {
  return readActivityState(activity)?.altitudeSummarySource;
}

export function recordAltitudeSummarySource(activity: ActivityInterface, source?: AltitudeSummarySource): void {
  ensureActivityState(activity).altitudeSummarySource = source;
}

/** A path change owns only generated geographic outputs and their dependants.
 * Retained summaries without original coordinates cannot be recomputed. */
export function prepareGeographicCalculation(activity: ActivityInterface): GeographicSmoothing {
  const owner = ensureActivityState(activity);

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

/** Preparation may add derived values but never reports those writes as consumer edits. */
export function withCalculationPreparation<T>(activity: ActivityInterface, work: () => T): T {
  const owner = ensureActivityState(activity);
  owner.depth++;

  try {
    return work();
  } finally {
    owner.depth--;
  }
}

export function trackActivityGeneration<T>(activity: ActivityInterface, work: () => T, prepare?: () => void): T {
  const owner = ensureActivityState(activity);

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
  ensureActivityState(activity).stale = true;

  for (const event of parents(activity)) {
    if (reconstructed) removeGeneratedTiming(event);
    eventStale.set(event, true);
  }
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
      throw new RangeError(unavailableMovementSource(activity, ensureActivityState(activity)) ?? 'Changing movement support requires the original native speed');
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
  const owner = ensureActivityState(activity), adjusted = isGradeAdjustedOutput(type);
  const family = adjusted ? DataSpeed.type : type;
  const matchesAdjustment = (output: string) => family !== DataSpeed.type || isGradeAdjustedOutput(output) === adjusted;

  if (adjusted) owner.gradeAdjustmentSource = undefined;

  const streams = activity.getAllStreams();
  // Reassessing adjustment preserves conversions whose actual parent is
  // independently attached or a detached local sparse pace. Resolve ownership before removing streams.
  const independent = adjusted ? new Set(streams.flatMap(stream => !owner.generatedStreams.has(stream.type) ? [stream.type] : [])) : undefined;

  for (const stream of streams) {
    if (!owner.generatedStreams.has(stream.type) || !dependentMovementStream(family, stream.type) || !matchesAdjustment(stream.type)) continue;
    const parent = unitConversionParent(stream);
    const pending = adjusted && awaitsUnitConversion(stream);

    if (parent && (independent?.has(parent) || pending || adjusted && isDetachedSparseAdjustedPaceConversion(stream, streams))) continue;
    activity.removeStream(stream);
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

  return incoming?.changed ?? !!readActivityState(activity)?.changed.has(DataTimerTime.type);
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
  const owner = readActivityState(activity);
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
  const owner = ensureActivityState(activity);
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
  const generatedAdjustmentEdited = editedAdjustment && (generatedBefore.has(DataGradeAdjustedSpeed.type) || !!currentGradeAdjustmentSource(activity));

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

    const streams = activity.getAllStreams();

    const priorAdjustment = generatedAdjustmentEdited && owner.generatedStreams.has(DataGradeAdjustedSpeed.type) && !sourceChanges.has(DataGradeAdjustedSpeed.type) ?
      streams.find(stream => stream.type === DataGradeAdjustedSpeed.type) : undefined;

    for (const stream of streams) {
      const type = stream.type;

      if (!owner.generatedStreams.has(type)) continue;
      const parent = unitConversionParent(stream);

      // A declared conversion follows its actual parent, even when the sport
      // would generate the same unit from a competing recording. Keep the
      // old result until the final generation pass can use current inputs.
      if (parent && !changes.has(type)) {
        const parentEdited = sourceChanges.has(parent);
        const upstreamChanged = generatedBefore.has(parent) && affected.types.has(parent) && !retainedMovementStream(parent);

        // On a source edit, a divergent detached display remains authoritative
        // only if the earlier generated adjustment cannot reproduce it.
        const retireDetached = generatedAdjustmentEdited && isDetachedSparseAdjustedPaceConversion(stream, streams) &&
          (!priorAdjustment || matchesUnitConversionParent(stream, priorAdjustment));

        if (attached.has(parent) && (parentEdited || upstreamChanged) && isInternalStream(stream)) {
          stream[streamUnitConversionParent] = { parent, pending: true };
          owner.changed.add(type);
        } else if (parentEdited && !attached.has(parent) || retireDetached) activity.removeStream(stream);
        continue;
      }

      if (!affected.types.has(type) && !isAffectedGeneratedStat(type, affected)) continue;
      const retainGrade = timingChanged && (type === DataGrade.type || type === DataGradeSmooth.type) && !inputAffected.has(type) && hasNativeRecording(stream);

      if (!changes.has(type) && (retainGrade || retainedMovementStream(type))) continue;

      if (!changes.has(type)) activity.removeStream(stream);

      if (type === DataGNSSDistance.type) clearStrictGnssCounterEvidence(activity);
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
  const prior = readActivityState(activity);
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

  const owner = ensureActivityState(activity), events = parents(activity);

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
  const owner = ensureActivityState(activity), inputs = new Set([DataHeartRate.type]);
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
  const owner = ensureActivityState(activity), events = parents(activity);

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
  const owner = ensureActivityState(activity), active = activeRecordingSegments(activity);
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

/** A detached generated adjustment can keep its original intervals after a
 * timer edit. Sparse display points inside the new pause lose eligibility. */
export function retirePausedAdjustmentDisplay(activity: ActivityInterface, previousActive: readonly RecordingWindow[]): void {
  const owner = ensureActivityState(activity);

  if (!owner.generatedStreams.has(DataGradeAdjustedSpeed.type) && !currentGradeAdjustmentSource(activity)) return;
  const streams = activity.getAllStreams();
  const active = activeRecordingSegments(activity), endpoints = retainedTimerEndpoints(activity);
  const closingEnds = new Set(previousActive.flatMap(section => !activeObservation(section.end, previousActive, Infinity) ? [section.end] : []));
  const adjustment = streams.find(stream => stream.type === DataGradeAdjustedSpeed.type);

  // Only original adjusted interval endpoints can prove a newly located
  // closing display. A point recovered without duration cannot become one.
  if (adjustment && isInternalStream(adjustment) && adjustment.getClosingDisplayPoints()?.length) {
    for (const sample of adjustment.getSamples()) {
      const interval = explicitMeasurementBounds(sample);

      if (interval && sample.validity === 'valid') closingEnds.add(interval.end);
    }
  }

  for (const stream of streams) {
    if (!isGradeAdjustedOutput(stream.type) || !owner.generatedStreams.has(stream.type) || !isInternalStream(stream)) continue;
    const parent = unitConversionParent(stream), points = stream.getClosingDisplayPoints();

    if (!points?.length || parent && !owner.generatedStreams.has(parent) && streams.some(candidate => candidate.type === parent)) continue;

    const retained = points.filter(({ time }) => activeObservation(time, active, Infinity) || endpoints.has(time) ||
      closingEnds.has(time) && activeObservation(time, active, time));

    if (retained.length === points.length) continue;
    currentEdit()?.capture(stream);
    stream.setClosingDisplayPoints(retained);
  }
}

/** Duration invalidation runs first. Dispatch the remaining support changes
 * identically after immediate edits and pending calculation restoration. */
function invalidateTimerSpecificResults(activity: ActivityInterface, change: TimerSupportChange | undefined, scoreDuration: ScoreDurationChange | undefined, changed: ReadonlySet<string> = new Set()): void {
  if (change?.duration) retirePausedAdjustmentDisplay(activity, readAppliedTimerSupport(change.duration[0]).active);
  else refreshChangedClockTiming(activity, change?.clock, false);

  if (change?.endpoints?.length) {
    invalidateObservedSummaryEndpoints(activity, change.endpoints, changed);

    if (!change.duration) {
      invalidatePowerSideEndpoints(activity, change.endpoints);
      invalidateObservedHeartRateEndpoints(activity);
    }
  }

  if (!change?.duration) invalidateRollingAndScoreResults(activity, change ?? { power: false, pace: false }, scoreDuration);
  else if (!calculatedScorePresent(activity)) ensureActivityState(activity).appliedScoringDuration = undefined;

  // Once the recording clock itself is committed, only the previous scoring
  // time is still needed for a surviving calculated pair. Do not retain an
  // association with a native window which no longer exists.
  const owner = ensureActivityState(activity), prior = owner.appliedScoringDuration, attachment = owner.pendingScoreAttachment;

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
  const owner = ensureActivityState(activity);
  owner.rrHeartRateSelected = selected;
  owner.heartRateBoundary = boundary;
}

export function refreshEditedSuuntoHeartRate(activity: ActivityInterface): void {
  const owner = readActivityState(activity);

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
  const prior = readActivityState(source);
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

    if (source === target || changed && powerBalanceSummaryTypes.some(type => changed.has(type))) ensureActivityState(target).powerBalanceOmittedInput = undefined;
  };

  const retireTransferred = (target: ActivityInterface, geographicSupport?: () => boolean) => {
    retireBalanceSelection(target);
    const owner = ensureActivityState(target);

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
    const owner = ensureActivityState(target);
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
        } else if (clipped) clearRollingTails(owner, metric);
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
  const owner = readActivityState(activity);

  if (owner?.rrHeartRateSelected) owner.changed.add(DataIBI.type);
}

function recordingEdited(activity: ActivityInterface, type: string, recording = true): void {
  const owner = ensureActivityState(activity);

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
  readActivityState(activity)?.generatedStreams.delete(stream.type);
}

export function membershipEdited(activity: ActivityInterface, type: string): void {
  const owner = readActivityState(activity);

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
  const owner = readActivityState(activity);

  assertActivityEditOwner(activity);

  let memberEdit: EditJournal | undefined;

  const perform = () => {
    const edit = currentEdit();
    memberEdit = edit;

    if (clear && !owner?.depth && activity.getAllStreams().length) {
      if (edit) edit.clearedStreams = true;
      else if (owner) {
        rememberPaceOmissions(owner, []);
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
  snapshotActivityState(journal, activity);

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

/** Record the dependency inputs before the callback changes recording or timer support. */
function captureActivityEditInputs(activity: ActivityInterface) {
  const occupancy = activityTimeGrid(activity, 0, [], true);
  // An uncalculated import has no generated timer results to invalidate.
  const previous = readActivityState(activity);

  const movementBefore: MovementBeforeEdit | undefined = previous?.movement ? {
    attached: new Set(activity.getAllStreams().map(stream => stream.type)), generated: new Set(previous.generatedStreams)
  } : undefined;

  const timerSupport = previous?.lastTimerSupport ?? (hasCalculatedState(activity, previous) ? appliedTimerClock(activity) : undefined);

  return { occupancy, movementBefore, timerSupport };
}

function invalidateAfterActivityEdit(activity: ActivityInterface, journal: EditJournal, { occupancy, movementBefore, timerSupport }: ReturnType<typeof captureActivityEditInputs>): void {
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

    if (timingChange) ensureActivityState(activity).lastTimerSupport = currentTimerSupport;
  }
}

/** Coordinate synchronous consumer edits, dependency invalidation and one recalculation. */
export function atomicActivityEdit<T>(activity: ActivityInterface, work: () => T, recalculate?: () => void, requireOwnedStreams = true): T {
  return runRecordingEdit(activity, () => {
    if (Object.prototype.toString.call(work) === '[object AsyncFunction]') throw new TypeError('An editing callback must be synchronous');

    if (requireOwnedStreams && activity.getAllStreams().some(stream => !isInternalStream(stream)))
      throw new Error('Coordinated edits require library-owned streams');
  }, journal => {
    snapshotActivity(journal, activity);
    const before = captureActivityEditInputs(activity);
    const result = work();

    if (result && 'then' in Object(result)) {
      void Promise.resolve(result).catch(() => undefined);
      throw new TypeError('An editing callback must be synchronous');
    }

    invalidateAfterActivityEdit(activity, journal, before);
    journal.changes.clear();
    journal.recalculating = true;
    recalculate?.();

    return result;
  });
}

/** Only an explicit recalculation without pending recording or timing edits
 * requests a fresh comparison of all available generated summaries. */
export function recalculateActivity(activity: ActivityInterface, calculate: () => void): void {
  atomicActivityEdit(activity, () => {
    if (!readActivityState(activity)?.changed.size && !hasStaleCalculations(activity))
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
    const owner = ensureActivityState(activity);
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
  const owner = readActivityState(activity);

  if (currentEdit() || owner?.depth || !hasCalculatedState(activity, owner)) work();
  else atomicActivityEdit(activity, work, undefined, false);
}

/** Capture the actual parent of each pending conversion before default generation
 * can fill a missing edited source from a competing recording. */
export function pendingUnitConversions(activity: ActivityInterface): StreamInterface[] {
  const owner = readActivityState(activity);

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
  const owner = ensureActivityState(activity);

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

  return journal?.activity === activity && journal.recalculating || !!readActivityState(activity)?.changed.size;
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
  const owner = ensureActivityState(activity), segments = activeRecordingSegments(activity), support = activityTimerSupportKey(activity, segments);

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

export function finishActivityCalculation(activity: ActivityInterface, support?: string): void {
  const owner = ensureActivityState(activity);
  owner.stale = false;

  // A calculation in another sport or with supplied rate fields can be
  // current without recovering the omitted input for a future withdrawal.
  if (owner.strokeRateOmittedInputs?.length)
    rememberStrokeRateOmissions(activity, owner.strokeRateOmittedInputs, [...(owner.strokeRateUnresolvedInputs ?? []), ...owner.changed]);

  owner.changed.clear();

  retireObsoleteRollingTails(activity, owner);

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

export function restoreEventStaleState(event: EventInterface, stale: boolean): void {
  eventStale.set(event, stale);
}
