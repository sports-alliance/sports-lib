import type { ActivityInterface } from '../../activities/activity.interface';
import type { StreamInterface } from '../../streams/stream.interface';
import { DataIBI } from '../../data/data.ibi';
import { DataTime } from '../../data/data.time';
import { isNativeStream, recordedGrid } from '../../streams/stream-views';
import { currentEdit, journalWeakMap } from '../../streams/recording-edits';
import { copyGrid, sameGrid } from '../../streams/stream-internal';

type RecordingWitness = { revision: number } | { data: readonly (number | null)[] };

interface FillBasis {
  start: number;
  end: number;
  activityType: ActivityInterface['type'];
  poolLengths: number;
  count: number;
  streams: WeakMap<StreamInterface, RecordingWitness>;
}

interface ImportedFillEvidence {
  indices: Uint32Array | Float64Array;
  basis: FillBasis;
  depth: number;
  exclusive: boolean;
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

function fillBasis(activity: ActivityInterface): FillBasis {
  const streams = sensorStreams(activity);
  const witnesses = new WeakMap<StreamInterface, RecordingWitness>();

  for (const stream of streams) {
    witnesses.set(stream, isNativeStream(stream)
      ? { revision: stream.getRecordingRevision() }
      : { data: copyGrid(recordedGrid(stream)) });
  }

  return {
    start: +activity.startDate,
    end: +activity.endDate,
    activityType: activity.type,
    poolLengths: activity.getSwimLengths().length,
    count: streams.length,
    streams: witnesses
  };
}

function unchangedRecording(activity: ActivityInterface, basis: FillBasis): boolean {
  const streams = sensorStreams(activity);

  if (basis.start !== +activity.startDate || basis.end !== +activity.endDate || basis.activityType !== activity.type ||
    basis.poolLengths !== activity.getSwimLengths().length || basis.count !== streams.length) return false;

  return streams.every(stream => {
    const witness = basis.streams.get(stream);

    if (!witness) return false;

    if ('revision' in witness) return isNativeStream(stream) && witness.revision === stream.getRecordingRevision();

    return sameGrid(recordedGrid(stream), witness.data);
  });
}

export function captureImportedSensorFillTimes(activity: ActivityInterface, timestamps: Date[], exclusive = false): void {
  const length = Math.max(0, Math.round((+activity.endDate - +activity.startDate) / 1000) + 1);
  const indices = new Set<number>();

  for (const timestamp of timestamps) {
    const index = activity.getDateIndex(timestamp);

    if (Number.isSafeInteger(index) && index >= 0 && index < length) indices.add(index);
  }

  if (!indices.size && !exclusive) {
    importedSensorFillTimes.delete(activity);

    return;
  }

  const clock = length <= 0xffffffff ? Uint32Array.from(indices) : Float64Array.from(indices);
  importedSensorFillTimes.set(activity, { indices: clock, basis: fillBasis(activity), depth: 0, exclusive });
}

/** Retain the same import occupancy through nested regeneration, and refresh its
 * basis only after the library finishes creating or replacing preparation streams. */
export function withImportedSensorFillTimes<Result>(activity: ActivityInterface, generate: () => Result): Result {
  const evidence = importedSensorFillTimes.get(activity);

  if (!evidence) return generate();

  if (evidence.depth === 0 && !unchangedRecording(activity, evidence.basis)) {
    importedSensorFillTimes.delete(activity);

    return generate();
  }

  evidence.depth++;

  try {
    const result = generate();

    if (evidence.depth === 1) evidence.basis = fillBasis(activity);

    return result;
  } catch (error) {
    importedSensorFillTimes.delete(activity);
    throw error;
  } finally {
    evidence.depth--;
  }
}

/** Read only inside an active generation scope. Never persisted in legacy JSON. */
export function getImportedSensorFillTimes(activity: ActivityInterface): Iterable<number> {
  return importedSensorFillTimes.get(activity)?.indices.values() ?? [];
}

/** A source-specific clock can be the complete eligible fill occupancy. */
export function hasExclusiveImportedSensorFillTimes(activity: ActivityInterface): boolean {
  return importedSensorFillTimes.get(activity)?.exclusive ?? false;
}

/** @internal Restore imported occupancy and its revision witness on failed edits. */
export function snapshotImportedSensorFillTimes(activity: ActivityInterface): void {
  journalWeakMap(importedSensorFillTimes, activity);
  const evidence = importedSensorFillTimes.get(activity);

  if (evidence) currentEdit()?.capture(evidence);
}
