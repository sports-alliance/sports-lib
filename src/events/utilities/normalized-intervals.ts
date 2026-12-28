import { activeRecordingDurationMs } from '../../activities/active-recording-timeline';
import type { RecordingWindow } from '../../streams/recording-transform';
import { shiftRecordingTime } from '../../streams/recording-clock';
import type { NativeMeasurementInterval } from './native-measurement-timing';
import { firstOverlappingSegment } from './native-measurement-support';
import type { SampleId } from '../../streams/native-stream';

const WINDOW_MS = 30000;
const CADENCE_MS = 1000;

export interface RollingWindow extends RecordingWindow { fourthPower: number }

export interface RollingNormalization {
  value: number | null;
  fourthSum: number;
  windowCount: number;
  representedDurationMs: number;
  representedSupport: readonly RecordingWindow[];
  tailWindows?: RollingTailWindow[];
}

/** Actual uninterrupted run and its otherwise eligible shifted final window. */
export interface RollingTailWindow extends RecordingWindow {
  scheduledEnd: number;
}

/** Each represented run owns its own 30-second start and one-second window cadence.
 * Known eligible terminal windows must agree with the represented support, including blocked shifts. */
export function representedRollingWindowCount(support: readonly RecordingWindow[], timerStops: readonly number[] = [],
  knownTails?: readonly RollingTailWindow[]): number | null {
  let count = 0, tailIndex = 0;

  for (const { start, end } of support) {
    const duration = shiftRecordingTime(end, -start);

    if (end < shiftRecordingTime(start, WINDOW_MS)) return null;
    const additional = Math.round(shiftRecordingTime(duration, -WINDOW_MS) / CADENCE_MS);
    const scheduledEnd = shiftRecordingTime(start, WINDOW_MS + additional * CADENCE_MS);
    const shortfall = shiftRecordingTime(scheduledEnd, -end);

    if (shortfall < 0 || shortfall > 5 || shortfall > 0 && (!additional || timerBlocksAdjustment(timerStops, end, scheduledEnd))) return null;

    if (knownTails !== undefined) {
      const tail = knownTails[tailIndex];

      if (tail?.start === start) {
        if (timerBlocksAdjustment(timerStops, tail.end, tail.scheduledEnd)) {
          // Both scheduled endpoints belong to the same original run clock.
          if (end !== scheduledEnd || shiftRecordingTime(start, WINDOW_MS + (additional + 1) * CADENCE_MS) !== tail.scheduledEnd) return null;
        } else if (end !== tail.end) return null;
        tailIndex++;
      } else if (shortfall > 0) return null;
    }

    count += additional + 1;
  }

  return Number.isSafeInteger(count) && (knownTails === undefined || tailIndex === knownTails.length) ? count : null;
}

interface Cursor {
  index: number;
  time: number;
}

/** Advance through contiguous measurement support, accumulating only the
 * portion crossed by this cursor. Both window edges advance monotonically. */
function advance(intervals: readonly NativeMeasurementInterval[], cursor: Cursor, limit: number, time: number): number {
  let energy = 0;

  while (cursor.index < limit && cursor.time < time) {
    const interval = intervals[cursor.index];
    const end = Math.min(time, interval.end);
    energy += interval.sample.value! * shiftRecordingTime(end, -cursor.time);
    cursor.time = end;

    if (end === interval.end) cursor.index++;
  }

  return energy;
}

function timerBlocksAdjustment(stops: readonly number[], end: number, scheduled: number): boolean {
  let left = 0, right = stops.length;

  while (left < right) {
    const middle = Math.floor((left + right) / 2);

    if (stops[middle] < end) left = middle + 1;
    else right = middle;
  }

  return left < stops.length && stops[left] <= scheduled;
}

/** O1: a small endpoint discrepancy alone is insufficient. Require one
 * independent original observation per credible local period and a consistent
 * rate across the run. Editable timer stops are evaluated separately. */
function mayShiftFinalWindow(intervals: readonly NativeMeasurementInterval[], first: number, limit: number, scheduled: number,
  start = intervals[first].start, end = intervals[limit - 1].end): boolean {
  const period = intervals[limit - 1].periodMs;
  const shortfall = shiftRecordingTime(scheduled, -end);

  if (!(shortfall > 0 && shortfall <= 5 && shortfall < period / 2)) return false;

  const ids = new Set<SampleId>();
  const sourceRecords = new Set<number>();

  for (let index = first; index < limit; index++) {
    const interval = intervals[index], sample = interval.sample;

    if (sample.origin !== 'recorded' && sample.origin !== 'edited' || sample.evidence?.timestampEdited ||
      Math.round(Math.max(period, interval.periodMs) / Math.min(period, interval.periodMs)) !== 1) return false;

    if (ids.has(sample.id)) continue;
    ids.add(sample.id);
    const sourceRecord = sample.evidence?.sourceRecordId;

    if (sourceRecord !== undefined) {
      if (sourceRecords.has(sourceRecord)) return false;
      sourceRecords.add(sourceRecord);
    }
  }

  return ids.size === Math.round(shiftRecordingTime(scheduled, -start) / period);
}

function contiguousRunLimit(intervals: readonly NativeMeasurementInterval[], first: number, requiredEnd = Infinity): number {
  let limit = first + 1;

  while (limit < intervals.length && intervals[limit - 1].end < requiredEnd && intervals[limit].run === intervals[first].run && intervals[limit].start === intervals[limit - 1].end) limit++;

  return limit;
}

/** A missing input may subdivide a known measurement run; its declared
 * subrange must still satisfy the original observations' final-window rule. */
export function rollingTailsWithinMeasurementSupport(tails: readonly RollingTailWindow[], intervals: readonly NativeMeasurementInterval[],
  inheritedStops: readonly number[]): boolean {
  return tails.every(({ start, end, scheduledEnd }) => {
    const first = firstOverlappingSegment(intervals, start);

    if (first === intervals.length || intervals[first].start > start || timerBlocksAdjustment(inheritedStops, end, scheduledEnd)) return false;
    const limit = contiguousRunLimit(intervals, first, end);

    return intervals[limit - 1].end >= end && mayShiftFinalWindow(intervals, first, limit, scheduledEnd, start, end);
  });
}

function nextRollingBoundary(start: number, end: number): number {
  const offset = Math.ceil(shiftRecordingTime(end, -start) / CADENCE_MS) * CADENCE_MS;
  const scheduled = shiftRecordingTime(start, offset);

  return scheduled > end ? scheduled : shiftRecordingTime(start, offset + CADENCE_MS);
}

/** A serialized tail must be a possible next window on its actual run. */
export function validRollingTailWindow(window: RollingTailWindow, bounds: RecordingWindow): boolean {
  const { start, end, scheduledEnd } = window;

  if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(scheduledEnd) || start < bounds.start || end > bounds.end || end < shiftRecordingTime(start, WINDOW_MS)) return false;
  const shortfall = shiftRecordingTime(scheduledEnd, -end);

  return shortfall > 0 && shortfall <= 5 && scheduledEnd === nextRollingBoundary(start, end);
}

/** Resolve otherwise eligible tails, omitting permanent inherited stops
 * which an activity timer edit cannot change. */
export function rollingTailWindows(intervals: readonly NativeMeasurementInterval[], inheritedStops: readonly number[] = []): RollingTailWindow[] {
  const tails: RollingTailWindow[] = [];

  for (let first = 0; first < intervals.length;) {
    const limit = contiguousRunLimit(intervals, first);
    const start = intervals[first].start, end = intervals[limit - 1].end;
    const scheduledEnd = nextRollingBoundary(start, end);

    if (end >= shiftRecordingTime(start, WINDOW_MS) && !timerBlocksAdjustment(inheritedStops, end, scheduledEnd) &&
      mayShiftFinalWindow(intervals, first, limit, scheduledEnd)) tails.push({ start, end, scheduledEnd });
    first = limit;
  }

  return tails;
}

export function unblockedRollingTails(tails: readonly RollingTailWindow[], stops: readonly number[]): RollingTailWindow[] {
  return tails.filter(tail => !timerBlocksAdjustment(stops, tail.end, tail.scheduledEnd));
}

/** Only an otherwise eligible shifted tail can change when located stops
 * change without a change to the measurement support itself. */
export function rollingTailStopsChanged(tails: readonly RollingTailWindow[], previous: readonly number[], current: readonly number[]): boolean {
  return tails.some(tail => timerBlocksAdjustment(previous, tail.end, tail.scheduledEnd) !== timerBlocksAdjustment(current, tail.end, tail.scheduledEnd));
}

export function rollingTimerStopsChanged(intervals: readonly NativeMeasurementInterval[], previous: readonly number[], current: readonly number[]): boolean {
  return rollingTailStopsChanged(rollingTailWindows(intervals), previous, current);
}

/** Integrate complete 30-second windows on each uninterrupted run's relative
 * one-second cadence. Also expose their union and fourth-power sum for the
 * shared power and graded-speed scoring policies. */
export function normalizeIntervals(intervals: readonly NativeMeasurementInterval[], timerStops: readonly number[] = [],
  visit?: (start: number, end: number, fourthPower: number) => void): RollingNormalization {
  let fourthSum = 0, windowCount = 0;
  let tailWindows: RollingTailWindow[] | undefined;
  const represented: RecordingWindow[] = [];

  for (let first = 0; first < intervals.length;) {
    const limit = contiguousRunLimit(intervals, first);
    const start = intervals[first].start, end = intervals[limit - 1].end;
    const left = { index: first, time: start }, right = { index: first, time: start };
    let energy = 0, representedEnd = start;

    for (let offset = 0; ; offset += CADENCE_MS) {
      let windowStart = shiftRecordingTime(start, offset), windowEnd = shiftRecordingTime(start, offset + WINDOW_MS);
      let shifted = false;

      if (windowEnd > end) {
        if (offset === 0 || !mayShiftFinalWindow(intervals, first, limit, windowEnd)) break;
        (tailWindows ??= []).push({ start, end, scheduledEnd: windowEnd });

        if (timerBlocksAdjustment(timerStops, end, windowEnd)) break;
        windowStart = shiftRecordingTime(end, -WINDOW_MS);
        windowEnd = end;
        shifted = true;
      }

      energy -= advance(intervals, left, limit, windowStart);
      energy += advance(intervals, right, limit, windowEnd);
      const fourthPower = Math.pow(Math.max(0, energy) / WINDOW_MS, 4);
      fourthSum += fourthPower;
      visit?.(windowStart, windowEnd, fourthPower);
      windowCount++;
      representedEnd = windowEnd;

      if (shifted) break;
    }

    if (representedEnd > start) represented.push({ start, end: representedEnd });
    first = limit;
  }

  return { value: windowCount ? Math.pow(fourthSum / windowCount, 0.25) : null, fourthSum, windowCount, representedDurationMs: activeRecordingDurationMs(represented), representedSupport: represented, tailWindows };
}
