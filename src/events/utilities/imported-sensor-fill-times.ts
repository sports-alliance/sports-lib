import { shiftRecordingTime } from '../../streams/recording-clock';
import { compatibilityGridLengthForDuration, recordingTimeline, type AppliedRecordingWindow } from '../../activities/activity-recording-timeline';
import type { RecordingTransform } from '../../streams/recording-transform';
import type { ActivityInterface } from '../../activities/activity.interface';
import type { StreamInterface } from '../../streams/stream.interface';
import { DataIBI } from '../../data/data.ibi';
import { DataTime } from '../../data/data.time';
import { DataHeartRate } from '../../data/data.heart-rate';
import { isNativeStream, recordedGrid } from '../../streams/stream-views';
import { currentEdit, journalWeakMap } from '../../streams/recording-edits';
import { requireJSONArray, requireJSONIndex, requireJSONRecord } from '../../streams/recording-json';
import { copyGrid, sameGrid } from '../../streams/stream-internal';

type RecordingWitness = { revision: number } | { data: readonly (number | null)[] };

interface FillBasis {
  durationMs: number;
  activityType: ActivityInterface['type'];
  poolLengths: number;
  count: number;
  heartRatePresent: boolean;
  streams: WeakMap<StreamInterface, RecordingWitness>;
}

interface ImportedFillEvidence {
  indices: Uint32Array | Float64Array;
  basis: FillBasis;
  depth: number;
  exclusive: boolean;
  independentHeartRateIndices?: Uint32Array | Float64Array;
}

// Original record timestamps inform the legacy display fill, independently of
// the current prepared display. They never supply native or power observations.
// Both public module formats must share the same weak activity association so
// regeneration can run through either entry point without losing the evidence.
const fillEvidenceKey = Symbol.for('@sports-alliance/sports-lib/imported-sensor-fill-times');
// SAFETY: this package owns the registered key and initializes it only with a WeakMap.

const scope = globalThis as typeof globalThis & { [fillEvidenceKey]?: WeakMap<ActivityInterface, ImportedFillEvidence> };
const importedSensorFillTimes = (scope[fillEvidenceKey] ??= new WeakMap());

function sensorStreams(activity: ActivityInterface): StreamInterface[] {
  return activity.getAllStreams().filter(stream => stream.type !== DataTime.type && stream.type !== DataIBI.type);
}

function displayDuration(activity: ActivityInterface): number {
  return +activity.endDate - +activity.startDate;
}

function appliedDisplayDuration(prior?: AppliedRecordingWindow): number | undefined {
  const association = prior?.dateAssociation;

  return association && association.dateEnd - association.dateStart;
}

function fillBasis(activity: ActivityInterface, durationMs = displayDuration(activity)): FillBasis {
  const streams = sensorStreams(activity);
  const witnesses = new WeakMap<StreamInterface, RecordingWitness>();

  for (const stream of streams) {
    witnesses.set(stream, isNativeStream(stream)
      ? { revision: stream.getRecordingRevision() }
      : { data: copyGrid(recordedGrid(stream)) });
  }

  return {
    durationMs,
    activityType: activity.type,
    poolLengths: activity.getSwimLengths().length,
    count: streams.length,
    heartRatePresent: streams.some(stream => stream.type === DataHeartRate.type),
    streams: witnesses
  };
}

function basisGridLength(basis: FillBasis): number {
  return compatibilityGridLengthForDuration(basis.durationMs);
}

function unchangedRecording(activity: ActivityInterface, basis: FillBasis, excludeHeartRate = false, durationMs = displayDuration(activity)): boolean {
  const streams = sensorStreams(activity).filter(stream => !excludeHeartRate || stream.type !== DataHeartRate.type);
  const count = basis.count - Number(excludeHeartRate && basis.heartRatePresent);

  if (basis.durationMs !== durationMs || basis.activityType !== activity.type ||
    basis.poolLengths !== activity.getSwimLengths().length || count !== streams.length) return false;

  return streams.every(stream => {
    const witness = basis.streams.get(stream);

    if (!witness) return false;

    if ('revision' in witness) return isNativeStream(stream) && witness.revision === stream.getRecordingRevision();

    return sameGrid(recordedGrid(stream), witness.data);
  });
}

function clockIndices(activity: ActivityInterface, timestamps: readonly Date[]): Uint32Array | Float64Array {
  const length = Math.max(0, Math.round((+activity.endDate - +activity.startDate) / 1000) + 1);
  const indices = new Set<number>();

  for (const timestamp of timestamps) {
    const index = activity.getDateIndex(timestamp);

    if (Number.isSafeInteger(index) && index >= 0 && index < length) indices.add(index);
  }

  return length <= 0xffffffff ? Uint32Array.from(indices) : Float64Array.from(indices);
}

export function captureImportedSensorFillTimes(activity: ActivityInterface, timestamps: Date[], exclusive = false, independentHeartRateTimes?: Date[]): void {
  const indices = clockIndices(activity, timestamps);

  if (!indices.length && !exclusive && !independentHeartRateTimes?.length) {
    importedSensorFillTimes.delete(activity);

    return;
  }

  const independentHeartRateIndices = independentHeartRateTimes ? clockIndices(activity, independentHeartRateTimes) : undefined;
  importedSensorFillTimes.set(activity, { indices, basis: fillBasis(activity), depth: 0, exclusive, independentHeartRateIndices });
}

/** Nonexclusive source clocks also contain the independently recorded sensor
 * positions seen during preparation. Retain the union before derived outputs
 * can add new chart positions, so selection cannot lose original occupancy. */
export function retainPreparedSensorFillTimes(activity: ActivityInterface, grid: readonly (number | null)[]): void {
  const evidence = importedSensorFillTimes.get(activity);

  if (!evidence || evidence.exclusive) return;
  const indices = new Set(evidence.indices), length = basisGridLength(evidence.basis);

  for (const index of grid) if (index !== null && index < length) indices.add(index);

  if (indices.size === evidence.indices.length) return;
  currentEdit()?.capture(evidence);
  evidence.indices = evidence.indices instanceof Uint32Array ? Uint32Array.from(indices) : Float64Array.from(indices);
}

/** Refresh only an importer-selected HR source while retaining unchanged independent sensor occupancy. */
export function replaceImportedHeartRateFillTimes(activity: ActivityInterface, timestamps: readonly Date[]): void {
  const evidence = importedSensorFillTimes.get(activity);

  if (!evidence?.independentHeartRateIndices || !unchangedRecording(activity, evidence.basis, true)) return;
  const indices = new Set(evidence.independentHeartRateIndices);

  for (const index of clockIndices(activity, timestamps)) indices.add(index);
  currentEdit()?.capture(evidence);
  evidence.indices = evidence.independentHeartRateIndices instanceof Uint32Array ? Uint32Array.from(indices) : Float64Array.from(indices);
  evidence.basis = fillBasis(activity);
}

function withSensorFillTimes<Result>(activity: ActivityInterface, generate: () => Result, restoring: boolean): Result {
  const evidence = importedSensorFillTimes.get(activity);

  if (!evidence) return generate();
  const durationMs = restoring ? evidence.basis.durationMs : undefined;

  if (evidence.depth === 0 && !unchangedRecording(activity, evidence.basis, false, durationMs)) {
    importedSensorFillTimes.delete(activity);

    return generate();
  }

  evidence.depth++;

  try {
    const result = generate();

    if (evidence.depth === 1) evidence.basis = fillBasis(activity, durationMs);

    return result;
  } catch (error) {
    importedSensorFillTimes.delete(activity);
    throw error;
  } finally {
    evidence.depth--;
  }
}

/** Retain source occupancy through nested regeneration and rebind its inputs. */
export function withImportedSensorFillTimes<Result>(activity: ActivityInterface, generate: () => Result): Result {
  return withSensorFillTimes(activity, generate, false);
}

/** Native reopening reconstructs the prepared view on its applied Date basis. */
export function withRestoredSensorFillTimes<Result>(activity: ActivityInterface, generate: () => Result): Result {
  return withSensorFillTimes(activity, generate, true);
}

/** Prepared generation can use its retained source clock. Outside that scope
 * an edit that supersedes the clock must not revive it through a display read. */
export function importedSensorFillClock(activity: ActivityInterface) {
  const evidence = importedSensorFillTimes.get(activity);

  return evidence && (evidence.depth > 0 || unchangedRecording(activity, evidence.basis)) ? { indices: evidence.indices.values(), exclusive: evidence.exclusive,
    length: basisGridLength(evidence.basis), durationMs: evidence.basis.durationMs } : undefined;
}

/** @internal Restore imported occupancy and its revision witness on failed edits. */
export function snapshotImportedSensorFillTimes(activity: ActivityInterface): void {
  journalWeakMap(importedSensorFillTimes, activity);
  const evidence = importedSensorFillTimes.get(activity);

  if (evidence) currentEdit()?.capture(evidence);
}

/** Reuse the original display clock, independent of selected stream membership. */
export function prepareImportedFillTimes(source: ActivityInterface, transform?: RecordingTransform): (target: ActivityInterface, clone: boolean) => void {
  const evidence = importedSensorFillTimes.get(source);
  const durationMs = !transform ? evidence?.basis.durationMs : undefined;
  const usable = evidence && unchangedRecording(source, evidence.basis, false, durationMs);
  const currentDuration = durationMs === displayDuration(source);

  if (!transform) return (target, clone) => {
    journalWeakMap(importedSensorFillTimes, target);

    if (!evidence || !usable || !clone && !currentDuration) importedSensorFillTimes.delete(target);
    else importedSensorFillTimes.set(target, { ...evidence, indices: evidence.indices.slice(), basis: fillBasis(target, clone ? durationMs : undefined), depth: 0,
      independentHeartRateIndices: evidence.independentHeartRateIndices?.slice() });
  };

  const rebase = (indices: Iterable<number>): number[] => Array.from(indices, index => index * 1000)
    .filter(time => !transform?.window || time >= transform.window.start && time <= transform.window.end)
    .map(time => Math.round(shiftRecordingTime(time, transform?.shift ?? 0) / 1000));

  const indices = usable ? rebase(evidence.indices) : undefined;
  const independent = usable && evidence.independentHeartRateIndices ? rebase(evidence.independentHeartRateIndices) : undefined;

  return target => {
    journalWeakMap(importedSensorFillTimes, target);

    if (!indices) importedSensorFillTimes.delete(target);
    else {
      const times = (positions: number[]): Date[] => positions.map(index => new Date(+target.startDate + index * 1000));
      captureImportedSensorFillTimes(target, times(indices), evidence?.exclusive, independent && times(independent));
    }
  };
}

/** JSON stores eligible source clock positions, not previously prepared sensor values. */
export interface ImportedFillTimesJSON {
  indices: number[];
  exclusive: boolean;
  independentHeartRateIndices?: number[];
}

export function hasImportedFillTimes(activity: ActivityInterface): boolean {
  const evidence = importedSensorFillTimes.get(activity);

  return !!evidence && unchangedRecording(activity, evidence.basis);
}

/** A pending clock may still carry prepared display positions from its applied
 * recording. Stable recordings remain bounded by their public Date grid. */
export function importedFillClockLength(activity: ActivityInterface, prior?: AppliedRecordingWindow): number {
  const length = Math.max(0, compatibilityGridLengthForDuration(displayDuration(activity)));

  if (!prior) return length;
  const durationMs = appliedDisplayDuration(prior);

  if (durationMs !== undefined) return Math.max(length, compatibilityGridLengthForDuration(durationMs));
  const current = recordingTimeline(activity);

  if (prior.start === current.start && prior.end === current.end) return length;

  return Math.max(length, compatibilityGridLengthForDuration(prior.end));
}

export function importedFillTimesToJSON(activity: ActivityInterface, length: number, prior?: AppliedRecordingWindow): ImportedFillTimesJSON | undefined {
  const evidence = importedSensorFillTimes.get(activity);

  if (!evidence) return undefined;
  const priorDuration = appliedDisplayDuration(prior);
  const durationMs = priorDuration === evidence.basis.durationMs ? priorDuration : undefined;

  if (!unchangedRecording(activity, evidence.basis, false, durationMs)) return undefined;
  const result: ImportedFillTimesJSON = { indices: Array.from(evidence.indices).filter(index => index < length), exclusive: evidence.exclusive };

  if (evidence.independentHeartRateIndices) result.independentHeartRateIndices = Array.from(evidence.independentHeartRateIndices).filter(index => index < length);

  return result;
}

export function restoreImportedFillTimes(activity: ActivityInterface, json: ImportedFillTimesJSON, prior?: AppliedRecordingWindow): void {
  requireJSONRecord(json);
  const length = importedFillClockLength(activity, prior);

  if (json.exclusive !== true && json.exclusive !== false) throw new RangeError('Invalid native fill clock policy');

  const indices = (values: number[]) => {
    requireJSONArray(values, length);

    for (const index of values) requireJSONIndex(index, length);

    if (new Set(values).size !== values.length) throw new RangeError('Duplicate native fill clock position');

    return length <= 0xffffffff ? Uint32Array.from(values) : Float64Array.from(values);
  };

  importedSensorFillTimes.set(activity, { indices: indices(json.indices), basis: fillBasis(activity, appliedDisplayDuration(prior)), depth: 0, exclusive: json.exclusive,
    independentHeartRateIndices: json.independentHeartRateIndices === undefined ? undefined : indices(json.independentHeartRateIndices) });
}
