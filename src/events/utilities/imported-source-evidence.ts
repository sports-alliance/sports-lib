import { RecordingTransform, intersectRecordingWindow, transformSamples, transformTiming, type MovementCrop } from '../../streams/recording-transform';
import { currentEdit, journalWeakMap } from '../../streams/recording-edits';
import { DataGNSSDistance } from '../../data/data.gnss-distance';
import { STRICT_GNSS_COUNTER_EVIDENCE, isBridgedGnssSource } from '../../activities/geographic-policy';
import { isNativeStream } from '../../streams/stream-views';
import type { ActivityInterface } from '../../activities/activity.interface';
import type { StreamJSONInterface } from '../../streams/stream';
import { decodeObservations, decodeRecordingValues, encodeObservations, encodeRecordingValues, NATIVE_JSON_VERSION, validateRecordingJSON } from '../../streams/recording-json';
import { NativeObservations, NativeObservationColumns, NativeSample, NativeSampleInput, NativeTimingEvidence } from '../../streams/native-stream';

// The two public package formats must recognize the same imported activity.
const sourceEvidenceKey = Symbol.for('@sports-alliance/sports-lib/imported-source-evidence');
// SAFETY: this package owns the global key and initializes it only with a WeakMap.

const scope = globalThis as typeof globalThis & { [sourceEvidenceKey]?: WeakMap<ActivityInterface, Map<string, NativeObservations>> };
const recordings = (scope[sourceEvidenceKey] ??= new WeakMap());

/** Retain supplied observations which do not establish an independent stream. */
export function retainImportedSourceEvidence(activity: ActivityInterface, type: string, columns: NativeObservationColumns, timing: NativeTimingEvidence): void {
  let byType = recordings.get(activity);

  if (!byType) recordings.set(activity, byType = new Map());
  const unordered = columns.times.some((time, index) => index > 0 && time < columns.times[index - 1]);

  const samples = unordered ? columns.times.map((time, index): NativeSampleInput => ({ time, id: index,
    value: columns.values[index], validity: columns.invalid?.[index] ? 'invalid' : undefined,
    evidence: columns.evidence?.[index] })).sort((a, b) => a.time - b.time) : [];

  byType.set(type, new NativeObservations(samples, timing, unordered ? undefined : columns, type));
}

function sourceEvidence(activity: ActivityInterface, type: string): Readonly<{
  samples: readonly NativeSample[];
  timing: NativeTimingEvidence | undefined;
}> | undefined {
  const recording = recordings.get(activity)?.get(type);

  if (!recording) return undefined;
  const samples: NativeSample[] = [];
  recording.forEach((value, time, id, validity, origin, evidence) => samples.push(Object.freeze({ value, time, id, validity, origin, evidence })));

  return Object.freeze({ samples: Object.freeze(samples), timing: recording.timing });
}

/** Imported observations do not expose the library's derived fallback. */
export function importedSourceEvidence(activity: ActivityInterface, type: string) {
  return type === STRICT_GNSS_COUNTER_EVIDENCE ? undefined : sourceEvidence(activity, type);
}

export function strictGnssCounterEvidence(activity: ActivityInterface) {
  return sourceEvidence(activity, STRICT_GNSS_COUNTER_EVIDENCE);
}

function hasBridgedGnssStream(activity: ActivityInterface): boolean {
  const stream = activity.getAllStreams().find(item => item.type === DataGNSSDistance.type);

  return !!stream && isNativeStream(stream) && isBridgedGnssSource(stream.getNativeTimingEvidence()?.sourceId);
}

/** @internal Store exact original evidence without reassigning native sample identities. */
export function retainImportedNativeSamples(activity: ActivityInterface, type: string, samples: readonly NativeSample[], timing?: NativeTimingEvidence): void {
  let byType = recordings.get(activity);

  if (!byType) recordings.set(activity, byType = new Map());
  byType.set(type, new NativeObservations(samples, timing, undefined, type === STRICT_GNSS_COUNTER_EVIDENCE ? DataGNSSDistance.type : type));
}

/** Retire detached evidence when its generated recording is replaced. */
export function clearStrictGnssCounterEvidence(activity: ActivityInterface): void {
  const byType = recordings.get(activity);

  if (!byType?.has(STRICT_GNSS_COUNTER_EVIDENCE)) return;
  currentEdit()?.capture(byType);
  byType.delete(STRICT_GNSS_COUNTER_EVIDENCE);
}

/** @internal The native recordings are immutable; only their activity association may change. */
export function snapshotImportedSourceEvidence(activity: ActivityInterface): void {
  journalWeakMap(recordings, activity);
  const byType = recordings.get(activity);

  if (byType) currentEdit()?.capture(byType);
}

/** Capture the immutable source associations before the activity's membership changes. */
export function prepareSourceEvidence(source: ActivityInterface, transform?: RecordingTransform, movement?: ReadonlyMap<string, MovementCrop>): (target: ActivityInterface) => void {
  const prior = recordings.get(source);

  const prepared = prior && new Map(Array.from(prior, ([type, recording]) => {
    if (!transform) return [type, recording] as const;
    const originals = sourceEvidence(source, type)!.samples;
    const crop = movement?.get(type);
    const samples = crop?.boundarySamples.length ? [...originals, ...crop.boundarySamples].sort((a, b) => a.time - b.time) : originals;
    const effective = crop?.discontinuities?.length ? { ...transform, sourceDiscontinuities: [...transform.sourceDiscontinuities ?? [], ...crop.discontinuities] } : transform;
    const timing = transformTiming(recording.timing, effective);
    const recordingType = type === STRICT_GNSS_COUNTER_EVIDENCE ? DataGNSSDistance.type : type;
    const retained = transformSamples(recordingType, samples, intersectRecordingWindow(recording.timing, transform), { movement: crop, sourceSamples: originals, sourceTiming: recording.timing, targetTiming: timing });

    return [type, new NativeObservations(retained, timing, undefined, recordingType)] as const;
  }));

  return target => {
    journalWeakMap(recordings, target);

    if (prepared) {
      const restored = new Map(prepared);

      if (restored.has(STRICT_GNSS_COUNTER_EVIDENCE) && !hasBridgedGnssStream(target)) restored.delete(STRICT_GNSS_COUNTER_EVIDENCE);
      recordings.set(target, restored);
    } else recordings.delete(target);
  };
}

export function hasImportedSourceEvidence(activity: ActivityInterface): boolean {
  return !!recordings.get(activity)?.size;
}

/** Detached recordings occupy their own wire entries and never become activity stream membership. */
export function importedSourceEvidenceToJSON(activity: ActivityInterface): StreamJSONInterface[] {
  return Array.from(recordings.get(activity) ?? []).filter(([type]) => type !== STRICT_GNSS_COUNTER_EVIDENCE || hasBridgedGnssStream(activity)).map(([type, recording]) => {
    const { data, nonFinite } = encodeRecordingValues(recording.values);

    return { type, data, role: 'source-evidence', recording: { schemaVersion: NATIVE_JSON_VERSION, kind: 'observations', revision: 0,
      observations: encodeObservations(recording), timing: recording.timing, nonFinite } };
  });
}

export function restoreImportedSourceEvidence(activity: ActivityInterface, json: StreamJSONInterface): void {
  const recording = json.recording!;
  validateRecordingJSON(recording);

  if (recording.kind !== 'observations' || recording.revision !== 0 || !recording.observations || recording.projection !== undefined || recording.nextEditId !== undefined || recording.reservedIds !== undefined || json.sampleTimes !== undefined || json.intervalSupport !== undefined)
    throw new RangeError('Invalid detached native recording');
  const decoded = decodeObservations(decodeRecordingValues(json.data, recording.nonFinite), recording.observations, recording.timing, json.type === STRICT_GNSS_COUNTER_EVIDENCE ? DataGNSSDistance.type : json.type);
  let byType = recordings.get(activity);

  if (!byType) recordings.set(activity, byType = new Map());

  if (byType.has(json.type)) throw new RangeError('Duplicate detached native recording');
  byType.set(json.type, decoded);
}
