import { recordingTimeline } from './activity-recording-timeline';
import { counterMovementAssociation, validateCounterMovementAssociation, type CounterMovementAssociation, type CounterMovementState, type CounterMovementSource } from '../events/utilities/native-counter-association';
import { shiftRecordingTime } from '../streams/recording-clock';
import type { RecordingTransform } from '../streams/recording-transform';
import type { SampleValidity } from '../streams/native-stream';
import type { ActivityInterface } from './activity.interface';
import type { StreamJSONInterface } from '../streams/stream';
import type { EventInterface } from '../events/event.interface';
import type { StatsClassInterface } from '../stats/stats.class.interface';
import type { DurationClassInterface } from '../duration/duration.class.interface';
import { DataPowerCurve, type DataPowerCurvePoint } from '../data/data.power-curve';
import type { DataInterface } from '../data/data.interface';
import type { StreamInterface } from '../streams/stream.interface';
import { hasNativeRecording, isInternalStream, isNativeStream } from '../streams/stream-views';
import type { GeographicSmoothing } from './activity-parsing-options';
import { GEOGRAPHIC_OUTPUT_TYPES, geographicStreamPolicy, validGeographicSmoothing } from './geographic-policy';
import { DataLatitudeDegrees } from '../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../data/data.longitude-degrees';
import { DataGNSSDistance } from '../data/data.gnss-distance';
import { DataDistance } from '../data/data.distance';
import { DataSpeed } from '../data/data.speed';
import { DataSpeedAvg } from '../data/data.speed-avg';
import { DataSpeedMax } from '../data/data.speed-max';
import { DataSpeedMin } from '../data/data.speed-min';
import { DataMovingTime } from '../data/data.moving-time';
import { DataActiveLap } from '../data/data-active-lap';
import { DataStrokeRateAvg } from '../data/data.stroke-rate-avg';
import { DataStrokeRateMin } from '../data/data.stroke-rate-min';
import { DataStrokeRateMax } from '../data/data.stroke-rate-max';
import { DataCadence } from '../data/data.cadence';
import { DataStrokeRate } from '../data/data.stroke-rate';
import { ActivityTypes } from './activity.types';
import { currentEdit, assertActivityEditOwner, setEditJournal, journalWeakMap, sharedWeakMap, streamSnapshot, membershipSnapshot, watchRecording, EditJournal } from '../streams/recording-edits';
import { affectedStreamAndStatTypes, isAffectedGeneratedStat, speedDependentStreams } from './activity-edit-dependencies';
import { trainingStressScoreEvaluations, fileActiveDuration, fileFunctionalThresholdPower, fileHeartRateCalibration } from '../events/utilities/tss/tss-evaluation';
import { snapshotImportedSensorFillTimes } from '../events/utilities/imported-sensor-fill-times';
import { snapshotImportedSourceEvidence } from '../events/utilities/imported-source-evidence';
import { DataIBI } from '../data/data.ibi';
import { DataHeartRate } from '../data/data.heart-rate';
import { DataFTP } from '../data/data.ftp';
import { DataTimerTime } from '../data/data.timer-time';
import { refreshReconstructedTiming, TIMING_STAT_TYPES } from '../events/utilities/tss/scoring-duration';
import { DataTrainingStressScoreMethod } from '../data/data.training-stress-score-method';
import { canonicalRecordingType } from '../streams/activity-stream-json';
import { calculationEvidence, confirmedPaceExclusions, invalidateCalculationEvidence, storeCalculationEvidence, storeConfirmedPaceExclusions, prepareCalculationInstructions, type ConfirmedPaceExclusion } from './activity-calculation-evidence';
import { DataTrainingStressScore } from '../data/data.training-stress-score';
import { DataDurabilityEvidence, type DurabilityEvidenceValue } from '../data/data.durability-evidence';
import { DataThreeDimensionalStrainEvidence, type ThreeDimensionalStrainEvidenceValue } from '../data/data.three-dimensional-strain-evidence';
import { activityTimeGrid } from './activity-time-grid';
import { activeRecordingDurationMs, activeRecordingSegments, recordingSupportKey } from './active-recording-timeline';
import { lapMovingSummary, movingTimeLimit } from '../events/utilities/lap-moving-time';
import { sameGrid } from '../streams/stream-internal';
import { refreshSuuntoHeartRate } from '../events/utilities/suunto-heart-rate';
import { snapshotHeartRateCoverage } from '../events/utilities/tss/hr-observation-coverage';
import { withGeneratedStats, generatedStatOwnership, forgetGeneratedStat, isGeneratedStat, markGeneratedStat, removeGeneratedStat } from '../stats/generated-stat-ownership';

export interface ImportedHeartRateBoundary {
  time?: number;
  index: number;
  independentEligible: boolean;
  closing?: { value: number | null; validity: SampleValidity };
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
  lastTimerSupport?: string;
  geographic?: ActivityCalculationStateJSON['geographic'];
  counterMovement?: CounterMovementState;
  summaryOnlySpeed?: true;
  movementSources?: readonly string[];
}

const states = sharedWeakMap<ActivityInterface, ActivityState>('activity-calculation-state');
const eventParents = sharedWeakMap<ActivityInterface, readonly EventInterface[]>('activity-event-ownership');
const eventStale = sharedWeakMap<EventInterface, boolean>('event-calculation-state');
const ownerRefs = sharedWeakMap<ActivityInterface, { activity(): object | undefined; changed(type: string): void }>('recording-owner-refs');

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

export function setEventMembership(activity: ActivityInterface, event: EventInterface, attached: boolean): void {
  journalWeakMap(eventParents, activity);
  const previous = parents(activity).filter(current => current !== event);

  if (attached) previous.push(event);

  if (previous.length) eventParents.set(activity, previous);
  else eventParents.delete(activity);
}

function staleCalculationState(activity: ActivityInterface, owner?: ActivityState): boolean {
  const journal = currentEdit(), requested = activity.parseOptions?.streams?.smooth?.geographicSmoothing;

  return !!owner?.stale || journal?.activity === activity && journal.changes.size > 0 ||
    !!owner?.geographic?.outputs.length && requested !== undefined && requested !== owner.geographic.policy;
}

/** Only calculations with timing-dependent movement need this explicit check
 * for historical mutable-event-list callers. The last successful baseline
 * survives persistence until a pending change is recomputed or reversed. */
function pendingMovementTimerSupport(activity: ActivityInterface, owner?: ActivityState): string | undefined {
  if (owner?.lastTimerSupport === undefined || owner.lastTimerSupport === recordingSupportKey(activeRecordingSegments(activity))) return undefined;

  return movementSourceDecision(activity, owner).dependent ? owner.lastTimerSupport : undefined;
}

export function hasStaleCalculations(activity: ActivityInterface): boolean {
  const owner = states.get(activity);

  return staleCalculationState(activity, owner) || pendingMovementTimerSupport(activity, owner) !== undefined;
}

export function hasStaleEventCalculations(event: EventInterface): boolean {
  return !!eventStale.get(event) || event.getActivities().some(hasStaleCalculations);
}

/** Whether the current attached stream is owned by library generation. */
export function isGeneratedActivityStream(activity: ActivityInterface, type: string): boolean {
  return states.get(activity)?.generatedStreams.has(type) ?? false;
}

/** The active generation pass can establish geographic ownership before its
 * generated stream set is finalized. */
export function ownsGeographicOutput(activity: ActivityInterface, type: string): boolean {
  return states.get(activity)?.geographic?.outputs.includes(type) ?? false;
}

/** Remember a generated counter-derived speed source even when selection
 * retains only one of its dependent unit streams. */
export function recordCounterSpeedCalculation(activity: ActivityInterface): void {
  const owner = state(activity);

  owner.counterMovement = { ...owner.counterMovement, kind: 'counter-speed' };

  if (owner.geographic?.outputs.includes(DataSpeed.type)) {
    const outputs = owner.geographic.outputs.filter(type => type !== DataSpeed.type);

    owner.geographic = { ...owner.geographic, outputs };
  }
}

/** Once assessed, the raw source decision survives timer changes and lifecycle
 * clipping. Only independent source changes permit a new assessment. */
export function counterMovementSource(activity: ActivityInterface): CounterMovementSource | undefined {
  return states.get(activity)?.counterMovement?.kind;
}

export function recordCounterAssessment(activity: ActivityInterface, rejected: boolean, retained?: true): void {
  state(activity).counterMovement = { kind: rejected ? 'geographic' : 'counter', retained };
}

const independentMovementTypes = [DataDistance.type, DataGNSSDistance.type, DataSpeed.type];

/** Deliberate selection retains independent source requirements even when
 * their recording columns are detached. */
export function recordIndependentMovementSources(activity: ActivityInterface, omitted: readonly string[]): void {
  const owner = state(activity);
  const types = omitted.filter(type => independentMovementTypes.includes(type) && !owner.generatedStreams.has(type) && independentMovementSource(owner, type));

  if (types.length) owner.movementSources = Array.from(new Set([...(owner.movementSources ?? []), ...types]));
}

/** An import with no original movement can derive an activity speed from
 * its independent supplied lap summaries across later regenerations. */
export function recordSummaryOnlySpeedSource(activity: ActivityInterface): void {
  state(activity).summaryOnlySpeed = true;
}

export function hasSummaryOnlySpeedSource(activity: ActivityInterface): boolean {
  return states.get(activity)?.summaryOnlySpeed === true;
}

/** An absent override retains the applied path of an imported or transferred recording. */
export function selectedGeographicPolicy(activity: ActivityInterface): GeographicSmoothing {
  const policy = activity.parseOptions?.streams?.smooth?.geographicSmoothing ?? states.get(activity)?.geographic?.policy ?? 'raw';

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

/** A path change owns only generated geographic outputs and their dependants.
 * Retained summaries without original coordinates cannot be recomputed. */
export function prepareGeographicCalculation(activity: ActivityInterface): GeographicSmoothing {
  const owner = state(activity);
  owner.geographic ??= owner.initialized ? appliedGeographicPolicy(activity, owner.generatedStreams) : undefined;
  const policy = selectedGeographicPolicy(activity), applied = owner.geographic;

  if (!applied || policy === applied.policy) return policy;
  const attached = new Map(activity.getAllStreams().map(stream => [stream.type, stream]));
  const affected = applied.outputs.filter(type => !attached.has(type) || owner.generatedStreams.has(type));

  if (affected.length) {
    const latitude = attached.get(DataLatitudeDegrees.type), longitude = attached.get(DataLongitudeDegrees.type);

    if (!latitude || !longitude || !hasNativeRecording(latitude) || !hasNativeRecording(longitude))
      throw new RangeError('Changing geographic smoothing requires the original native coordinates');
    withCalculationPreparation(activity, () => {
      for (const type of affected) {
        const stream = attached.get(type);

        if (stream) activity.removeStream(stream);
      }

      invalidate(activity, new Set(affected));
    });
  }

  owner.geographic = undefined;

  return policy;

}

export function recordGeographicCalculation(activity: ActivityInterface, policy: GeographicSmoothing, outputs: readonly string[]): void {
  if (!outputs.length) return;
  const owner = state(activity), current = owner.geographic;

  owner.geographic = { policy, outputs: [...new Set([...(current?.policy === policy ? current.outputs : []), ...outputs])] };

  if (outputs.includes(DataSpeed.type) && owner.counterMovement?.kind === 'counter-speed') owner.counterMovement = { ...owner.counterMovement, kind: 'counter' };

  if (owner.geographic.outputs.includes(DataDistance.type) && owner.counterMovement?.kind === 'counter') owner.counterMovement = undefined;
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
      const previousSources = new Map((owner.movementSources ?? []).map(type => [type, generatedMovementOutputs(activity, owner, type)]));
      const targets = [activity, ...activity.getLaps()];
      const result = withGeneratedStats(targets, work);
      const currentStreams = activity.getAllStreams();

      for (const stream of currentStreams) {
        if (!streams.has(stream.type) || previouslyGenerated.has(stream.type) && streams.get(stream.type) !== stream) owner.generatedStreams.add(stream.type);
      }

      const sources = independentMovementTypes.filter(type => {
        if (!independentMovementSource(owner, type)) return false;
        const rawSource = currentStreams.some(stream => stream.type === type && !owner.generatedStreams.has(type));
        const prior = previousSources.get(type);

        if (!rawSource && !prior) return false;
        const outputs = generatedMovementOutputs(activity, owner, type);

        return rawSource ? outputs.size > 0 : !!prior && [...outputs].some(output => prior.has(output));
      });

      owner.movementSources = sources.length ? sources : undefined;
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

function removeGeneratedStats(target: StatsClassInterface, affected: ReturnType<typeof affectedStreamAndStatTypes>, { removed, retainSensorStrokeRate = false, retainMovement = [] }: { removed?: Set<string>; retainSensorStrokeRate?: boolean; retainMovement?: readonly string[] } = {}): void {
  for (const [type, witness] of generatedStatOwnership(target) ?? []) {
    const lapDependentStrokeRate = witness.method !== undefined && affected.types.has(DataActiveLap.type);

    if (retainSensorStrokeRate && [DataStrokeRateAvg.type, DataStrokeRateMin.type, DataStrokeRateMax.type].includes(type) && !witness.method) continue;

    if (retainMovement.some(source => movementSummaryFields(source).includes(type))) continue;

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

/** Only a previously attached generated output that is actually absent can be disposed. */
function disposedGeneratedOutputs(owner: ActivityState, attached: readonly StreamInterface[], changes: ReadonlySet<string>,
  originalGenerated: ReadonlySet<string> | undefined, includes: (type: string) => boolean): boolean {
  return [...originalGenerated ?? []].some(type => includes(type) && changes.has(type) && !attached.some(stream => stream.type === type)) &&
    !attached.some(stream => includes(stream.type) && owner.generatedStreams.has(stream.type));
}

const speedSummaryTypes = [DataSpeedAvg.type, DataSpeedMin.type, DataSpeedMax.type];

const movementSummaryFields = (source: string): readonly string[] => source === DataSpeed.type ? [...speedSummaryTypes, DataMovingTime.type] : [source];

/** A rejected original cumulative counter has no authority over generated geographic movement. */
function independentMovementSource(owner: ActivityState, type: string): boolean {
  return type !== DataDistance.type || owner.counterMovement?.kind !== 'geographic';
}

function generatedMovementOutputs(activity: ActivityInterface, owner: ActivityState, source: string): ReadonlySet<DataInterface<unknown> | StreamInterface> {
  const results = new Set<DataInterface<unknown> | StreamInterface>();

  for (const stream of activity.getAllStreams()) {
    if (owner.generatedStreams.has(stream.type) && dependentMovementStream(source, stream.type)) results.add(stream);
  }

  const fields = movementSummaryFields(source);

  for (const target of [activity, ...activity.getLaps()]) for (const type of fields) {
    if (!isGeneratedStat(target, type)) continue;

    if (target === activity && type === DataMovingTime.type && lapMovingSummary(activity, movingTimeLimit(activity, activeRecordingDurationMs(activeRecordingSegments(activity))))?.independent) continue;
    results.add(target.getStat(type)!);
  }

  return results;
}

function dependentMovementStream(source: string, type: string): boolean {
  return source === DataSpeed.type ? speedDependentStreams.has(type) : source === type;
}

interface MovementBeforeEdit {
  attached: ReadonlySet<string>;
  generated: ReadonlySet<string>;
}

const coordinateSources = [DataLatitudeDegrees.type, DataLongitudeDegrees.type];

/** Identify the actual input behind each generated movement family. Existing
 * counter and geographic associations remain the authority for derived streams. */
function movementOutputSource(owner: ActivityState, type: string): string | undefined {
  if (type === DataSpeed.type && owner.movementSources?.includes(type)) return type;

  if (owner.geographic?.outputs.includes(type)) return 'coordinates';

  if (type === DataDistance.type) {
    if (owner.counterMovement?.kind === 'geographic') return 'coordinates';

    if (owner.counterMovement) return DataDistance.type;
  }

  if (type === DataSpeed.type && owner.counterMovement?.kind === 'counter-speed') return DataDistance.type;

  return owner.movementSources?.includes(type) ? type : undefined;
}

function movementSourceAvailable(owner: ActivityState, attached: ReadonlySet<string>, source: string, changes?: ReadonlySet<string>): boolean {
  return source === 'coordinates' ? coordinateSources.every(type => attached.has(type)) :
    attached.has(source) && (!owner.generatedStreams.has(source) || !!changes?.has(source));
}

/** Removal of an actually attached original input differs from an unavailable
 * source after selection. The former permits replacement or disposal. */
function movementSourceRemoved(attached: ReadonlySet<string>, source: string, before?: MovementBeforeEdit): boolean {
  if (!before) return false;

  return source === 'coordinates' ? coordinateSources.every(type => before.attached.has(type)) && !coordinateSources.every(type => attached.has(type)) :
    before.attached.has(source) && !before.generated.has(source) && !attached.has(source);
}

interface MovementOutputDependency {
  type: string;
  source: string;
  disposition: 'available' | 'replaced' | 'removed' | 'detached';
}

/** Resolve each current output group before invalidating or retaining it.
 * Explicit measurements in the edited family take precedence over a detached
 * original source. A removed independent source permits regeneration. */
function movementOutputDependency(activity: ActivityInterface, owner: ActivityState, type: string, attached: ReadonlySet<string>,
  changes?: ReadonlySet<string>, before?: MovementBeforeEdit): MovementOutputDependency | undefined {
  const source = movementOutputSource(owner, type);

  if (!source || !generatedMovementOutputs(activity, owner, type).size) return undefined;

  const counterReplaced = changes?.has(DataDistance.type) && movementSourceAvailable(owner, attached, DataDistance.type, changes);

  const replaced = changes?.has(type) && movementSourceAvailable(owner, attached, type, changes) ||
    type === DataSpeed.type && source !== DataSpeed.type && counterReplaced;

  const disposition = replaced ? 'replaced' : movementSourceRemoved(attached, source, before) ? 'removed' :
    movementSourceAvailable(owner, attached, source, changes) ? 'available' : 'detached';

  return { type, source, disposition };
}

/** An omitted source retains authority while a generated output or summary
 * still depends on it. Do not build a competing movement stream. */
export function retainsMovementOutput(activity: ActivityInterface, type: string, attached?: ReadonlySet<string>): boolean {
  const owner = states.get(activity);

  return !!owner && movementOutputDependency(activity, owner, type, attached ?? new Set(activity.getAllStreams().map(stream => stream.type)))?.disposition === 'detached';
}

/** On a changed crop, regenerate the whole dependent speed family only from
 * credible independent support inside the retained window. */
export function croppedSpeedOutputsToReplace(activity: ActivityInterface, support: { counter: boolean; coordinates: boolean }): ReadonlySet<string> {
  const owner = states.get(activity);

  if (!owner || !retainsMovementOutput(activity, DataSpeed.type)) return new Set();
  const attached = new Set(activity.getAllStreams().map(stream => stream.type));
  const replacement = support.coordinates || support.counter && independentMovementSource(owner, DataDistance.type) && movementSourceAvailable(owner, attached, DataDistance.type);

  if (!replacement && !attached.has(DataSpeed.type) && [...owner.generatedStreams].some(type => speedDependentStreams.has(type) && attached.has(type)))
    throw new RangeError('Cropping movement support requires an original native speed source');

  return new Set(replacement ? [...owner.generatedStreams].filter(type => speedDependentStreams.has(type)) : []);
}

function movementSourceDecision(activity: ActivityInterface, owner: ActivityState, changes: ReadonlySet<string> = new Set(), before?: MovementBeforeEdit) {
  const streams = activity.getAllStreams(), attached = new Set(streams.map(stream => stream.type));
  const dependencies: MovementOutputDependency[] = [];

  if (disposedMovement(owner, streams, changes, before)) return { dependent: false, dependencies };

  for (const type of independentMovementTypes) {
    const dependency = movementOutputDependency(activity, owner, type, attached, changes, before);

    if (dependency) dependencies.push(dependency);
  }

  const unavailable = dependencies.find(item => item.disposition === 'detached');

  const dependent = !!owner.counterMovement || !!owner.geographic?.outputs.length || dependencies.length > 0 || independentMovementTypes.some(type =>
    (type === DataSpeed.type || movementSourceAvailable(owner, attached, type, changes)) && generatedMovementOutputs(activity, owner, type).size > 0);

  const source = unavailable?.source;
  const label = source === 'coordinates' ? 'coordinates' : source === DataDistance.type ? 'distance' : source === DataGNSSDistance.type ? 'GNSS distance' : 'speed';

  return { dependent, dependencies, missing: unavailable && `Changing movement support requires the original native ${label}` };
}

/** Only actually disposed original movement inputs or calculated output streams retire movement wholesale. */
function disposedMovement(owner: ActivityState, streams: readonly StreamInterface[], changes: ReadonlySet<string>, before?: MovementBeforeEdit): boolean {
  if (streams.length) return false;
  const attached = new Set<string>();

  return independentMovementTypes.some(type => {
    const source = movementOutputSource(owner, type);

    return !!source && movementSourceRemoved(attached, source, before);
  }) || disposedGeneratedOutputs(owner, streams, changes, before?.generated, type => speedDependentStreams.has(type) || GEOGRAPHIC_OUTPUT_TYPES.includes(type));
}

function unavailableMovementSource(activity: ActivityInterface, owner: ActivityState, changed?: ReadonlySet<string>, before?: MovementBeforeEdit): string | undefined {
  return movementSourceDecision(activity, owner, changed, before).missing;
}

/** A whole crop needs the same original sources as a located timer change. */
export function requireWholeMovementCropSources(activity: ActivityInterface): void {
  const owner = states.get(activity);
  const unavailable = owner && unavailableMovementSource(activity, owner);

  if (unavailable) throw new RangeError(unavailable);
}

/** An actual source replacement retires its previous generation association.
 * Selection is calculation preparation, so it leaves retained ownership intact. */
function retireMovementOwnership(activity: ActivityInterface, owner: ActivityState, changes: ReadonlySet<string>, retainMovement: readonly string[], before?: MovementBeforeEdit): void {
  const coordinatesChanged = changes.has(DataLatitudeDegrees.type) || changes.has(DataLongitudeDegrees.type);
  const counterChanged = changes.has(DataDistance.type), speedChanged = changes.has(DataSpeed.type);
  const streams = activity.getAllStreams(), attached = new Set(streams.map(stream => stream.type));
  const coordinatesPresent = movementSourceAvailable(owner, attached, 'coordinates');
  const coordinatesRemoved = movementSourceRemoved(attached, 'coordinates', before);
  const needsSpeedAssociation = owner.counterMovement?.kind === 'counter-speed' || owner.geographic?.outputs.includes(DataSpeed.type);

  const speedTypes = needsSpeedAssociation ? speedDependentStreams : undefined;

  const speedDisposed = !!speedTypes && disposedGeneratedOutputs(owner, streams, changes, before?.generated, type => speedTypes.has(type)) &&
    (!streams.length || !generatedMovementOutputs(activity, owner, DataSpeed.type).size);

  const cleared = disposedMovement(owner, streams, changes, before);

  if (cleared) owner.movementSources = undefined;
  else if (owner.movementSources) owner.movementSources = owner.movementSources.filter(type => !movementSourceRemoved(attached, type, before));

  if (owner.geographic) {
    const retiredCoordinates = coordinatesChanged && (coordinatesPresent || coordinatesRemoved);

    const outputs = cleared ? [] : owner.geographic.outputs.filter(type => retainMovement.includes(type) ||
      !retiredCoordinates && !changes.has(type) && !((counterChanged || speedDisposed) && type === DataSpeed.type));

    owner.geographic = { ...owner.geographic, outputs };
  }

  if (counterChanged || cleared || coordinatesChanged && movementSourceAvailable(owner, attached, DataDistance.type) &&
    (owner.counterMovement?.kind !== 'geographic' || !owner.counterMovement.retained && coordinatesPresent)) owner.counterMovement = undefined;
  else if ((speedChanged || speedDisposed) && owner.counterMovement?.kind === 'counter-speed') owner.counterMovement = { ...owner.counterMovement, kind: 'counter' };
}

function invalidate(activity: ActivityInterface, changes: ReadonlySet<string>, clearSharedFill = false, before?: MovementBeforeEdit): void {
  if (!changes.size) return;
  const owner = state(activity);
  const affected = affectedStreamAndStatTypes(changes);

  const movement = movementSourceDecision(activity, owner, changes, before);
  const timingChanged = changes.has(DataTimerTime.type);

  if (timingChanged && movement.missing) throw new RangeError(movement.missing);
  const retainMovement = timingChanged ? [] : movement.dependencies.flatMap(item => item.disposition === 'detached' ? [item.type] : []);

  retireMovementOwnership(activity, owner, changes, retainMovement, before);

  withCalculationPreparation(activity, () => {
    for (const type of changes) owner.changed.add(type);

    const canonicalTypes = new Set(Array.from(affected.types, canonicalRecordingType));
    invalidateCalculationEvidence(activity, canonicalTypes, timingChanged);
    const reconstructed = timingChanged && refreshReconstructedTiming(activity);

    for (const stream of activity.getAllStreams()) {
      const type = stream.type;

      if (!owner.generatedStreams.has(type) || !affected.types.has(type) && !isAffectedGeneratedStat(type, affected)) continue;

      if (!changes.has(type) && retainMovement.some(source => dependentMovementStream(source, type))) continue;

      if (!changes.has(type)) activity.removeStream(stream);
      owner.generatedStreams.delete(type);
    }

    for (const stream of activity.getAllStreams()) if ((clearSharedFill || affected.types.has(stream.type)) && isInternalStream(stream)) stream.clearCompatibilityFill(true);
    invalidateSuuntoHeartRate(activity, owner, changes);
    const calibratedFtp = activity.getStat(DataFTP.type);

    if (calibratedFtp && calibratedFtp.getValue() === fileFunctionalThresholdPower.get(activity)) forgetGeneratedStat(activity, DataFTP.type);
    // Current sensor stroke summaries use their independently recorded values.
    // In a selective recording an unrelated timer or movement edit cannot
    // replace them with a cycle estimate just because those values were omitted.
    const swim = activity.type === ActivityTypes.Swimming || activity.type === ActivityTypes.OpenWaterSwimming;
    const strokeSources = [DataCadence.type, DataStrokeRate.type];
    const retainSensorStrokeRate = swim && !strokeSources.some(type => changes.has(type) || activity.getAllStreams().some(stream => stream.type === type));

    removeGeneratedStats(activity, affected, { removed: owner.changed, retainSensorStrokeRate, retainMovement });

    if (affected.types.has(DataThreeDimensionalStrainEvidence.type)) activity.removeStat(DataThreeDimensionalStrainEvidence.type);

    if (affected.types.has(DataDurabilityEvidence.type)) activity.removeStat(DataDurabilityEvidence.type);
    activity.getLaps().forEach(lap => removeGeneratedStats(lap, affected, { retainSensorStrokeRate, retainMovement }));

    if (affected.types.has(DataTrainingStressScore.type) && trainingStressScoreEvaluations.get(activity)?.automatic.provenance !== 'imported') trainingStressScoreEvaluations.delete(activity);
    owner.stale = true;

    for (const event of parents(activity)) {
      removeGeneratedStats(event, affected);

      if (owner.changed.has(DataStrokeRateAvg.type)) removeGeneratedStat(event, DataStrokeRateAvg.type);

      if (reconstructed) removeGeneratedTiming(event);
      eventStale.set(event, true);
    }
  });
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

/** Copy calculation ownership without sharing mutable state or retaining source activity objects. */
export function prepareLifecycleCalculationState(source: ActivityInterface, transform?: RecordingTransform): (target: ActivityInterface, terminal: number, clone: boolean) => void {
  const prior = states.get(source);
  const retainInstructions = prepareCalculationInstructions(source, transform);
  const generated = new Set(prior?.generatedStreams);
  const changed = new Set(prior?.changed);
  const initialized = prior?.initialized ?? false, stale = prior?.stale ?? false;
  const selected = prior?.rrHeartRateSelected;
  const boundary = prior?.heartRateBoundary;
  const geographic = prior?.geographic && { policy: prior.geographic.policy, outputs: prior.geographic.outputs.slice() };
  const sourceClock = recordingTimeline(source);
  const clipped = !!transform?.targetBounds || !!transform?.window && (transform.window.start !== sourceClock.start || transform.window.end !== sourceClock.end);
  const counterMovement: CounterMovementState | undefined = prior?.counterMovement && { ...prior.counterMovement, retained: clipped ? true : prior.counterMovement.retained };
  const summaryOnlySpeed = prior?.summaryOnlySpeed;
  const movementSources = prior?.movementSources?.slice();
  const unavailable = prior && unavailableMovementSource(source, prior);
  const pending = unavailable && prior?.lastTimerSupport !== undefined && prior.lastTimerSupport !== recordingSupportKey(activeRecordingSegments(source)) ? unavailable : undefined;

  return (target, terminal, clone) => {
    if (!clone && pending) throw new RangeError(pending);
    const owner = state(target);
    retainInstructions(target, clone);
    owner.generatedStreams = new Set(target.getAllStreams().filter(stream => generated.has(stream.type)).map(stream => stream.type));
    owner.geographic = geographic && { policy: geographic.policy, outputs: geographic.outputs.slice() };
    owner.counterMovement = counterMovement && { ...counterMovement };
    owner.movementSources = movementSources;

    if (clone || source === target) owner.summaryOnlySpeed = summaryOnlySpeed;
    owner.rrHeartRateSelected = selected;
    const time = boundary?.time === undefined ? undefined : shiftRecordingTime(boundary.time, transform?.shift ?? 0);
    owner.heartRateBoundary = boundary && (time === terminal || !transform ? { ...boundary, time, index: time === undefined ? boundary.index : Math.round(time / 1000) } : {
      index: -1, independentEligible: false
    });

    if (clone) {
      owner.lastTimerSupport = prior?.lastTimerSupport;
      owner.initialized = initialized;
      owner.stale = stale;
      owner.changed = new Set(changed);
    }
  };
}

/** A changed cropped interval must requalify the importer-selected HR source. */
export function requalifyCroppedHeartRate(activity: ActivityInterface): void {
  const owner = states.get(activity);

  if (owner?.rrHeartRateSelected) owner.changed.add(DataIBI.type);
}

function hasCalculatedState(activity: ActivityInterface, owner = states.get(activity)): boolean {
  return !!(owner?.initialized || owner?.stale || generatedStatOwnership(activity)?.size || trainingStressScoreEvaluations.has(activity) || activity.getStat(DataDurabilityEvidence.type) || activity.getStat(DataThreeDimensionalStrainEvidence.type) || calculationEvidence(activity) || confirmedPaceExclusions(activity).length);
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
      invalidate(activity, new Set([type]), recording && type !== DataIBI.type);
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
}

/** Membership operations join a batch or obtain their own rollback boundary once calculations exist. */
export function atomicMembershipEdit<T>(
  activity: ActivityInterface, work: () => T,
  { libraryOwned = true, batch = false, disposal = false }: { libraryOwned?: boolean; batch?: boolean; disposal?: boolean } = {}
): T {
  const journal = currentEdit();
  const owner = states.get(activity);

  assertActivityEditOwner(activity);

  if (!journal && libraryOwned && !owner?.depth && activity.getAllStreams().every(isInternalStream)) {
    if (hasCalculatedState(activity, owner)) {
      // Legacy stream disposal preserves the last file-only evaluation for summary-only callers.
      // A replacement or explicit recalculation still computes from the actual current inputs.
      const cached = disposal ? trainingStressScoreEvaluations.get(activity) : undefined;
      const result = atomicActivityEdit(activity, work, undefined, false);

      if (cached) trainingStressScoreEvaluations.set(activity, cached);

      return result;
    }

    if (batch) return atomicActivityEdit(activity, () => withCalculationPreparation(activity, work), undefined, false);
  }

  return work();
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

    const movementBefore = previous?.geographic || previous?.counterMovement || previous?.movementSources?.length ? {
      attached: new Set(activity.getAllStreams().map(stream => stream.type)), generated: new Set(previous.generatedStreams)
    } : undefined;

    const timerSupport = previous?.lastTimerSupport ?? (hasCalculatedState(activity, previous) ? recordingSupportKey(activeRecordingSegments(activity)) : undefined);
    const result = work();

    if (result && 'then' in Object(result)) {
      void Promise.resolve(result).catch(() => undefined);
      throw new TypeError('An editing callback must be synchronous');
    }

    const occupancyChanged = journal.changes.size > 0 && !sameGrid(occupancy, activityTimeGrid(activity, 0, [], true));

    const currentTimerSupport = timerSupport === undefined ? undefined : recordingSupportKey(activeRecordingSegments(activity));
    const timingChanged = timerSupport !== undefined && currentTimerSupport !== timerSupport;

    if (timingChanged) journal.changes.add(DataTimerTime.type);
    invalidate(activity, journal.changes, journal.recordingChanged || occupancyChanged, movementBefore);

    if (timingChanged) state(activity).lastTimerSupport = currentTimerSupport;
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

/** Record an explicit calculation instruction without changing measurements or timer ownership. */
export function confirmPaceExclusions(activity: ActivityInterface, ranges: readonly ConfirmedPaceExclusion[]): void {
  const apply = () => {
    if (!storeConfirmedPaceExclusions(activity, ranges)) return;
    const owner = state(activity);
    owner.stale = true;
    owner.changed.add(DataTrainingStressScore.type);
    const evidence = calculationEvidence(activity);

    if (evidence) {
      const affected = new Set(['pace', 'running-pace', 'running pace', 'pace-tss', DataTrainingStressScore.type.toLowerCase(), 'average pace', 'minimum pace', 'maximum pace']);
      const aggregations = evidence.aggregations?.filter(item => item.provenance !== 'calculated' || !affected.has(item.family.toLowerCase()));
      storeCalculationEvidence(activity, aggregations?.length || evidence.powerCapacityWitness ? { aggregations, powerCapacityWitness: evidence.powerCapacityWitness } : undefined);
    }

    for (const target of [activity, ...parents(activity)]) {
      removeGeneratedStat(target, DataTrainingStressScore.type);
      removeGeneratedStat(target, DataTrainingStressScoreMethod.type);
    }

    if (trainingStressScoreEvaluations.get(activity)?.automatic.provenance !== 'imported') trainingStressScoreEvaluations.delete(activity);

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

export function isEditingRecalculation(activity: ActivityInterface): boolean {
  const journal = currentEdit();

  return journal?.activity === activity && journal.recalculating || !!states.get(activity)?.changed.size;
}

/** Detect out-of-band timer edits before any calculation can advance its
 * effective support association. Normal generation reuses this single key. */
export function prepareTimerCalculation(activity: ActivityInterface): string {
  assertActivityEditOwner(activity);
  const owner = state(activity), segments = activeRecordingSegments(activity), support = recordingSupportKey(segments);

  if (owner.lastTimerSupport !== undefined && owner.lastTimerSupport !== support) {
    if (currentEdit()) {
      invalidate(activity, new Set([DataTimerTime.type]));
      owner.lastTimerSupport = support;
    } else atomicActivityEdit(activity, () => undefined, undefined, false);
  }

  if (fileActiveDuration.get(activity) === null) refreshReconstructedTiming(activity, segments);

  return support;
}

/** Standalone evaluation can persist generated NP/IF and score evidence. */
export function recordTimerCalculation(activity: ActivityInterface, support: string): void {
  state(activity).lastTimerSupport = support;
}

export function finishActivityCalculation(activity: ActivityInterface, support?: string): void {
  const owner = state(activity);
  owner.stale = false;
  owner.changed.clear();
  recordTimerCalculation(activity, support ?? recordingSupportKey(activeRecordingSegments(activity)));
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
    const retained = new Map(event.getStats());
    const previousOwnership = new Map(generatedStatOwnership(event));
    const curve = event.powerCurve;
    generate(event);

    for (const [type, stat] of retained) {
      event.addStat(stat);
      const witness = previousOwnership.get(type);

      if (witness?.stat === stat && Object.is(witness.value, stat.getValue())) markGeneratedStat(event, type, stat, witness.method);
    }

    if (curve) event.powerCurve = curve;
    eventStale.set(event, false);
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
  /** Original file had independent lap speed summaries and no movement stream. */
  summaryOnlySpeed?: true;
  /** Independent recording sources of current generated movement results. */
  movementSources?: string[];
}

export interface SuuntoHeartRateSelectionJSON {
  selected: boolean;
  boundary: ImportedHeartRateBoundary;
}

export function activityCalculationStateToJSON(activity: ActivityInterface, streams?: readonly StreamJSONInterface[]): ActivityCalculationStateJSON | undefined {
  const owner = states.get(activity);

  if (!owner || !owner.initialized && !owner.stale && !owner.changed.size && !owner.generatedStreams.size && owner.lastTimerSupport === undefined) return undefined;

  const pending = pendingMovementTimerSupport(activity, owner);

  const json: ActivityCalculationStateJSON = { initialized: owner.initialized, stale: staleCalculationState(activity, owner) || pending !== undefined,
    changed: Array.from(owner.changed), generatedStreams: Array.from(owner.generatedStreams) };

  if (streams && owner.counterMovement) json.counterMovement = counterMovementAssociation(streams, owner.counterMovement, owner.generatedStreams);

  if (owner.summaryOnlySpeed) json.summaryOnlySpeed = true;

  if (owner.movementSources?.length) json.movementSources = owner.movementSources.slice();

  if (pending !== undefined) json.pendingTimerSupport = pending;

  if (owner.geographic) {
    const attached = new Set(activity.getAllStreams().map(stream => stream.type));
    const outputs = owner.geographic.outputs.filter(type => !attached.has(type) || owner.generatedStreams.has(type));

    if (outputs.length) json.geographic = { policy: owner.geographic.policy, outputs };
  }

  return json;
}

export function suuntoHeartRateSelectionToJSON(activity: ActivityInterface): SuuntoHeartRateSelectionJSON | undefined {
  const owner = states.get(activity);

  if (owner?.rrHeartRateSelected === undefined || !owner.heartRateBoundary) return undefined;

  const boundary = owner.heartRateBoundary;

  return { selected: owner.rrHeartRateSelected, boundary: { ...boundary, closing: boundary.closing && { ...boundary.closing } } };
}

export function restoreActivityCalculationState(activity: ActivityInterface, json: ActivityCalculationStateJSON | undefined, streams: readonly StreamJSONInterface[] | undefined, summaryOnly = false): void {
  if (!json) {
    if (summaryOnly && streams) recordIndependentMovementSources(activity, streams.filter(stream => stream.role === undefined && !activity.getAllStreams().some(item => item.type === stream.type)).map(stream => stream.type));

    if (hasCalculatedState(activity)) recordTimerCalculation(activity, recordingSupportKey(activeRecordingSegments(activity)));

    return;
  }

  const owner = state(activity);
  owner.initialized = json.initialized;
  owner.stale = json.stale;
  owner.changed = new Set(json.changed);
  recordTimerCalculation(activity, json.pendingTimerSupport ?? recordingSupportKey(activeRecordingSegments(activity)));
  const available = new Set(activity.getAllStreams().map(stream => stream.type));

  if (!summaryOnly && json.generatedStreams.some(type => !available.has(type))) throw new RangeError('Native generated stream has no corresponding recording');
  owner.generatedStreams = new Set(json.generatedStreams.filter(type => available.has(type)));
  const inferred = appliedGeographicPolicy(activity, owner.generatedStreams);

  if (json.geographic && (inferred && (json.geographic.policy !== inferred.policy || inferred.outputs.some(type => !json.geographic!.outputs.includes(type))) ||
    json.geographic.outputs.some(type => available.has(type) && !owner.generatedStreams.has(type)))) throw new RangeError('Invalid native geographic calculation association');
  owner.geographic = json.geographic ? { policy: json.geographic.policy, outputs: json.geographic.outputs.slice() } : inferred;
  const speed = activity.getAllStreams().find(stream => stream.type === DataSpeed.type);
  const speedSource = speed && isNativeStream(speed) && owner.generatedStreams.has(DataSpeed.type) ? speed.getNativeTimingEvidence()?.sourceId : undefined;

  const inferredCounter = speedSource === 'calculated:cumulative-distance' ? 'counter-speed' :
    speedSource?.startsWith('calculated:geographic-speed:counter-fallback') && geographicStreamPolicy(speedSource) !== undefined ? 'geographic' : undefined;

  const declaredCounter = json.counterMovement && validateCounterMovementAssociation(streams ?? [], json.counterMovement, new Set(json.generatedStreams), streams === undefined);

  if (declaredCounter && inferredCounter && declaredCounter.kind !== inferredCounter || declaredCounter?.kind === 'counter-speed' && speed && !inferredCounter)
    throw new RangeError('Invalid native counter movement association');

  if (!declaredCounter && inferredCounter === 'geographic' && ![DataDistance.type, DataLatitudeDegrees.type, DataLongitudeDegrees.type].every(type =>
    activity.getAllStreams().some(stream => stream.type === type && hasNativeRecording(stream)))) throw new RangeError('Missing native counter movement association');
  owner.counterMovement = declaredCounter ?? (inferredCounter === 'counter-speed' ? { kind: inferredCounter } : undefined);
  owner.summaryOnlySpeed = json.summaryOnlySpeed;
  const independent = json.movementSources ?? [];

  if (independent.some(type => !independentMovementTypes.includes(type))) throw new RangeError('Invalid native movement source');
  const excluded = streams === undefined ? json.counterMovement?.inputs.map(input => input.type) ?? [] : streams.filter(stream => stream.role === undefined).map(stream => stream.type);
  owner.movementSources = independent.length ? independent.slice() : undefined;
  recordIndependentMovementSources(activity, excluded.filter(type => !available.has(type) && !json.generatedStreams.includes(type)));
}

export function restoreEventStaleState(event: EventInterface, stale: boolean): void {
  eventStale.set(event, stale);
}
