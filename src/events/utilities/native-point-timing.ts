import type { NativeSample, NativeTimingEvidence } from '../../streams/native-stream';
import type { RecordingWindow } from '../../streams/recording-transform';
import { acquisitionProjection, acquisitionTimeAt, explicitMeasurementBounds, recordingTimeDifference, shiftRecordingTime } from '../../streams/recording-clock';
import { deliveryBlock, guardedPeriod, initialPeriod, periodCount, PERIOD_CONTEXT, recordingPeriodCount, recordingPeriodSpan, recoveredSupport, repeatedSnapshots, samePeriodSpan, settledClock } from './native-continuity';

/** The timing evidence exposed by calculation diagnostics. */
export type NativeTimingIssueKind = 'source-conflict' | 'missing' | 'unresolved-timing' | 'recovered-delivery' | 'rate-transition' | 'insufficient-context' |
  'invalid' | 'discontinuity' | 'overlap' | 'repeated-snapshot';

export interface NativeTimingIssue extends RecordingWindow {
  kind: NativeTimingIssueKind;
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

/** A verified clock can refine a recorded position only within its stated
 * timestamp precision. The original observation and declaration are retained. */
export function acquisitionPoint(sample: NativeSample, timing: NativeTimingEvidence | undefined, issues: NativeTimingIssue[]): TimingPoint {
  const projection = acquisitionProjection(sample, timing);

  if (!projection) return { sample, time: sample.time };
  const { period, position, expected, agrees } = projection;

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
  return explicitMeasurementBounds(point.sample, point.time, point.position, timing?.acquisitionClock);
}

function pushSupport(visit: PointSupportVisitor, point: TimingPoint, start: number, end: number, periodMs: number): void {
  if (end > start) visit(point.sample, start, end, periodMs);
}

function nominalPeriod(timing?: NativeTimingEvidence): number | undefined {
  const clock = timing?.acquisitionClock;
  const period = timing?.nominalFrequencyHz !== undefined ? 1000 / timing.nominalFrequencyHz : clock ? acquisitionPeriod(clock) : undefined;

  return period !== undefined && Number.isFinite(period) && period > 0 ? period : undefined;
}

/** A timer change cannot create inferred duration from fewer than two
 * adjacent steps unless the recording already has another clock source.
 * This is a conservative eligibility gate, not a period estimate. */
export function mayInferPointSupport(pointCount: number, timing: NativeTimingEvidence | undefined, legacyClock: boolean): boolean {
  return legacyClock || nominalPeriod(timing) !== undefined || !!timing?.omittedMeasurements?.length || pointCount >= 3;
}

/** Forward duration at a terminal observation is bounded to one recorded
 * second unless a subsequent omitted-row boundary supplies the clock. */
export function terminalPointSupportEnd(time: number, period: number, boundary: number, endsAtOmission = false): number {
  return Math.min(boundary, shiftRecordingTime(time, Math.min(period, endsAtOmission ? Infinity : 1000)));
}

function verifiedPointEnd(point: TimingPoint, clock: AcquisitionClock, located: boolean): number {
  return located ? acquisitionTimeAt(clock, point.position! + 1) : shiftRecordingTime(point.time, acquisitionPeriod(clock));
}

/** An editable timer can change whether a verified anchor closes a run. Both
 * possible clock projections bound its original forward contribution. */
export function verifiedPointSupportLimit(point: TimingPoint, timing?: NativeTimingEvidence): number {
  const clock = timing?.acquisitionClock;

  if (!clock?.verified || !Number.isFinite(acquisitionPeriod(clock)) || acquisitionPeriod(clock) <= 0) return Infinity;

  return Math.max(verifiedPointEnd(point, clock, point.position !== undefined), verifiedPointEnd(point, clock, false));
}

function verifiedSupport(points: readonly TimingPoint[], boundary: number, clock: AcquisitionClock, issues: NativeTimingIssue[], visit: PointSupportVisitor): void {
  const period = acquisitionPeriod(clock);

  for (let index = 0; index < points.length; index++) {
    const point = points[index], next = points[index + 1];
    const position = point.position;
    const located = position !== undefined && (next?.position === undefined || next.position > position);

    if (!located && position !== undefined) issues.push({ kind: 'source-conflict', start: point.time, end: next.time, periodMs: period });
    const end = verifiedPointEnd(point, clock, located);
    const limit = next ? Math.min(next.time, boundary) : terminalPointSupportEnd(point.time, Infinity, boundary);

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
      const periodMs = count > 0 ? recordingTimeDifference(start, end) / count : 0;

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
function unrecoveredStep(point: TimingPoint, next: TimingPoint, supportedPeriod: number, fullStep: boolean,
  gap: SequenceGap | undefined, visit: PointSupportVisitor): void {
  if (gap?.conflict) return;

  if (!gap && fullStep) {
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
  const recent = recordingPeriodSpan(times[last - 1], times[last]);
  let matching = 1;

  while (last - matching > first && samePeriodSpan(recordingPeriodSpan(times[last - matching - 1], times[last - matching]), recent)) matching++;

  if (matching >= 2 && recent.value > 0 && previous !== undefined && periodCount(previous, recent.value) > 1) return recent.value;

  return guardedPeriod(times, Math.max(contextStart, first), last)?.periodMs;
}

/** Ordinary uninterrupted points. A physical regular layout takes one linear
 * pass; irregular neighbourhoods alone need guarded context and recovery analysis. */
export function pointRunSupport(points: readonly TimingPoint[], boundary: number, timing: NativeTimingEvidence | undefined,
  legacyPeriod: number | undefined, issues: NativeTimingIssue[], visit: PointSupportVisitor,
  rowContext?: { initialPeriod?: number; terminalPeriod?: number; endsAtOmission: boolean }): void {
  if (!points.length) return;
  const clock = timing?.acquisitionClock;

  if (clock?.verified && Number.isFinite(acquisitionPeriod(clock)) && acquisitionPeriod(clock) > 0) return verifiedSupport(points, boundary, clock, issues, visit);
  const times = points.map(point => point.time);
  const declared = nominalPeriod(timing);
  let period = legacyPeriod ?? initialPeriod(times)?.periodMs ?? rowContext?.initialPeriod;
  let settled = 0, detailedConflict = false, periodStart = 0, terminalContextStart = 0;
  const gaps = sequenceGaps(points, issues);
  let gapIndex = 0;

  const gapAt = (index: number): SequenceGap | undefined => {
    while (gapIndex < gaps.length && gaps[gapIndex].last <= index) gapIndex++;

    return gaps[gapIndex]?.first <= index ? gaps[gapIndex] : undefined;
  };

  for (let index = 0; index + 1 < points.length;) {
    const point = points[index], next = points[index + 1];
    const gap = gapAt(index);
    const sourceCount = sourcePositionCount(point, next);
    const declaredCount = declared !== undefined && sourceCount !== undefined && sourceCount > 0 ? recordingPeriodCount(point.time, next.time, declared) : undefined;
    const declaredAgrees = declaredCount !== undefined && declaredCount === sourceCount;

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
    const count = declared === period && declaredCount !== undefined ? declaredCount : recordingPeriodCount(point.time, next.time, period);

    if (sourceCount !== undefined && sourceCount > 0 && (declaredCount ?? count) !== sourceCount && !detailedConflict)
      issues.push({ kind: 'source-conflict', start: point.time, end: next.time, periodMs: declared ?? period });

    if (count === 1) {
      unrecoveredStep(point, next, supportedPeriod, !conflict, gap, visit);

      if (gap && !declaredAgrees) terminalContextStart = index + 1;
      index++;
      settled++;

      // A regular layout needs no repeated estimate. Adapt a compatible local
      // clock when its accumulated phase differs by an expected period.
      if (!legacyPeriod && settled >= PERIOD_CONTEXT && recordingPeriodCount(times[index - PERIOD_CONTEXT], times[index], period) !== PERIOD_CONTEXT) {
        period = guardedPeriod(times, index - PERIOD_CONTEXT, index)?.periodMs ?? period;
        settled = 0;
      }

      continue;
    }

    const currentPeriod = period;
    const newPeriodAt = legacyPeriod === undefined ? (member: number) => confirmedNewPeriod(times, member, currentPeriod) : undefined;
    const changed = newPeriodAt?.(index);
    // The detector bounds its search at independently supported rate changes,
    // while allowing a delayed burst to close on its original clock first.
    const block = deliveryBlock(times, index, period, newPeriodAt);

    const contrary = gapIndex < gaps.length && gaps[gapIndex].first < block.end;
    const knownLoss = (block.missingCount ?? 0) > 0 || contrary;

    const transition = block.end === index ? block.nextPeriodMs :
      block.nextPeriodMs === undefined && changed !== undefined && !block.recovered && !knownLoss ? changed : undefined;

    if (transition !== undefined) {
      const shortest = Math.min(supportedPeriod, transition);
      unrecoveredStep(point, next, shortest, false, gap, visit);
      const end = Math.min(next.time, shiftRecordingTime(point.time, shortest));
      issues.push({ kind: 'rate-transition', start: point.time, end: next.time, periodMs: period, nextPeriodMs: transition });

      if (end < next.time) issues.push({ kind: 'unresolved-timing', start: end, end: next.time });
      period = transition;
      settled = 0;
      index++;
      periodStart = index;
      terminalContextStart = index;
      continue;
    }

    const nextIndex = block.end;

    if (block.recovered && !contrary && !conflict && legacyPeriod === undefined) {
      const intervals = recoveredSupport(times, index, block.end);
      const local = period;
      intervals.forEach((interval, offset) => pushSupport(visit, points[index + offset], interval.start, interval.end, local));
      issues.push({ kind: 'recovered-delivery', start: point.time, end: times[block.end], periodMs: period, observationCount: intervals.length });

      if (timing?.sourceId?.startsWith('suunto:')) noteRepetitions(points, index, block.end, issues);
    } else {
      const sourceComplete = point.sample.evidence?.acquisitionPosition !== undefined && points[nextIndex].sample.evidence?.acquisitionPosition !== undefined;

      for (let member = index; member < nextIndex; member++) {
        const memberGap = gapAt(member);
        const fullStep = !memberGap && !conflict && recordingPeriodCount(times[member], times[member + 1], period) === 1;

        unrecoveredStep(points[member], points[member + 1], supportedPeriod, fullStep, memberGap, visit);
      }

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
  const terminalEstimate = legacyPeriod ?? terminalPeriod(times, terminalContextStart, periodStart, period) ?? rowContext?.terminalPeriod;

  if (terminalEstimate !== undefined) {
    const terminalPeriod = Math.min(terminalEstimate, declared ?? Infinity);
    const end = terminalPointSupportEnd(terminal.time, terminalPeriod, boundary, rowContext?.endsAtOmission);
    pushSupport(visit, terminal, terminal.time, end, terminalPeriod);
  } else if (boundary > terminal.time) issues.push({ kind: 'insufficient-context', start: terminal.time, end: boundary });

}
