import { RecordingTransform, intersectRecordingWindow, transformSamples, transformTiming } from '../../streams/recording-transform';
import { currentEdit, journalWeakMap } from '../../streams/recording-edits';
import type { ActivityInterface } from '../../activities/activity.interface';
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

  byType.set(type, new NativeObservations(samples, timing, unordered ? undefined : columns));
}

export function importedSourceEvidence(activity: ActivityInterface, type: string): Readonly<{
  samples: readonly NativeSample[];
  timing: NativeTimingEvidence | undefined;
}> | undefined {
  const recording = recordings.get(activity)?.get(type);

  if (!recording) return undefined;
  const samples: NativeSample[] = [];
  recording.forEach((value, time, id, validity, origin, evidence) => samples.push(Object.freeze({ value, time, id, validity, origin, evidence })));

  return Object.freeze({ samples: Object.freeze(samples), timing: recording.timing });
}

/** @internal Store exact original evidence without reassigning native sample identities. */
export function retainImportedNativeSamples(activity: ActivityInterface, type: string, samples: readonly NativeSample[], timing?: NativeTimingEvidence): void {
  let byType = recordings.get(activity);

  if (!byType) recordings.set(activity, byType = new Map());
  byType.set(type, new NativeObservations(samples, timing));
}

/** @internal The native recordings are immutable; only their activity association may change. */
export function snapshotImportedSourceEvidence(activity: ActivityInterface): void {
  journalWeakMap(recordings, activity);
  const byType = recordings.get(activity);

  if (byType) currentEdit()?.capture(byType);
}

/** Capture the immutable source associations before the activity's membership changes. */
export function prepareSourceEvidence(source: ActivityInterface, transform?: RecordingTransform): (target: ActivityInterface) => void {
  const prior = recordings.get(source);

  const prepared = prior && new Map(Array.from(prior, ([type, recording]) => {
    if (!transform) return [type, recording] as const;
    const samples = importedSourceEvidence(source, type)!.samples;

    return [type, new NativeObservations(transformSamples(type, samples, intersectRecordingWindow(recording.timing, transform)), transformTiming(recording.timing, transform))] as const;
  }));

  return target => {
    journalWeakMap(recordings, target);

    if (prepared) recordings.set(target, new Map(prepared));
    else recordings.delete(target);
  };
}
