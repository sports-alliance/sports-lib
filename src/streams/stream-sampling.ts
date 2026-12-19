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
    !(Number.isFinite(maxFillGap) || maxFillGap === Infinity) ||
    maxFillGap < 0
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
  // Contributor clocks describe the selected aggregate, rather than other observations in its bucket.
  const firstTimes = fill !== 'none' ? new Float64Array(count) : undefined;
  const lastTimes = firstTimes && new Float64Array(count);
  const firstRuns = firstTimes && new Uint32Array(count);
  const lastRuns = firstTimes && new Uint32Array(count);
  const barriers: number[] = [];
  const structuralRuns: number[] = [];
  let segment: string | number | undefined;

  visit(
    (value, time, _id, validity, _origin, evidence) => {
      const index = Math.floor(time / resolution) - firstBucket;

      if (index < 0 || index >= count) return;

      if (firstTimes) {
        const structural =
          evidence?.discontinuityBefore ||
          (segment !== undefined && evidence?.segmentId !== undefined && evidence.segmentId !== segment);

        if (structural) structuralRuns.push(barriers.length);

        if (structural || validity === 'invalid') barriers.push(time);
      }

      if (evidence?.segmentId !== undefined) segment = evidence.segmentId;

      if (validity !== 'valid' || value === null || !Number.isFinite(value)) return;

      const prior = values[index];
      let selected = false;

      switch (aggregation) {
        case 'first':
          selected = prior === null;
          break;
        case 'last':
          selected = true;
          break;
        case 'min':
          selected = prior === null || !Object.is(Math.min(prior, value), prior);
          break;
        case 'max':
          selected = prior === null || !Object.is(Math.max(prior, value), prior);
          break;
        case 'average': {
          const n = ++averages![index];
          values[index] = prior === null ? value : prior * ((n - 1) / n) + value / n;
          selected = true;
          break;
        }
      }

      if (!selected) return;

      if (aggregation !== 'average') values[index] = value;

      if (firstTimes && lastTimes && firstRuns && lastRuns) {
        if (prior === null || aggregation !== 'average') {
          firstTimes[index] = time;
          firstRuns[index] = barriers.length;
        }

        lastTimes[index] = time;
        lastRuns[index] = barriers.length;
      }
    },
    { start, end }
  );

  if (!firstTimes || !lastTimes || !firstRuns || !lastRuns) return values;
  // Pauses are half-open. Merge overlapping ranges so binary search can skip completed pauses.
  const pauses: { start: number; end: number }[] = [];

  for (const range of timing?.discontinuities ?? []) {
    const previous = pauses[pauses.length - 1];

    if (previous && range.start <= previous.end) previous.end = Math.max(previous.end, range.end);
    else pauses.push({ start: range.start, end: range.end });
  }

  const separatedByPause = (left: number, right: number, inclusive: boolean): boolean => {
    let low = 0,
      high = pauses.length;

    while (low < high) {
      const middle = Math.floor((low + high) / 2);

      if (pauses[middle].end <= left) low = middle + 1;
      else high = middle;
    }

    return low < pauses.length && (inclusive ? pauses[low].start <= right : pauses[low].start < right);
  };

  const eligibleAnchor = (index: number): boolean =>
    firstRuns[index] === lastRuns[index] && !separatedByPause(firstTimes[index], lastTimes[index], true);

  let left = -1;
  let structuralIndex = 0;

  for (let right = 0; right <= count; right++) {
    if (right < count && values[right] === null) continue;

    if (left >= 0 && right > left + 1 && eligibleAnchor(left)) {
      const previousTime = lastTimes[left];
      const previousRun = lastRuns[left];

      if (fill === 'linear') {
        if (
          right < count &&
          eligibleAnchor(right) &&
          previousRun === firstRuns[right] &&
          firstTimes[right] - previousTime <= maxFillGap &&
          !separatedByPause(previousTime, firstTimes[right], true)
        ) {
          for (let index = left + 1; index < right; index++) {
            const fraction = (index - left) / (right - left);
            values[index] = values[left]! * (1 - fraction) + values[right]! * fraction;
          }
        }
      } else {
        // A structural discontinuity before the next anchor (or range end) makes the run boundary unknown.
        // The terminal sentinel uses the final barrier count because it has no contributor.
        while (structuralIndex < structuralRuns.length && structuralRuns[structuralIndex] < previousRun)
          structuralIndex++;

        if (
          structuralIndex < structuralRuns.length &&
          structuralRuns[structuralIndex] < (firstRuns[right] ?? barriers.length)
        ) {
          left = right;
          continue;
        }

        const nextBarrier = barriers[previousRun] ?? Infinity;

        for (let index = left + 1; index < right; index++) {
          const time = (firstBucket + index) * resolution;
          const bucketEnd = Math.min(end, time + resolution);

          if (
            time - previousTime > maxFillGap ||
            nextBarrier < bucketEnd ||
            separatedByPause(previousTime, bucketEnd, false)
          )
            break;
          values[index] = values[left];
        }
      }
    }

    left = right;
  }

  return values;
}
