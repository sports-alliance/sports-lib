import type { NativeSample, NativeTimingEvidence } from '../../streams/native-stream';
import type { RecordingWindow } from '../../streams/recording-transform';
import { shiftRecordingTime } from '../../streams/recording-clock';
import { explicitMeasurementBounds } from './native-measurement-support';
import { deliveryBlock, guardedPeriod, initialPeriod, periodCount, PERIOD_CONTEXT, recoveredSupport, repeatedSnapshots, settledClock } from './native-continuity';

export interface NativeTimingIssue extends RecordingWindow {
  kind: 'source-conflict' | 'missing' | 'unresolved-timing' | 'recovered-delivery' | 'rate-transition' | 'insufficient-context' |
    'invalid' | 'discontinuity' | 'overlap' | 'repeated-snapshot';
  periodMs?: number;
  nextPeriodMs?: number;
  missingCount?: number;
  observationCount?: number;
  expectedTimeMs?: number;
  independentlyChangingGps?: boolean;
  /** Internal source identities used solely to test independence of coordinate evidence. */
  repeatedRecordIds?: readonly number[];
}

export interface TimingPoint {
  sample: NativeSample;
  time: number;
  position?: number;
}

type PointSupportVisitor = (sample: NativeSample, start: number, end: number, periodMs: number) => void;

type AcquisitionClock = NonNullable<NativeTimingEvidence['acquisitionClock']>;

const acquisitionPeriod = (clock: AcquisitionClock) => clock.periodNumeratorMs / clock.periodDenominator;

/** Compute from the original rational clock and a sample position, not from
 * a rounded observation plus one approximate period. */
function acquisitionTime(clock: AcquisitionClock, position: number): number {
  return shiftRecordingTime(clock.startOffsetMs, position * clock.periodNumeratorMs / clock.periodDenominator);
}

/** A verified clock can refine a recorded position only within its stated
 * timestamp precision. The original observation and declaration are retained. */
export function acquisitionPoint(sample: NativeSample, timing: NativeTimingEvidence | undefined, issues: NativeTimingIssue[]): TimingPoint {
  const clock = timing?.acquisitionClock;

  if (!clock?.verified) return { sample, time: sample.time };
  const period = acquisitionPeriod(clock);
  const explicit = sample.evidence?.acquisitionPosition;
  const position = explicit ?? Math.round((sample.time - clock.startOffsetMs) / period);
  const expected = acquisitionTime(clock, position);
  const precision = sample.evidence?.precisionMs ?? timing?.timestampPrecisionMs;

  const agrees = Number.isFinite(period) && period > 0 && Number.isSafeInteger(position) && Number.isFinite(expected) && !sample.evidence?.timestampEdited &&
    (explicit !== undefined || precision === undefined || precision < period) &&
    (sample.time === expected || precision !== undefined && Math.abs(sample.time - expected) <= precision / 2);

  if (agrees) return { sample, time: expected, position };

  const issue: NativeTimingIssue = { kind: 'source-conflict', start: sample.time, end: sample.time };

  if (Number.isFinite(period)) issue.periodMs = period;

  if (Number.isFinite(expected)) issue.expectedTimeMs = expected;
  issues.push(issue);

  return { sample, time: sample.time };
}

/** An explicit interval owns its duration; a verified clock may refine its
 * uncropped anchor and the rational endpoints of a one-period measurement. */
export function pointIntervalBounds(point: TimingPoint, timing?: NativeTimingEvidence): RecordingWindow | undefined {
  const interval = point.sample.evidence?.interval, clock = timing?.acquisitionClock;
  const position = point.position;

  if (!interval || interval.support || position === undefined || !clock?.verified) return explicitMeasurementBounds(point.sample);

  if (interval.durationMs === acquisitionPeriod(clock)) return interval.direction === 'starting' ?
    { start: point.time, end: acquisitionTime(clock, position + 1) } : { start: acquisitionTime(clock, position - 1), end: point.time };

  return explicitMeasurementBounds(point.sample, point.time);
}

function pushSupport(visit: PointSupportVisitor, point: TimingPoint, start: number, end: number, periodMs: number): void {
  if (end > start) visit(point.sample, start, end, periodMs);
}

function nominalPeriod(timing?: NativeTimingEvidence): number | undefined {
  const clock = timing?.acquisitionClock;
  const period = timing?.nominalFrequencyHz !== undefined ? 1000 / timing.nominalFrequencyHz : clock ? acquisitionPeriod(clock) : undefined;

  return period !== undefined && Number.isFinite(period) && period > 0 ? period : undefined;
}

function verifiedSupport(points: readonly TimingPoint[], boundary: number, clock: AcquisitionClock, issues: NativeTimingIssue[], visit: PointSupportVisitor): void {
  const period = acquisitionPeriod(clock);

  for (let index = 0; index < points.length; index++) {
    const point = points[index], next = points[index + 1];
    const position = point.position;
    const located = position !== undefined && (next?.position === undefined || next.position > position);

    if (!located && position !== undefined) issues.push({ kind: 'source-conflict', start: point.time, end: next.time, periodMs: period });
    const end = located ? acquisitionTime(clock, position + 1) : shiftRecordingTime(point.time, period);
    const limit = next ? Math.min(next.time, boundary) : Math.min(boundary, shiftRecordingTime(point.time, 1000));

    if (located || next) pushSupport(visit, point, point.time, Math.min(end, limit), period);
    else if (limit > point.time) issues.push({ kind: 'insufficient-context', start: point.time, end: limit });

    if (located && next?.position !== undefined && next.position > position + 1 && end < limit)
      issues.push({ kind: 'missing', start: end, end: limit, periodMs: period, missingCount: next.position - position - 1 });
  }

}

/** Only explicitly identified acquisition positions are sequence evidence.
 * Accumulated FIT counters and raw record ordinals have separate semantics. */
function sourcePositionCount(point: TimingPoint, next: TimingPoint): number | undefined {
  const left = point.sample.evidence?.acquisitionPosition, right = next.sample.evidence?.acquisitionPosition;

  return left !== undefined && right !== undefined ? right - left : undefined;
}

interface SequenceGap {
  first: number;
  last: number;
  periodMs: number;
  conflict: boolean;
}

/** Compare consecutive known positions even when intervening observations have
 * no counter. Preserve any contrary span once; it is not a precise loss location. */
function sequenceGaps(points: readonly TimingPoint[], issues: NativeTimingIssue[]): SequenceGap[] {
  const gaps: SequenceGap[] = [];
  let first = -1, previous = 0;

  for (let index = 0; index < points.length; index++) {
    const position = points[index].sample.evidence?.acquisitionPosition;

    if (position === undefined) continue;

    if (first >= 0 && position - previous !== index - first) {
      const count = position - previous, missing = count - (index - first);
      const start = points[first].time, end = points[index].time;
      const periodMs = count > 0 ? shiftRecordingTime(end, -start) / count : 0;

      gaps.push({ first, last: index, periodMs, conflict: missing < 0 });
      issues.push(missing > 0 ? { kind: 'missing', start, end, missingCount: missing } : { kind: 'source-conflict', start, end });
    }

    previous = position;
    first = index;
  }

  return gaps;
}

/** A contrary acquisition span limits support without manufacturing a precise
 * location for a missing reading. A doubled or reversed sequence cannot supply
 * independent acquisitions within that span. */
function unrecoveredStep(point: TimingPoint, next: TimingPoint, period: number, supportedPeriod: number, conflict: boolean,
  gap: SequenceGap | undefined, visit: PointSupportVisitor): void {
  if (gap?.conflict) return;
  const elapsed = next.time - point.time;

  if (!gap && periodCount(elapsed, period) === 1 && !conflict) {
    pushSupport(visit, point, point.time, next.time, supportedPeriod);

    return;
  }

  const duration = Math.min(supportedPeriod, gap?.periodMs ?? Infinity);

  pushSupport(visit, point, point.time, Math.min(next.time, shiftRecordingTime(point.time, duration)), duration);
}

function confirmedNewPeriod(times: readonly number[], index: number, previous: number): number | undefined {
  const anchor = index + 1;
  const after = guardedPeriod(times, anchor, Math.min(times.length - 1, anchor + PERIOD_CONTEXT));

  if (!after || after.intervals < 4 || periodCount(Math.max(previous, after.periodMs), Math.min(previous, after.periodMs)) <= 1) return undefined;
  const context = Math.min(8, times.length - 1 - anchor);

  return context >= 4 && settledClock(times, anchor, 1, context, after.periodMs) ? after.periodMs : undefined;
}

function localPeriod(times: readonly number[], index: number, contextStart: number): number | undefined {
  const before = guardedPeriod(times, Math.max(contextStart, index - PERIOD_CONTEXT), index);
  const after = guardedPeriod(times, index + 1, Math.min(times.length - 1, index + 1 + PERIOD_CONTEXT));

  if (before && after) return Math.min(before.periodMs, after.periodMs);

  return before?.periodMs ?? after?.periodMs;
}

function noteRepetitions(points: readonly TimingPoint[], start: number, end: number, issues: NativeTimingIssue[]): void {
  const samples = points.slice(start, end).map(point => point.sample);

  for (const repetition of repeatedSnapshots(samples, 0, samples.length)) {
    const snapshot = samples[repetition.first].evidence?.sourceSnapshotId;

    const ids = samples.slice(repetition.first, repetition.end).flatMap(sample => sample.evidence?.sourceSnapshotId === snapshot &&
      sample.evidence?.sourceRecordId !== undefined ? [sample.evidence.sourceRecordId] : []);

    issues.push({ kind: 'repeated-snapshot', start: points[start].time, end: points[end].time, observationCount: repetition.count,
      repeatedRecordIds: Array.from(new Set(ids)) });
  }
}

/** Extrapolation needs recent evidence within the current rate. After an
 * unresolved gap do not reuse older context. Two exact recent shorter intervals
 * may independently establish the short-context fallback. */
function terminalPeriod(times: readonly number[], contextStart: number, rateStart: number, previous?: number): number | undefined {
  const last = times.length - 1;
  const first = Math.max(rateStart, last - PERIOD_CONTEXT);

  if (last - first < 2) return undefined;
  const recent = shiftRecordingTime(times[last], -times[last - 1]);
  let matching = 1;

  while (last - matching > first && shiftRecordingTime(times[last - matching], -times[last - matching - 1]) === recent) matching++;

  if (matching >= 2 && recent > 0 && previous !== undefined && periodCount(previous, recent) > 1) return recent;

  return guardedPeriod(times, Math.max(contextStart, first), last)?.periodMs;
}

/** Ordinary uninterrupted points. A physical regular layout takes one linear
 * pass; irregular neighbourhoods alone need guarded context and recovery analysis. */
export function pointRunSupport(points: readonly TimingPoint[], boundary: number, timing: NativeTimingEvidence | undefined,
  legacyPeriod: number | undefined, issues: NativeTimingIssue[], visit: PointSupportVisitor): void {
  if (!points.length) return;
  const clock = timing?.acquisitionClock;

  if (clock?.verified && Number.isFinite(acquisitionPeriod(clock)) && acquisitionPeriod(clock) > 0) return verifiedSupport(points, boundary, clock, issues, visit);
  const times = points.map(point => point.time);
  const declared = nominalPeriod(timing);
  let period = legacyPeriod ?? initialPeriod(times)?.periodMs;
  let settled = 0, detailedConflict = false, periodStart = 0, terminalContextStart = 0;
  const gaps = sequenceGaps(points, issues);
  let gapIndex = 0;

  const gapAt = (index: number): SequenceGap | undefined => {
    while (gapIndex < gaps.length && gaps[gapIndex].last <= index) gapIndex++;

    return gaps[gapIndex]?.first <= index ? gaps[gapIndex] : undefined;
  };

  for (let index = 0; index + 1 < points.length;) {
    const point = points[index], next = points[index + 1];
    const elapsed = next.time - point.time;
    const gap = gapAt(index);
    const sourceCount = sourcePositionCount(point, next);
    const declaredAgrees = declared !== undefined && sourceCount !== undefined && sourceCount > 0 && periodCount(elapsed, declared) === sourceCount;

    period ??= localPeriod(times, index, periodStart) ?? (declaredAgrees ? declared : undefined);

    if (period === undefined) {
      issues.push({ kind: 'insufficient-context', start: point.time, end: next.time });
      index++;
      continue;
    }

    const conflict = declared !== undefined && periodCount(Math.max(period, declared), Math.min(period, declared)) > 1;
    const supportedPeriod = conflict ? Math.min(period, declared) : period;

    if (conflict && !detailedConflict) issues.push({ kind: 'source-conflict', start: point.time, end: boundary, periodMs: declared, nextPeriodMs: period });
    detailedConflict ||= conflict;
    const sequencePeriod = declared ?? period;

    if (sourceCount !== undefined && sourceCount > 0 && periodCount(elapsed, sequencePeriod) !== sourceCount && !detailedConflict)
      issues.push({ kind: 'source-conflict', start: point.time, end: next.time, periodMs: sequencePeriod });

    if (periodCount(elapsed, period) === 1) {
      unrecoveredStep(point, next, period, supportedPeriod, conflict, gap, visit);

      if (gap && !declaredAgrees) terminalContextStart = index + 1;
      index++;
      settled++;

      // A regular layout needs no repeated estimate. Adapt a compatible local
      // clock when its accumulated phase differs by an expected period.
      if (!legacyPeriod && settled >= PERIOD_CONTEXT && periodCount(times[index] - times[index - PERIOD_CONTEXT], period) !== PERIOD_CONTEXT) {
        period = guardedPeriod(times, index - PERIOD_CONTEXT, index)?.periodMs ?? period;
        settled = 0;
      }

      continue;
    }

    const changed = legacyPeriod === undefined ? confirmedNewPeriod(times, index, period) : undefined;
    const currentPeriod = period;

    const slowerBoundary = legacyPeriod === undefined ? (member: number) => {
      const nextPeriod = confirmedNewPeriod(times, member, currentPeriod);

      return nextPeriod !== undefined && nextPeriod > currentPeriod;
    } : undefined;

    // A faster apparent rate may instead be a compressed delivery. A settled
    // slower clock independently bounds that search, even after a source loss.
    const delivery = changed !== undefined && changed > currentPeriod ? undefined :
      deliveryBlock(times, index, currentPeriod, slowerBoundary);

    const contrary = !!delivery && gapIndex < gaps.length && gaps[gapIndex].first < delivery.end;
    const knownLoss = (delivery?.missingCount ?? 0) > 0 || contrary;

    if (changed !== undefined && (changed > period || !delivery?.recovered && !knownLoss)) {
      const shortest = Math.min(supportedPeriod, changed);
      unrecoveredStep(point, next, period, shortest, true, gap, visit);
      const end = Math.min(next.time, shiftRecordingTime(point.time, shortest));
      issues.push({ kind: 'rate-transition', start: point.time, end: next.time, periodMs: period, nextPeriodMs: changed });

      if (end < next.time) issues.push({ kind: 'unresolved-timing', start: end, end: next.time });
      period = changed;
      settled = 0;
      index++;
      periodStart = index;
      terminalContextStart = index;
      continue;
    }

    const block = delivery!;
    let nextIndex = block.end;

    if (block.recovered && !contrary && !conflict && legacyPeriod === undefined) {
      const intervals = recoveredSupport(times, index, block.end);
      const local = period;
      intervals.forEach((interval, offset) => pushSupport(visit, points[index + offset], interval.start, interval.end, local));
      issues.push({ kind: 'recovered-delivery', start: point.time, end: times[block.end], periodMs: period, observationCount: intervals.length });

      if (timing?.sourceId?.startsWith('suunto:')) noteRepetitions(points, index, block.end, issues);
    } else {
      // A confirmed loss closes at its settled boundary. For unverified blocks,
      // later independent faster clocks need their own period evaluation.
      if (!block.recovered && !(block.missingCount && block.missingCount > 0) && legacyPeriod === undefined) {
        for (let member = index + 1; member < block.end; member++) {
          if (periodCount(times[member + 1] - times[member], period) !== 1 && confirmedNewPeriod(times, member, period) !== undefined) {
            nextIndex = member;
            break;
          }
        }
      }

      const sourceComplete = point.sample.evidence?.acquisitionPosition !== undefined && points[nextIndex].sample.evidence?.acquisitionPosition !== undefined;

      for (let member = index; member < nextIndex; member++) unrecoveredStep(points[member], points[member + 1], period, supportedPeriod, conflict, gapAt(member), visit);
      terminalContextStart = nextIndex;
      const missingCount = !contrary && !sourceComplete && nextIndex === block.end ? block.missingCount : undefined;

      if (sourceComplete && !contrary && (block.missingCount ?? 0) > 0)
        issues.push({ kind: 'source-conflict', start: point.time, end: times[nextIndex], periodMs: period });

      if (missingCount !== undefined && missingCount > 0) issues.push({ kind: 'missing', start: point.time, end: times[nextIndex], missingCount, periodMs: period });
      else issues.push({ kind: 'unresolved-timing', start: point.time, end: times[nextIndex], periodMs: period });
    }

    index = nextIndex;
    settled = 0;
  }

  const terminal = points[points.length - 1];
  const terminalEstimate = legacyPeriod ?? terminalPeriod(times, terminalContextStart, periodStart, period);

  if (terminalEstimate !== undefined) {
    const terminalPeriod = Math.min(terminalEstimate, declared ?? Infinity);
    const end = Math.min(boundary, shiftRecordingTime(terminal.time, Math.min(terminalPeriod, 1000)));
    pushSupport(visit, terminal, terminal.time, end, terminalPeriod);
  } else if (boundary > terminal.time) issues.push({ kind: 'insufficient-context', start: terminal.time, end: boundary });

}
