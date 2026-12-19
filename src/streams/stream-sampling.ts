import { NativeSampleVisitor, NativeTimingEvidence, StreamSamplingOptions, validateSampleRange } from './native-stream';

// A millisecond view of a multi-day recording can otherwise allocate billions of entries.
const maxBuckets = 10_000_000;

export interface SamplingRequest {
  resolution: number;
  start: number;
  end: number;
  aggregation: NonNullable<StreamSamplingOptions['aggregation']>;
  fill: NonNullable<StreamSamplingOptions['fill']>;
  maxFillGap: number;
}

export function samplingRequest(options: StreamSamplingOptions, lastTime?: number): SamplingRequest {
  const { resolution, aggregation = 'last', fill = 'none', start = 0, maxFillGap = Infinity } = options;

  if (!Number.isSafeInteger(resolution) || resolution <= 0)
    throw new RangeError('Resolution must be a positive integer');
  validateSampleRange(options);

  if (
    !['first', 'last', 'average', 'min', 'max'].includes(aggregation) ||
    !['none', 'previous', 'linear'].includes(fill) ||
    (!(Number.isFinite(maxFillGap) || maxFillGap === Infinity) || maxFillGap < 0)
  )
    throw new RangeError('Invalid sampling options');

  const end =
    options.end ??
    Math.max(start, lastTime === undefined ? start : (Math.floor(lastTime / resolution) + 1) * resolution);

  return { resolution, aggregation, fill, start, end, maxFillGap };
}

/** Explicit display buckets always use native observations, independently of nearest-second projection. */
export function sampleBuckets(
  request: SamplingRequest,
  visit: (visitor: NativeSampleVisitor, range: { start: number; end: number }) => void,
  timing?: NativeTimingEvidence
): (number | null)[] {
  const { resolution, start, end, aggregation, fill, maxFillGap } = request;
  const firstBucket = Math.floor(start / resolution);
  const count = end === start ? 0 : Math.ceil(end / resolution) - firstBucket;

  if (!Number.isSafeInteger(firstBucket) || !Number.isSafeInteger(count) || count < 0 || count > maxBuckets) {
    throw new RangeError('Requested sampling range is too large');
  }

  const values: (number | null)[] = new Array(count).fill(null);

  if (!count) return values;
  const averages = aggregation === 'average' ? new Uint32Array(count) : undefined;
  // Fill metadata is allocated only when requested. A break is independent of valid samples in the same bucket.
  const firstTimes = fill !== 'none' ? new Float64Array(count).fill(NaN) : undefined;
  const lastTimes = firstTimes && new Float64Array(count).fill(NaN);
  const barriers: number[] = [];
  const structuralBefore: number[] = [];
  let segment: string | number | undefined;
  visit(
    (value, time, _id, validity, _origin, evidence) => {
      const index = Math.floor(time / resolution) - firstBucket;

      if (index < 0 || index >= count) return;

      if (firstTimes) {
        const structural =
          evidence?.discontinuityBefore ||
          (segment !== undefined && evidence?.segmentId !== undefined && evidence.segmentId !== segment);

        if (structural) structuralBefore.push(time);

        if (validity === 'invalid' || structural) barriers.push(time);
      }

      if (evidence?.segmentId !== undefined) segment = evidence.segmentId;

      if (validity !== 'valid' || value === null || !Number.isFinite(value)) return;

      if (firstTimes && lastTimes) {
        if (Number.isNaN(firstTimes[index])) firstTimes[index] = time;
        lastTimes[index] = time;
      }

      const prior = values[index];

      switch (aggregation) {
        case 'first':
          if (prior === null) values[index] = value;
          break;
        case 'last':
          values[index] = value;
          break;
        case 'min':
          values[index] = prior === null ? value : Math.min(prior, value);
          break;
        case 'max':
          values[index] = prior === null ? value : Math.max(prior, value);
          break;
        case 'average':
          // Accumulate incrementally to avoid overflowing the finite value range on a large bucket.
          const n = ++averages![index];
          values[index] = prior === null ? value : prior * ((n - 1) / n) + value / n;
          break;
      }
    },
    { start, end }
  );

  if (!firstTimes || !lastTimes) return values;
  const breaks = timing?.discontinuities ?? [];

  let barrierIndex = 0,
    breakIndex = 0;

  const separated = (left: number, right: number, inclusive = true): boolean => {
    while (barrierIndex < barriers.length && barriers[barrierIndex] < left) barrierIndex++;

    while (breakIndex < breaks.length && breaks[breakIndex].end < left) breakIndex++;

    return (
      (barrierIndex < barriers.length &&
        (inclusive ? barriers[barrierIndex] <= right : barriers[barrierIndex] < right)) ||
      (breakIndex < breaks.length && (inclusive ? breaks[breakIndex].start <= right : breaks[breakIndex].start < right))
    );
  };

  let left = -1;
  let structuralIndex = 0;

  for (let right = 0; right <= count; right++) {
    if (right < count && values[right] === null) continue;

    if (left >= 0 && right > left + 1) {
      const previousTime = lastTimes[left];
      const nextTime = right < count ? firstTimes[right] : Infinity;

      if (fill === 'linear') {
        if (right < count && nextTime - previousTime <= maxFillGap && !separated(previousTime, nextTime)) {
          for (let index = left + 1; index < right; index++) {
            const fraction = (index - left) / (right - left);
            values[index] = values[left]! * (1 - fraction) + values[right]! * fraction;
          }
        }
      } else {
        // A structural break before the next observation establishes separate runs,
        // even when the exact interior break position is unknown.
        while (structuralIndex < structuralBefore.length && structuralBefore[structuralIndex] <= previousTime)
          structuralIndex++;

        if (structuralIndex < structuralBefore.length && structuralBefore[structuralIndex] <= nextTime) {
          left = right;
          continue;
        }

        for (let index = left + 1; index < right; index++) {
          const time = (firstBucket + index) * resolution;
          // An invalid or discontinuous observation anywhere in a candidate bucket prevents filling it.
          const bucketEnd = Math.min(end, time + resolution);

          if (time - previousTime > maxFillGap || separated(previousTime, bucketEnd, false)) break;
          values[index] = values[left];
        }
      }
    }

    left = right;
  }

  return values;
}
