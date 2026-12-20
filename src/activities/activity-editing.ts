/// <reference lib="es2021.weakref" />
import type { ActivityInterface } from './activity.interface';
import type { EventInterface } from '../events/event.interface';
import type { StatsClassInterface } from '../stats/stats.class.interface';
import type { DataInterface } from '../data/data.interface';
import type { StreamInterface } from '../streams/stream.interface';
import { isInternalStream } from '../streams/stream-views';
import { currentEdit, setEditJournal, journalWeakMap, sharedWeakMap, streamSnapshot, watchRecording, EditJournal } from '../streams/recording-edits';
import { affectedStreamAndStatTypes, isAffectedGeneratedStat } from './activity-edit-dependencies';
import { trainingStressScoreEvaluations, fileActiveDuration, fileFunctionalThresholdPower, fileHeartRateCalibration, calculatedNormalizedPower, calculatedIntensityFactor } from '../events/utilities/tss/tss-evaluation';
import { snapshotImportedSensorFillTimes } from '../events/utilities/imported-sensor-fill-times';
import { snapshotImportedSourceEvidence, importedSourceEvidence, retainImportedNativeSamples } from '../events/utilities/imported-source-evidence';
import { Stream } from '../streams/stream';
import { deriveSuuntoHeartRate } from '../events/utilities/rr-heart-rate';
import { DataIBI } from '../data/data.ibi';
import { DataHeartRate } from '../data/data.heart-rate';
import { DataFTP } from '../data/data.ftp';
import { DataPower } from '../data/data.power';
import { DataTrainingStressScore } from '../data/data.training-stress-score';
import { DataThreeDimensionalStrainEvidence } from '../data/data.three-dimensional-strain-evidence';
import { activityTimeGrid } from './activity-time-grid';
import { sameGrid } from '../streams/stream-internal';
import { snapshotHeartRateCoverage } from '../events/utilities/tss/hr-observation-coverage';

interface GeneratedStat {
  stat: DataInterface;
  value: unknown;
}

interface ActivityState {
  depth: number;
  tracking: boolean;
  initialized: boolean;
  stale: boolean;
  changed: Set<string>;
  generatedStreams: Map<string, StreamInterface>;
  rrHeartRateSelected?: boolean;
}

interface OwnerRef<T extends object> { deref(): T | undefined }

const states = sharedWeakMap<ActivityInterface, ActivityState>('activity-calculation-state');
const generatedStats = sharedWeakMap<StatsClassInterface, Map<string, GeneratedStat>>('generated-stat-ownership');
const eventParents = sharedWeakMap<ActivityInterface, readonly OwnerRef<EventInterface>[]>('activity-event-ownership');
const eventStale = sharedWeakMap<EventInterface, boolean>('event-calculation-state');
const ownerRefs = sharedWeakMap<ActivityInterface, { activity(): object | undefined; changed(type: string): void }>('recording-owner-refs');

function state(activity: ActivityInterface): ActivityState {
  let value = states.get(activity);

  if (!value) {
    value = { depth: 0, tracking: false, initialized: false, stale: false, changed: new Set(), generatedStreams: new Map() };
    states.set(activity, value);
  }

  return value;
}

function weakOwner<T extends object>(owner: T): OwnerRef<T> {
  return 'WeakRef' in globalThis ? new WeakRef(owner) : { deref: () => owner };
}

function parents(activity: ActivityInterface): EventInterface[] {
  const result: EventInterface[] = [];

  for (const reference of eventParents.get(activity) ?? []) {
    const event = reference.deref();

    if (event) result.push(event);
  }

  return result;
}

export function setEventMembership(activity: ActivityInterface, event: EventInterface, attached: boolean): void {
  journalWeakMap(eventParents, activity);

  const previous = (eventParents.get(activity) ?? []).filter(reference => {
    const current = reference.deref();

    return current && current !== event;
  });

  if (attached) previous.push(weakOwner(event));
  eventParents.set(activity, previous);
}

export function hasStaleCalculations(activity: ActivityInterface): boolean {
  const journal = currentEdit();

  return !!states.get(activity)?.stale || journal?.activity === activity && journal.changes.size > 0;
}

export function hasStaleEventCalculations(event: EventInterface): boolean {
  return !!eventStale.get(event) || event.getActivities().some(hasStaleCalculations);
}

function trackStats(target: StatsClassInterface, before: ReadonlyMap<string, DataInterface>): void {
  const owned = generatedStats.get(target) ?? new Map<string, GeneratedStat>();

  for (const [type, witness] of owned) {
    const current = target.getStat(type);

    if (current !== witness.stat || !Object.is(witness.value, current.getValue())) owned.delete(type);
  }

  for (const [type, stat] of target.getStats()) {
    if (before.get(type) !== stat) owned.set(type, { stat, value: stat.getValue() });
  }

  generatedStats.set(target, owned);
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
      const previouslyGenerated = new Set(owner.generatedStreams.keys());
      const targets = [activity, ...activity.getLaps()];
      const before = targets.map(target => new Map(target.getStats()));
      const result = work();

      for (const [type, stream] of owner.generatedStreams) {
        if (!activity.getAllStreams().includes(stream)) owner.generatedStreams.delete(type);
      }

      for (const stream of activity.getAllStreams()) {
        if (!streams.has(stream.type) || previouslyGenerated.has(stream.type) && streams.get(stream.type) !== stream) owner.generatedStreams.set(stream.type, stream);
      }

      targets.forEach((target, index) => trackStats(target, before[index]));
      owner.initialized = true;

      return result;
    });
  } finally {
    owner.tracking = false;
  }
}

/** Track event summaries independently of source-owned device statistics. */
export function trackEventGeneration<T>(event: EventInterface, work: () => T): T {
  const before = new Map(event.getStats());
  const result = work();
  trackStats(event, before);
  eventStale.set(event, event.getActivities().some(hasStaleCalculations));

  return result;
}

function removeGeneratedStats(target: StatsClassInterface, affected?: ReturnType<typeof affectedStreamAndStatTypes>): void {
  const owned = generatedStats.get(target);

  if (!owned) return;

  for (const [type, witness] of owned) {
    if (affected && !isAffectedGeneratedStat(type, affected)) continue;
    const current = target.getStat(type);

    if (current === witness.stat && Object.is(current.getValue(), witness.value)) {
      target.removeStat(type);

      if ('powerCurve' in target && target.powerCurve === current) target.powerCurve = undefined;
    }

    owned.delete(type);
  }
}

function invalidate(activity: ActivityInterface, changes: ReadonlySet<string>, clearSharedFill = false): void {
  if (!changes.size) return;
  const owner = state(activity);
  const affected = affectedStreamAndStatTypes(changes);

  withCalculationPreparation(activity, () => {
    for (const type of changes) owner.changed.add(type);

    for (const [type, stream] of owner.generatedStreams) {
      if (!affected.types.has(type) && !isAffectedGeneratedStat(type, affected)) continue;

      if (!changes.has(type) && activity.getAllStreams().includes(stream)) activity.removeStream(stream);
      owner.generatedStreams.delete(type);
    }

    for (const stream of activity.getAllStreams()) if ((clearSharedFill || affected.types.has(stream.type)) && isInternalStream(stream)) stream.clearCompatibilityFill();
    invalidateSuuntoHeartRate(activity, owner, changes);
    const calibratedFtp = activity.getStat(DataFTP.type);

    if (calibratedFtp && calibratedFtp.getValue() === fileFunctionalThresholdPower.get(activity)) generatedStats.get(activity)?.delete(DataFTP.type);
    removeGeneratedStats(activity, affected);

    if (affected.types.has(DataPower.type)) activity.removeStat(DataThreeDimensionalStrainEvidence.type);
    activity.getLaps().forEach(lap => removeGeneratedStats(lap, affected));

    if (affected.types.has(DataTrainingStressScore.type) && trainingStressScoreEvaluations.get(activity)?.automatic.provenance !== 'imported') trainingStressScoreEvaluations.delete(activity);
    owner.stale = true;

    for (const event of parents(activity)) {
      removeGeneratedStats(event, affected);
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

  if (!changes.has(DataIBI.type)) return;
  const heart = activity.getAllStreams().find(stream => stream.type === DataHeartRate.type);

  if (!heart || !isInternalStream(heart)) return;
  const source = heart.getNativeTimingEvidence()?.sourceId;

  if (!source?.startsWith('suunto:') || heart.getSamples().some(sample => sample.origin === 'edited')) return;
  owner.rrHeartRateSelected = true;

  if (source === 'suunto:RR:heart-rate') activity.removeStream(heart);
}

/** Reuse the importer's existing causal filter and source-selection threshold. */
export function refreshEditedSuuntoHeartRate(activity: ActivityInterface): void {
  const owner = states.get(activity);

  if (!owner?.rrHeartRateSelected || !owner.changed.has(DataIBI.type)) return;
  const heart = activity.getAllStreams().find(stream => stream.type === DataHeartRate.type);
  const beats = activity.getAllStreams().find(stream => stream.type === DataIBI.type);
  const source = beats && isInternalStream(beats) ? beats.getNativeTimingEvidence() : undefined;
  const bounds = source?.activityBounds ?? { start: 0, end: +activity.endDate - +activity.startDate };
  const samples = beats && isInternalStream(beats) ? beats.getSamples() : [];

  const derived = deriveSuuntoHeartRate(bounds.end - bounds.start, samples.map(sample => sample.validity === 'valid' ? sample.value ?? NaN : NaN),
    samples.map(sample => sample.time - bounds.start), bounds.start);

  const length = Math.ceil((+activity.endDate - +activity.startDate) / 1000) + 1;
  const projectionEnd = +activity.endDate - +activity.startDate + 1;

  if (derived.length) {
    if (heart && isInternalStream(heart)) {
      retainImportedNativeSamples(activity, DataHeartRate.type, heart.getSamples(), heart.getNativeTimingEvidence());
      activity.removeStream(heart);
    }

    activity.addStream(Stream.fromImportedSamples(DataHeartRate.type, derived, { sourceId: 'suunto:RR:heart-rate', discontinuities: source?.discontinuities }, length, undefined, undefined, projectionEnd));
  } else if (!heart) {
    const prior = importedSourceEvidence(activity, DataHeartRate.type);

    if (!prior || !prior.samples.some(sample => sample.validity === 'valid' || sample.value === 0)) return;
    const stream = Stream.fromImportedSamples(DataHeartRate.type, prior.samples, prior.timing ?? { sourceId: 'suunto:HR' }, length, undefined, undefined, projectionEnd);

    if (prior.samples.some(sample => sample.value === 0)) {
      const grid = stream.getUnfilteredData().slice();

      for (const sample of prior.samples) if (sample.validity !== 'missing' && sample.time >= 0 && sample.time < projectionEnd)
        grid[Math.round(sample.time / 1000)] = sample.validity === 'valid' || sample.value === 0 ? sample.value : null;
      stream.setCompatibilityTransform(grid);
    }

    activity.addStream(stream);
  }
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

  if (owner.initialized) {
    atomicActivityEdit(activity, () => {
      invalidate(activity, new Set([type]), recording && type !== DataIBI.type);
    }, undefined, false);
  } else invalidate(activity, new Set([type]));
}

export function attachEditingOwner(activity: ActivityInterface, stream: StreamInterface): void {
  let reference = ownerRefs.get(activity);

  if (!reference) {
    const owner = weakOwner(activity);
    reference = { activity: () => owner.deref(), changed: type => {
      const current = owner.deref();

      if (current) recordingEdited(current, type);
    } };
    ownerRefs.set(activity, reference);
  }

  watchRecording(stream, reference);
}

export function detachEditingOwner(stream: StreamInterface): void {
  watchRecording(stream);
}

export function membershipEdited(activity: ActivityInterface, type: string): void {
  const owner = states.get(activity);

  if (owner?.initialized || currentEdit()?.activity === activity) recordingEdited(activity, type, false);
}

/** Membership operations join a batch or obtain their own rollback boundary once calculations exist. */
export function atomicMembershipEdit<T>(activity: ActivityInterface, work: () => T, libraryOwned = true): T {
  const journal = currentEdit();
  const owner = states.get(activity);

  if (journal && journal.activity !== activity) throw new Error('Cannot edit another activity inside a coordinated edit');

  if (!journal && libraryOwned && owner?.initialized && !owner.depth && activity.getAllStreams().every(isInternalStream))
    return atomicActivityEdit(activity, work, undefined, false);

  return work();
}

/** In-place restoration retains held references and the original container ordering. */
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

      for (const [key, value] of entries) {
        if (key && Object(key) === key) capture(key);

        if (value && Object(value) === value) capture(value);
      }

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

    for (const descriptor of Object.values(properties)) {
      if (descriptor.value && Object(descriptor.value) === descriptor.value && !(descriptor.value instanceof Function)) capture(descriptor.value);
    }
  };

  return { activity, changes: new Set(), undo, capture, recalculating: false, recordingChanged: false };
}

function rememberEntry<K extends object, V>(journal: EditJournal, map: WeakMap<K, V>, key: K): void {
  journalWeakMap(map, key);
  const value = map.get(key);

  if (value instanceof Object) journal.capture(value);
}

function snapshotActivity(journal: EditJournal, activity: ActivityInterface): void {
  journal.capture(activity);
  rememberEntry(journal, states, activity);

  for (const target of [activity, ...activity.getLaps()]) rememberEntry(journal, generatedStats, target);

  for (const event of parents(activity)) {
    journal.capture(event);
    rememberEntry(journal, generatedStats, event);
    rememberEntry(journal, eventStale, event);
  }

  rememberEntry(journal, trainingStressScoreEvaluations, activity);
  rememberEntry(journal, fileActiveDuration, activity);
  rememberEntry(journal, fileFunctionalThresholdPower, activity);
  rememberEntry(journal, fileHeartRateCalibration, activity);
  rememberEntry(journal, calculatedNormalizedPower, activity);
  rememberEntry(journal, calculatedIntensityFactor, activity);
  snapshotImportedSensorFillTimes(activity);
  snapshotImportedSourceEvidence(activity);
  snapshotHeartRateCoverage(activity);
}

/** Coordinate synchronous consumer edits and one recalculation; any failure restores the original observable state. */
export function atomicActivityEdit<T>(activity: ActivityInterface, work: () => T, recalculate?: () => void, requireOwnedStreams = true): T {
  if (currentEdit()) throw new Error('Nested coordinated edits are not supported');

  if (work.constructor.name === 'AsyncFunction') throw new TypeError('An editing callback must be synchronous');

  if (requireOwnedStreams && activity.getAllStreams().some(stream => !isInternalStream(stream)))
    throw new Error('Coordinated edits require library-owned streams');
  const journal = makeJournal(activity);
  setEditJournal(journal);

  try {
    snapshotActivity(journal, activity);
    const occupancy = activityTimeGrid(activity, 0, [], true);
    const result = work();

    if (result && 'then' in Object(result)) throw new TypeError('An editing callback must be synchronous');
    const occupancyChanged = journal.changes.size > 0 && !sameGrid(occupancy, activityTimeGrid(activity, 0, [], true));

    invalidate(activity, journal.changes, journal.recordingChanged || occupancyChanged);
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

export function pendingRecordingChanges(activity: ActivityInterface): ReadonlySet<string> {
  return state(activity).changed;
}

export function finishActivityCalculation(activity: ActivityInterface): void {
  const owner = state(activity);
  owner.stale = false;
  owner.changed.clear();
}

/** Event aggregation is explicit, preserving independently supplied summary objects. */
export function refreshParentEvents(activity: ActivityInterface, generate: (event: EventInterface) => void): void {
  for (const event of parents(activity)) {
    if (event.getActivities().some(hasStaleCalculations)) continue;
    const authority = new Map(event.getStats());
    const curve = event.powerCurve;
    generate(event);
    authority.forEach(stat => event.addStat(stat));

    if (curve) event.powerCurve = curve;
    eventStale.set(event, false);
  }
}
