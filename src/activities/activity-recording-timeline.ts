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
const rowTimelines = sharedWeakMap<DateBounds, { startDate: number; endDate: number; startOffsetMs: number; endOffsetMs: number }>('activity-row-timeline');

/** Built-in accessor: it must not recurse through the public structural capability. */
export function localRecordingTimeline(activity: ActivityInterface): ActivityRecordingTimeline {
  const entry = timelines.get(activity);

  if (entry?.dateStart === +activity.startDate && entry.dateEnd === +activity.endDate) return entry.clock;

  return { originFractionMs: 0, start: 0, end: +activity.endDate - +activity.startDate };
}

/** The compatibility Date truncates the precise elapsed clock; native times remain independent. */
export function recordingDateOffset(originFractionMs: number, elapsed: number): number {
  return Math.floor(originFractionMs + elapsed);
}

// A rebase may subtract two long elapsed offsets before validating a short
// retained window. Bound only the integral Date projection by the arithmetic
// precision of the maximum supported compatibility grid (under 3 ns).
const DATE_PROJECTION_ROUNDOFF_MS = Number.EPSILON * MAX_JSON_STREAM_VALUES * 1000;

/** An integer Date may survive cancellation during repeated fractional rebasing. */
function matchesRecordingDate(originFractionMs: number, elapsed: number, expected: number): boolean {
  const offset = originFractionMs + elapsed;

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
  const start = exact ? +row.startDate - base - origin + exact.startOffsetMs : +row.startDate === base ? clock.start : +row.startDate - base - origin;
  const end = exact ? +row.endDate - base - origin + exact.endOffsetMs : +row.endDate === +activity.endDate ? clock.end : +row.endDate - base - origin;

  return { start, end };
}

/** Date rounding remains a legacy representation and never erases exact row bounds. */
export function setRowRecordingBounds(row: DateBounds, startOffsetMs: number, endOffsetMs: number): void {
  journalWeakMap(rowTimelines, row);
  rowTimelines.set(row, { startDate: +row.startDate, endDate: +row.endDate, startOffsetMs, endOffsetMs });
}

/** Restore an exact source row using the same clock conversion as lifecycle clipping. */
export function restoreRowRecordingBounds(activity: ActivityInterface, row: DateBounds, bounds: RecordingWindow): void {
  const clock = recordingTimeline(activity), base = +activity.startDate;

  if (!bounds || !Number.isFinite(bounds.start) || !Number.isFinite(bounds.end) || bounds.end < bounds.start) throw new RangeError('Invalid native row recording bounds');
  setRowRecordingBounds(row, clock.originFractionMs + bounds.start - (+row.startDate - base),
    clock.originFractionMs + bounds.end - (+row.endDate - base));
}
