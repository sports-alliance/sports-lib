import type { ActivityInterface } from '../../activities/activity.interface';
import { NativeObservations, NativeObservationColumns, NativeSample, NativeSampleInput, NativeTimingEvidence } from '../../streams/native-stream';

const recordings = new WeakMap<ActivityInterface, Map<string, NativeObservations>>();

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
