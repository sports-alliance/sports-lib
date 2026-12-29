import {
  copyAppliedDateWindow, recordingTimeline, restoreAppliedDateWindow, type AppliedRecordingWindow
} from './activity-recording-timeline';
import {
  counterMovementAssociation, validateCounterMovementAssociation, type CounterMovementAssociation
} from '../events/utilities/native-counter-association';
import { shiftRecordingTime } from '../streams/recording-clock';
import type { RecordingWindow } from '../streams/recording-transform';
import type { ActivityInterface } from './activity.interface';
import {
  readActivityState, ensureActivityState, type ActivityState, type ImportedHeartRateBoundary,
  type OmittedBalanceInput, type PendingScoreAttachment
} from './activity-calculation-state';
import { Stream, type StreamJSONInterface } from '../streams/stream';
import { DataPower } from '../data/data.power';
import { powerIntervals, type PowerIntervals } from '../events/utilities/power-intervals';
import type { RollingTailWindow } from '../events/utilities/normalized-intervals';
import { prepareRunningPaceSupport, runningPaceInputTypes } from '../events/utilities/native-running-pace';
import {
  currentRollingEvidence, recordRollingTails, rememberPaceOmissions, omittedPaceInputs, missingPaceInputs,
  ownsRollingStat, rollingTailsToJSON, verifyPaceRollingBounds, verifyPaceRollingSupport,
  verifyPowerRollingTails
} from './activity-rolling-evidence';
import type { StreamInterface } from '../streams/stream.interface';
import { hasNativeRecording, isNativeStream } from '../streams/stream-views';
import { geographicStreamPolicy } from './geographic-policy';
import { strictGnssAssociation, validateStrictGnssAssociation } from '../events/utilities/native-gnss-distance';
import { DataLatitudeDegrees } from '../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../data/data.longitude-degrees';
import { DataDistance } from '../data/data.distance';
import { DataGNSSDistance } from '../data/data.gnss-distance';
import { DataAltitude } from '../data/data.altitude';
import { DataAltitudeSmooth } from '../data/data.altitude-smooth';
import { DataGradeSmooth } from '../data/data.grade-smooth';
import { DataGradeAdjustedSpeed } from '../data/data.grade-adjusted-speed';
import { DataMovingTime } from '../data/data.moving-time';
import { currentLapMovingSummary, lapMovingMethod } from '../events/utilities/lap-moving-time';
import { DataSpeed } from '../data/data.speed';
import { competingStrokeRateInputs } from './activity.metric-semantics';
import { currentEdit, markGeneratedGrid } from '../streams/recording-edits';
import { affectedStreamAndStatTypes } from './activity-edit-dependencies';
import { powerBalanceSummaryTypes } from '../streams/stream.derivation.registry';
import { generatedPowerBalanceSummaryTypes, hasIndependentPowerBalanceSummary } from '../events/utilities/native-power-balance';
import { hasGeneratedGradeSummary, hasGeneratedAltitudeSummary } from '../events/utilities/stream-summary-policies';
import { altitudeSummarySourceInputs, type AltitudeSummarySource } from '../events/utilities/native-altitude';
import {
  isGradeAdjustedOutput, movementFamilies, movementFamilyOfStream, movementFamilyOfSummary
} from './activity-movement-families';
import {
  counterMovementForWire, declaredIndependentInputs, generatedMovementFamilies, geographicFamilies,
  gradeAdjustedInputsChanged, hasRecordingDerivedAdjustment, independentMovementConversion,
  independentMovementInputs, ownsMovementSource, reconcileMovementOwnership,
  assignMovementSource, appliedGeographicPolicy, restoreGeographicSources, currentGradeAdjustmentSource,
  recordIndependentMovementSources, type GeographicCalculation
} from './activity-movement-ownership';
import { DataTimerTime } from '../data/data.timer-time';
import { resolvedScoringTiming, sameScoringDuration, type ScoringDuration } from '../events/utilities/tss/scoring-duration';
import {
  altitudeMeanSourceAssociation, type AltitudeMeanSourceAssociation, currentGradeSummarySource,
  resolveGradeSummarySource, recordGradeSummarySource, calculationEvidence, gradeMeanRecording
} from './activity-calculation-evidence';
import {
  activeRecordingDurationMs, activeRecordingSegments, activityTimerSupportKey, appliedRecordingWindow,
  readAppliedTimerSupport
} from './active-recording-timeline';
import { sameGrid } from '../streams/stream-internal';
import { adjustedSpeedFromGrade } from '../events/utilities/distance-intervals';
import { gradeSummaryRecording, historicalGradeSummaryRecording } from '../events/utilities/native-terrain-overlap';
import { pendingTimerSupport, pendingLapRecordingBounds, recordTimerCalculation } from './activity-calculation-timing';
import {
  requestedPaceFallbacks, pendingPacePolicy, recordPaceCalibration, pacePolicyScorePresent,
  attachmentFieldType, currentScoreAttachment, calculatedScorePresent, scoreAwaitingMethod,
  scoreDurationAffectsMethod, pendingScoringDurationChange
} from './activity-calculation-scoring';
import { staleCalculationState, hasCalculatedState, recordRetainedEvidenceSupport } from './activity-calculation-status';
import { rememberStrokeRateOmissions, currentPowerBalanceSource, omittedPowerBalanceInput } from './activity-stream-metric-semantics';
import {
  generatedStatOwnership, isGeneratedStat, markGeneratedStat, omittedStrokeRateSupport
} from '../stats/generated-stat-ownership';

/** Serializable ownership is independent of cached evaluations and private parser calibration.
 * @inlineType GeographicCalculation
 * @inlineType PendingScoreAttachment
 * @inlineType AltitudeSummarySource
 * @inlineType AltitudeMeanSourceAssociation
 */
export interface ActivityCalculationStateJSON {
  initialized: boolean;
  stale: boolean;
  changed: string[];
  generatedStreams: string[];
  /** Applied geographic policy and its independently generated output families. */
  geographic?: GeographicCalculation;
  /** Independent counter-source assessment and any dependent speed ownership. */
  counterMovement?: CounterMovementAssociation;
  /** Association of the enhanced generated GNSS recording with its strict fallback. */
  strictGnssFallback?: string;
  /** Prior support is retained only when an unsupported direct timer mutation is pending. */
  pendingTimerSupport?: string;
  /** Former elapsed window and Date association of pending timer or Date edits.
   * Independent invalidation remains stale even if the Date edit is undone. */
  pendingRecordingBounds?: AppliedRecordingWindow & { independentlyStale?: true };
  /** Applied scoring time awaiting timing reconciliation or restoration of the calculated score's method. */
  pendingScoringDuration?: { seconds: number; nativeMs?: number; independentlyStale?: true };
  /** Known calculated pair after only one matching field has been published. */
  pendingScoreAttachment?: PendingScoreAttachment;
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
  altitudeSummarySource?: AltitudeSummarySource;
  /** Height mean source association when numerical evidence cannot be retained. */
  altitudeMeanSource?: AltitudeMeanSourceAssociation;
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
  const owner = readActivityState(activity);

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

  if (streams) {
    const strict = strictGnssAssociation(streams, owner.generatedStreams.has(DataGNSSDistance.type));

    if (strict) json.strictGnssFallback = strict;
  }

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

  const power = currentRollingEvidence(activity, 'power', owner)?.windows, pace = currentRollingEvidence(activity, 'pace', owner);
  const powerTails = rollingTailsToJSON(activity, 'power', power);
  const paceTails = rollingTailsToJSON(activity, 'pace', pace?.windows);

  if (powerTails) json.powerRollingTails = powerTails;

  if (paceTails) json.paceRollingTails = paceTails;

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
  const owner = readActivityState(activity);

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
  ensureActivityState(activity).generatedStreams = selected;

  return available;
}

type AppliedRollingSupport = ReturnType<typeof readAppliedTimerSupport> & { bounds: RecordingWindow };

/** Restore sparse rolling evidence. Full recordings normally need no empty
 * marker, while a genuine selection can derive it from its available input. */
function restorePowerRollingTails(activity: ActivityInterface, json: ActivityCalculationStateJSON, streams: readonly StreamJSONInterface[] | undefined,
  hasPower: boolean, summaryOnly: boolean, applied?: AppliedRollingSupport): PowerIntervals | undefined {
  const generated = ownsRollingStat(activity, 'power'), declared = json.powerRollingTails;

  if (declared && !generated) throw new RangeError('Native rolling power evidence requires generated normalized power');

  if (!generated) return;

  const omitted = !hasPower ? streams?.find(stream => stream.type === DataPower.type && stream.role === undefined) : undefined;

  const power = omitted || hasPower && (summaryOnly || declared !== undefined) ?
    powerIntervals(activity, omitted ? Stream.fromNativeJSON(omitted) : undefined, applied) : undefined;

  const tails = verifyPowerRollingTails(declared, power);

  if (tails) recordRollingTails(activity, 'power', tails);

  return power;
}

/** Read the original pace recordings only when validating retained proof. */
function paceInputRecordings(activity: ActivityInterface, original: readonly StreamJSONInterface[]): StreamInterface[] {
  const recordings = activity.getAllStreams().filter(stream => runningPaceInputTypes.includes(stream.type));

  for (const source of original) if (source.role === undefined && runningPaceInputTypes.includes(source.type) && !recordings.some(stream => stream.type === source.type))
    recordings.push(Stream.fromNativeJSON(source));

  return recordings;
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

  if (dependent) ensureActivityState(activity).appliedPaceFallbacks = applied;
  const present = runningPaceInputTypes.filter(type => streams?.some(stream => stream.type === type && stream.role === undefined));

  if (omitted?.some(type => present.includes(type))) throw new RangeError('Invalid native omitted pace input');

  if (omitted?.length) rememberPaceOmissions(ensureActivityState(activity), omitted);

  if (!generated) return;
  recordPaceCalibration(activity);

  verifyPaceRollingBounds(activity, declared, appliedTimer);

  // Old partial payloads cannot establish which otherwise eligible inputs
  // were omitted. Keep their unresolved input scope conservative.
  const unknownScope = !present.includes(DataSpeed.type) || !!activity.parseOptions.streams.includeTypes?.length;
  let inputs = streams && omitted !== undefined ? [...present, ...omitted] : unknownScope ? runningPaceInputTypes : present;

  if (!inputs.includes(DataSpeed.type)) throw new RangeError('Invalid native omitted pace input');
  let windows: readonly RollingTailWindow[] | undefined = declared;

  if (streams && present.includes(DataSpeed.type) && (summaryOnly || declared !== undefined)) {
    const prepared = prepareRunningPaceSupport(activity, undefined, { streams: paceInputRecordings(activity, streams), allowFlat: applied, applied: appliedTimer });
    const checked = verifyPaceRollingSupport(prepared, inputs.filter(type => !present.includes(type)), declared);

    windows = checked.windows;
    inputs = checked.inputs ?? inputs;
  }

  recordRollingTails(activity, 'pace', windows, inputs);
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
  ensureActivityState(activity).pendingScoreAttachment = { field, score, method, seconds, ...(nativeMs !== undefined && { nativeMs }) };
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

    ensureActivityState(activity).appliedScoringDuration = prior;

    return;
  }

  // Earlier writers retained the former recording clock but did not record
  // a prior independent scoring-duration authority which had been replaced.
  ensureActivityState(activity).appliedScoringDuration = applied && json?.pendingTimerSupport !== undefined ? resolvedScoringTiming(activity,
    activeRecordingDurationMs(readAppliedTimerSupport(json.pendingTimerSupport).active), shiftRecordingTime(applied.end, -applied.start)) : current;
}

export function restoreActivityCalculationState(activity: ActivityInterface, json: ActivityCalculationStateJSON | undefined, streams: readonly StreamJSONInterface[] | undefined, summaryOnly = false): PowerIntervals | undefined {
  validateStrictGnssAssociation(streams, json?.generatedStreams ?? [], json?.strictGnssFallback);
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

  const owner = ensureActivityState(activity);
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
