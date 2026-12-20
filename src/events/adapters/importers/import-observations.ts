import { ActivityInterface } from '../../../activities/activity.interface';
import { NativeObservationColumns, NativeSampleInput, NativeTimingEvidence } from '../../../streams/native-stream';
import { Stream } from '../../../streams/stream';
import { ActivityUtilities } from '../../utilities/activity.utilities';

/** Assign identities before chronological ordering. Stable sorting preserves all timestamp ties. */
export function addImportedObservations(
  activity: ActivityInterface, type: string, samples: NativeSampleInput[], timing: NativeTimingEvidence,
  projection?: readonly (number | null)[], projectionDecimals?: number
): Stream | undefined {
  if (!samples.length) return undefined;

  if (samples.some((sample, index) => index > 0 && sample.time < samples[index - 1].time)) {
    samples = samples.map((sample, index) => ({ ...sample, id: sample.id ?? index }));
    samples.sort((left, right) => left.time - right.time);
  }

  const stream = Stream.fromImportedSamples(type, samples, timing,
    ActivityUtilities.getDataLength(activity.startDate, activity.endDate), projection, projectionDecimals);

  activity.addStream(stream);

  return stream;
}

/** Attach an ordered recorded stream directly from normalized columns. Rare
 * out-of-order input follows the stable identity-preserving sample path. */
export function addImportedRecordedColumns(activity: ActivityInterface, type: string, columns: NativeObservationColumns,
  timing: NativeTimingEvidence, projectionDecimals?: number): Stream | undefined {
  if (!columns.values.length) return undefined;

  if (columns.times.some((time, index) => index > 0 && time < columns.times[index - 1])) {
    const samples = columns.times.map((time, index): NativeSampleInput => ({ time, value: columns.values[index],
      validity: columns.invalid?.[index] ? 'invalid' : undefined, evidence: columns.evidence?.[index] }));

    return addImportedObservations(activity, type, samples, timing, undefined, projectionDecimals);
  }

  const stream = Stream.fromImportedSamples(type, columns, timing,
    ActivityUtilities.getDataLength(activity.startDate, activity.endDate), undefined, projectionDecimals);

  activity.addStream(stream);

  return stream;
}
