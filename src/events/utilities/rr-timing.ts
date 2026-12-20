import { RRIntervalSample } from './rr-analysis';

interface RRBatch {
  time: number | null;
  intervals: readonly unknown[];
  sourceClock?: { milliseconds: number; fractionDigits: string };
}

interface ExactDecimal {
  coefficient: bigint;
  scale: number;
}

/** Decimal source arithmetic is used only to establish batch independence.
 * The ordinary beat cursor retains the existing numeric representation. */
function exactDecimal(value: number): ExactDecimal {
  const [mantissa, exponent = '0'] = String(value).split(/[eE]/);
  const position = mantissa.indexOf('.');

  return { coefficient: BigInt(mantissa.replace('.', '')), scale: (position < 0 ? 0 : mantissa.length - position - 1) - Number(exponent) };
}

function addExact(left: ExactDecimal, right: ExactDecimal): ExactDecimal {
  const scale = Math.max(left.scale, right.scale);
  const coefficient = left.coefficient * BigInt(`1${'0'.repeat(scale - left.scale)}`) + right.coefficient * BigInt(`1${'0'.repeat(scale - right.scale)}`);

  return { coefficient, scale };
}

function compareExact(left: ExactDecimal, right: ExactDecimal): number {
  const { coefficient } = addExact(left, { coefficient: -right.coefficient, scale: right.scale });

  return coefficient < BigInt(0) ? -1 : coefficient > BigInt(0) ? 1 : 0;
}

/** Independent timed groups may arrive out of order. An untimed continuation
 * stays with its preceding anchor. Repeated or overlapping anchors retain the
 * original advancing-cursor interpretation because their ownership is ambiguous. */
function orderIndependentRRBatches(batches: readonly RRBatch[]): readonly RRBatch[] {
  let previousTime = -Infinity, reversed = false;

  for (const batch of batches) {
    if (batch.time === null || !Number.isFinite(batch.time)) continue;
    reversed ||= batch.time < previousTime;
    previousTime = batch.time;
  }

  if (!reversed) return batches;
  const groups: { start: ExactDecimal; duration: ExactDecimal; batches: RRBatch[] }[] = [];

  for (const batch of batches) {
    if (batch.time !== null && Number.isFinite(batch.time)) {
      const clock = batch.sourceClock;
      const start = clock ? addExact(exactDecimal(clock.milliseconds), { coefficient: BigInt(clock.fractionDigits || '0'), scale: clock.fractionDigits.length }) : exactDecimal(batch.time);
      groups.push({ start, duration: exactDecimal(0), batches: [] });
    }

    const group = groups[groups.length - 1];

    if (!group || !Array.isArray(batch.intervals)) return batches;
    group.batches.push(batch);

    for (const interval of batch.intervals) {
      if (Number.isFinite(interval) && Number(interval) > 0) group.duration = addExact(group.duration, exactDecimal(Number(interval)));
    }
  }

  groups.sort((a, b) => compareExact(a.start, b.start));

  if (groups.some((group, index) => {
    if (!index) return false;
    const previous = groups[index - 1];

    return compareExact(group.start, previous.start) === 0 || compareExact(group.start, addExact(previous.start, previous.duration)) < 0;
  })) return batches;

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
