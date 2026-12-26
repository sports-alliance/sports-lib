import { shiftRecordingTime } from '../streams/recording-clock';
import { MAX_JSON_STREAM_VALUES, requireJSONRecord } from '../streams/recording-json';
import type { ActivityInterface } from './activity.interface';
import type { LapJSONInterface } from '../laps/lap.json.interface';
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

/** A pending calculated row keeps its actual source-relative window and Dates. */
type PendingRowRecordingBounds = NonNullable<LapJSONInterface['pendingRecordingBounds']>;

const appliedRowTimelines = sharedWeakMap<DateBounds, RowTimelineEntry>('applied-row-calculation-timeline');

function rowTimelineEntry(base: number, originFractionMs: number, startDate: number, endDate: number, bounds: RecordingWindow): RowTimelineEntry {
  if (!bounds || !Number.isFinite(bounds.start) || !Number.isFinite(bounds.end) || bounds.end < bounds.start) throw new RangeError('Invalid native row recording bounds');

  return { startDate, endDate, startOffsetMs: shiftRecordingTime(shiftRecordingTime(bounds.start, originFractionMs), -(startDate - base)),
    endOffsetMs: shiftRecordingTime(shiftRecordingTime(bounds.end, originFractionMs), -(endDate - base)),
    recording: { base, originFractionMs, bounds: Object.freeze({ ...bounds }) } };
}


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
  const known = rowTimelines.get(row), applied = appliedRowTimelines.get(row);
  const origin = clock.originFractionMs;

  // Each public Date can be edited independently. Only its untouched
  // counterpart keeps the exact source offset, including after an undo.
  const endpoint = (edge: 'start' | 'end', boundary: number) => {
    const date = +row[`${edge}Date`];
    const exact = known?.[`${edge}Date`] === date ? known : applied?.[`${edge}Date`] === date ? applied : undefined;
    const recording = exact?.recording;

    if (recording?.base === base && recording.originFractionMs === origin) return recording.bounds[edge];

    if (exact) return date - base - origin + exact[`${edge}OffsetMs`];

    return date === boundary ? clock[edge] : date - base - origin;
  };

  return { start: endpoint('start', base), end: endpoint('end', dates?.dateEnd ?? +activity.endDate) };
}

/** Capture the relative window that owns the generated row results. On read,
 * a row without a pending marker retains its saved relative coordinates.
 * Associate those coordinates with the same applied clock as its siblings. */
export function recordAppliedRowBounds(activity: ActivityInterface, row: DateBounds, applied?: AppliedRecordingWindow): void {
  const clock = recordingTimeline(activity), bounds = recordingRowBounds(activity, row, clock);
  const base = applied?.dateAssociation?.dateStart ?? +activity.startDate;
  const origin = applied?.dateAssociation?.originFractionMs ?? clock.originFractionMs;

  const date = (edge: 'start' | 'end') => origin === clock.originFractionMs ?
    +row[`${edge}Date`] + (base - +activity.startDate) : base + recordingDateOffset(origin, bounds[edge]);

  const startDate = date('start'), endDate = date('end');

  const matches = (entry?: RowTimelineEntry): entry is RowTimelineEntry => entry?.startDate === startDate && entry.endDate === endDate &&
    entry.recording?.base === base && entry.recording.originFractionMs === origin && entry.recording.bounds.start === bounds.start && entry.recording.bounds.end === bounds.end;

  if (matches(appliedRowTimelines.get(row))) return;
  const precise = rowTimelines.get(row);
  const entry = matches(precise) ? precise : rowTimelineEntry(base, origin, startDate, endDate, bounds);

  journalWeakMap(appliedRowTimelines, row);
  appliedRowTimelines.set(row, Object.freeze(entry));
}

/** A completed calculation commits edited Date endpoints. Preserve the
 * untouched precise offset, but retire coordinates of Dates that were replaced. */
export function settleRowDateBounds(activity: ActivityInterface, row: DateBounds): void {
  const prior = rowTimelines.get(row) ?? appliedRowTimelines.get(row);

  if (!prior || prior.startDate === +row.startDate && prior.endDate === +row.endDate) return;
  const clock = recordingTimeline(activity);

  setRowBoundsOnClock(+activity.startDate, clock, row, recordingRowBounds(activity, row, clock));
}

/** Compare the effective relative row, including a change to the activity's
 * Date origin while the row's own Dates stay fixed. */
export function pendingRowRecordingBounds(activity: ActivityInterface, row: DateBounds): PendingRowRecordingBounds | undefined {
  const prior = appliedRowTimelines.get(row), recording = prior?.recording;

  if (!prior || !recording) return;
  const current = recordingRowBounds(activity, row);

  if (current.start === recording.bounds.start && current.end === recording.bounds.end) return;

  return { ...recording.bounds, dateStart: prior.startDate, dateEnd: prior.endDate, activityDateStart: recording.base, originFractionMs: recording.originFractionMs };
}

/** Validate pending generated row fields on the same applied recording clock
 * that originally owned them, even though the public Dates have since moved. */
export function appliedRowRecordingBounds(activity: ActivityInterface, row: DateBounds, clock = recordingTimeline(activity), dates?: RecordingDateAssociation): RecordingWindow {
  const prior = appliedRowTimelines.get(row)?.recording;

  return prior ? { ...prior.bounds } : recordingRowBounds(activity, row, clock, dates);
}

/** Native selection must not manufacture a previous range from current Dates. */
export function restorePendingRowRecordingBounds(activity: ActivityInterface, row: DateBounds, input: PendingRowRecordingBounds, applied?: AppliedRecordingWindow): void {
  requireJSONRecord(input);
  const { start, end, dateStart, dateEnd, activityDateStart, originFractionMs } = input;
  const dates = applied?.dateAssociation ?? appliedDateWindow(activity).dateAssociation!;

  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || !Number.isFinite(dateStart) || !Number.isFinite(dateEnd) || +new Date(dateStart) !== dateStart || +new Date(dateEnd) !== dateEnd || dateStart > dateEnd ||
    activityDateStart !== dates.dateStart || originFractionMs !== dates.originFractionMs || !matchesRecordingDate(originFractionMs, start, dateStart - activityDateStart) ||
    !matchesRecordingDate(originFractionMs, end, dateEnd - activityDateStart)) throw new RangeError('Invalid native applied row recording bounds');
  const currentBounds = recordingRowBounds(activity, row), current = recordingTimeline(activity);
  const base = +activity.startDate;

  if (!matchesRecordingDate(current.originFractionMs, currentBounds.start, +row.startDate - base) ||
    !matchesRecordingDate(current.originFractionMs, currentBounds.end, +row.endDate - base)) throw new RangeError('Invalid native pending row recording bounds');
  const entry = rowTimelineEntry(activityDateStart, originFractionMs, dateStart, dateEnd, { start, end });

  journalWeakMap(appliedRowTimelines, row);
  appliedRowTimelines.set(row, Object.freeze(entry));

  if (!pendingRowRecordingBounds(activity, row)) throw new RangeError('Invalid native applied row recording bounds');
}

export function forgetAppliedRowBounds(row: DateBounds): void {
  if (!appliedRowTimelines.has(row)) return;

  journalWeakMap(appliedRowTimelines, row);
  appliedRowTimelines.delete(row);
}

/** Clone a pending row without losing its actual pre-edit Date association. */
export function copyAppliedRowBounds(source: DateBounds, target: DateBounds, rebase?: { base: number; originFractionMs: number; shift: number }): void {
  const entry = appliedRowTimelines.get(source);

  if (!entry) return;
  const bounds = entry.recording?.bounds;

  const next = rebase && bounds ? rowTimelineEntry(rebase.base, rebase.originFractionMs, entry.startDate, entry.endDate,
    { start: shiftRecordingTime(bounds.start, rebase.shift), end: shiftRecordingTime(bounds.end, rebase.shift) }) : entry;

  journalWeakMap(appliedRowTimelines, target);
  appliedRowTimelines.set(target, Object.freeze(next));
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
  const entry = rowTimelineEntry(base, clock.originFractionMs, +row.startDate, +row.endDate, bounds);

  journalWeakMap(rowTimelines, row);
  rowTimelines.set(row, entry);
}
