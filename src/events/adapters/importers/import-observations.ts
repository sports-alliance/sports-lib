import { ActivityInterface } from '../../../activities/activity.interface';
import { NativeObservationColumns, NativeSampleInput, NativeTimingEvidence } from '../../../streams/native-stream';
import { Stream } from '../../../streams/stream';
import { isInternalStream } from '../../../streams/stream-views';
import { ActivityUtilities } from '../../utilities/activity.utilities';

/** Assign identities before chronological ordering. Stable sorting preserves all timestamp ties. */
export function addImportedObservations(
  activity: ActivityInterface, type: string, samples: NativeSampleInput[], timing: NativeTimingEvidence,
  projection?: readonly (number | null)[], projectionDecimals?: number, projectionEnd?: number
): Stream | undefined {
  if (!samples.length) return undefined;

  if (samples.some((sample, index) => index > 0 && sample.time < samples[index - 1].time)) {
    samples = samples.map((sample, index) => ({ ...sample, id: sample.id ?? index }));
    samples.sort((left, right) => left.time - right.time);
  }

  const stream = Stream.fromImportedSamples(type, samples, timing,
    ActivityUtilities.getDataLength(activity.startDate, activity.endDate), projection, projectionDecimals, projectionEnd);

  activity.addStream(stream);

  return stream;
}

/** Attach an ordered recorded stream directly from normalized columns. Rare
 * out-of-order input follows the stable identity-preserving sample path. */
export function addImportedRecordedColumns(activity: ActivityInterface, type: string, columns: NativeObservationColumns,
  timing: NativeTimingEvidence, projectionDecimals?: number, mergeExisting = false, projectionEnd?: number, displayOnly = false): Stream | undefined {
  if (!columns.values.length && !displayOnly) return undefined;

  if (mergeExisting && activity.hasStreamData(type)) {
    const existing = activity.getStream(type);

    if (!isInternalStream(existing)) throw new Error('Expected importer-owned stream');
    const existingSource = existing.getNativeTimingEvidence()?.sourceId;

    const generated = existing.getSamples().map(sample => ({ ...sample, id: `length:${sample.id}`,
      evidence: { ...sample.evidence, sourceId: sample.evidence?.sourceId ?? existingSource } }));

    const recorded = columns.times.map((time, index): NativeSampleInput => ({ time, value: columns.values[index],
      id: `record:${index}`, validity: columns.invalid?.[index] ? 'invalid' : undefined,
      evidence: { ...columns.evidence?.[index], sourceId: columns.evidence?.[index]?.sourceId ?? timing.sourceId } }));

    const samples = [...generated, ...recorded].sort((a, b) => a.time - b.time);

    const stream = Stream.fromImportedSamples(type, samples, timing,
      ActivityUtilities.getDataLength(activity.startDate, activity.endDate), existing.getUnfilteredData());

    // Preserve the established position of the length-derived metric. Reattach the
    // same following streams so their recording references and order survive.
    const ordered = activity.getAllStreams();
    const following = ordered.slice(ordered.indexOf(existing) + 1);
    activity.removeStream(existing);

    for (const later of following) activity.removeStream(later);
    activity.addStream(stream);
    activity.addStreams(following);

    return stream;
  }

  if (!columns.ordered && columns.times.some((time, index) => index > 0 && time < columns.times[index - 1])) {
    const samples = columns.times.map((time, index): NativeSampleInput => ({ time, value: columns.values[index],
      validity: columns.invalid?.[index] ? 'invalid' : undefined, evidence: columns.evidence?.[index] }));

    return addImportedObservations(activity, type, samples, timing, undefined, projectionDecimals, projectionEnd);
  }

  const stream = Stream.fromImportedSamples(type, columns, timing,
    ActivityUtilities.getDataLength(activity.startDate, activity.endDate), undefined, projectionDecimals, projectionEnd);

  activity.addStream(stream);

  return stream;
}
