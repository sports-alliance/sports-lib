import type { NativeStreamInterface, StreamInterface } from '../../streams/stream.interface';
import type { Stream } from '../../streams/stream';
import { hasNativeRecording, isNativeStream } from '../../streams/stream-views';

export type SegmentOwner = string | number | null | undefined;

/** A TCX source field can carry structural groups without creating an inferred gap. */
export function tcxRecording(stream: StreamInterface): NativeStreamInterface | Stream | undefined {
  return isNativeStream(stream) && stream.getNativeTimingEvidence()?.sourceId?.startsWith('tcx:') && hasNativeRecording(stream) ? stream : undefined;
}

export interface TCXProjectedContinuity {
  owners: SegmentOwner[];
  invalidBefore: Set<number>;
}

/** Retain the winning endpoint and prior invalid timestamps separately. An invalid
 * followed by a valid point at a different timestamp in the same slot still breaks support. */
export function tcxSegmentOwners(stream: StreamInterface, length: number, projectionEnd: number): TCXProjectedContinuity | undefined {
  const recording = tcxRecording(stream);

  if (!recording) return undefined;
  const owners = new Array<SegmentOwner>(length);
  const invalidBefore = new Set<number>();
  let previousTime: number | undefined, previousInvalid = false;

  const retainBoundary = () => {
    if (previousInvalid && previousTime !== undefined) invalidBefore.add(Math.round(previousTime / 1000));
  };

  recording.forEachSample((_value, time, _id, validity, _origin, evidence) => {
    const index = Math.round(time / 1000);

    if (time < 0 || time >= projectionEnd || index >= length || validity === 'missing') return;

    if (time !== previousTime) retainBoundary();
    previousTime = time;
    previousInvalid = validity === 'invalid';
    owners[index] = previousInvalid ? null : evidence?.segmentId ?? 0;
  });
  retainBoundary();

  return { owners, invalidBefore };
}

/** Historical back/forth display fill is local to the observed recording group.
 * Ambiguous overlapping group extents cannot supply a missing display value. */
export function fillTCXRecordingSegments(stream: StreamInterface, source: readonly (number | null)[], fillGrid: readonly (number | null)[], projectionEnd: number): (number | null)[] | undefined {
  const recording = tcxRecording(stream);
  const extents = recording?.getNativeTimingEvidence()?.recordingSegments;

  if (!recording || !extents?.length) return undefined;
  const length = fillGrid.length;
  const groups = new Array<SegmentOwner>(length);
  const owners = new Array<SegmentOwner>(length);
  const current = new Map<string | number, number>();

  for (const { id, start, end } of extents) {
    if (end < 0 || start >= projectionEnd) continue;

    for (let index = Math.max(0, Math.round(start / 1000)); index <= Math.min(length - 1, Math.round(Math.min(end, projectionEnd) / 1000)); index++) {
      groups[index] = groups[index] === undefined ? id : null;
    }
  }

  recording.forEachSample((_value, time, _id, validity, _origin, evidence) => {
    const index = Math.round(time / 1000), group = evidence?.segmentId;

    if (group === undefined || time < 0 || time >= projectionEnd || index >= length || validity === 'missing') return;
    owners[index] = group;
  });

  for (let index = 0; index < length; index++) {
    const group = owners[index], value = source[index];

    if (group !== undefined && group !== null && value != null && !current.has(group)) current.set(group, value);
  }

  return Array.from({ length }, (_, index) => {
    const value = source[index] ?? null;
    const owner = owners[index];

    if (value !== null) {
      if (owner !== undefined && owner !== null) current.set(owner, value);

      return value;
    }

    const group = groups[index];

    return fillGrid[index] !== null && group !== undefined && group !== null ? current.get(group) ?? null : null;
  });
}
