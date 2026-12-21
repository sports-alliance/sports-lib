import type { NativeSample } from '../../streams/native-stream';
import type { RecordingWindow } from '../../streams/recording-transform';
import { shiftRecordingTime } from '../../streams/recording-clock';

export const PERIOD_CONTEXT = 16;
export const CLOCK_CONTEXT = 7;

export interface PeriodEstimate {
  periodMs: number;
  intervals: number;
}

function median(values: number[]): number {
  values.sort((left, right) => left - right);
  const middle = Math.floor(values.length / 2);

  return values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
}

/** A nearest-period count is a clock test, independently of any fixed jitter percentage. */
export function periodCount(elapsed: number, period: number): number {
  return Math.round(elapsed / period);
}

/** Estimate a settled local period from independent times on one side of the
 * investigated interval. Four-step spans exclude probable losses and delivery bursts. */
export function guardedPeriod(times: readonly number[], first: number, last: number): PeriodEstimate | undefined {
  const adjacent: number[] = [];

  for (let index = first; index < last; index++) adjacent.push(times[index + 1] - times[index]);

  if (adjacent.length < 2) return undefined;

  if (adjacent.length < 4) {
    const period = adjacent[0];

    return period > 0 && adjacent.every(interval => interval === period) ? { periodMs: period, intervals: adjacent.length } : undefined;
  }

  const seed = median(adjacent.slice());

  if (!(seed > 0)) return undefined;
  const spans: number[] = [];

  for (let index = 0; index + 4 <= adjacent.length; index++) {
    const span = times[first + index + 4] - times[first + index];

    if (periodCount(span, seed) !== 4) continue;

    if (adjacent.slice(index, index + 4).every(interval => interval > 0 && periodCount(interval, seed) === 1)) spans.push(span / 4);
  }

  return spans.length ? { periodMs: median(spans), intervals: adjacent.length } : undefined;
}

/** Prefer an exact short prefix when a rate boundary would contaminate the
 * initial one-sided estimator; otherwise use the guarded local context. */
export function initialPeriod(times: readonly number[]): PeriodEstimate | undefined {
  const limit = Math.min(times.length - 1, PERIOD_CONTEXT);
  const first = times[1] - times[0];
  let prefix = 0;

  while (prefix < limit && times[prefix + 1] - times[prefix] === first && first > 0) prefix++;

  if (prefix >= 2 && (prefix === limit || periodCount(times[prefix + 1] - times[prefix], first) !== 1))
    return { periodMs: first, intervals: prefix };

  return guardedPeriod(times, 0, limit);
}

/** Confirm a settled clock from distinct observations, including the total
 * elapsed phase. A coincidental single interval is insufficient. */
export function settledClock(times: readonly number[], anchor: number, direction: -1 | 1, intervals: number, period: number): boolean {
  const boundary = anchor + direction * intervals;

  if (boundary < 0 || boundary >= times.length || periodCount(Math.abs(times[boundary] - times[anchor]), period) !== intervals) return false;

  for (let index = Math.min(boundary, anchor); index < Math.max(boundary, anchor); index++) {
    if (periodCount(times[index + 1] - times[index], period) !== 1) return false;
  }

  return true;
}

export interface DeliveryBlock {
  /** First observation after this block. It begins its own support. */
  end: number;
  recovered: boolean;
  /** Reconciled count, when both surrounding settled clocks establish it. */
  missingCount?: number;
}

/** Resolve neighbouring irregular intervals together. Recovery requires the
 * catch-up endpoint and its following observation to return to the original
 * clock, independently confirmed on both sides. Long bursts increase the
 * required context without imposing a maximum recoverable delay. */
export function deliveryBlock(times: readonly number[], start: number, period: number): DeliveryBlock {
  const beginsWithDelay = periodCount(times[start + 1] - times[start], period) > 1;
  let context = CLOCK_CONTEXT, precedingSettled = false;
  let lastIrregular = start, following = 0;

  for (let index = start; index + 1 < times.length; index++) {
    const count = periodCount(times[index + 1] - times[index], period);

    if (count !== 1) {
      lastIrregular = index;
      following = 0;
      const required = count >= 4 ? PERIOD_CONTEXT + Math.max(PERIOD_CONTEXT, count) : CLOCK_CONTEXT;

      if (index === start || required > context) {
        context = required;
        precedingSettled = beginsWithDelay && settledClock(times, start, -1, context, period);
      }
    } else following++;

    const q = index + 1, e = q + 1;

    if (precedingSettled && index === lastIrregular && q > start + 1 && e < times.length &&
      periodCount(times[q] - times[start], period) === q - start &&
      periodCount(times[e] - times[q], period) === 1 && periodCount(times[e] - times[start], period) === e - start &&
      settledClock(times, e, 1, context, period)) return { end: e, recovered: true, missingCount: 0 };

    // A longer delay requires a correspondingly longer settled neighbourhood.
    if (following >= context) break;
  }

  const end = lastIrregular + 1;
  const count = periodCount(times[end] - times[start], period) - (end - start);
  const confirmed = count >= 0 && settledClock(times, start, -1, CLOCK_CONTEXT, period) && settledClock(times, end, 1, CLOCK_CONTEXT, period);

  return confirmed ? { end, recovered: false, missingCount: count } : { end, recovered: false };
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
