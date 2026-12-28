import type { ActivityInterface } from '../../activities/activity.interface';
import { activeRecordingSegments, retainedTimerEndpoints } from '../../activities/active-recording-timeline';
import { recordingTimeline } from '../../activities/activity-recording-timeline';
import { DataHeartRate } from '../../data/data.heart-rate';
import type { NativeStreamInterface } from '../../streams/stream.interface';
import { Stream } from '../../streams/stream';
import { isLengthDerivedSample } from '../../streams/pool-length-projection';
import { recordedPoolHeartRate } from '../../streams/recorded-pool-heart-rate';
import type { SampleEvidence, SampleId, SampleOrigin, SampleValidity } from '../../streams/native-stream';
import type { RecordingWindow } from '../../streams/recording-transform';
import { addExact, exactDecimal, exactRecordingDifference, secondsFromMilliseconds, shiftRecordingTime } from '../../streams/recording-clock';
import { hasNativeRecording, isNativeStream, legacyIntervalSupport, recordedGrid } from '../../streams/stream-views';
import { firstObservationAtOrAfter, firstOverlappingSegment, mergeRecordingWindows, recordingGapInteriors, inRecordingGapInterior, legacyClosingValue } from './native-measurement-support';
import { atLeastGuardedGap, guardedPeriod, PERIOD_CONTEXT } from './native-continuity';
import { acquisitionPoint } from './native-point-timing';
import { nativeIntervalSummary, nativeMeasurementTiming, type NativeMeasurementInterval } from './native-measurement-timing';
import { multiplyExact, WeightedMean, type AddExactWeight, type VisitExactWeights } from './compensated-sum';
import { captureWeightedIntegral, roundedIntegralMean } from './aggregation-integrals';
import type { EventMeasurementInterval, EventMeasurementPair } from './event-measurement-overlap-support';

interface HeartRatePoint {
  time: number;
  activeTime: number;
  clockRun: number;
  value?: number;
  minimum: number;
  maximum: number;
  invalid: boolean;
  breakBefore: boolean;
  section?: SampleId;
  pairStart?: number;
  pairWeight?: number;
  pairMean?: number;
}

export interface HeartRateRecording {
  native: boolean;
  recordingRevision?: number;
  points: readonly HeartRatePoint[];
  active: readonly RecordingWindow[];
  prefix: readonly number[];
  bounds: RecordingWindow;
  omissions: ReadonlyMap<SampleId | undefined, readonly number[]>;
  lengthIntervals?: readonly NativeMeasurementInterval[];
  closingValue?: number;
}

/** Recorded native HR and explicit length-derived HR retain their own clocks. */
export function nativeHeartRateStream(activity: ActivityInterface): NativeStreamInterface | Stream | undefined {
  const stream = activity.getAllStreams().find(item => item.type === DataHeartRate.type);

  return stream && isNativeStream(stream) && hasNativeRecording(stream) ? stream : undefined;
}

/** Map a wall-clock position to the timer clock. A genuine stop-edge sample
 * can close the preceding active interval; points inside a pause are absent. */
function activePosition(active: readonly RecordingWindow[], prefix: readonly number[], time: number, close = false,
  index = firstOverlappingSegment(active, time)): number | undefined {
  const segment = active[index];

  if (segment && time >= segment.start) return shiftRecordingTime(prefix[index], shiftRecordingTime(time, -segment.start));

  if (close) return prefix[index];

  return index > 0 && active[index - 1].end === time ? prefix[index] : undefined;
}

function structuralBreaks(active: readonly RecordingWindow[], ranges: readonly RecordingWindow[]): RecordingWindow[] {
  return mergeRecordingWindows(ranges.filter(range => {
    // FIT and Suunto record located pauses as stream discontinuities as well
    // as timer events. A separate break in active time interrupts HR coverage.
    const segment = active[firstOverlappingSegment(active, range.start)];

    return range.start === range.end || !!segment && segment.start < range.end;
  }));
}

function periodForPair(times: readonly number[], index: number, verified?: number): number {
  if (verified !== undefined) return verified;
  const elapsed = shiftRecordingTime(times[index], -times[index - 1]);
  const before = index > 1 ? shiftRecordingTime(times[index - 1], -times[index - 2]) : undefined;
  const after = index + 1 < times.length ? shiftRecordingTime(times[index + 1], -times[index]) : undefined;

  if (elapsed <= 1000 && !atLeastGuardedGap(elapsed, before ?? elapsed) && !atLeastGuardedGap(elapsed, after ?? elapsed)) return 1000;
  const left = guardedPeriod(times, Math.max(0, index - 1 - PERIOD_CONTEXT), index - 1);
  const right = guardedPeriod(times, index, Math.min(times.length - 1, index + PERIOD_CONTEXT));

  if (left && right) return Math.min(left.periodMs, right.periodMs);

  return left?.periodMs ?? right?.periodMs ?? (elapsed === before || elapsed === after ? elapsed : 1000);
}

/** Symmetric HR summary weights are independent of later-reading TSS. */
function weighPairs(points: HeartRatePoint[], verified?: number): void {
  for (let first = 0; first < points.length;) {
    if (points[first].invalid || points[first].value === undefined) {
      first++;
      continue;
    }

    let beyond = first + 1;

    while (beyond < points.length && !points[beyond].breakBefore && !points[beyond].invalid && points[beyond].value !== undefined) beyond++;
    const times: number[] = [];

    for (let index = first; index < beyond; index++) {
      const time = points[index].activeTime;

      if (times[times.length - 1] !== time) times.push(time);
    }

    let timeIndex = 0;

    for (let index = first + 1; index < beyond; index++) {
      const previous = points[index - 1], point = points[index];
      const elapsed = shiftRecordingTime(point.activeTime, -previous.activeTime);

      if (elapsed <= 0) continue;
      const period = periodForPair(times, ++timeIndex, previous.clockRun === point.clockRun ? verified : undefined);

      point.pairStart = previous.activeTime;
      point.pairWeight = atLeastGuardedGap(elapsed, period) ? period : elapsed;
      point.pairMean = (previous.value! + point.value!) / 2;
    }

    first = beyond;
  }
}

function lengthHeartRateRecording(activity: ActivityInterface, stream: NativeStreamInterface | Stream, active: readonly RecordingWindow[],
  prefix: readonly number[], bounds: RecordingWindow): HeartRateRecording {
  const lengthIntervals = nativeMeasurementTiming(activity, stream, active, value => value > 0).intervals;

  return { native: true, recordingRevision: stream.getRecordingRevision(), points: [], active, prefix, bounds, omissions: new Map(), lengthIntervals };
}

/** Preserve the represented compressed clock used for guarded HR pairs. */
export function heartRateActivePrefix(active: readonly RecordingWindow[]): number[] {
  const prefix = [0];

  for (const segment of active) prefix.push(shiftRecordingTime(prefix[prefix.length - 1], shiftRecordingTime(segment.end, -segment.start)));

  return prefix;
}

/** Resolve original HR duplicates on their exact acquisition clock. Missing
 * fields do not erase an observation. Any explicit invalid tied reading
 * interrupts scoring, while other eligible tied values remain extrema. */
export function heartRateRecording(activity: ActivityInterface, summaryWeights = true, timerSegments?: readonly RecordingWindow[], appliedEndpoints?: ReadonlySet<number>, appliedBounds?: RecordingWindow): HeartRateRecording | null {
  const native = nativeHeartRateStream(activity);
  const source = native ?? activity.getAllStreams().find(item => item.type === DataHeartRate.type);

  if (!source || !native && (hasNativeRecording(source) || !!legacyIntervalSupport(source))) return null;
  const stream = native ?? new Stream(DataHeartRate.type, recordedGrid(source));
  const timing = stream.getNativeTimingEvidence(), bounds = appliedBounds ?? recordingTimeline(activity);
  const active = timerSegments ?? activeRecordingSegments(activity), prefix = heartRateActivePrefix(active), clockRuns: number[] = [];
  let clockRun = 0;

  for (let index = 0; index < active.length; index++) {
    if (index && active[index - 1].end < active[index].start) clockRun++;
    clockRuns.push(clockRun);
  }

  const breaks = structuralBreaks(active, timing?.discontinuities ?? []);
  const interiors = recordingGapInteriors(timing?.discontinuities ?? []), timerEndpoints = appliedEndpoints ?? retainedTimerEndpoints(activity, bounds);
  const extents = new Map(timing?.recordingSegments?.map(segment => [segment.id, segment]));
  const pool = recordedPoolHeartRate.has(activity);
  const omissions = new Map(pool ? undefined : timing?.omittedMeasurements?.map(group => [group.segmentId, group.times]));
  const missing = new Map<SampleId | undefined, number[]>();
  const points: HeartRatePoint[] = [];
  let pendingBreak = false, lengthDerived = false;

  const add = (value: number | null, time: number, validity: SampleValidity, origin: SampleOrigin, evidence?: SampleEvidence) => {
    if (evidence?.interval && isLengthDerivedSample(origin, evidence, timing?.sourceId)) {
      lengthDerived = true;

      return;
    }

    if (origin === 'calculated' || origin === 'repaired') return;
    pendingBreak ||= !!evidence?.discontinuityBefore;
    const segmentIndex = firstOverlappingSegment(active, time);
    const activeTime = activePosition(active, prefix, time, timerEndpoints.has(time), segmentIndex);
    const section = evidence?.segmentId, extent = section === undefined ? undefined : extents.get(section);

    if (activeTime === undefined || time < (timing?.activityBounds?.start ?? bounds.start) || time > (timing?.activityBounds?.end ?? bounds.end) ||
      extent && (time < extent.start || time > extent.end) || inRecordingGapInterior(interiors, time)) return;

    if (validity === 'missing') {
      if (pool) return;
      let rows = missing.get(section);

      if (!rows) missing.set(section, rows = []);
      rows.push(time);

      return;
    }

    let point = points[points.length - 1];

    if (point?.time !== time || point.section !== section || pendingBreak) {
      const crossing = point && breaks[firstOverlappingSegment(breaks, point.time)];
      const crossed = !!crossing && (crossing.start < time || crossing.start === crossing.end && crossing.start === time);
      const run = clockRuns[active[segmentIndex] && time >= active[segmentIndex].start ? segmentIndex : segmentIndex - 1];
      point = { time, activeTime, clockRun: run ?? -1, minimum: Infinity, maximum: -Infinity, invalid: false,
        breakBefore: pendingBreak || crossed || !!point && point.section !== section, section };
      points.push(point);
    }

    pendingBreak = false;

    if (validity !== 'valid' || value === null || !Number.isFinite(value) || value <= 0) point.invalid = true;
    else {
      point.value = value;
      point.minimum = Math.min(point.minimum, value);
      point.maximum = Math.max(point.maximum, value);
      point.section = section;
    }
  };

  const verified = timing?.acquisitionClock?.verified ? timing.acquisitionClock : undefined;

  let verifiedPeriod: number | undefined;

  if (verified) {
    const issues: Parameters<typeof acquisitionPoint>[2] = [];
    const resolved = stream.getSamples().map(sample => acquisitionPoint(sample, timing, issues));

    if (resolved.some((point, index) => index > 0 && point.time < resolved[index - 1].time)) resolved.sort((a, b) => a.time - b.time);

    if (!issues.length) verifiedPeriod = verified.periodNumeratorMs / verified.periodDenominator;


    for (const { time, sample } of resolved) add(sample.value, time, sample.validity, sample.origin, sample.evidence);
  } else stream.forEachSample((value, time, _id, validity, origin, evidence) => add(value, time, validity, origin, evidence));

  if (lengthDerived) return lengthHeartRateRecording(activity, stream, active, prefix, bounds);

  for (const [section, rows] of missing) omissions.set(section, [...new Set([...(omissions.get(section) ?? []), ...rows])].sort((a, b) => a - b));

  // Use the verified wall-clock period for each pair unaffected by located
  // pauses. Pairs spanning compressed time estimate their active cadence.
  if (summaryWeights) weighPairs(points, verifiedPeriod);

  const closingValue = native ? undefined : legacyClosingValue(activity, stream, bounds, active, value => value > 0);

  return { native: !!native, recordingRevision: native?.getRecordingRevision(), points, active, prefix, bounds, omissions, closingValue };
}

/** Replay a pair from its original readings and clock boundaries. Full
 * guarded pairs keep their established weight; cut pairs retain the ratio. */
function addExactPairWeight(add: AddExactWeight, point: HeartRatePoint, previous: HeartRatePoint, left: number, right: number): void {
  const sum = addExact(exactDecimal(previous.value!), exactDecimal(point.value!));
  const midpoint = { coefficient: sum.coefficient * BigInt(5), scale: sum.scale + 1 };
  const overlap = addExact(exactDecimal(right), exactDecimal(-left));
  const elapsed = shiftRecordingTime(point.activeTime, -point.pairStart!);

  if (point.pairWeight === elapsed) add(midpoint, overlap);
  else if (left === point.pairStart && right === point.activeTime) add(midpoint, exactDecimal(point.pairWeight!));
  else add(midpoint, multiplyExact(exactDecimal(point.pairWeight!), overlap), addExact(exactDecimal(point.activeTime), exactDecimal(-point.pairStart!)));
}

/** Restore the actual wall-clock pieces of the established compressed HR
 * pair. A located pause provides no measured weight. */
function visitHeartRatePair(heart: HeartRateRecording, point: HeartRatePoint, previous: HeartRatePoint, range: RecordingWindow, visit: (interval: EventMeasurementInterval) => void): void {
  const active = heart.active, pieces: RecordingWindow[] = [];
  const elapsed = shiftRecordingTime(point.activeTime, -point.pairStart!), guarded = point.pairWeight !== elapsed;
  let duration = exactDecimal(0);

  for (let index = firstOverlappingSegment(active, previous.time); index < active.length && active[index].start < point.time; index++) {
    const start = Math.max(previous.time, active[index].start), end = Math.min(point.time, active[index].end);

    if (end <= start) continue;
    pieces.push({ start, end });

    if (guarded) duration = addExact(duration, exactRecordingDifference(start, end));
  }

  if (!pieces.length) return;
  const one = exactDecimal(1);

  const pair: EventMeasurementPair = { start: previous.time, end: point.time, left: previous.value!, right: point.value!,
    weight: guarded ? exactDecimal(point.pairWeight!) : one, span: guarded ? duration : one, exactMidpoint: true };

  for (const piece of pieces) {
    const start = Math.max(piece.start, range.start), end = Math.min(piece.end, range.end);

    if (end > start) visit({ start, end, value: point.pairMean!, pair, breakBefore: previous.breakBefore && start === previous.time });
  }
}

/** Lap summaries clip the established symmetric pair weights on the active
 * clock and retain half-open original extrema, including the terminal point. */
export function heartRateSummary(heart: HeartRateRecording, range = heart.bounds, roundAverage = false, retainIntegral = false,
  visitInterval?: (interval: EventMeasurementInterval) => void, visitObservation?: (time: number, value: number) => void) {
  if (heart.lengthIntervals) {
    const summary = nativeIntervalSummary(heart.lengthIntervals, range, undefined, roundAverage, retainIntegral, visitInterval);

    return { ...summary, aggregation: summary.integral ? { integral: summary.integral, weighting: 'measurement-integral' as const } : undefined };
  }

  let minimum = Infinity, maximum = -Infinity, originalIntegers = true, observedIntegers = true;
  const observed = new WeightedMean(), weighted = new WeightedMean();
  const { points, active, prefix } = heart;
  const start = activePosition(active, prefix, range.start, true)!, end = activePosition(active, prefix, range.end, true)!;
  const terminal = range.end === heart.bounds.end;

  if (range.end <= range.start) return { extrema: [], average: null, roundedAverage: null, aggregation: undefined };

  const visit = (observation: (point: HeartRatePoint) => void,
    pair: (point: HeartRatePoint, previous: HeartRatePoint, left: number, right: number) => void) => {
    for (let index = firstObservationAtOrAfter(points, range.start); index < points.length; index++) {
      const point = points[index];

      if ((point.time < range.end || terminal && point.time === range.end) && point.value !== undefined) observation(point);

      if (point.pairStart !== undefined && point.pairWeight !== undefined && point.pairMean !== undefined) {
        const left = Math.max(start, point.pairStart), right = Math.min(end, point.activeTime);

        if (right > left) pair(point, points[index - 1], left, right);
      }

      if (point.time > range.end || !terminal && point.time === range.end) break;
    }
  };

  visit(point => {
    minimum = Math.min(minimum, point.minimum);
    maximum = Math.max(maximum, point.maximum);
    observed.add(point.value!, 1);

    if (retainIntegral) observedIntegers &&= Number.isSafeInteger(point.value);
  }, (point, previous, left, right) => {
    const overlap = shiftRecordingTime(right, -left), elapsed = shiftRecordingTime(point.activeTime, -point.pairStart!);
    const weight = point.pairWeight === elapsed ? overlap : point.pairWeight! * (overlap / elapsed);

    weighted.add(point.pairMean!, weight);

    if (visitInterval) visitHeartRatePair(heart, point, previous, range, visitInterval);

    if (retainIntegral) originalIntegers &&= Number.isSafeInteger(previous.value) && Number.isSafeInteger(point.value) && Number.isSafeInteger(left) && Number.isSafeInteger(right) &&
      Number.isSafeInteger(weight) && (point.pairWeight === elapsed || left === point.pairStart && right === point.activeTime);
  });

  if (terminal && heart.closingValue !== undefined) {
    minimum = Math.min(minimum, heart.closingValue);
    maximum = Math.max(maximum, heart.closingValue);
  }

  const average = weighted.value, fallback = average === null;

  if (fallback && visitObservation) visit(point => visitObservation(point.time, point.value!), () => undefined);
  const replayObserved: VisitExactWeights = add => visit(point => add(exactDecimal(point.value!), exactDecimal(1)), () => undefined);
  const replayPairs: VisitExactWeights = add => visit(() => undefined, (point, previous, left, right) => addExactPairWeight(add, point, previous, left, right));
  let integral: ReturnType<typeof captureWeightedIntegral> | undefined;

  if (retainIntegral) integral = fallback ? captureWeightedIntegral(observed, replayObserved, observedIntegers) : captureWeightedIntegral(weighted, replayPairs, originalIntegers);

  let roundedAverage: number | null | undefined;

  if (roundAverage) {
    roundedAverage = integral ? roundedIntegralMean([integral]) : fallback ? observed.roundedExact(replayObserved, true) :
      weighted.roundedExact(replayPairs, false, prefix[prefix.length - 1]);
  }

  return { extrema: minimum <= maximum ? [minimum, maximum] : [], average: average ?? observed.value, roundedAverage,
    aggregation: integral ? { integral, weighting: fallback ? 'sample-count' as const : 'measurement-integral' as const } : undefined };
}

/** Preserve previous-value interior fill only at actual omitted source rows.
 * It is enough to emit the final such row in a valid pair, since their value
 * is constant. Neither a pause nor a compatibility grid supplies a row. */
function lastActiveOmission(heart: HeartRateRecording, previous: HeartRatePoint, point: HeartRatePoint): number | undefined {
  const rows = heart.omissions.get(point.section);

  if (!rows?.length) return undefined;
  let low = 0, high = rows.length;

  while (low < high) {
    const mid = Math.floor((low + high) / 2);

    if (rows[mid] < point.time) low = mid + 1;
    else high = mid;
  }

  for (let index = low - 1; index >= 0 && rows[index] > previous.time; index--) {
    const active = activePosition(heart.active, heart.prefix, rows[index]);

    if (active !== undefined) return active;
  }

  return undefined;
}

/** HR TSS owns elapsed active time at its later eligible observation. An
 * invalid or structural boundary starts a fresh sequence without extrapolation. */
export function heartRateScoringSamples(heart: HeartRateRecording): { duration: number; hr: number }[] {
  const samples: { duration: number; hr: number }[] = [];

  if (heart.lengthIntervals) {
    let previousEnd: number | undefined;

    for (const interval of heart.lengthIntervals) {
      const start = activePosition(heart.active, heart.prefix, interval.start, true)!;
      const end = activePosition(heart.active, heart.prefix, interval.end, true)!;
      const hr = interval.sample.value!, duration = secondsFromMilliseconds(start);

      if (previousEnd !== undefined && start !== previousEnd) samples.push({ duration, hr: NaN });
      samples.push({ duration, hr }, { duration: secondsFromMilliseconds(end), hr });
      previousEnd = end;
    }

    return samples;
  }

  let previous: HeartRatePoint | undefined;

  for (const point of heart.points) {
    const duration = secondsFromMilliseconds(point.activeTime);

    if (point.invalid || point.breakBefore) {
      samples.push({ duration, hr: NaN });
      previous = undefined;
    }

    if (point.invalid || point.value === undefined) continue;

    if (previous) {
      const omitted = lastActiveOmission(heart, previous, point);

      if (omitted !== undefined && omitted > previous.activeTime && omitted <= point.activeTime)
        samples.push({ duration: secondsFromMilliseconds(omitted), hr: previous.value! });
    }

    samples.push({ duration, hr: point.value });
    previous = point;
  }

  return samples;
}
