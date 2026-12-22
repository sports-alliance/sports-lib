import { activeRecordingDurationMs } from '../../activities/active-recording-timeline';
import type { RecordingWindow } from '../../streams/recording-transform';
import { shiftRecordingTime } from '../../streams/recording-clock';
import type { NativeMeasurementInterval } from './native-measurement-timing';
import type { SampleId } from '../../streams/native-stream';

const WINDOW_MS = 30000;
const CADENCE_MS = 1000;

export interface RollingNormalization {
  value: number | null;
  fourthSum: number;
  windowCount: number;
  representedDurationMs: number;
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
 * independent original observation per credible local period, a consistent
 * rate across the run, and no located timer stop preventing adjustment. */
function mayShiftFinalWindow(intervals: readonly NativeMeasurementInterval[], first: number, limit: number, scheduled: number,
  timerStops: readonly number[]): boolean {
  const end = intervals[limit - 1].end, start = intervals[first].start;
  const period = intervals[limit - 1].periodMs;
  const shortfall = shiftRecordingTime(scheduled, -end);

  if (!(shortfall > 0 && shortfall <= 5 && shortfall < period / 2) || timerBlocksAdjustment(timerStops, end, scheduled)) return false;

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

function contiguousRunLimit(intervals: readonly NativeMeasurementInterval[], first: number): number {
  let limit = first + 1;

  while (limit < intervals.length && intervals[limit].run === intervals[first].run && intervals[limit].start === intervals[limit - 1].end) limit++;

  return limit;
}

/** Only an otherwise eligible shifted tail can change when located stops
 * change without a change to the measurement support itself. */
export function rollingTimerStopsChanged(intervals: readonly NativeMeasurementInterval[], previous: readonly number[], current: readonly number[]): boolean {
  for (let first = 0; first < intervals.length;) {
    const limit = contiguousRunLimit(intervals, first);
    const start = intervals[first].start, end = intervals[limit - 1].end;
    const nextOffset = (Math.floor(shiftRecordingTime(end, -start) / CADENCE_MS) + 1) * CADENCE_MS;
    const scheduled = shiftRecordingTime(start, nextOffset);

    if (nextOffset > WINDOW_MS && timerBlocksAdjustment(previous, end, scheduled) !== timerBlocksAdjustment(current, end, scheduled) &&
      mayShiftFinalWindow(intervals, first, limit, scheduled, [])) return true;
    first = limit;
  }

  return false;
}

/** Integrate complete 30-second windows on each uninterrupted run's relative
 * one-second cadence. Also expose their union and fourth-power sum for the
 * shared power and graded-speed scoring policies. */
export function normalizeIntervals(intervals: readonly NativeMeasurementInterval[], timerStops: readonly number[] = []): RollingNormalization {
  let fourthSum = 0, windowCount = 0;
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
        if (offset === 0 || !mayShiftFinalWindow(intervals, first, limit, windowEnd, timerStops)) break;
        windowStart = shiftRecordingTime(end, -WINDOW_MS);
        windowEnd = end;
        shifted = true;
      }

      energy -= advance(intervals, left, limit, windowStart);
      energy += advance(intervals, right, limit, windowEnd);
      fourthSum += Math.pow(Math.max(0, energy) / WINDOW_MS, 4);
      windowCount++;
      representedEnd = windowEnd;

      if (shifted) break;
    }

    if (representedEnd > start) represented.push({ start, end: representedEnd });
    first = limit;
  }

  return { value: windowCount ? Math.pow(fourthSum / windowCount, 0.25) : null, fourthSum, windowCount, representedDurationMs: activeRecordingDurationMs(represented) };
}
