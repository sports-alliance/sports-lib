import { RRIntervalSample } from './rr-analysis';

interface RRBatch {
  time: number | null;
  intervals: readonly unknown[];
}

/** Independent timed groups may arrive out of order. An untimed continuation
 * stays with its preceding anchor. Repeated or overlapping anchors retain the
 * original advancing-cursor interpretation because their ownership is ambiguous. */
function orderIndependentRRBatches(batches: readonly RRBatch[]): readonly RRBatch[] {
  if (batches.length < 2) return batches;
  const groups: { start: number; duration: number; batches: RRBatch[] }[] = [];
  let reversed = false;

  for (const batch of batches) {
    if (batch.time !== null && Number.isFinite(batch.time)) {
      reversed ||= groups.length > 0 && batch.time < groups[groups.length - 1].start;
      groups.push({ start: batch.time, duration: 0, batches: [] });
    }

    const group = groups[groups.length - 1];

    if (!group || !Array.isArray(batch.intervals)) return batches;
    group.batches.push(batch);

    for (const interval of batch.intervals) {
      if (Number.isFinite(interval) && Number(interval) > 0) group.duration += Number(interval);
    }
  }

  if (!reversed) return batches;
  groups.sort((a, b) => a.start - b.start);

  if (groups.some((group, index) => index > 0 && (group.start === groups[index - 1].start || group.start - groups[index - 1].start < groups[index - 1].duration))) return batches;

  return groups.flatMap(group => group.batches);
}

/** Preserve timestamp advances while allowing repeated batch timestamps to share an advancing beat cursor. */
export function collectRRIntervals(
  batches: readonly RRBatch[],
  untimedStart: number | null = null
): RRIntervalSample[] {
  const samples: RRIntervalSample[] = [];
  let cursor: number | null = null;

  for (const batch of orderIndependentRRBatches(batches)) {
    if (batch.time !== null && Number.isFinite(batch.time)) cursor = Math.max(cursor ?? batch.time, batch.time);
    else if (cursor === null && untimedStart !== null && Number.isFinite(untimedStart)) cursor = untimedStart;
    if (cursor === null || !Array.isArray(batch.intervals)) continue;
    for (const raw of batch.intervals) {
      const interval = typeof raw === 'number' ? raw : NaN;
      if (Number.isFinite(interval) && interval > 0) cursor += interval;
      samples.push({ time: cursor, interval });
    }
  }
  return samples;
}

/** Keep overlapping boundary intervals as coverage evidence; invalid observations own only their timestamp. */
export function isRRIntervalInBounds(sample: RRIntervalSample, start: number, end: number, includeInvalidEnd = true): boolean {
  if (!Number.isFinite(sample.interval) || sample.interval <= 0) return sample.time >= start && (sample.time < end || includeInvalidEnd && sample.time === end);

  return sample.time > start && sample.time - sample.interval < end;
}
