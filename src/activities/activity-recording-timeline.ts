import { shiftRecordingTime } from '../streams/recording-clock';
import { MAX_JSON_STREAM_VALUES } from '../streams/recording-json';
import type { ActivityInterface } from './activity.interface';
import type { RecordingWindow } from '../streams/recording-transform';
import { journalWeakMap, sharedWeakMap } from '../streams/recording-edits';

/** Exact activity clock. A native sample time is relative to the Date origin plus originFractionMs. */
export interface ActivityRecordingTimeline {
  readonly originFractionMs: number;
  readonly start: number;
  readonly end: number;
}

interface DateBounds { startDate: Date; endDate: Date }

interface TimelineEntry {
  dateStart: number;
  dateEnd: number;
  clock: ActivityRecordingTimeline;
}

const timelines = sharedWeakMap<ActivityInterface, TimelineEntry>('activity-recording-timeline');

interface RowTimelineEntry {
  startDate: number;
  endDate: number;
  startOffsetMs: number;
  endOffsetMs: number;
  recording?: { base: number; originFractionMs: number; bounds: RecordingWindow };
}

const rowTimelines = sharedWeakMap<DateBounds, RowTimelineEntry>('activity-row-timeline');

/** Built-in accessor: it must not recurse through the public structural capability. */
export function localRecordingTimeline(activity: ActivityInterface): ActivityRecordingTimeline {
  const entry = timelines.get(activity);

  if (entry?.dateStart === +activity.startDate && entry.dateEnd === +activity.endDate) return entry.clock;

  return { originFractionMs: 0, start: 0, end: +activity.endDate - +activity.startDate };
}

/** The compatibility Date truncates the precise elapsed clock; native times remain independent. */
export function recordingDateOffset(originFractionMs: number, elapsed: number): number {
  return Math.floor(shiftRecordingTime(elapsed, originFractionMs));
}

// A rebase may subtract two long elapsed offsets before validating a short
// retained window. Bound only the integral Date projection by the arithmetic
// precision of the maximum supported compatibility grid (under 3 ns).
export const DATE_PROJECTION_ROUNDOFF_MS = Number.EPSILON * MAX_JSON_STREAM_VALUES * 1000;

/** A retained source row can have a tiny negative Date-offset from the same rebasing arithmetic. */
export function isSourceDateOffset(offset: number): boolean {
  return Number.isFinite(offset) && offset >= -DATE_PROJECTION_ROUNDOFF_MS && offset < 1;
}

/** An integer Date may survive cancellation during repeated fractional rebasing. */
function matchesRecordingDate(originFractionMs: number, elapsed: number, expected: number): boolean {
  const offset = shiftRecordingTime(elapsed, originFractionMs);

  const date = recordingDateOffset(originFractionMs, elapsed);

  return date === expected || expected === date + 1 && offset !== date && expected - offset <= DATE_PROJECTION_ROUNDOFF_MS;
}

/** Inclusive historical one-second compatibility grid length. */
export function compatibilityGridLength(startDate: Date, endDate: Date): number {
  return Math.ceil((+endDate - +startDate) / 1000) + 1;
}

function validateTimeline(activity: DateBounds, clock: ActivityRecordingTimeline): void {
  if (!clock || !Number.isFinite(+activity.startDate) || !Number.isFinite(+activity.endDate) || +activity.endDate < +activity.startDate ||
    !Number.isFinite(clock.start) || !Number.isFinite(clock.end) || clock.start < 0 || clock.end < clock.start ||
    !Number.isFinite(clock.originFractionMs) || clock.originFractionMs < 0 || clock.originFractionMs >= 1 ||
    !matchesRecordingDate(clock.originFractionMs, clock.start, 0) || !matchesRecordingDate(clock.originFractionMs, clock.end, +activity.endDate - +activity.startDate))
    throw new RangeError('Invalid recording timeline');
}

/** Structural activities may expose their exact source clock, including across module formats. */
export function recordingTimeline(activity: ActivityInterface): ActivityRecordingTimeline {
  const supplied = activity.getRecordingTimeline === undefined ? localRecordingTimeline(activity) : activity.getRecordingTimeline();
  const clock = supplied && { originFractionMs: supplied.originFractionMs, start: supplied.start, end: supplied.end };
  validateTimeline(activity, clock);

  return clock;
}

export function setRecordingTimeline(activity: ActivityInterface, clock: ActivityRecordingTimeline): void {
  validateTimeline(activity, clock);
  journalWeakMap(timelines, activity);
  timelines.set(activity, { dateStart: +activity.startDate, dateEnd: +activity.endDate, clock: Object.freeze({ ...clock }) });
}

/** Recover exact row endpoints on the activity's native clock. Interior legacy
 * rows retain their Date bounds; rows at known activity boundaries inherit the
 * exact boundary unless an independently supplied row clock exists. */
export function recordingRowBounds(activity: ActivityInterface, row: DateBounds, clock = recordingTimeline(activity)): RecordingWindow {
  const base = +activity.startDate;
  const known = rowTimelines.get(row);
  const exact = known?.startDate === +row.startDate && known.endDate === +row.endDate ? known : undefined;
  const origin = clock.originFractionMs;
  const recording = exact?.recording;

  // Exact relative coordinates are already on this clock. Converting them
  // through fractional Date offsets again can move a shared terminal endpoint.
  if (recording?.base === base && recording.originFractionMs === origin) return { ...recording.bounds };
  const start = exact ? +row.startDate - base - origin + exact.startOffsetMs : +row.startDate === base ? clock.start : +row.startDate - base - origin;
  const end = exact ? +row.endDate - base - origin + exact.endOffsetMs : +row.endDate === +activity.endDate ? clock.end : +row.endDate - base - origin;

  return { start, end };
}

/** Date queries share the same projection of each known boundary regardless
 * of whether that date is the requested beginning or end. An entire activity
 * shorter than one millisecond can project both endpoints to the same date. */
export function recordingDateRange(activity: ActivityInterface, startDate?: Date, endDate?: Date): RecordingWindow {
  const clock = recordingTimeline(activity);
  const base = +activity.startDate, terminal = +activity.endDate;

  if ((startDate === undefined || +startDate === base) && (endDate === undefined || +endDate === terminal)) return { start: clock.start, end: clock.end };
  const position = (date: Date) => +date === base ? clock.start : +date === terminal ? clock.end : shiftRecordingTime(+date - base, -clock.originFractionMs);

  return { start: startDate === undefined ? clock.start : position(startDate), end: endDate === undefined ? clock.end : position(endDate) };
}

/** Date rounding remains a legacy representation and never erases exact row bounds. */
export function setRowRecordingBounds(row: DateBounds, startOffsetMs: number, endOffsetMs: number, recording?: RowTimelineEntry['recording']): void {
  journalWeakMap(rowTimelines, row);
  rowTimelines.set(row, { startDate: +row.startDate, endDate: +row.endDate, startOffsetMs, endOffsetMs, recording });
}

/** Restore an exact source row using the same clock conversion as lifecycle clipping. */
export function restoreRowRecordingBounds(activity: ActivityInterface, row: DateBounds, bounds: RecordingWindow): void {
  setRowBoundsOnClock(+activity.startDate, recordingTimeline(activity), row, bounds);
}

/** Retain exact relative row bounds and the independent Date-offset fallback. */
export function setRowBoundsOnClock(base: number, clock: ActivityRecordingTimeline, row: DateBounds, bounds: RecordingWindow): void {
  if (!bounds || !Number.isFinite(bounds.start) || !Number.isFinite(bounds.end) || bounds.end < bounds.start) throw new RangeError('Invalid native row recording bounds');
  setRowRecordingBounds(row, shiftRecordingTime(shiftRecordingTime(bounds.start, clock.originFractionMs), -(+row.startDate - base)),
    shiftRecordingTime(shiftRecordingTime(bounds.end, clock.originFractionMs), -(+row.endDate - base)), { base, originFractionMs: clock.originFractionMs, bounds: Object.freeze({ ...bounds }) });
}
