import type { NativeSample } from '../../streams/native-stream';
import type { RecordingWindow } from '../../streams/recording-transform';
import { addExact, compareProducts, decimalNumber, exactDecimal, scaledExactDecimal, shiftRecordingTime } from '../../streams/recording-clock';

export const PERIOD_CONTEXT = 16;
export const CLOCK_CONTEXT = 7;

export interface PeriodEstimate {
  periodMs: number;
  intervals: number;
}

function median(values: number[]): number {
  values.sort((left, right) => left - right);
  const middle = Math.floor(values.length / 2);
  const high = values[middle];

  if (values.length % 2 || values[middle - 1] === high) return high;
  const low = values[middle - 1], sum = low + high;

  if (!Number.isFinite(low) || !Number.isFinite(high) || Number.isSafeInteger(low) && Number.isSafeInteger(high) && Number.isSafeInteger(sum)) return sum / 2;
  const exact = addExact(exactDecimal(low), exactDecimal(high));

  return decimalNumber({ coefficient: exact.coefficient * BigInt(5), scale: exact.scale + 1 });
}

/** Inclusive 1.5-period loss boundary on the represented elapsed clock. */
export function atLeastGuardedGap(elapsed: number, period: number): boolean {
  if (elapsed <= period) return false;

  if (Number.isSafeInteger(elapsed) && Number.isSafeInteger(period) && Number.isSafeInteger(elapsed * 2) && Number.isSafeInteger(period * 3))
    return elapsed * 2 >= period * 3;

  return compareProducts(elapsed, 2, period, 3) >= 0;
}

/** Use ordinary arithmetic only when its conservative binary64 error bound
 * lies entirely inside one rounding cell. Every uncertain boundary uses
 * the exact decimal clock; this does not change the half-period boundary. */
function unambiguousPeriodCount(elapsed: number, period: number, clockMagnitude: number): number | undefined {
  if (period < 2 ** -1022 || !Number.isFinite(period) || Math.abs(elapsed) < 2 ** -1022 && elapsed !== 0) return;
  const ratio = elapsed / period, count = Math.round(ratio);
  // Bound decimal representation, subtraction, projection and division
  // error together, including cancellation against the recording origin.
  const roundingError = 8 * Number.EPSILON * (clockMagnitude / period + Math.abs(ratio));

  if (Number.isSafeInteger(count) && Math.abs(ratio - count) + roundingError < 0.5) return count;
}

function exactPeriodCount(numerator: bigint, denominator: bigint): number {
  const magnitude = numerator < BigInt(0) ? -numerator : numerator;
  const remainder = magnitude % denominator, remaining = denominator - remainder;
  const count = magnitude / denominator + BigInt(Number(remainder > remaining || remainder === remaining && numerator > BigInt(0)));

  return numerator < BigInt(0) ? -Number(count) : Number(count);
}

/** Keep the represented operands on a common scale through subtraction
 * and classification, before any projection of the elapsed difference. */
function decimalPeriodCount(start: number, end: number, period: number): number {
  const from = exactDecimal(start), to = exactDecimal(end), clock = exactDecimal(period);
  const scale = Math.max(from.scale, to.scale, clock.scale);

  return exactPeriodCount(scaledExactDecimal(to, scale) - scaledExactDecimal(from, scale), scaledExactDecimal(clock, scale));
}

/** A nearest-period count compares the represented clock to its exact
 * half-period boundary, with ties toward positive infinity. */
export function periodCount(elapsed: number, period: number): number {
  const magnitude = Math.abs(elapsed);

  if (!Number.isFinite(elapsed) || !Number.isFinite(period) || period <= 0 || magnitude === 0 || magnitude === period)
    return Math.round(elapsed / period);
  const unambiguous = unambiguousPeriodCount(elapsed, period, magnitude);

  if (unambiguous !== undefined) return unambiguous;

  if (Number.isSafeInteger(elapsed) && Number.isSafeInteger(period)) {
    const remainder = magnitude % period, remaining = period - remainder;
    const count = (magnitude - remainder) / period + Number(remainder > remaining || remainder === remaining && elapsed > 0);

    return elapsed < 0 ? -count : count;
  }

  return decimalPeriodCount(0, elapsed, period);
}

/** Resolve uncertain steps using the actual start, end and period operands. */
export function recordingPeriodCount(start: number, end: number, period: number): number {
  const unambiguous = unambiguousPeriodCount(end - start, period, Math.abs(start) + Math.abs(end));

  if (unambiguous !== undefined) return unambiguous;

  if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(period) || period <= 0)
    return periodCount(shiftRecordingTime(end, -start), period);

  return decimalPeriodCount(start, end, period);
}

/** Estimate a settled local period from independent times on one side of the
 * investigated interval. Four-step spans exclude probable losses and delivery bursts. */
export function guardedPeriod(times: readonly number[], first: number, last: number): PeriodEstimate | undefined {
  const adjacent: number[] = [];

  for (let index = first; index < last; index++) adjacent.push(shiftRecordingTime(times[index + 1], -times[index]));

  if (adjacent.length < 2) return undefined;

  if (adjacent.length < 4) {
    const period = adjacent[0];

    return period > 0 && adjacent.every(interval => interval === period) ? { periodMs: period, intervals: adjacent.length } : undefined;
  }

  const seed = median(adjacent.slice());

  if (!(seed > 0)) return undefined;
  const spans: number[] = [];
  const singleSteps = adjacent.map((interval, index) => interval > 0 && recordingPeriodCount(times[first + index], times[first + index + 1], seed) === 1);

  for (let index = 0; index + 4 <= adjacent.length; index++) {
    const start = times[first + index], end = times[first + index + 4];

    if (recordingPeriodCount(start, end, seed) !== 4) continue;

    if (singleSteps.slice(index, index + 4).every(Boolean)) spans.push(shiftRecordingTime(end, -start));
  }

  return spans.length ? { periodMs: median(spans) / 4, intervals: adjacent.length } : undefined;
}

/** Prefer an exact short prefix when a rate boundary would contaminate the
 * initial one-sided estimator; otherwise use the guarded local context. */
export function initialPeriod(times: readonly number[]): PeriodEstimate | undefined {
  const limit = Math.min(times.length - 1, PERIOD_CONTEXT);

  if (limit < 2) return undefined;
  const first = shiftRecordingTime(times[1], -times[0]);
  let prefix = 0;

  while (prefix < limit && shiftRecordingTime(times[prefix + 1], -times[prefix]) === first && first > 0) prefix++;

  if (prefix >= 2 && (prefix === limit || recordingPeriodCount(times[prefix], times[prefix + 1], first) !== 1))
    return { periodMs: first, intervals: prefix };

  return guardedPeriod(times, 0, limit);
}

/** Estimate each side from its nearest settled clock before considering the
 * larger guarded neighborhood. A local cadence change must not look like loss. */
export function adjacentPeriod(times: readonly number[], anchor: number, direction: -1 | 1): number | undefined {
  const context: number[] = [];

  for (let i = anchor; i >= 0 && i < times.length && context.length <= PERIOD_CONTEXT; i += direction) context.push(times[i] * direction);
  const near = context.slice(0, 5);

  return initialPeriod(near)?.periodMs ?? initialPeriod(context)?.periodMs;
}

/** Symmetric environmental pairs use the whole observed step unless adjacent
 * independent cadence establishes a loss. A guarded pair has one period of
 * weight, distributed proportionally across its actual endpoints. */
export function environmentalPairWeight(times: readonly number[], index: number, verifiedNumerator?: number, verifiedDenominator = 1): number {
  const elapsed = shiftRecordingTime(times[index], -times[index - 1]);

  if (verifiedNumerator !== undefined) {
    const period = verifiedNumerator / verifiedDenominator;
    const guarded = verifiedDenominator === 1 ? atLeastGuardedGap(elapsed, period) : compareProducts(elapsed, verifiedDenominator * 2, verifiedNumerator, 3) >= 0;

    return guarded ? period : elapsed;
  }

  const before = index > 1 ? shiftRecordingTime(times[index - 1], -times[index - 2]) : undefined;
  const after = index + 1 < times.length ? shiftRecordingTime(times[index + 1], -times[index]) : undefined;

  if (before === elapsed && after === elapsed) return elapsed;
  const left = adjacentPeriod(times, index - 1, -1), right = adjacentPeriod(times, index, 1);
  const fits = (period: number, width: number | undefined) => width !== undefined && width >= period / 2 && !atLeastGuardedGap(width, period);
  const leftMatches = left !== undefined && fits(left, elapsed) && fits(left, before);
  const rightMatches = right !== undefined && fits(right, elapsed) && fits(right, after);
  const fallback = before === elapsed || after === elapsed ? elapsed : 1000;
  let period = Math.min(left ?? Infinity, right ?? Infinity);

  if (leftMatches) period = left;
  else if (rightMatches) period = right;
  else if (!Number.isFinite(period)) period = fallback;

  return atLeastGuardedGap(elapsed, period) ? period : elapsed;
}

/** Confirm a settled clock from distinct observations, including the total
 * elapsed phase. A coincidental single interval is insufficient. */
export function settledClock(times: readonly number[], anchor: number, direction: -1 | 1, intervals: number, period: number): boolean {
  const boundary = anchor + direction * intervals;

  if (boundary < 0 || boundary >= times.length || recordingPeriodCount(times[Math.min(anchor, boundary)], times[Math.max(anchor, boundary)], period) !== intervals) return false;

  for (let index = Math.min(boundary, anchor); index < Math.max(boundary, anchor); index++) {
    if (recordingPeriodCount(times[index], times[index + 1], period) !== 1) return false;
  }

  return true;
}

export interface DeliveryBlock {
  /** First observation after this block. It begins its own support. */
  end: number;
  recovered: boolean;
  /** Reconciled count, when both surrounding settled clocks establish it. */
  missingCount?: number;
  /** Independent rate boundary reached before a delivery could be corroborated. */
  nextPeriodMs?: number;
}

function doubledMedian(values: bigint[]): bigint {
  values.sort((left, right) => left < right ? -1 : left > right ? 1 : 0);

  return values[Math.floor(values.length / 2)] + values[Math.floor((values.length - 1) / 2)];
}

/** Compare representative phase residuals on a common exact clock. Neither
 * phase multiplication nor an even median may round before classification. */
function clockDisplacement(times: readonly number[], left: number, right: number, context: number, period: number): number {
  const early = times.slice(left - context, left + 1).reverse().map(exactDecimal);
  const late = times.slice(right, right + context + 1).map(exactDecimal), clock = exactDecimal(period);
  const displacement = right - left;
  const scale = [...early, ...late].reduce((maximum, time) => Math.max(maximum, time.scale), clock.scale);
  const step = scaledExactDecimal(clock, scale);
  const previous = early.map((time, index) => scaledExactDecimal(time, scale) + BigInt(index) * step);
  const following = late.map((time, index) => scaledExactDecimal(time, scale) - BigInt(displacement + index) * step);

  return exactPeriodCount(doubledMedian(following) - doubledMedian(previous), step * BigInt(2));
}

/** A delayed observation must be followed by a catch-up observation and a
 * distinct settled endpoint within the recovered block. */
export function hasDeliveryRecoverySpan(start: number, end: number): boolean {
  return end - start >= 3;
}

/** Resolve neighbouring irregular intervals together. Recovery requires the
 * catch-up endpoint and its following observation to return to the original
 * clock, independently confirmed on both sides. Long bursts increase the
 * required context without imposing a maximum recoverable delay. */
export function deliveryBlock(times: readonly number[], start: number, period: number, newPeriodAt?: (index: number) => number | undefined): DeliveryBlock {
  const firstCount = recordingPeriodCount(times[start], times[start + 1], period);
  const beginsWithDelay = firstCount > 1;
  let context = CLOCK_CONTEXT, precedingSettled = false;
  let lastIrregular = start, following = 0, apparentMissing = 0;
  let displacement: number | undefined, representativeSettled = false;
  let faster: { index: number; periodMs: number } | undefined;

  for (let index = start; index + 1 < times.length; index++) {
    const count = index === start ? firstCount : recordingPeriodCount(times[index], times[index + 1], period);

    if (newPeriodAt) {
      // Retain a possible compressed delivery only while the original clock
      // can account for its observations. Independent faster context after an
      // advance beyond that clock establishes the new rate without searching
      // through unrelated later loss or transition blocks.
      if (count !== 1 && (!faster || recordingPeriodCount(times[index], times[index + 1], faster.periodMs) !== 1)) {
        const candidate = newPeriodAt(index);

        if (candidate !== undefined && candidate > period) return { end: index, recovered: false, nextPeriodMs: candidate };
        faster = candidate !== undefined ? { index, periodMs: candidate } : undefined;
      }

      if (faster && recordingPeriodCount(times[start], times[index + 1], period) < index + 1 - start) {
        const available = Math.min(8, times.length - index - 2);

        if (available >= 4 && settledClock(times, index + 1, 1, available, faster.periodMs))
          return { end: faster.index, recovered: false, nextPeriodMs: faster.periodMs };
      }

      if (count === 1 && faster && recordingPeriodCount(times[index], times[index + 1], faster.periodMs) !== 1) faster = undefined;
    }

    if (count !== 1) {
      lastIrregular = index;
      following = 0;
      displacement = undefined;
      representativeSettled = false;
      apparentMissing += Math.max(0, count - 1);
      const required = count >= 4 ? PERIOD_CONTEXT + Math.max(PERIOD_CONTEXT, count) : CLOCK_CONTEXT;

      if (index === start || required > context) {
        context = required;
        precedingSettled = settledClock(times, start, -1, context, period);
      }
    } else following++;

    // A genuine loss needs the ordinary surrounding clock, even when a
    // possible long recovery would require substantially more evidence.
    if (context > CLOCK_CONTEXT && following === CLOCK_CONTEXT &&
      settledClock(times, start, -1, CLOCK_CONTEXT, period) && settledClock(times, lastIrregular + 1, 1, CLOCK_CONTEXT, period)) {
      const missing = clockDisplacement(times, start, lastIrregular + 1, CLOCK_CONTEXT, period);

      if (missing > 0 && missing <= apparentMissing) return { end: lastIrregular + 1, recovered: false, missingCount: missing };

      if (missing < 0) return { end: lastIrregular + 1, recovered: false };
    }

    // Settle the post-anomaly phase using the representative clock on both
    // sides. Close corroborated losses before a later independent burst can
    // absorb them. Compute the median once per settled neighbourhood.
    if (precedingSettled && following === context) {
      displacement = clockDisplacement(times, start, lastIrregular + 1, context, period);
      representativeSettled = settledClock(times, lastIrregular + 1, 1, context, period);

      if (representativeSettled && displacement > 0 && displacement <= apparentMissing)
        return { end: lastIrregular + 1, recovered: false, missingCount: displacement };

      // An independently settled clock ahead of the acquisition count cannot
      // be the catch-up endpoint of a delayed delivery from this old clock.
      if (representativeSettled && displacement < 0) return { end: lastIrregular + 1, recovered: false };
    }

    // Test a closing candidate only after its complete following clock is
    // available. This is one check per observation even during a long burst.
    if (beginsWithDelay && precedingSettled && following > context) {
      const e = index + 1 - context, q = e - 1;
      const right = e + context;

      if (hasDeliveryRecoverySpan(start, e) && recordingPeriodCount(times[start], times[q], period) === q - start &&
        recordingPeriodCount(times[start], times[e], period) === e - start &&
        recordingPeriodCount(times[e], times[right], period) === context) {
        if (!representativeSettled) {
          displacement = clockDisplacement(times, start, e, context, period);
          representativeSettled = true;
        }

        if (displacement === 0) return { end: e, recovered: true, missingCount: 0 };

        if (displacement !== undefined && displacement > 0 && displacement <= apparentMissing)
          return { end: lastIrregular + 1, recovered: false, missingCount: displacement };
      }
    }

    // A longer delay requires a correspondingly longer corroboration window.
    if (following > 2 * context) break;
  }

  const end = lastIrregular + 1;
  const confirmed = settledClock(times, start, -1, CLOCK_CONTEXT, period) && settledClock(times, end, 1, CLOCK_CONTEXT, period);

  if (!confirmed) return { end, recovered: false };
  const count = clockDisplacement(times, start, end, CLOCK_CONTEXT, period);

  return count >= 0 && count <= apparentMissing ? { end, recovered: false, missingCount: count } : { end, recovered: false };
}

/** R2 assigns equal calculation support up to the verified settled endpoint,
 * without modifying the original observations or accumulating interval error. */
export function recoveredSupport(times: readonly number[], start: number, end: number): RecordingWindow[] {
  const span = shiftRecordingTime(times[end], -times[start]);
  const count = end - start;
  const intervals: RecordingWindow[] = [];
  let left = times[start];

  for (let index = 1; index <= count; index++) {
    const right = index === count ? times[end] : shiftRecordingTime(times[start], span * index / count);
    intervals.push({ start: left, end: right });
    left = right;
  }

  return intervals;
}

export interface SnapshotRepetition {
  first: number;
  end: number;
  count: number;
}

/** Only original, complete-payload equality classes establish repetition.
 * Equal metric values or multiple rows from the same original record cannot. */
export function repeatedSnapshots(samples: readonly NativeSample[], first: number, end: number): SnapshotRepetition[] {
  const groups = new Map<number, { first: number; end: number; records: Set<number> }>();

  for (let index = first; index < end; index++) {
    const sample = samples[index], snapshot = sample.evidence?.sourceSnapshotId, record = sample.evidence?.sourceRecordId;

    if (snapshot === undefined || record === undefined || sample.origin !== 'recorded') continue;
    let group = groups.get(snapshot);

    if (!group) {
      group = { first: index, end: index + 1, records: new Set() };
      groups.set(snapshot, group);
    }

    group.end = index + 1;
    group.records.add(record);
  }

  return Array.from(groups.values()).filter(group => group.records.size >= 2)
    .map(group => ({ first: group.first, end: group.end, count: group.records.size }));
}
