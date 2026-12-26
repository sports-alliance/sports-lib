import type { RecordingWindow } from '../../streams/recording-transform';
import type { NativeTimingEvidence, SampleId } from '../../streams/native-stream';
import { guardedPeriod, PERIOD_CONTEXT } from './native-continuity';
import { firstOverlappingSegment } from './native-measurement-support';
import type { TimingPoint } from './native-point-timing';

interface SourceRowClock {
  missing: readonly number[];
  missingSet: ReadonlySet<number>;
  times: readonly number[];
}

type SourceSection = SampleId | undefined;

function addTime(groups: Map<SourceSection, number[]>, section: SourceSection, time: number): void {
  let group = groups.get(section);

  if (!group) groups.set(section, group = []);
  group.push(time);
}

/** An omitted field is a clock position without a measurement. Keep evidence
 * local to its original source recording segment, including overlapping tracks.
 * A supplied observation in that segment supersedes an omitted field. */
export function sourceRowClocks(points: readonly TimingPoint[], timing?: NativeTimingEvidence): Map<SourceSection, SourceRowClock> | undefined {
  if (!timing?.omittedMeasurements?.length) return undefined;
  const omitted = new Map(timing.omittedMeasurements.map(group => [group.segmentId, group.times]));
  const supplied = new Map<SourceSection, number[]>();

  for (const { sample, time } of points) {
    const section = sample.evidence?.segmentId;

    if (omitted.has(section) && (sample.origin === 'recorded' || sample.origin === 'unknown' || sample.origin === 'edited') && !sample.evidence?.timestampEdited)
      addTime(supplied, section, time);
  }

  const clocks = new Map<SourceSection, SourceRowClock>();

  for (const [section, missing] of omitted) {
    const measured = new Set(supplied.get(section));
    const missingSet = new Set(missing.filter(time => !measured.has(time)));

    if (!measured.size || !missingSet.size) continue;
    clocks.set(section, { missing: Array.from(missingSet).sort((a, b) => a - b), missingSet, times: [...measured, ...missingSet].sort((a, b) => a - b) });
  }

  return clocks;
}

function rowIndex(times: readonly number[], time: number): number {
  let left = 0, right = times.length;

  while (left < right) {
    const middle = Math.floor((left + right) / 2);

    if (times[middle] < time) left = middle + 1;
    else right = middle;
  }

  return left;
}

export function nextOmittedRow(clock: SourceRowClock | undefined, time: number): number | undefined {
  return clock?.missing[rowIndex(clock.missing, time)];
}

/** The next and preceding omitted rows delimit any recoverable measurement
 * support. Actual observations at a declared omission have already won in
 * sourceRowClocks, just as they do for the ordinary interval walk. */
export function omittedRowSupportBounds(clock: SourceRowClock, time: number): RecordingWindow {
  const index = rowIndex(clock.missing, time);

  return { start: clock.missing[index - 1] ?? -Infinity, end: clock.missing[index] ?? Infinity };
}

/** Bound the evidence by the uninterrupted recording clock and source extent. */
export function sourceRowBounds(segments: readonly RecordingWindow[], time: number, extent?: RecordingWindow): RecordingWindow | undefined {
  const segment = segments[firstOverlappingSegment(segments, time)];

  if (!segment || time < segment.start) return undefined;
  const start = Math.max(segment.start, extent?.start ?? -Infinity), end = Math.min(segment.end, extent?.end ?? Infinity);

  return start <= time && time <= end ? { start, end } : undefined;
}

/** Independent original row timing can corroborate a sparse field's local measurement period. */
export function sourceRowPeriod(clock: SourceRowClock, segment: RecordingWindow, time: number): number | undefined {
  const { times, missingSet } = clock;

  if (time < segment.start || time > segment.end) return undefined;
  const index = rowIndex(times, time);
  const first = Math.max(rowIndex(times, segment.start), index - PERIOD_CONTEXT);
  const beyond = rowIndex(times, segment.end);
  const last = Math.min(times.length - 1, beyond < times.length && times[beyond] === segment.end ? beyond : beyond - 1, index + PERIOD_CONTEXT);
  let adjacentOmission = false;

  for (let row = first; row <= last; row++) adjacentOmission ||= missingSet.has(times[row]);

  if (!adjacentOmission) return undefined;
  const before = guardedPeriod(times, first, index), after = guardedPeriod(times, index, last);

  return before && after ? Math.min(before.periodMs, after.periodMs) : before?.periodMs ?? after?.periodMs;
}
