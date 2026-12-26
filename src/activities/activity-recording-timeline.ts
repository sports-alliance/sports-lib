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
  prior?: TimelineEntry;
}

/** Original absolute Date endpoints and fractional origin of an applied clock. */
export interface RecordingDateAssociation {
  readonly dateStart: number;
  readonly dateEnd: number;
  readonly originFractionMs: number;
}

/** Retained elapsed support and, when needed, its precise Date association. */
export interface AppliedRecordingWindow extends RecordingWindow {
  readonly dateAssociation?: RecordingDateAssociation;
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
  const entry = timelines.get(activity), start = +activity.startDate, end = +activity.endDate;

  if (entry?.dateStart === start && entry.dateEnd === end) return entry.clock;

  if (entry?.prior?.dateStart === start && entry.prior.dateEnd === end) return entry.prior.clock;

  return { originFractionMs: 0, start: 0, end: end - start };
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
  return compatibilityGridLengthForDuration(+endDate - +startDate);
}

export function compatibilityGridLengthForDuration(durationMs: number): number {
  return Math.ceil(durationMs / 1000) + 1;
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

/** Record the exact elapsed clock and the Dates to which it belongs. */
export function appliedDateWindow(activity: ActivityInterface): AppliedRecordingWindow {
  const { start, end, originFractionMs } = recordingTimeline(activity);
  const dateStart = +activity.startDate, dateEnd = +activity.endDate;

  return { start, end, dateAssociation: { dateStart, dateEnd, originFractionMs } };
}

/** Copy only the declared clock and Date association fields. */
export function copyAppliedDateWindow(bounds: AppliedRecordingWindow): AppliedRecordingWindow {
  const association = bounds.dateAssociation;

  return { start: bounds.start, end: bounds.end, ...(association && { dateAssociation: {
    dateStart: association.dateStart, dateEnd: association.dateEnd, originFractionMs: association.originFractionMs
  } }) };
}

function preciseDateWindow(bounds: AppliedRecordingWindow): boolean {
  const dates = bounds.dateAssociation;

  return !!dates && (dates.originFractionMs !== 0 || bounds.start !== 0 || bounds.end !== dates.dateEnd - dates.dateStart);
}

function sameDateWindow(left: AppliedRecordingWindow, right?: AppliedRecordingWindow): boolean {
  if (!right) return false;
  const a = left.dateAssociation, b = right.dateAssociation;

  return !!a && !!b && left.start === right.start && left.end === right.end &&
    a.dateStart === b.dateStart && a.dateEnd === b.dateEnd && a.originFractionMs === b.originFractionMs;
}

/** A Date edit can temporarily deactivate the original precise recording clock
 * without discarding it. Retain it independently of later calculated results. */
export function retainedPreciseDateWindow(activity: ActivityInterface, pending?: AppliedRecordingWindow): AppliedRecordingWindow | undefined {
  const stored = timelines.get(activity);

  if (!stored) return undefined;

  for (const entry of [stored, stored.prior]) {
    if (!entry || entry.dateStart === +activity.startDate && entry.dateEnd === +activity.endDate) continue;
    const { start, end, originFractionMs } = entry.clock;
    const bounds = { start, end, dateAssociation: { dateStart: entry.dateStart, dateEnd: entry.dateEnd, originFractionMs } };

    if (preciseDateWindow(bounds) && !sameDateWindow(bounds, pending)) return bounds;
  }
}

/** Validate elapsed bounds and any supplied original Date association. */
export function validateAppliedDateWindow(bounds: AppliedRecordingWindow): void {
  validateElapsedRecordingWindow(bounds);
  const association = bounds.dateAssociation;

  if (!association) return;
  const { dateStart, dateEnd, originFractionMs } = association;

  if (!Number.isSafeInteger(dateStart) || !Number.isSafeInteger(dateEnd)) throw new RangeError('Invalid native applied recording date association');
  validateTimeline({ startDate: new Date(dateStart), endDate: new Date(dateEnd) }, { start: bounds.start, end: bounds.end, originFractionMs });
}

/** An elapsed recording begins within its Date-origin millisecond. */
export function validateElapsedRecordingWindow(bounds: RecordingWindow): void {
  const { start, end } = bounds;

  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= 1 || end < start)
    throw new RangeError('Invalid native applied recording window');
}

/** A recording has one precise source clock, even while the public Dates and
 * the applied calculation clock temporarily have different integer bounds. */
export function validateRecordingDateAssociations(current: AppliedRecordingWindow, pending?: AppliedRecordingWindow, retained?: AppliedRecordingWindow): void {
  if (retained) {
    validateAppliedDateWindow(retained);
    const dates = retained.dateAssociation, currentDates = current.dateAssociation;

    if (!dates || !preciseDateWindow(retained) || dates.dateStart === currentDates?.dateStart && dates.dateEnd === currentDates.dateEnd)
      throw new RangeError('Invalid native retained recording timeline');
  }

  let precise: AppliedRecordingWindow | undefined;

  for (const clock of [current, pending, retained]) {
    if (!clock || !preciseDateWindow(clock)) continue;

    if (precise && !sameDateWindow(precise, clock)) throw new RangeError('Conflicting native precise recording timelines');
    precise = clock;
  }
}

/** Restore the former precise clock without applying it to the edited Dates. */
export function restoreAppliedDateWindow(activity: ActivityInterface, bounds: AppliedRecordingWindow): void {
  const association = bounds.dateAssociation;

  if (!association || !preciseDateWindow(bounds) || association.dateStart === +activity.startDate && association.dateEnd === +activity.endDate) return;
  const current = recordingTimeline(activity);

  journalWeakMap(timelines, activity);
  timelines.set(activity, { dateStart: +activity.startDate, dateEnd: +activity.endDate, clock: current,
    prior: { dateStart: association.dateStart, dateEnd: association.dateEnd, clock: Object.freeze({ start: bounds.start, end: bounds.end, originFractionMs: association.originFractionMs }) } });
}

/** Recover exact row endpoints on the activity's native clock. Interior legacy
 * rows retain their Date bounds; rows at known activity boundaries inherit the
 * exact boundary unless an independently supplied row clock exists. */
export function recordingRowBounds(activity: ActivityInterface, row: DateBounds, clock = recordingTimeline(activity), dates?: RecordingDateAssociation): RecordingWindow {
  const base = dates?.dateStart ?? +activity.startDate;
  const known = rowTimelines.get(row);
  const exact = known?.startDate === +row.startDate && known.endDate === +row.endDate ? known : undefined;
  const origin = clock.originFractionMs;
  const recording = exact?.recording;

  // Exact relative coordinates are already on this clock. Converting them
  // through fractional Date offsets again can move a shared terminal endpoint.
  if (recording?.base === base && recording.originFractionMs === origin) return { ...recording.bounds };
  const start = exact ? +row.startDate - base - origin + exact.startOffsetMs : +row.startDate === base ? clock.start : +row.startDate - base - origin;
  const end = exact ? +row.endDate - base - origin + exact.endOffsetMs : +row.endDate === (dates?.dateEnd ?? +activity.endDate) ? clock.end : +row.endDate - base - origin;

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
