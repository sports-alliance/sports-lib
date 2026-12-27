import type { ActivityInterface } from '../../activities/activity.interface';
import { activeRecordingDurationMs, activeRecordingSegments } from '../../activities/active-recording-timeline';
import { recordingTimeline, type ActivityRecordingTimeline } from '../../activities/activity-recording-timeline';
import { pendingAggregationSupport, pendingEventRecordingWindow } from '../../activities/activity-editing';
import { isGeneratedStat } from '../../stats/generated-stat-ownership';
import { DataDuration } from '../../data/data.duration';
import { DataElapsedTime } from '../../data/data.elapsed-time';
import { DataMovingTime } from '../../data/data.moving-time';
import { DataPause } from '../../data/data.pause';
import { DataTimerTime } from '../../data/data.timer-time';
import type { RecordingWindow } from '../../streams/recording-transform';
import { addExact, adjacentRecordingNumber, compareExactDecimals, exactDecimal, type ExactDecimal } from '../../streams/recording-clock';
import { decimalNumber } from './aggregation-integrals';
import { elapsedDateStatTypes, hasResolvedTimingReconstruction, timingReconstructionToJSON } from './tss/scoring-duration';
import { fileActiveDuration } from './tss/tss-evaluation';

interface ExactWindow { start: ExactDecimal; end: ExactDecimal }

export type EventTotalOverlap = readonly [ActivityInterface, ActivityInterface];

interface EventLegClock {
  activity: ActivityInterface;
  clock: ActivityRecordingTimeline;
  offset: ExactDecimal;
  elapsed: ExactWindow;
}

const zero: ExactDecimal = { coefficient: BigInt(0), scale: 0 };

function subtract(left: ExactDecimal, right: ExactDecimal): ExactDecimal {
  return addExact(left, { coefficient: -right.coefficient, scale: right.scale });
}

function seconds(value: ExactDecimal): number {
  return decimalNumber({ coefficient: value.coefficient, scale: value.scale + 3 });
}

function placeWindow(offset: ExactDecimal, window: RecordingWindow): ExactWindow {
  return { start: addExact(offset, exactDecimal(window.start)), end: addExact(offset, exactDecimal(window.end)) };
}

function validEventLegDates(activity: ActivityInterface): boolean {
  return Number.isFinite(+activity.startDate) && Number.isFinite(+activity.endDate) && +activity.endDate >= +activity.startDate;
}

/** Put only intersecting positive-length leg windows into components. Integer
 * Date origins are shifted before adding any fractional native offsets. */
export function overlappingEventLegs(activities: readonly ActivityInterface[]): EventLegClock[][] {
  const dated = activities.filter(validEventLegDates)
    .sort((left, right) => +left.startDate - +right.startDate);

  let latestEnd = -Infinity, possible = false;

  for (const activity of dated) {
    if (+activity.startDate <= latestEnd) possible = true;
    latestEnd = Math.max(latestEnd, +activity.endDate);
  }

  if (!possible) return [];
  const epoch = BigInt(+dated[0].startDate);

  const legs = dated.map(activity => {
    const clock = recordingTimeline(activity);
    const offset = addExact({ coefficient: BigInt(+activity.startDate) - epoch, scale: 0 }, exactDecimal(clock.originFractionMs));

    return { activity, clock, offset, elapsed: placeWindow(offset, clock) };
  }).filter(leg => compareExactDecimals(leg.elapsed.start, leg.elapsed.end) < 0)
    .sort((left, right) => compareExactDecimals(left.elapsed.start, right.elapsed.start));

  const groups: EventLegClock[][] = [];
  let group: EventLegClock[] = [], end: ExactDecimal | undefined;

  for (const leg of legs) {
    if (!end || compareExactDecimals(leg.elapsed.start, end) >= 0) {
      if (group.length > 1) groups.push(group);
      group = [leg];
      end = leg.elapsed.end;
    } else {
      group.push(leg);

      if (compareExactDecimals(leg.elapsed.end, end) > 0) end = leg.elapsed.end;
    }
  }

  if (group.length > 1) groups.push(group);

  return groups;
}

/** Merge actual supported intervals once per selected clock. All arithmetic
 * remains on the original decimal clock until the final seconds projection. */
function unionDuration(windows: ExactWindow[]): ExactDecimal {
  windows.sort((left, right) => compareExactDecimals(left.start, right.start));
  let total = zero, current: ExactWindow | undefined;

  for (const window of windows) {
    if (!current || compareExactDecimals(window.start, current.end) > 0) {
      if (current) total = addExact(total, subtract(current.end, current.start));
      current = { ...window };
    } else if (compareExactDecimals(window.end, current.end) > 0) current.end = window.end;
  }

  return current ? addExact(total, subtract(current.end, current.start)) : total;
}

const timingTypes = { duration: DataDuration.type, timer: DataTimerTime.type, elapsed: DataElapsedTime.type, pause: DataPause.type, moving: DataMovingTime.type } as const;

type ClockField = keyof typeof timingTypes;

type ClockValues = Record<ClockField, number | undefined>;

type PendingClock = ReturnType<typeof pendingAggregationSupport>;

type PendingEventWindow = ReturnType<typeof pendingEventRecordingWindow>;

interface PlacedLeg extends EventLegClock {
  values: ClockValues;
  active: ExactWindow[];
  activeSeconds: number;
  elapsedSeconds: number;
  pauseSeconds: number;
  pendingActive: boolean;
  pendingElapsed: boolean;
  dateOwned: string[];
  reconstructed: boolean;
  historical?: readonly { type: string }[];
}

function prepareLeg(leg: EventLegClock, values: ClockValues, pending: PendingClock): PlacedLeg {
  const { activity, clock, offset, elapsed } = leg;
  const active = activeRecordingSegments(activity, clock);
  const activeDuration = activeRecordingDurationMs(active, true), elapsedDuration = subtract(elapsed.end, elapsed.start);
  const history = timingReconstructionToJSON(activity);

  return { ...leg, values, active: active.map(window => placeWindow(offset, window)), activeSeconds: seconds(activeDuration), elapsedSeconds: seconds(elapsedDuration),
    pauseSeconds: seconds(subtract(elapsedDuration, activeDuration)), pendingActive: pending.mean, pendingElapsed: pending.clock, dateOwned: elapsedDateStatTypes(activity),
    reconstructed: hasResolvedTimingReconstruction(activity), historical: Array.isArray(history) ? history : undefined };
}

/** Timer-marker arithmetic can differ from a supplied complete duration by one
 * representable Number. Admission preserves the exact original boundaries. */
function matchesLocatedDuration(value: number | undefined, located: number): boolean {
  return value === located || value !== undefined && value > 0 && located > 0 && adjacentRecordingNumber(located, value > located) === value;
}

function eligibleLegClock(leg: PlacedLeg, field: ClockField, active: boolean): boolean {
  const type = timingTypes[field];

  return !leg.historical?.some(item => item.type === type) && !(active && fileActiveDuration.get(leg.activity) === null) &&
    !(isGeneratedStat(leg.activity, type) && (active ? leg.pendingActive : leg.pendingElapsed));
}

/** A scalar can represent a complete known window or a genuine empty one.
 * Partial durations without located positions cannot establish overlap. */
function placedClock(leg: PlacedLeg, field: Exclude<ClockField, 'pause'>): ExactWindow[] | undefined {
  const value = leg.values[field];

  if (value === undefined || !Number.isFinite(value) || value < 0) return;

  const dateOwned = leg.dateOwned.includes(timingTypes[field]);
  const reconstructed = field !== 'moving' && leg.reconstructed && isGeneratedStat(leg.activity, timingTypes[field]);

  // A directly elapsed GPX timer supplies an elapsed compatibility value.
  // Located stops can establish its actual active support independently.
  if (field === 'timer' && dateOwned)
    return eligibleLegClock(leg, field, false) && fileActiveDuration.get(leg.activity) !== null ? leg.active : undefined;

  if (field === 'elapsed' || dateOwned || field === 'duration' && !reconstructed && value === leg.elapsedSeconds) {
    if (field === 'duration' && !dateOwned && leg.pendingActive && isGeneratedStat(leg.activity, DataDuration.type)) return;

    return eligibleLegClock(leg, field, false) && (dateOwned || reconstructed || value === leg.elapsedSeconds) ? [leg.elapsed] : undefined;
  }

  if (value === 0 && !isGeneratedStat(leg.activity, timingTypes[field]) && eligibleLegClock(leg, field, false)) return [];

  if (!eligibleLegClock(leg, field, true)) return;

  if (reconstructed || matchesLocatedDuration(value, leg.activeSeconds)) return leg.active;

  return value === 0 ? [] : undefined;
}

function overlappingClock(legs: readonly PlacedLeg[], field: ClockField): ExactDecimal | undefined {
  if (field === 'pause') {
    if (!legs.every(leg => eligibleLegClock(leg, field, true) && (leg.reconstructed && isGeneratedStat(leg.activity, DataPause.type) || matchesLocatedDuration(leg.values.pause, leg.pauseSeconds)))) return;

    return subtract(unionDuration(legs.map(leg => leg.elapsed)), unionDuration(legs.flatMap(leg => leg.active)));
  }

  const windows: ExactWindow[] = [];

  for (const leg of legs) {
    const placed = placedClock(leg, field);

    if (!placed) return;
    windows.push(...placed);
  }

  return unionDuration(windows);
}

function supportsOverlap(left: readonly ExactWindow[], right: readonly ExactWindow[]): boolean {
  return left.some(a => right.some(b => {
    const start = compareExactDecimals(a.start, b.start) > 0 ? a.start : b.start;
    const end = compareExactDecimals(a.end, b.end) < 0 ? a.end : b.end;

    return compareExactDecimals(start, end) < 0;
  }));
}

function possibleTotalSupport(leg: PlacedLeg): ExactWindow[] {
  if (leg.pendingElapsed) return [leg.elapsed];
  const located = placedClock(leg, leg.values.timer === undefined ? 'duration' : 'timer');

  // A positive scalar with no located support may be independently supplied.
  return located?.length ? located : [leg.elapsed];
}

function overlappingTotalLegs(groups: readonly PlacedLeg[][]): EventTotalOverlap[] {
  const overlaps: EventTotalOverlap[] = [];

  for (const group of groups) {
    const support = group.map(leg => ({ leg, windows: possibleTotalSupport(leg) }));

    for (const [index, left] of support.entries()) for (let next = index + 1; next < support.length; next++) {
      const right = support[next];

      if (supportsOverlap(left.windows, right.windows)) overlaps.push([left.leg.activity, right.leg.activity]);
    }
  }

  return overlaps;
}

/** A pending clock's retained summaries may still describe its former window.
 * Do not assume the revised Dates establish separation before reconciliation. */
function pendingTotalOverlaps(activities: readonly ActivityInterface[], pending: readonly PendingEventWindow[]): EventTotalOverlap[] {
  if (!pending.some(change => change !== undefined)) return [];
  const epoch = BigInt(+activities[0].startDate);

  const place = (date: number, origin: number, bounds: RecordingWindow) =>
    placeWindow(addExact({ coefficient: BigInt(date) - epoch, scale: 0 }, exactDecimal(origin)), bounds);

  const windows = activities.map((activity, index) => {
    const clock = recordingTimeline(activity), prior = pending[index];
    const current = place(+activity.startDate, clock.originFractionMs, clock);

    if (!pending[index]) return [current];
    const dates = prior?.dateAssociation;

    return prior && dates ? [current, place(dates.dateStart, dates.originFractionMs, prior)] : undefined;
  });

  const overlaps: EventTotalOverlap[] = [];

  for (const [index, left] of activities.entries()) for (let right = index + 1; right < activities.length; right++) {
    if (!pending[index] && !pending[right]) continue;
    const a = windows[index], b = windows[right];

    if (!a || !b || supportsOverlap(a, b)) overlaps.push([left, activities[right]]);
  }

  return overlaps;
}

/** A zero or absent contribution cannot be counted twice. Eligibility is
 * supplied by the existing metric family, including sport and terrain rules. */
export function hasUncertainTotal(overlaps: readonly EventTotalOverlap[], value: (activity: ActivityInterface) => number | undefined): boolean {
  return overlaps.some(pair => pair.every(activity => {
    const contribution = value(activity);

    return contribution !== undefined && contribution !== 0;
  }));
}

export function completeNonnegativeTotal(values: readonly unknown[]): number | undefined {
  if (!values.length || !values.every((value): value is number => Number.isFinite(value) && Number(value) >= 0)) return undefined;
  const total = values.reduce((sum, value) => sum + value, 0);

  return Number.isFinite(total) ? total : undefined;
}

/** Retain the established independent scalar totals for disjoint legs. For an
 * intersecting component each field must have its own located contribution. */
export function eventClockSummary(activities: readonly ActivityInterface[]) {
  const dated = activities.filter(validEventLegDates);
  const invalidDate = dated.length !== activities.length;
  const totalOverlaps: EventTotalOverlap[] = [];

  if (invalidDate) for (const [index, left] of activities.entries()) for (let right = index + 1; right < activities.length; right++) {
    if (!validEventLegDates(left) || !validEventLegDates(activities[right])) totalOverlaps.push([left, activities[right]]);
  }

  const values = dated.map(activity => ({ duration: activity.getDuration()?.getValue(), timer: activity.getStat<number>(DataTimerTime.type)?.getValue(),
    elapsed: activity.getStat<number>(DataElapsedTime.type)?.getValue(), pause: activity.getPause()?.getValue(), moving: activity.getStat<number>(DataMovingTime.type)?.getValue() }));

  const durations = values.map(value => value.duration), moving = values.map(value => value.moving);

  const totals: ClockValues = invalidDate ? { duration: undefined, timer: undefined, elapsed: undefined, pause: undefined, moving: undefined } : { duration: completeNonnegativeTotal(durations), timer: completeNonnegativeTotal(values.map(value => value.timer)),
    elapsed: completeNonnegativeTotal(values.map(value => value.elapsed)), pause: completeNonnegativeTotal(values.map(value => value.pause)),
    moving: durations.every(value => Number.isFinite(value)) ? completeNonnegativeTotal(moving) : undefined };

  const pending = dated.map(activity => pendingEventRecordingWindow(activity));
  // SAFETY: timingTypes is the fixed private object declaring exactly the ClockField keys.
  const fields = Object.keys(timingTypes) as ClockField[];

  for (const [index, activity] of dated.entries()) {
    if (!pending[index]) continue;

    for (const field of fields) if (isGeneratedStat(activity, timingTypes[field])) totals[field] = undefined;
  }

  const groups = overlappingEventLegs(dated);
  totalOverlaps.push(...pendingTotalOverlaps(dated, pending));

  if (!groups.length) return { clocks: totals, totalOverlaps };

  const byActivity = new Map(dated.map((activity, index) => [activity, values[index]]));
  const overlapping = new Set(groups.flatMap(group => group.map(leg => leg.activity)));

  const placed = groups.map(group => group.map(leg => {
    const child = byActivity.get(leg.activity)!;

    return prepareLeg(leg, child, pendingAggregationSupport(leg.activity));
  }));

  for (const field of fields) {
    if (totals[field] === undefined) continue;
    let total = zero;
    let valid = true;

    for (const group of placed) {
      const contribution = overlappingClock(group, field);

      if (!contribution) {
        valid = false;
        break;
      }

      total = addExact(total, contribution);
    }

    if (valid) for (const [index, activity] of dated.entries()) {
      if (overlapping.has(activity)) continue;
      const value = exactDecimal(values[index][field]!);

      total = addExact(total, { coefficient: value.coefficient, scale: value.scale - 3 });
    }

    totals[field] = valid ? seconds(total) : undefined;
  }

  totalOverlaps.push(...overlappingTotalLegs(placed));

  return { clocks: totals, totalOverlaps };
}
