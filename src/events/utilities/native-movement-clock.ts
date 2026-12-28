import type { ActivityInterface } from '../../activities/activity.interface';
import { DataLatitudeDegrees } from '../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../data/data.longitude-degrees';
import type { NativeRecordingBreak, NativeSample, NativeTimingEvidence, SampleId } from '../../streams/native-stream';
import type { RecordingWindow } from '../../streams/recording-transform';
import type { NativeStreamInterface, StreamInterface } from '../../streams/stream.interface';
import type { Stream } from '../../streams/stream';
import { hasNativeRecording, isNativeStream } from '../../streams/stream-views';
import { acquisitionPoint, type NativeTimingIssue } from './native-point-timing';
import { mergeRecordingWindows } from './native-measurement-support';
import { coordinateClockCandidates, type CoordinateTiming, type MovementSample, type MovementAlternativeOwners } from './native-coordinate-rows';

export type NativeMovementStream = NativeStreamInterface | Stream;

export function nativeMovementRecording(stream: StreamInterface | undefined): NativeMovementStream | undefined {
  return stream && isNativeStream(stream) && hasNativeRecording(stream) ? stream : undefined;
}

export function nativeMovementStream(activity: ActivityInterface, type: string): NativeMovementStream | undefined {
  return nativeMovementRecording(activity.getAllStreams().find(stream => stream.type === type));
}

export interface CoordinateRecording extends CoordinateTiming {
  latitude: readonly MovementSample[];
  longitude: readonly MovementSample[];
  breaks: NativeRecordingBreak[];
  latitudeExtents: ReadonlyMap<SampleId, RecordingWindow>;
  longitudeExtents: ReadonlyMap<SampleId, RecordingWindow>;
  clockIssues?: { latitude: readonly NativeTimingIssue[]; longitude: readonly NativeTimingIssue[] };
}

interface MovementClock {
  original: readonly NativeSample[];
  refined: readonly NativeSample[];
  conflicted: ReadonlyMap<SampleId | undefined, ReadonlySet<number>>;
  issues: readonly NativeTimingIssue[];
}

/** Missing field rows and compatibility repairs do not contradict an original
 * supplied acquisition at the same time. Independently positioned observations
 * and explicit breaks still participate in clock resolution. */
function movementClockCandidates(samples: readonly NativeSample[], timing: NativeTimingEvidence, alternatives?: MovementAlternativeOwners): readonly NativeSample[] {
  const alternative = (sample: NativeSample) => sample.validity === 'missing' || sample.origin === 'repaired';

  if (!samples.some((sample, index) => alternative(sample) && (samples[index - 1]?.time === sample.time || samples[index + 1]?.time === sample.time))) return samples;
  const retained: NativeSample[] = [];
  const sourceKey = (sample: NativeSample) => JSON.stringify([sample.evidence?.segmentId, sample.evidence?.sourceId ?? timing.sourceId, sample.evidence?.sensorId ?? timing.sensorId]);
  let first = 0;

  while (first < samples.length) {
    let next = first + 1;

    while (samples[next]?.time === samples[first].time) next++;

    if (next === first + 1) retained.push(samples[first]);
    else {
      const group = samples.slice(first, next), supplied = new Map<string, Map<number | undefined, NativeSample[]>>();
      const discarded = new Set<SampleId>(), breaks = new Set<SampleId>();
      const ownerIds = new Map<object, readonly SampleId[]>();

      for (const sample of group) {
        if (alternative(sample) || sample.evidence?.cropBoundary) continue;
        const source = sourceKey(sample), position = sample.evidence?.acquisitionPosition;
        let positions = supplied.get(source);

        if (!positions) supplied.set(source, positions = new Map());
        const owners = positions.get(position) ?? [];

        owners.push(sample);
        positions.set(position, owners);
      }

      for (const sample of group) {
        if (!alternative(sample)) continue;
        const positions = supplied.get(sourceKey(sample)), position = sample.evidence?.acquisitionPosition;

        if (!positions || position !== undefined && !positions.has(position)) continue;
        // Missing-field breaks belong to a uniquely located original acquisition.
        // They are independent of whether the alternative owns a source record ID.
        const owners = position === undefined ? positions.size === 1 ? positions.values().next().value : undefined : positions.get(position);

        if (sample.evidence?.discontinuityBefore) {
          if (!owners) continue;

          for (const owner of owners) breaks.add(owner.id);
        }

        discarded.add(sample.id);

        if (alternatives) {
          const group = owners ?? positions;
          let ids = ownerIds.get(group);

          if (!ids) {
            ids = (owners ?? [...positions.values()].flat()).map(item => item.id);
            ownerIds.set(group, ids);
          }

          alternatives.set(sample.id, ids);
        }
      }

      for (const sample of group) if (!discarded.has(sample.id)) retained.push(breaks.has(sample.id) ?
        { ...sample, evidence: { ...sample.evidence, discontinuityBefore: true } } : sample);
    }

    first = next;
  }

  return retained;
}

/** A contrary declaration invalidates refinement of its original tied group.
 * Retain those wall-clock observations while resolving unaffected groups. */
function movementClock(stream: NativeMovementStream, paired?: readonly NativeSample[], alternatives?: MovementAlternativeOwners): MovementClock {
  const all = paired ?? stream.getSamples(), timing = stream.getNativeTimingEvidence();
  const samples = all.some(sample => sample.evidence?.movementCropRole === 'non-owner') ? all.filter(sample => sample.evidence?.movementCropRole !== 'non-owner') : all;
  const original = paired ? samples : timing?.acquisitionClock?.verified ? movementClockCandidates(samples, timing, alternatives) : samples;
  const issues: NativeTimingIssue[] = [], conflicted = new Map<SampleId | undefined, Set<number>>();

  const conflict = (sample: NativeSample) => {
    const section = sample.evidence?.segmentId;
    let times = conflicted.get(section);

    if (!times) conflicted.set(section, times = new Set());
    times.add(sample.time);
  };

  for (const sample of original) if (sample.evidence?.movementCropRole === 'clock-conflict') {
    conflict(sample);
    issues.push({ kind: 'source-conflict', start: sample.time, end: sample.time });
  }

  if (!timing?.acquisitionClock?.verified) return { original, refined: original, conflicted, issues };
  const acquisitions = new Map<SampleId | undefined, Map<number, NativeSample>>();

  const refined = original.map(sample => {
    if (sample.evidence?.cropBoundary || sample.evidence?.movementCropRole === 'clock-conflict') return sample;
    const before = issues.length;
    const { time, position } = acquisitionPoint(sample, timing, issues);
    const section = sample.evidence?.segmentId;

    if (position !== undefined && sample.evidence?.acquisitionPosition !== undefined) {
      let known = acquisitions.get(section);

      if (!known) acquisitions.set(section, known = new Map());
      const earlier = known.get(position);

      if (earlier && (earlier.time !== sample.time || earlier.evidence?.sourceRecordId !== sample.evidence.sourceRecordId)) {
        conflict(earlier);
        issues.push({ kind: 'source-conflict', start: Math.min(earlier.time, sample.time), end: Math.max(earlier.time, sample.time) });
      }

      known.set(position, sample);
    }

    if (issues.length !== before) conflict(sample);

    return time === sample.time ? sample : { ...sample, time, rawTime: sample.time };
  });

  return { original, refined, conflicted, issues };
}

function conflictGroups(clocks: readonly MovementClock[]): Map<SampleId | undefined, number[]> {
  const groups = new Map<SampleId | undefined, Set<number>>();

  for (const clock of clocks) for (const [section, times] of clock.conflicted) {
    let group = groups.get(section);

    if (!group) groups.set(section, group = new Set());

    for (const time of times) group.add(time);
  }

  return new Map(Array.from(groups, ([section, times]) => [section, [...times].sort((a, b) => a - b)]));
}

/** An unresolved group retains its real wall-clock points without granting
 * displacement across it. Adjacent verified groups keep their refined times.
 * Both coordinate components share these calculation-only boundaries. */
function clockSamples(clock: MovementClock, groups = conflictGroups([clock])): readonly MovementSample[] {
  if (!groups.size && clock.refined === clock.original) return clock.original;
  const cursors = new Map<SampleId | undefined, number>();

  const samples = groups.size ? clock.refined.map((sample, index): MovementSample => {
    const original = clock.original[index], section = original.evidence?.segmentId, times = groups.get(section);

    if (!times) return sample;
    let cursor = cursors.get(section) ?? 0;

    while (cursor < times.length && times[cursor] < original.time) cursor++;
    cursors.set(section, cursor);
    const unresolved = times[cursor] === original.time;

    return { ...(unresolved ? original : sample), clockSection: 2 * cursor + Number(unresolved) };
  }) : clock.refined;

  return samples.some((sample, index) => index > 0 && sample.time < samples[index - 1].time) ? [...samples].sort((a, b) => a.time - b.time) : samples;
}

/** Movement diagnostics can report the original conflicting
 * acquisition declarations without retaining per-observation cache state. */
export function nativeMovementClockIssues(activity: ActivityInterface, type: string): readonly NativeTimingIssue[] {
  const stream = nativeMovementStream(activity, type);

  if (stream && (type === DataLatitudeDegrees.type || type === DataLongitudeDegrees.type)) {
    const latitude = nativeMovementStream(activity, DataLatitudeDegrees.type), longitude = nativeMovementStream(activity, DataLongitudeDegrees.type);

    if (latitude && longitude) {
      const { left, right } = coordinateClocks(latitude, longitude);

      return (type === DataLatitudeDegrees.type ? left : right).issues;
    }
  }

  return stream ? movementClock(stream).issues : [];
}

export function sourceExtents(timing?: NativeTimingEvidence): Map<SampleId, RecordingWindow> {
  return new Map(timing?.recordingSegments?.map(segment => [segment.id, segment]));
}

function coordinateClocks(latitude: NativeMovementStream, longitude: NativeMovementStream, alternatives?: readonly [MovementAlternativeOwners, MovementAlternativeOwners]) {
  const latitudeTiming = latitude.getNativeTimingEvidence(), longitudeTiming = longitude.getNativeTimingEvidence();
  const [latitudeRows, longitudeRows] = coordinateClockCandidates(latitude.getSamples(), longitude.getSamples(), { latitudeTiming, longitudeTiming }, alternatives);
  const left = movementClock(latitude, latitudeRows), right = movementClock(longitude, longitudeRows);

  return { latitudeTiming, longitudeTiming, left, right };
}

export function coordinateRecording(latitude: NativeMovementStream, longitude: NativeMovementStream, alternatives?: readonly [MovementAlternativeOwners, MovementAlternativeOwners], inspect = false): CoordinateRecording {
  const { latitudeTiming, longitudeTiming, left, right } = coordinateClocks(latitude, longitude, alternatives);
  const conflicted = conflictGroups([left, right]);

  return { latitude: clockSamples(left, conflicted), longitude: clockSamples(right, conflicted), latitudeTiming, longitudeTiming,
    breaks: mergeRecordingWindows([...(latitudeTiming?.discontinuities ?? []), ...(longitudeTiming?.discontinuities ?? [])]),
    latitudeExtents: sourceExtents(latitudeTiming), longitudeExtents: sourceExtents(longitudeTiming),
    ...(inspect && { clockIssues: { latitude: left.issues, longitude: right.issues } }) };
}

export function withinSource(time: number, sample: NativeSample, timing: NativeTimingEvidence | undefined, extents: ReadonlyMap<SampleId, RecordingWindow>): boolean {
  const bounds = timing?.activityBounds;
  const extent = sample.evidence?.segmentId === undefined ? undefined : extents.get(sample.evidence.segmentId);

  return (!bounds || time >= bounds.start && time <= bounds.end) && (!extent || time >= extent.start && time <= extent.end);
}

/** The same resolved observation clock is used for cumulative movement and cropping. */
export function resolvedMovementSamples(stream: NativeMovementStream, alternatives?: MovementAlternativeOwners): readonly MovementSample[] {
  return clockSamples(movementClock(stream, undefined, alternatives));
}
