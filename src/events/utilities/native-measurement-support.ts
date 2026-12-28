import type { ActivityInterface } from '../../activities/activity.interface';
import type { NativeStreamInterface } from '../../streams/stream.interface';
import type { Stream } from '../../streams/stream';
import type { NativeRecordingBreak, NativeSample, SampleValidity } from '../../streams/native-stream';
import { explicitMeasurementBounds, shiftRecordingTime } from '../../streams/recording-clock';
import type { RecordingWindow } from '../../streams/recording-transform';

/** Ordinary point/interval duration ownership on exact native timestamps.
 * A missing-only position retains its timing evidence, but an omitted field
 * cannot replace a supplied field at the same timestamp. HR and raw beats
 * have their own duplicate and integration rules and must keep their observations. */
export function ordinaryDurationOwners<T extends { time: number }>(samples: readonly T[], validity: (sample: T) => SampleValidity): T[] {
  const owners: T[] = [];

  for (const sample of samples) {
    const previous = owners[owners.length - 1];

    if (previous?.time !== sample.time) owners.push(sample);
    else if (validity(sample) !== 'missing' || validity(previous) === 'missing') owners[owners.length - 1] = sample;
  }

  return owners;
}

/** Find the first active segment with positive possible overlap. A point at a
 * shared stop/restart belongs to the new segment for forward ownership. */
export function firstOverlappingSegment(segments: readonly RecordingWindow[], time: number): number {
  let left = 0, right = segments.length;

  while (left < right) {
    const middle = Math.floor((left + right) / 2);

    if (segments[middle].end <= time) left = middle + 1;
    else right = middle;
  }

  return left;
}

/** Partition intersecting windows while keeping all windows of one original
 * contributor together. Callers may also supply already established links. */
export function partitionWindowIndices<T>(count: number, windows: { start: T; end: T; leg: number }[], compare: (left: T, right: T) => number,
  touching: boolean, linked: readonly (readonly number[])[] = []): number[][] {
  windows.sort((a, b) => compare(a.start, b.start));
  const parents = Array.from({ length: count }, (_, index) => index);

  const root = (leg: number): number => {
    while (parents[leg] !== leg) {
      parents[leg] = parents[parents[leg]];
      leg = parents[leg];
    }

    return leg;
  };

  for (const group of linked) for (const leg of group) parents[root(leg)] = root(group[0]);

  let latest = windows[0];

  for (let index = 1; index < windows.length; index++) {
    const window = windows[index], direction = compare(window.start, latest.end);

    if (direction < 0 || direction === 0 && touching) parents[root(window.leg)] = root(latest.leg);

    if (compare(window.end, latest.end) > 0) latest = window;
  }

  const groups = new Map<number, number[]>();

  for (let index = 0; index < count; index++) {
    const key = root(index), members = groups.get(key) ?? [];

    members.push(index);
    groups.set(key, members);
  }

  return [...groups.values()];
}

export function recordingSupportSegments(active: readonly RecordingWindow[], merged: readonly RecordingWindow[], bounds?: RecordingWindow): RecordingWindow[] {
  const available: RecordingWindow[] = [];
  let first = 0;

  for (const segment of active) {
    let cursor = Math.max(segment.start, bounds?.start ?? -Infinity);
    const end = Math.min(segment.end, bounds?.end ?? Infinity);

    if (end <= cursor) continue;

    while (first < merged.length && merged[first].end <= cursor) first++;

    for (let index = first; index < merged.length && merged[index].start < end; index++) {
      const gap = merged[index];

      if (gap.start > cursor) available.push({ start: cursor, end: gap.start });
      cursor = Math.max(cursor, gap.end);

      if (cursor >= end) break;
    }

    if (end > cursor) available.push({ start: cursor, end });
  }

  return available;
}

/** Each ordered retained range must fit wholly inside one containing range. */
export function rangesWithinRecordingSupport(ranges: readonly RecordingWindow[], support: readonly RecordingWindow[]): boolean {
  let index = 0;

  return ranges.every(range => {
    while (support[index] && support[index].end <= range.start) index++;
    const containing = support[index];

    return !!containing && containing.start <= range.start && containing.end >= range.end;
  });
}

/** Union positive gaps on a sorted clock. Touching gaps may share a duration
 * boundary, but neither proves that a point on that boundary lies inside it. */
function positiveGapUnion(sorted: readonly RecordingWindow[], joinTouching: boolean): RecordingWindow[] {
  const gaps: RecordingWindow[] = [];

  for (const range of sorted) {
    if (range.start === range.end) continue;
    const previous = gaps[gaps.length - 1];

    if (previous && (range.start < previous.end || joinTouching && range.start === previous.end)) previous.end = Math.max(previous.end, range.end);
    else gaps.push({ start: range.start, end: range.end });
  }

  return gaps;
}

/** Union positive gaps without creating apparent endpoints inside an
 * unavailable range. A declared point at an outer gap boundary still has
 * independent arrival semantics. The original source evidence keeps all points. */
export function mergeRecordingWindows(windows: NativeRecordingBreak[]): NativeRecordingBreak[] {
  windows.sort((left, right) => left.start - right.start || left.end - right.end);
  const gaps = positiveGapUnion(windows, true), points: NativeRecordingBreak[] = [];

  for (const range of windows) {
    if (range.start !== range.end || range.originalBounds) continue;
    const previous = points[points.length - 1];
    const point = range.sharedEndpoint ? { start: range.start, end: range.end, sharedEndpoint: range.sharedEndpoint } : { start: range.start, end: range.end };

    if (previous?.start !== point.start) points.push(point);
    // A real source break takes priority when a timer shares its timestamp.
    else if (previous.sharedEndpoint && !range.sharedEndpoint) points[points.length - 1] = point;
  }

  if (!points.length) return gaps;
  const merged: NativeRecordingBreak[] = [];
  let index = 0;

  for (const gap of gaps) {
    while (index < points.length && points[index].start <= gap.start) merged.push(points[index++]);
    merged.push(gap);

    while (index < points.length && points[index].start < gap.end) index++;
  }

  for (; index < points.length; index++) merged.push(points[index]);

  return merged;
}

/** Retained unavailable positions. Open positive interiors retain genuine
 * endpoints; clipping excludes only endpoints strictly within the source gap. */
export function recordingGapInteriors(windows: readonly NativeRecordingBreak[]) {
  const sorted = [...windows].sort((a, b) => a.start - b.start || a.end - b.end);
  const excludedEndpoints = new Set<number>();

  for (const { start, end, originalBounds } of sorted) {
    if (!originalBounds) continue;

    if (originalBounds.start === null || originalBounds.start < start) excludedEndpoints.add(start);

    if (originalBounds.end === null || originalBounds.end > end) excludedEndpoints.add(end);
  }

  return { ranges: positiveGapUnion(sorted, false), excludedEndpoints };
}

export function inRecordingGapInterior({ ranges, excludedEndpoints }: ReturnType<typeof recordingGapInteriors>, time: number): boolean {
  const gap = ranges[firstOverlappingSegment(ranges, time)];

  return excludedEndpoints.has(time) || !!gap && gap.start < time && time < gap.end;
}

/** Clip supported measurements to ordered active recording segments. The caller
 * supplies any inferred forward endpoint for an ordinary point; explicit
 * measurement intervals (including retained crop support) own their own bounds.
 * Family-specific numerical eligibility remains the caller's responsibility. */
export function measurementSupport(sample: NativeSample, segments: readonly RecordingWindow[], pointEnd = sample.time): RecordingWindow[] {
  if (sample.validity !== 'valid' || sample.value === null || !Number.isFinite(sample.value)) return [];

  const interval = sample.evidence?.interval;

  if (!interval) {
    const segment = segments[firstOverlappingSegment(segments, sample.time)];

    // A paused or foreign point cannot acquire duration at the next resume or leg.
    if (!segment || sample.time < segment.start || !Number.isFinite(pointEnd)) return [];
    const end = Math.min(pointEnd, segment.end);

    return end > sample.time ? [{ start: sample.time, end }] : [];
  }

  const bounds = explicitMeasurementBounds(sample);

  return bounds ? clipMeasurementWindow(bounds, segments) : [];
}

export function clipMeasurementWindow(window: RecordingWindow, segments: readonly RecordingWindow[]): RecordingWindow[] {
  const { start, end } = window;
  const supported: RecordingWindow[] = [];

  for (let index = firstOverlappingSegment(segments, start); index < segments.length && segments[index].start < end; index++) {
    const segment = segments[index];
    const left = Math.max(start, segment.start), right = Math.min(end, segment.end);

    if (right > left) supported.push({ start: left, end: right });
  }

  return supported;
}


/** An ordinary point belongs to an active half-open segment. The genuine
 * activity endpoint may remain an extremum without owning forward duration. */
export function activeObservation(time: number, segments: readonly RecordingWindow[], terminal: number): boolean {
  const index = firstOverlappingSegment(segments, time);
  const segment = segments[index];

  return !!segment && time >= segment.start || time === terminal && index > 0 && segments[index - 1].end === terminal;
}

/** Legacy rounded closing slots remain extrema only. Explicit calculated
 * intervals require their actual overlap and cannot use this exception. */
export function legacyClosingValue(activity: ActivityInterface, source: NativeStreamInterface | Stream, bounds: RecordingWindow,
  active: readonly RecordingWindow[], eligible: (value: number) => boolean): number | undefined {
  const projectedEnd = activity.getDateIndex(activity.endDate) * 1000;

  if (projectedEnd <= bounds.end || !activeObservation(bounds.end, active, bounds.end)) return undefined;
  let closing: number | undefined;

  source.forEachSample((value, time, _id, validity, origin) => {
    if (time === projectedEnd && origin === 'unknown' && validity === 'valid' && value !== null && Number.isFinite(value) && eligible(value)) closing = value;
  }, { start: projectedEnd, end: projectedEnd + 1 });

  return closing;
}

/** First observation with a time at or beyond this half-open boundary. */
export function firstObservationAtOrAfter(observations: readonly { time: number }[], time: number): number {
  let left = 0, right = observations.length;

  while (left < right) {
    const middle = Math.floor((left + right) / 2);

    if (observations[middle].time < time) left = middle + 1;
    else right = middle;
  }

  return left;
}

/** Nearest elapsed-second selection keeps the observation's actual timestamp. */
export function elapsedSecondPosition(time: number, start: number) {
  const elapsed = shiftRecordingTime(time, -start), tick = Math.round(elapsed / 1000);

  return { tick, deviation: Math.abs(shiftRecordingTime(elapsed, -tick * 1000)) };
}
