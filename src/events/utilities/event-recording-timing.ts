import type { ActivityInterface } from '../../activities/activity.interface';
import { activeRecordingDurationMs, activeRecordingSegments, continuousCoverage } from '../../activities/active-recording-timeline';
import { recordingTimeline, type ActivityRecordingTimeline, type AppliedRecordingWindow } from '../../activities/activity-recording-timeline';
import { aggregationEvidenceEntries, calculationEvidence, currentGeneratedAggregation } from '../../activities/activity-calculation-evidence';
import { pendingAggregationSupport, pendingEventRecordingWindow, pendingLapRecordingBounds } from '../../activities/activity-calculation-timing';
import { attachedLapMovingDecision, retainsMovementOutput } from '../../activities/activity-movement-ownership';
import { generatedStatOwnership, isGeneratedStat } from '../../stats/generated-stat-ownership';
import { summaryUnitConversion } from '../../activities/activity-movement-families';
import { DataDistance } from '../../data/data.distance';
import { DataGNSSDistance } from '../../data/data.gnss-distance';
import { DataAscent } from '../../data/data.ascent';
import { DataDescent } from '../../data/data.descent';
import { DataDuration } from '../../data/data.duration';
import { DataElapsedTime } from '../../data/data.elapsed-time';
import { DataSpeed } from '../../data/data.speed';
import { DataSpeedAvg } from '../../data/data.speed-avg';
import { DataMovingTime } from '../../data/data.moving-time';
import { DataPause } from '../../data/data.pause';
import { DataTimerTime } from '../../data/data.timer-time';
import type { RecordingWindow } from '../../streams/recording-transform';
import { addExact, adjacentRecordingNumber, compareExactDecimals, exactDecimal, type ExactDecimal } from '../../streams/recording-clock';
import { decimalNumber, sumEventScalars } from './aggregation-integrals';
import { defaultTimerSeconds, elapsedDateStatTypes, generatedActivityPause, hasResolvedTimingReconstruction, timingReconstructionToJSON } from './tss/scoring-duration';
import { fileActiveDuration } from './tss/tss-evaluation';
import { partitionWindowIndices } from './native-measurement-support';
import { lapMovingSummary, movingTimeLimit } from './lap-moving-time';
import { hasDetachedMovingGapSupport, supportedActivityMovingTime, type NativeSpeedRecording } from './native-speed';
import { nativeOriginalMovementSpeed } from './native-movement';

export interface ExactWindow { start: ExactDecimal; end: ExactDecimal }

interface EventTotalWindow extends ExactWindow {
  leg: number;
}

export interface EventTotalSupport {
  activities: readonly ActivityInterface[];
  unplaced: readonly number[];
  windows: readonly EventTotalWindow[];
  reportedWindows: ReadonlyMap<ActivityInterface, readonly RecordingWindow[]>;
  priorReported?: { groups: EventLegClock[][]; windows: ReadonlyMap<ActivityInterface, readonly ExactWindow[]> };
}

interface EventLegClock {
  activity: ActivityInterface;
  clock: ActivityRecordingTimeline;
  offset: ExactDecimal;
  elapsed: ExactWindow;
  windows?: readonly ExactWindow[];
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

function relativeOffset(epoch: bigint, date: number, origin: number): ExactDecimal {
  return addExact({ coefficient: BigInt(date) - epoch, scale: 0 }, exactDecimal(origin));
}

function placeLeg(activity: ActivityInterface, epoch: bigint, applied?: AppliedRecordingWindow): EventLegClock {
  const current = recordingTimeline(activity), dates = applied?.dateAssociation;
  const clock = applied ? { start: applied.start, end: applied.end, originFractionMs: dates?.originFractionMs ?? current.originFractionMs } : current;
  const offset = relativeOffset(epoch, dates?.dateStart ?? +activity.startDate, clock.originFractionMs);

  return { activity, clock, offset, elapsed: placeWindow(offset, clock) };
}

/** Put intersecting leg windows into components. Observation positions may
 * coincide at touching endpoints even though interval durations do not. */
export function overlappingEventLegs(activities: readonly ActivityInterface[], includeTouching = false, applied = false): EventLegClock[][] {
  const windows = applied ? new Map(activities.map(activity => [activity, pendingEventRecordingWindow(activity)])) : undefined;
  const start = (activity: ActivityInterface) => windows?.get(activity)?.dateAssociation?.dateStart ?? +activity.startDate;
  const finish = (activity: ActivityInterface) => windows?.get(activity)?.dateAssociation?.dateEnd ?? +activity.endDate;

  const dated = activities.filter(activity => Number.isFinite(start(activity)) && Number.isFinite(finish(activity)) && finish(activity) >= start(activity))
    .sort((left, right) => start(left) - start(right));

  let latestEnd = -Infinity, possible = false;

  for (const activity of dated) {
    if (start(activity) <= latestEnd) possible = true;
    latestEnd = Math.max(latestEnd, finish(activity));
  }

  if (!possible) return [];
  const epoch = BigInt(start(dated[0]));

  const legs = dated.map(activity => placeLeg(activity, epoch, windows?.get(activity)))
    .filter(leg => {
      const direction = compareExactDecimals(leg.elapsed.start, leg.elapsed.end);

      return direction < 0 || includeTouching && direction === 0;
    })
    .sort((left, right) => compareExactDecimals(left.elapsed.start, right.elapsed.start));

  return groupOverlappingLegs(legs, includeTouching);
}

/** Filter or partition already placed clocks without rescanning recordings. */
export function groupOverlappingLegs(legs: readonly EventLegClock[], includeTouching: boolean): EventLegClock[][] {
  if (legs[0]?.windows) {
    const windows = legs.flatMap((leg, index) => (leg.windows ?? [leg.elapsed]).flatMap(window => {
      const direction = compareExactDecimals(window.start, window.end);

      return direction < 0 || includeTouching && direction === 0 ? [{ ...window, leg: index }] : [];
    }));

    return partitionWindowIndices(legs.length, windows, compareExactDecimals, includeTouching).flatMap(group => group.length > 1 ? [group.map(index => legs[index])] : []);
  }

  const groups: EventLegClock[][] = [];
  let group: EventLegClock[] = [], end: ExactDecimal | undefined;

  for (const leg of legs) {
    const position = end ? compareExactDecimals(leg.elapsed.start, end) : 1;

    if (position > 0 || !includeTouching && position === 0) {
      if (group.length > 1) groups.push(group);
      group = [leg];
      end = leg.elapsed.end;
    } else {
      group.push(leg);

      if (compareExactDecimals(leg.elapsed.end, end!) > 0) end = leg.elapsed.end;
    }
  }

  if (group.length > 1) groups.push(group);

  return groups;
}

/** Only legs whose current or former recording windows can meet a held
 * Date edit are candidates. A jump leaves the skipped range untouched. */
export function pendingEventLegGroups(activities: readonly ActivityInterface[], prepared?: ReadonlyMap<ActivityInterface, EventLegClock>): EventLegClock[][] {
  const dated = activities.filter(validEventLegDates);

  if (!dated.length) return [];
  const epoch = BigInt(dated.reduce((earliest, activity) => Math.min(earliest, +activity.startDate), Infinity));

  const legs = dated.flatMap(activity => {
    const prior = pendingEventRecordingWindow(activity), dates = prior?.dateAssociation;

    if (prior && !dates) return [];
    const leg = prepared?.get(activity) ?? placeLeg(activity, epoch);
    const former = prior && dates ? placeWindow(relativeOffset(epoch, dates.dateStart, dates.originFractionMs), prior) : undefined;

    return [{ ...leg, windows: former ? [leg.elapsed, former] : [leg.elapsed] }];
  });

  return groupOverlappingLegs(legs, true).filter(group => group.some(leg => (leg.windows?.length ?? 0) > 1));
}

/** All windows are placed on the same exact decimal event clock. */
function mergeWindows(windows: ExactWindow[]): ExactWindow[] {
  windows.sort((left, right) => compareExactDecimals(left.start, right.start));
  const merged: ExactWindow[] = [];

  for (const window of windows) {
    const current = merged[merged.length - 1];

    if (!current || compareExactDecimals(window.start, current.end) > 0) merged.push({ ...window });
    else if (compareExactDecimals(window.end, current.end) > 0) current.end = window.end;
  }

  return merged;
}

function unionDuration(windows: ExactWindow[]): ExactDecimal {
  return mergeWindows(windows).reduce((total, window) => addExact(total, subtract(window.end, window.start)), zero);
}

const timingTypes = { duration: DataDuration.type, timer: DataTimerTime.type, elapsed: DataElapsedTime.type, pause: DataPause.type, moving: DataMovingTime.type } as const;

type ClockField = keyof typeof timingTypes;

type ClockValues = Record<ClockField, number | undefined>;

type PendingClock = ReturnType<typeof pendingAggregationSupport>;

type ReadPendingClock = (activity: ActivityInterface) => PendingClock;

/** A held calculation cannot supply a dependent generated summary when its
 * actual movement or clock support changes. Supplied parents keep authority. */
export function heldEventMovementTotal(activity: ActivityInterface, type: string, readPending: ReadPendingClock): boolean {
  const parent = summaryUnitConversion(type)?.source ?? type;
  const terrain = parent === DataAscent.type || parent === DataDescent.type;

  if (!terrain && parent !== DataDistance.type && parent !== DataGNSSDistance.type && parent !== DataMovingTime.type) return false;

  if (!isGeneratedStat(activity, type) || parent !== type && activity.getStat(parent) && !isGeneratedStat(activity, parent)) return false;
  const support = readPending(activity);

  return support.mean || terrain && support.points;
}

/** An absent or now inadmissible generated movement value may still have
 * an eligible original speed or complete lap aggregate. A detached recording
 * cannot be replaced with a stationary assumption. */
function pauseMovingTime(activity: ActivityInterface, support: PendingClock, stored?: number): number | null | undefined {
  const generated = isGeneratedStat(activity, DataMovingTime.type);

  if (stored !== undefined && !generated) return stored;
  const duration = activity.getDuration()?.getValue(), timerStat = activity.getTimer();
  const timer = timerStat ? movingTimeLimit(activity) : duration !== undefined && Number.isFinite(duration) && duration >= 0 ? defaultTimerSeconds(duration) : undefined;
  const validTimer = timer !== undefined && Number.isFinite(timer) && timer >= 0 && !(support.clock && isGeneratedStat(activity, timerStat ? DataTimerTime.type : DataDuration.type));
  const hasLaps = activity.getLaps().length > 0, method = generatedStatOwnership(activity)?.get(DataMovingTime.type)?.method;
  const attached = validTimer && generated && (hasLaps || method === 'attached-laps' || method === 'recording-laps') ? attachedLapMovingDecision(activity, timer) : undefined;

  const pendingLaps = (attached !== undefined || stored === undefined) && hasLaps && activity.getLaps().some(lap => isGeneratedStat(lap, DataMovingTime.type) && !!pendingLapRecordingBounds(activity, lap));

  if (attached?.summary) return attached.summary.independent || !support.mean && !pendingLaps ? attached.summary.seconds : null;

  if (pendingLaps) return null;

  let speedAvailable: boolean | undefined;
  const hasSpeedRecording = () => (speedAvailable ??= activity.getAllStreams().some(stream => stream.type === DataSpeed.type));
  let originalSpeed: { recording: NativeSpeedRecording | null } | undefined;
  const readOriginalSpeed = () => (originalSpeed ??= { recording: nativeOriginalMovementSpeed(activity) }).recording;
  const lapSpeedAvailable = attached && hasLaps ? hasSpeedRecording() || !!(validTimer && !support.mean && readOriginalSpeed()) : undefined;

  if (stored !== undefined && validTimer && stored <= timer && !attached?.formerlyAttached && !lapSpeedAvailable) {
    return support.mean && method !== 'laps' ? null : stored;
  }

  const laps = attached ? attached.summary : validTimer && hasLaps ? lapMovingSummary(activity, timer) : null;

  if (laps?.independent) return laps.seconds;

  const hasSpeed = hasSpeedRecording();

  const detachedSpeed = !hasSpeed && (retainsMovementOutput(activity, DataSpeed.type) || isGeneratedStat(activity, DataSpeedAvg.type) &&
    currentGeneratedAggregation(activity, DataSpeedAvg.type, aggregationEvidenceEntries(calculationEvidence(activity)))?.weighting === 'measurement-integral');

  const needsSupport = stored !== undefined || hasSpeed || detachedSpeed || hasLaps;

  if (!validTimer || support.mean) return needsSupport ? null : undefined;

  if (!needsSupport) return;
  const resolved = supportedActivityMovingTime(activity, timer, undefined, laps, readOriginalSpeed);

  if (resolved) return resolved.seconds;

  if (stored !== undefined && stored <= timer && !attached?.formerlyAttached && hasDetachedMovingGapSupport(activity)) {
    // Zero is only a lower bound for testing whether missing lap values could
    // establish a complete aggregate. Its actual moving time remains unknown.
    const potentiallyComplete = hasLaps && lapMovingSummary(activity, timer, () => 0);

    return potentiallyComplete ? null : stored;
  }

  return detachedSpeed || method === 'recording-laps' ? null : undefined;
}

/** Resolve both dependent clock fields from the same read-only current
 * movement basis, when a generated pause or complete lap aggregate needs it. */
export function eventMovementTiming(activity: ActivityInterface, readPending: ReadPendingClock) {
  const storedPause = activity.getPause()?.getValue(), storedMoving = activity.getStat<number>(DataMovingTime.type)?.getValue();
  let resolved: { value: number | null | undefined } | undefined;
  const readMoving = () => (resolved ??= { value: pauseMovingTime(activity, readPending(activity), storedMoving) }).value;
  const pause = isGeneratedStat(activity, DataPause.type) ? generatedActivityPause(activity, readPending(activity), undefined, readMoving) : storedPause;
  let moving = storedMoving;

  if (isGeneratedStat(activity, DataMovingTime.type)) {
    if (readPending(activity).mean) moving = undefined;
    else {
      const method = generatedStatOwnership(activity)?.get(DataMovingTime.type)?.method;

      if (activity.getLaps().length || method === 'attached-laps' || method === 'recording-laps') moving = readMoving() ?? undefined;
    }
  }

  return { pause, moving };
}

type PendingEventWindow = ReturnType<typeof pendingEventRecordingWindow>;

interface PlacedLeg extends EventLegClock {
  values: ClockValues;
  active: ExactWindow[];
  localActive: readonly RecordingWindow[];
  activeSeconds: number;
  elapsedSeconds: number;
  pauseSeconds: number;
  pendingActive: boolean;
  pendingElapsed: boolean;
  dateOwned: string[];
  reconstructed: boolean;
  historical?: readonly { type: string }[];
}

function prepareLeg(leg: EventLegClock, values: ClockValues, pending: PendingClock, active: readonly RecordingWindow[] = activeRecordingSegments(leg.activity, leg.clock)): PlacedLeg {
  const { activity, offset, elapsed } = leg;
  const activeDuration = activeRecordingDurationMs(active, true), elapsedDuration = subtract(elapsed.end, elapsed.start);
  const history = timingReconstructionToJSON(activity);

  return { ...leg, values, localActive: active, active: active.map(window => placeWindow(offset, window)), activeSeconds: seconds(activeDuration), elapsedSeconds: seconds(elapsedDuration),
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
    !(field !== 'pause' && isGeneratedStat(leg.activity, type) && (active ? leg.pendingActive : leg.pendingElapsed));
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

    for (const window of placed) windows.push(window);
  }

  return unionDuration(windows);
}

/** An established located stop also constrains reported totals without an
 * active-duration summary. An elapsed duration or missing scalar is not a
 * contradiction, but an unresolved or inconsistent active clock is. */
function possibleTotalSupport(leg: PlacedLeg): ExactWindow[] {
  const sourceActive = fileActiveDuration.get(leg.activity);

  if (leg.pendingElapsed || sourceActive === null) return [leg.elapsed];
  const field = leg.values.timer === undefined ? 'duration' : 'timer';
  const value = leg.values[field], located = placedClock(leg, field);

  if (located === leg.active && located.length) return located;

  // A generated default Timer from elapsed Duration does not independently
  // assert active time. The actual located stop still constrains the total.
  const elapsedFallback = field === 'timer' && isGeneratedStat(leg.activity, DataTimerTime.type) && !leg.reconstructed &&
    leg.values.duration === leg.elapsedSeconds && value === defaultTimerSeconds(leg.elapsedSeconds);

  if (value !== undefined && !located?.length && !elapsedFallback || leg.pendingActive ||
    sourceActive !== undefined && !leg.reconstructed && !matchesLocatedDuration(sourceActive, leg.activeSeconds)) return [leg.elapsed];

  return leg.active.length ? leg.active : [leg.elapsed];
}

/** Use the same located-clock admission for a reported measurement when
 * preparing native selection outside ordinary event summary regeneration. */
export function possibleReportedMeasurementSupport(activity: ActivityInterface, clock: ActivityRecordingTimeline, active: readonly RecordingWindow[]): readonly RecordingWindow[] {
  const values = { duration: activity.getDuration()?.getValue(), timer: activity.getTimer()?.getValue(), elapsed: undefined, moving: undefined, pause: undefined };
  const leg = prepareLeg({ activity, clock, offset: zero, elapsed: placeWindow(zero, clock) }, values, pendingAggregationSupport(activity), active);

  return possibleTotalSupport(leg) === leg.active ? active : [clock];
}

/** Reuse the prepared native clocks for the intersecting components. A pending
 * Date edit can also overlap a formerly disjoint leg, so include its former
 * window and the other legs' actual current support on the same event clock. */
function prepareTotalSupport(activities: readonly ActivityInterface[], dated: readonly ActivityInterface[], values: readonly ClockValues[],
  pending: readonly PendingEventWindow[], placed: readonly PlacedLeg[][], readPending: ReadPendingClock): EventTotalSupport | undefined {
  const hasPending = pending.some(change => change !== undefined);

  if (!hasPending && !placed.length && dated.length === activities.length) return;
  const byActivity = new Map(dated.map((activity, index) => [activity, index]));
  const prepared = new Map(placed.flatMap(group => group.map(leg => [leg.activity, leg] as const)));
  const unplaced: number[] = [], windows: EventTotalWindow[] = [];
  const reportedWindows = new Map<ActivityInterface, readonly RecordingWindow[]>();
  const priorWindows = new Map<ActivityInterface, readonly ExactWindow[]>(), reportedClocks: EventLegClock[] = [];
  const candidates = hasPending ? pendingEventLegGroups(dated, prepared) : [];
  const candidateClocks = new Map(candidates.flatMap(group => group.map(leg => [leg.activity, leg] as const)));

  for (const [index, activity] of activities.entries()) {
    const datedIndex = byActivity.get(activity);

    if (datedIndex === undefined) {
      unplaced.push(index);
      continue;
    }

    const prior = pending[datedIndex];
    const dates = prior?.dateAssociation;

    if (prior && !dates) {
      unplaced.push(index);
      continue;
    }

    let leg = prepared.get(activity);

    if (!leg) {
      const candidate = candidateClocks.get(activity);

      if (!candidate) continue;
      leg = prepareLeg(candidate, values[datedIndex], readPending(activity));
    }

    const possible = possibleTotalSupport(leg);
    reportedWindows.set(activity, possible === leg.active ? continuousCoverage(leg.localActive) : [leg.clock]);
    // The earlier and current windows belong to the same leg. Merge them
    // before comparing contributions, so a leg never conflicts with itself.
    const former = candidateClocks.get(activity)?.windows?.[1];
    const combined = former ? mergeWindows([...possible, former]) : possible;

    if (former) priorWindows.set(activity, combined.map(window => ({ start: subtract(window.start, leg.offset), end: subtract(window.end, leg.offset) })));

    if (hasPending) reportedClocks.push({ ...leg, windows: combined });

    for (const window of combined) if (compareExactDecimals(window.start, window.end) < 0) windows.push({ ...window, leg: index });
  }

  windows.sort((left, right) => compareExactDecimals(left.start, right.start));

  const priorReported = priorWindows.size ? { groups: groupOverlappingLegs(reportedClocks, true), windows: priorWindows } : undefined;

  return { activities, unplaced, windows, reportedWindows, priorReported };
}

/** A zero or absent contribution cannot be counted twice. Scan eligible
 * contributors over the prepared schedule without materializing pairs. */
export function hasUncertainTotal(support: EventTotalSupport | undefined, value: (activity: ActivityInterface) => number | undefined): boolean {
  if (!support) return false;

  const contributors = support.activities.map(activity => {
    const contribution = value(activity);

    return contribution !== undefined && contribution !== 0;
  });

  if (contributors.filter(Boolean).length < 2) return false;

  if (support.unplaced.some(index => contributors[index])) return true;
  let end: ExactDecimal | undefined;

  for (const window of support.windows) {
    if (!contributors[window.leg]) continue;

    if (end && compareExactDecimals(window.start, end) < 0) return true;
    end = window.end;
  }

  return false;
}

export function completeNonnegativeTotal(values: readonly unknown[]): number | undefined {
  if (!values.length || !values.every((value): value is number => Number.isFinite(value) && Number(value) >= 0)) return undefined;
  const total = sumEventScalars(values, value => value);

  return total !== undefined && Number.isFinite(total) ? total : undefined;
}

/** Retain the established independent scalar totals for disjoint legs. For an
 * intersecting component each field must have its own located contribution. */
export function eventClockSummary(activities: readonly ActivityInterface[], readPending: ReadPendingClock = pendingAggregationSupport) {
  const dated = activities.filter(validEventLegDates);
  const invalidDate = dated.length !== activities.length;

  const values = dated.map(activity => ({ duration: activity.getDuration()?.getValue(), timer: activity.getStat<number>(DataTimerTime.type)?.getValue(),
    elapsed: activity.getStat<number>(DataElapsedTime.type)?.getValue(), ...eventMovementTiming(activity, readPending) }));

  const durations = values.map(value => value.duration), moving = values.map(value => value.moving);

  const totals: ClockValues = invalidDate ? { duration: undefined, timer: undefined, elapsed: undefined, pause: undefined, moving: undefined } : { duration: completeNonnegativeTotal(durations), timer: completeNonnegativeTotal(values.map(value => value.timer)),
    elapsed: completeNonnegativeTotal(values.map(value => value.elapsed)), pause: completeNonnegativeTotal(values.map(value => value.pause)),
    moving: durations.every(value => Number.isFinite(value)) ? completeNonnegativeTotal(moving) : undefined };

  const pending = dated.map(activity => pendingEventRecordingWindow(activity));
  // SAFETY: timingTypes is the fixed private object declaring exactly the ClockField keys.
  const fields = Object.keys(timingTypes) as ClockField[];

  for (const [index, activity] of dated.entries()) {
    if (!pending[index]) continue;

    for (const field of fields) if (field !== 'pause' && isGeneratedStat(activity, timingTypes[field])) totals[field] = undefined;
  }

  const groups = overlappingEventLegs(dated);

  if (!groups.length) return { clocks: totals, totalSupport: prepareTotalSupport(activities, dated, values, pending, [], readPending) };
  const byActivity = new Map(dated.map((activity, index) => [activity, values[index]]));
  const overlapping = new Set(groups.flatMap(group => group.map(leg => leg.activity)));

  const placed = groups.map(group => group.map(leg => {
    const child = byActivity.get(leg.activity)!;

    return prepareLeg(leg, child, readPending(leg.activity));
  }));

  const totalSupport = prepareTotalSupport(activities, dated, values, pending, placed, readPending);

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

  return { clocks: totals, totalSupport };
}
