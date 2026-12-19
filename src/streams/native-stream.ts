/** Native elapsed times and durations are expressed in milliseconds. */
export type SampleValidity = 'valid' | 'invalid' | 'missing';

/** Origins describe independent measurement evidence. Display fills are never native samples. */
export type SampleOrigin = 'recorded' | 'calculated' | 'ibi-derived' | 'repaired' | 'edited' | 'unknown';

/** IDs are unique within a stream recording revision, including duplicate timestamps. */
export type SampleId = number | string;

export interface SampleEvidence {
  readonly sourceId?: string;
  readonly sensorId?: string;
  readonly segmentId?: string | number;
  readonly discontinuityBefore?: boolean;
  readonly precisionMs?: number;
  readonly acquisitionPosition?: number;
  readonly sourceCounter?: number;
  readonly interval?: { readonly direction: 'starting' | 'ending'; readonly durationMs: number };
  readonly coordinateQuality?: {
    readonly horizontalAccuracy?: number;
    readonly verticalAccuracy?: number;
    readonly hdop?: number;
    readonly vdop?: number;
    readonly fix?: string | number;
  };
}

/** An input observation. Equal elapsed times retain input order. */
export interface NativeSampleInput {
  readonly id?: SampleId;
  readonly time: number;
  readonly value: number | null;
  readonly validity?: SampleValidity;
  readonly origin?: SampleOrigin;
  readonly evidence?: SampleEvidence;
}

/** A native observation or explicitly supplied missing position. */
export interface NativeSample extends NativeSampleInput {
  readonly id: SampleId;
  readonly validity: SampleValidity;
  readonly origin: SampleOrigin;
}

/** A source acquisition declaration is independent of the stored timestamp layout. */
export interface NativeTimingEvidence {
  readonly sourceId?: string;
  readonly sensorId?: string;
  readonly timestampPrecisionMs?: number;
  readonly acquisitionClock?: {
    readonly verified: boolean;
    readonly startOffsetMs: number;
    readonly periodNumeratorMs: number;
    readonly periodDenominator: number;
  };
  readonly nominalFrequencyHz?: number;
  /** Explicit pauses or recording breaks. A zero-length range still breaks continuity. */
  readonly discontinuities?: readonly { readonly start: number; readonly end: number }[];
}

/** The physical timestamp layout, independently of any source clock declaration. */
export type NativeSampling =
  { readonly kind: 'regular'; readonly start: number; readonly interval: number } | { readonly kind: 'irregular' };

/** A traversal callback avoids allocating a sample object per observation. */
export type NativeSampleVisitor = (
  value: number | null,
  time: number,
  id: SampleId,
  validity: SampleValidity,
  origin: SampleOrigin,
  evidence?: SampleEvidence
) => void;

export interface NativeSampleRange {
  /** Inclusive lower elapsed-time bound, in milliseconds. */
  readonly start?: number;
  /** Exclusive upper elapsed-time bound, in milliseconds. */
  readonly end?: number;
}

export interface StreamSamplingOptions extends NativeSampleRange {
  /** Positive integer bucket width in milliseconds. Buckets are aligned to elapsed time zero. */
  readonly resolution: number;
  readonly aggregation?: 'first' | 'last' | 'average' | 'min' | 'max';
  /** Gap filling respects invalidity, pauses and structural breaks within the range, including terminal breaks. */
  readonly fill?: 'none' | 'previous' | 'linear';
  /** Maximum fill distance in elapsed milliseconds. Omit for no additional distance limit. */
  readonly maxFillGap?: number;
}

const origins: readonly SampleOrigin[] = ['recorded', 'calculated', 'ibi-derived', 'repaired', 'edited', 'unknown'];
const validities: readonly SampleValidity[] = ['valid', 'invalid', 'missing'];

export function sampleValidity(value: number | null | undefined): SampleValidity {
  if (value == null) return 'missing';

  return Number.isFinite(value) ? 'valid' : 'invalid';
}

function positiveFinite(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

/** Read the declared fields once, including getters, into a sparse owned record. */
function copyFields<T, K extends keyof T>(source: T, keys: readonly K[]): Pick<T, K> {
  // SAFETY: Each copied key is declared on T; optional undefined fields may remain absent.
  const result = {} as Pick<T, K>;

  for (const key of keys) {
    const value = source[key];

    if (value !== undefined) result[key] = value;
  }

  return result;
}

function protectEvidence(evidence: SampleEvidence): SampleEvidence {
  const { interval, coordinateQuality } = evidence;

  const owned = {
    ...copyFields(evidence, ['sourceId', 'sensorId', 'segmentId', 'discontinuityBefore', 'precisionMs', 'acquisitionPosition', 'sourceCounter']),
    interval: interval && Object.freeze(copyFields(interval, ['direction', 'durationMs'])),
    coordinateQuality: coordinateQuality && Object.freeze(copyFields(coordinateQuality, ['horizontalAccuracy', 'verticalAccuracy', 'hdop', 'vdop', 'fix']))
  };

  if (
    owned.interval &&
    (!['starting', 'ending'].includes(owned.interval.direction) || !positiveFinite(owned.interval.durationMs))
  )
    throw new RangeError('Invalid native interval');

  if (owned.precisionMs !== undefined && !positiveFinite(owned.precisionMs))
    throw new RangeError('Invalid sample precision');

  if (owned.acquisitionPosition !== undefined && !Number.isSafeInteger(owned.acquisitionPosition))
    throw new RangeError('Invalid acquisition position');

  if (owned.sourceCounter !== undefined && !Number.isFinite(owned.sourceCounter))
    throw new RangeError('Invalid source counter');

  return Object.freeze(owned);
}

function protectTiming(timing?: NativeTimingEvidence): NativeTimingEvidence | undefined {
  if (!timing) return undefined;

  const { acquisitionClock, discontinuities } = timing;

  const clock = acquisitionClock && Object.freeze(copyFields(acquisitionClock, ['verified', 'startOffsetMs', 'periodNumeratorMs', 'periodDenominator']));

  const owned = {
    ...copyFields(timing, ['sourceId', 'sensorId', 'timestampPrecisionMs', 'nominalFrequencyHz']),
    acquisitionClock: clock,
    discontinuities: discontinuities && Object.freeze(Array.from(discontinuities, ({ start, end }) => {
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end)
        throw new RangeError('Invalid discontinuity');

      return Object.freeze({ start, end });
    }).sort((a, b) => a.start - b.start))
  };

  if (
    clock &&
    (!Number.isFinite(clock.startOffsetMs) ||
      !positiveFinite(clock.periodNumeratorMs) ||
      !Number.isSafeInteger(clock.periodDenominator) ||
      clock.periodDenominator <= 0)
  )
    throw new RangeError('Invalid acquisition clock');

  if (owned.nominalFrequencyHz !== undefined && !positiveFinite(owned.nominalFrequencyHz))
    throw new RangeError('Invalid nominal frequency');

  if (owned.timestampPrecisionMs !== undefined && !positiveFinite(owned.timestampPrecisionMs))
    throw new RangeError('Invalid time precision');

  return Object.freeze(owned);
}

interface SampleOverride {
  readonly id: SampleId;
  readonly validity: SampleValidity;
  readonly origin: SampleOrigin;
  readonly evidence?: SampleEvidence;
}

/** Internal compact native storage. Timestamps are implicit when exactly reconstructible;
 * per-observation metadata is allocated only for observations which differ from the defaults.
 */
export class NativeObservations {
  readonly values: (number | null)[];
  readonly sampling: NativeSampling;
  readonly hasInvalid: boolean;
  readonly timing?: NativeTimingEvidence;
  private readonly timestamps?: Float64Array;
  private readonly overrides?: Map<number, SampleOverride>;

  constructor(samples: readonly NativeSampleInput[], timing?: NativeTimingEvidence) {
    this.values = new Array(samples.length);
    this.timing = protectTiming(timing);
    const start = samples[0]?.time ?? 0;
    const interval = samples.length > 1 ? samples[1].time - start : 1000;
    let regular = interval > 0;
    let previous = -Infinity;
    let hasInvalid = false;
    let overrides: Map<number, SampleOverride> | undefined;
    const explicitIds = new Set<SampleId>();

    for (let index = 0; index < samples.length; index++) {
      const sample = samples[index];

      if (!Number.isFinite(sample.time) || sample.time < previous)
        throw new RangeError('Sample times must be finite and ordered');

      if (sample.time !== start + index * interval) regular = false;
      previous = sample.time;

      if (
        sample.value !== null &&
        !Number.isFinite(sample.value) &&
        !Number.isNaN(sample.value) &&
        sample.value !== Infinity &&
        sample.value !== -Infinity
      )
        throw new TypeError('Invalid sample value');
      const inferred = sampleValidity(sample.value);
      const validity = sample.validity ?? inferred;
      const origin = sample.origin ?? 'recorded';

      if (
        !validities.includes(validity) ||
        !origins.includes(origin) ||
        (validity === 'valid' && inferred !== 'valid') ||
        (validity === 'missing' && sample.value !== null)
      ) {
        throw new RangeError('Inconsistent native sample validity or origin');
      }

      const id = sample.id ?? index;

      if (sample.id !== undefined) {
        if (
          (String(id) !== id && !Number.isSafeInteger(id)) ||
          explicitIds.has(id) ||
          (Number.isSafeInteger(id) &&
            Number(id) >= 0 &&
            Number(id) < samples.length &&
            id !== index &&
            samples[Number(id)].id === undefined)
        ) {
          throw new RangeError('Duplicate or invalid native sample identity');
        }

        explicitIds.add(id);
      }

      this.values[index] = sample.value;

      if (validity === 'invalid') hasInvalid = true;

      if (id !== index || validity !== inferred || origin !== 'recorded' || sample.evidence) {
        (overrides ??= new Map()).set(index, {
          id,
          validity,
          origin,
          evidence: sample.evidence && protectEvidence(sample.evidence)
        });
      }
    }

    this.sampling = regular
      ? Object.freeze({ kind: 'regular', start, interval })
      : Object.freeze({ kind: 'irregular' });

    if (!regular) this.timestamps = Float64Array.from(samples, sample => sample.time);
    this.overrides = overrides;
    this.hasInvalid = hasInvalid;
  }

  private timeAt(index: number): number {
    const layout = this.sampling;

    return layout.kind === 'regular' ? layout.start + index * layout.interval : this.timestamps![index];
  }

  private lowerBound(time: number): number {
    let low = 0,
      high = this.values.length;

    while (low < high) {
      const middle = Math.floor((low + high) / 2);

      if (this.timeAt(middle) < time) low = middle + 1;
      else high = middle;
    }

    return low;
  }

  forEach(visitor: NativeSampleVisitor, range?: NativeSampleRange): void {
    const start = range?.start === undefined ? 0 : this.lowerBound(range.start);
    const end = range?.end === undefined ? this.values.length : this.lowerBound(range.end);

    for (let index = start; index < end; index++) {
      const value = this.values[index],
        override = this.overrides?.get(index);

      visitor(
        value,
        this.timeAt(index),
        override?.id ?? index,
        override?.validity ?? sampleValidity(value),
        override?.origin ?? 'recorded',
        override?.evidence
      );
    }
  }

  lastTime(): number | undefined {
    return this.values.length ? this.timeAt(this.values.length - 1) : undefined;
  }
}

export function validateSampleRange(range?: NativeSampleRange): void {
  if (
    (range?.start !== undefined && !Number.isFinite(range.start)) ||
    (range?.end !== undefined && !Number.isFinite(range.end)) ||
    (range?.start !== undefined && range.end !== undefined && range.end < range.start)
  ) {
    throw new RangeError('Sample range must be finite and ordered');
  }
}
