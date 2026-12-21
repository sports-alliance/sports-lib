import type { RecordingWindow } from '../../streams/recording-transform';
import { guardedPeriod, PERIOD_CONTEXT } from './native-continuity';
import { firstOverlappingSegment } from './native-measurement-support';
import type { TimingPoint } from './native-point-timing';

/** An omitted field is a clock position without a measurement. Reconcile
 * native positions with these original row timestamps, respecting any later
 * supplied observation at the same time. No synthetic observations are added. */
export function sourceRowClock(points: readonly TimingPoint[], omitted?: readonly number[]) {
  if (!omitted?.length) return undefined;
  const supplied = new Set<number>();

  for (const { sample, time } of points) {
    if ((sample.origin === 'recorded' || sample.origin === 'unknown' || sample.origin === 'edited') && !sample.evidence?.timestampEdited) supplied.add(time);
  }

  const missing = new Set(omitted.filter(time => !supplied.has(time)));

  if (!missing.size) return undefined;

  return { missing, times: [...supplied, ...missing].sort((left, right) => left - right) };
}

function rowIndex(times: readonly number[], time: number): number {
  let left = 0, right = times.length;

  while (left < right) {
    const middle = Math.floor((left + right) / 2);

    if (times[middle] < time) left = middle + 1;
    else right = middle;
  }

  return left;
}

/** Independent original row timing can corroborate a sparse field's local
 * measurement period. Bound the evidence by the uninterrupted recording clock. */
export function sourceRowBounds(segments: readonly RecordingWindow[], time: number, extent?: RecordingWindow): RecordingWindow | undefined {
  const segment = segments[firstOverlappingSegment(segments, time)];

  if (!segment || time < segment.start) return undefined;
  const start = Math.max(segment.start, extent?.start ?? -Infinity), end = Math.min(segment.end, extent?.end ?? Infinity);

  return start <= time && time <= end ? { start, end } : undefined;
}

export function sourceRowPeriod(clock: NonNullable<ReturnType<typeof sourceRowClock>>, segment: RecordingWindow, time: number): number | undefined {
  const { times, missing } = clock;

  if (time < segment.start || time > segment.end) return undefined;
  const index = rowIndex(times, time);
  const first = Math.max(rowIndex(times, segment.start), index - PERIOD_CONTEXT);
  const beyond = rowIndex(times, segment.end);
  const last = Math.min(times.length - 1, beyond < times.length && times[beyond] === segment.end ? beyond : beyond - 1, index + PERIOD_CONTEXT);
  let adjacentOmission = false;

  for (let row = first; row <= last; row++) adjacentOmission ||= missing.has(times[row]);

  if (!adjacentOmission) return undefined;
  const before = guardedPeriod(times, first, index), after = guardedPeriod(times, index, last);

  return before && after ? Math.min(before.periodMs, after.periodMs) : before?.periodMs ?? after?.periodMs;
}
