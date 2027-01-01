import { acquisitionProjection, acquisitionSourceTime, explicitMeasurementBounds, rawRebasedIntervalBounds, replayRecordingShifts, retainedAcquisitionIntervalBounds, retainedSupportUsesAcquisitionClock, shiftRecordingTime, validRecordingShift } from './recording-clock';
import { DataDistance } from '../data/data.distance';
import { DataGNSSDistance } from '../data/data.gnss-distance';
import { DataGradeAdjustedSpeed } from '../data/data.grade-adjusted-speed';
import { DataLatitudeDegrees } from '../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../data/data.longitude-degrees';

/** Native elapsed times and durations are expressed in milliseconds. */
export type SampleValidity = 'valid' | 'invalid' | 'missing';

/** Origins describe independent measurement evidence. Display fills are never native samples. */
export type SampleOrigin = 'recorded' | 'calculated' | 'ibi-derived' | 'repaired' | 'edited' | 'unknown';

/** A supplied or explicitly edited observation keeps its own identity and
 * value independently of the duration it can establish. */
export function isOriginalSampleOrigin(origin: SampleOrigin): boolean {
  return origin === 'recorded' || origin === 'unknown' || origin === 'edited';
}

/** IDs are unique within a stream recording revision, including duplicate timestamps. */
export type SampleId = number | string;

export interface SampleEvidence {
  readonly sourceId?: string;
  readonly sensorId?: string;
  readonly segmentId?: string | number;
  /** Original TCX Track and lap ordinals, independent of recording continuity groups. */
  readonly sourceTrackId?: number;
  readonly sourceLapId?: number;
  /** Original source record ordinal and whole-payload equality class within the import. */
  readonly sourceRecordId?: number;
  readonly sourceSnapshotId?: number;
  /** Separately supplied source clock, relative to activity start in milliseconds. */
  readonly sourceClockTimeMs?: number;
  readonly discontinuityBefore?: boolean;
  readonly precisionMs?: number;
  /** The timestamp itself was inserted or changed by an identity-based edit. */
  readonly timestampEdited?: true;
  readonly acquisitionPosition?: number;
  /** Original raw position when reversing a verified clock's lifecycle shifts
   * would otherwise lose its exact source timestamp. */
  readonly acquisitionSourceTimeMs?: number;
  readonly sourceCounter?: number;
  /** Original FIT time128 ticks, retained without interpreting them as a timestamp offset. */
  readonly sourceTime128?: number;
  /** Original value when a cumulative measurement has been rebased. */
  readonly sourceValue?: number;
  /** Independently edited relative counter value before a subsequent rebase.
   * This value has its own relative basis and is not an original raw counter. */
  readonly relativeCounterValue?: number;
  /** Calculated endpoint of a credible movement interval retained by a precise crop. */
  readonly cropBoundary?: true;
  /** Original movement ownership retained when another source-row member is clipped away. */
  readonly movementCropRole?: 'non-owner' | 'clock-conflict';
  /** Inferred separate numeric origin established while rebasing a cumulative counter. */
  readonly counterResetBefore?: true;
  readonly interval?: {
    readonly direction: 'starting' | 'ending';
    readonly durationMs: number;
    /** Effective retained support, relative to the original measurement timestamp. */
    readonly support?: Readonly<{ startOffsetMs: number; endOffsetMs: number;
      /** Exact current recording bounds when relative offsets cannot reproduce them. */
      preciseBounds?: Readonly<{ start: number; end: number }>;
      /** Raw source interval anchor and actual alignment shifts when a represented
       * endpoint cannot be admitted from the current anchor and duration alone. */
      rebase?: Readonly<{ sourceTimeMs: number; shifts: readonly number[] }> }>;
  };
  readonly coordinateQuality?: {
    readonly horizontalAccuracy?: number;
    readonly verticalAccuracy?: number;
    readonly hdop?: number;
    readonly vdop?: number;
    readonly pdop?: number;
    readonly satellites?: number;
    readonly fix?: string | number;
  };
}

/** Last supplied cumulative field wins; a repair cannot replace an original
 * supplied observation at the same resolved position. */
export function cumulativeSampleOwner(previous: NativeSample | undefined, candidate: NativeSample): NativeSample | undefined {
  if (cumulativeContinuity(candidate) === 'omitted' || candidate.origin === 'repaired' && previous && previous.origin !== 'repaired') return previous;

  return candidate;
}

/** Missing fields are omitted, independently supplied invalid readings break
 * continuity, and a rebased alternate keeps its independently supplied value's
 * eligibility. Explicit source breaks remain independent of field validity. */
export function cumulativeContinuity(sample?: NativeSample): 'omitted' | 'interruption' | 'measurement' {
  if (!sample || sample.validity === 'missing' || sample.evidence?.movementCropRole === 'non-owner') return 'omitted';

  return sample.validity === 'valid' && sample.origin !== 'repaired' && sample.value !== null && Number.isFinite(sample.value) &&
    (sample.evidence?.sourceValue ?? sample.evidence?.relativeCounterValue ?? sample.value) >= 0 ? 'measurement' : 'interruption';
}

export function eligibleCumulativeSample(sample?: NativeSample): sample is NativeSample & { value: number } {
  return cumulativeContinuity(sample) === 'measurement';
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
    /** Original clock offset and exact sequential lifecycle shifts, including retained source-segment admission evidence after verification is revoked. */
    readonly rebase?: Readonly<{ startOffsetMs: number; shifts: readonly number[] }>;
  };
  readonly nominalFrequencyHz?: number;
  /** Distinct original source rows at which this measurement field was absent, grouped by source recording segment. */
  readonly omittedMeasurements?: readonly { readonly segmentId?: SampleId; readonly times: readonly number[] }[];
  /** Precise source activity bounds relative to its millisecond Date origin. */
  readonly activityBounds?: Readonly<{ start: number; end: number }>;
  /** Separately supplied counters with no associated measurement in the source record. */
  readonly counterObservations?: readonly { readonly time: number; readonly value: number }[];
  /** Separately supplied horizontal coordinate accuracy observations. */
  readonly coordinateAccuracy?: readonly { readonly time: number; readonly value: number }[];
  /** Original standalone fractional cadence observations in rpm. */
  readonly fractionalCadence?: readonly { readonly time: number; readonly value: number; readonly sensorId?: string }[];
  /** Original compressed FIT accumulated-power counters, before rollover interpretation. */
  readonly compressedPowerCounters?: readonly { readonly time: number; readonly value: number }[];
  /** Source recording continuity-group extents, including sparse and overlapping segments. */
  readonly recordingSegments?: readonly { readonly id: string | number; readonly start: number; readonly end: number }[];
  /** Original located stops retained when this recording is transferred onto
   * another activity's timer. They cannot establish destination timer state. */
  readonly inheritedTimerStopsMs?: readonly number[];
  /** Explicit pauses or recording breaks. A zero-length range still breaks continuity. */
  readonly discontinuities?: readonly {
    readonly start: number;
    readonly end: number;
    /** A zero-duration timer stop/restart permits the observed point to close
     * one run and open the next. A structural point break excludes arrival. */
    readonly sharedEndpoint?: true;
    /** A positive unavailable range retained from the donor's located timer.
     * It interrupts measurement support without establishing a sensor break. */
    readonly inheritedTimerPause?: true;
    /** Original positive gap extent when clipped. A null endpoint means the
     * recording began or ended while unavailable, without an active boundary.
     * A collapsed retained gap excludes that point without declaring a break. */
    readonly originalBounds?: Readonly<{ start: number | null; end: number | null }>;
  }[];
}

/** Internal alias for the timing evidence's recording break. */
export type NativeRecordingBreak = NonNullable<NativeTimingEvidence['discontinuities']>[number];

/** Identify identical original breaks without discarding clipped endpoint provenance. */
export function recordingBreakKey(range: NativeRecordingBreak): string {
  return `${range.start}:${range.end}:${range.originalBounds ? range.originalBounds.start : range.start}:${range.originalBounds ? range.originalBounds.end : range.end}:${range.sharedEndpoint ?? false}`;
}

/** Preserve structural evidence when the same range is also a timer pause. */
export function rememberRecordingBreak(breaks: Map<string, NativeRecordingBreak>, range: NativeRecordingBreak): void {
  const key = recordingBreakKey(range);

  if (!range.inheritedTimerPause || !breaks.has(key)) breaks.set(key, range);
}

/** Validate source gap provenance before retaining a recording. */
export function validateRecordingBreak(range: NativeRecordingBreak): void {
  const { start, end, originalBounds, sharedEndpoint, inheritedTimerPause } = range;

  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) throw new RangeError('Invalid discontinuity');

  if (sharedEndpoint !== undefined && (sharedEndpoint !== true || start !== end || originalBounds !== undefined))
    throw new RangeError('Invalid shared timer endpoint');

  if (originalBounds !== undefined && (!originalBounds || start === end && (originalBounds.start === start || originalBounds.end === end) ||
    originalBounds.start !== null && (!Number.isFinite(originalBounds.start) || originalBounds.start > start) ||
    originalBounds.end !== null && (!Number.isFinite(originalBounds.end) || originalBounds.end < end)))
    throw new RangeError('Invalid original discontinuity bounds');

  if (inheritedTimerPause !== undefined && (inheritedTimerPause !== true || sharedEndpoint || start === end && !originalBounds))
    throw new RangeError('Invalid inherited timer pause');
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
  const intervalFields = interval && copyFields(interval, ['direction', 'durationMs']);
  const preciseBounds = interval?.support?.preciseBounds && Object.freeze(copyFields(interval.support.preciseBounds, ['start', 'end']));
  const rawRebase = interval?.support?.rebase;

  if (rawRebase !== undefined && (!rawRebase || !Number.isFinite(rawRebase.sourceTimeMs) || !Array.isArray(rawRebase.shifts) ||
    !rawRebase.shifts.length || !rawRebase.shifts.every(validRecordingShift))) throw new RangeError('Invalid retained interval rebasing');
  const rebase = rawRebase && Object.freeze({ sourceTimeMs: rawRebase.sourceTimeMs, shifts: Object.freeze([...rawRebase.shifts]) });
  let intervalSupport: NonNullable<SampleEvidence['interval']>['support'] = interval?.support && copyFields(interval.support, ['startOffsetMs', 'endOffsetMs']);

  if (intervalSupport && preciseBounds) intervalSupport = { ...intervalSupport, preciseBounds };

  if (intervalSupport && rebase) intervalSupport = { ...intervalSupport, rebase };
  const ownedInterval: SampleEvidence['interval'] = intervalFields && Object.freeze(intervalSupport ? { ...intervalFields, support: Object.freeze(intervalSupport) } : intervalFields);

  const owned = {
    ...copyFields(evidence, ['sourceId', 'sensorId', 'segmentId', 'sourceTrackId', 'sourceLapId', 'sourceRecordId', 'sourceSnapshotId', 'sourceClockTimeMs', 'discontinuityBefore', 'precisionMs', 'timestampEdited', 'acquisitionPosition', 'sourceCounter', 'sourceTime128', 'sourceValue', 'relativeCounterValue', 'cropBoundary', 'acquisitionSourceTimeMs', 'movementCropRole', 'counterResetBefore']),
    interval: ownedInterval,
    coordinateQuality: coordinateQuality && Object.freeze(copyFields(coordinateQuality, ['horizontalAccuracy', 'verticalAccuracy', 'hdop', 'vdop', 'pdop', 'satellites', 'fix']))
  };

  if (
    owned.interval &&
    (!['starting', 'ending'].includes(owned.interval.direction) || !positiveFinite(owned.interval.durationMs))
  )
    throw new RangeError('Invalid native interval');

  const support = owned.interval?.support;

  if (support && owned.interval) {
    const { startOffsetMs, endOffsetMs } = support;

    if (!Number.isFinite(startOffsetMs) || !Number.isFinite(endOffsetMs) || startOffsetMs > endOffsetMs)
      throw new RangeError('Invalid retained interval support');
  }

  if (owned.sourceValue !== undefined && !Number.isFinite(owned.sourceValue)) throw new RangeError('Invalid original source value');

  if (owned.relativeCounterValue !== undefined && (!Number.isFinite(owned.relativeCounterValue) || owned.sourceValue !== undefined || owned.cropBoundary)) throw new RangeError('Invalid rebased relative counter measurement');

  if (owned.timestampEdited !== undefined && owned.timestampEdited !== true) throw new RangeError('Invalid timestamp edit evidence');

  if (owned.cropBoundary !== undefined && owned.cropBoundary !== true) throw new RangeError('Invalid movement crop boundary');

  if (owned.counterResetBefore !== undefined && (owned.counterResetBefore !== true || owned.discontinuityBefore)) throw new RangeError('Invalid inferred counter reset');

  if (owned.movementCropRole !== undefined && (!['non-owner', 'clock-conflict'].includes(owned.movementCropRole) || owned.timestampEdited || owned.cropBoundary)) throw new RangeError('Invalid retained movement ownership');

  if (owned.precisionMs !== undefined && !positiveFinite(owned.precisionMs))
    throw new RangeError('Invalid sample precision');

  if (owned.sourceTrackId !== undefined && (!Number.isSafeInteger(owned.sourceTrackId) || owned.sourceTrackId < 0) ||
      owned.sourceLapId !== undefined && (!Number.isSafeInteger(owned.sourceLapId) || owned.sourceLapId < 0))
    throw new RangeError('Invalid source track or lap identity');

  if (owned.sourceRecordId !== undefined && (!Number.isSafeInteger(owned.sourceRecordId) || owned.sourceRecordId < 0) ||
      owned.sourceSnapshotId !== undefined && (!Number.isSafeInteger(owned.sourceSnapshotId) || owned.sourceSnapshotId < 0) ||
      owned.sourceClockTimeMs !== undefined && !Number.isFinite(owned.sourceClockTimeMs)) throw new RangeError('Invalid source record evidence');

  if (owned.acquisitionSourceTimeMs !== undefined && !Number.isFinite(owned.acquisitionSourceTimeMs)) throw new RangeError('Invalid original acquisition time');

  if (owned.acquisitionPosition !== undefined && !Number.isSafeInteger(owned.acquisitionPosition))
    throw new RangeError('Invalid acquisition position');

  if (owned.sourceCounter !== undefined && !Number.isFinite(owned.sourceCounter))
    throw new RangeError('Invalid source counter');

  if (owned.sourceTime128 !== undefined && (!Number.isInteger(owned.sourceTime128) || owned.sourceTime128 < 0 || owned.sourceTime128 > 254))
    throw new RangeError('Invalid FIT time128 evidence');

  return Object.freeze(owned);
}

/** @internal Compare declared source evidence without depending on property order. */
export function sameSampleEvidence(left?: SampleEvidence, right?: SampleEvidence): boolean {
  return JSON.stringify(protectEvidence(left ?? {})) === JSON.stringify(protectEvidence(right ?? {}));
}

function protectTimedValues(values?: NativeTimingEvidence['fractionalCadence']): NativeTimingEvidence['fractionalCadence'] {
  return values && Object.freeze(Array.from(values, ({ time, value, sensorId }) => {
    if (!Number.isFinite(time) || !Number.isFinite(value)) throw new RangeError('Invalid source observation');

    return Object.freeze(sensorId === undefined ? { time, value } : { time, value, sensorId });
  }).sort((left, right) => left.time - right.time));
}

function protectRecordingSegments(recordingSegments?: NativeTimingEvidence['recordingSegments']): NativeTimingEvidence['recordingSegments'] {
  if (!recordingSegments) return undefined;
  const segmentIds = new Set<string | number>();

  return Object.freeze(Array.from(recordingSegments, ({ id, start, end }) => {
    if ((String(id) !== id && !Number.isSafeInteger(id)) || segmentIds.has(id) || !Number.isFinite(start) || !Number.isFinite(end) || start > end)
      throw new RangeError('Invalid recording segment');
    segmentIds.add(id);

    return Object.freeze({ id, start, end });
  }));
}

function protectOmissions(groups?: NativeTimingEvidence['omittedMeasurements']): NativeTimingEvidence['omittedMeasurements'] {
  if (!groups) return undefined;
  const seen = new Set<SampleId | undefined>();

  return Object.freeze(Array.from(groups, ({ segmentId, times }) => {
    if (seen.has(segmentId) || segmentId !== undefined && String(segmentId) !== segmentId && !Number.isSafeInteger(segmentId) ||
      !Array.isArray(times) || !times.length || times.some((time, index) => !Number.isFinite(time) || index > 0 && time <= times[index - 1]))
      throw new RangeError('Invalid omitted measurement times');
    seen.add(segmentId);

    return Object.freeze({ segmentId, times: Object.freeze(Array.from(times)) });
  }));
}

export function protectTiming(timing?: NativeTimingEvidence): NativeTimingEvidence | undefined {
  if (!timing) return undefined;

  const { acquisitionClock, discontinuities, counterObservations, coordinateAccuracy, fractionalCadence, compressedPowerCounters, recordingSegments, activityBounds, inheritedTimerStopsMs } = timing;

  const rebase = acquisitionClock?.rebase;

  if (rebase && (!Number.isFinite(rebase.startOffsetMs) || !Array.isArray(rebase.shifts) || !rebase.shifts.length || !rebase.shifts.every(validRecordingShift) ||
    replayRecordingShifts(rebase.startOffsetMs, rebase.shifts) !== acquisitionClock!.startOffsetMs)) throw new RangeError('Invalid native acquisition rebasing');

  const clock = acquisitionClock && Object.freeze({ ...copyFields(acquisitionClock, ['verified', 'startOffsetMs', 'periodNumeratorMs', 'periodDenominator']),
    rebase: rebase && Object.freeze({ startOffsetMs: rebase.startOffsetMs, shifts: Object.freeze([...rebase.shifts]) }) });

  const segments = protectRecordingSegments(recordingSegments);

  if (activityBounds && (!Number.isFinite(activityBounds.start) || !Number.isFinite(activityBounds.end) || activityBounds.end < activityBounds.start)) throw new RangeError('Invalid source activity bounds');

  if (inheritedTimerStopsMs !== undefined && (!Array.isArray(inheritedTimerStopsMs) || Array.from(inheritedTimerStopsMs).some((time, index) => !Number.isFinite(time) || index > 0 && time <= inheritedTimerStopsMs[index - 1])))
    throw new RangeError('Invalid inherited timer stops');

  const owned = {
    ...copyFields(timing, ['sourceId', 'sensorId', 'timestampPrecisionMs', 'nominalFrequencyHz']),
    acquisitionClock: clock,
    omittedMeasurements: protectOmissions(timing.omittedMeasurements),
    counterObservations: protectTimedValues(counterObservations),
    coordinateAccuracy: protectTimedValues(coordinateAccuracy),
    fractionalCadence: protectTimedValues(fractionalCadence),
    compressedPowerCounters: protectTimedValues(compressedPowerCounters),
    recordingSegments: segments,
    inheritedTimerStopsMs: inheritedTimerStopsMs?.length ? Object.freeze([...inheritedTimerStopsMs]) : undefined,
    discontinuities: discontinuities && Object.freeze(Array.from(discontinuities, range => {
      validateRecordingBreak(range);
      const { start, end, originalBounds, sharedEndpoint, inheritedTimerPause } = range;

      const bounds = originalBounds && (originalBounds.start !== start || originalBounds.end !== end) ?
        Object.freeze({ start: originalBounds.start, end: originalBounds.end }) : undefined;

      return Object.freeze({ start, end, ...(bounds && { originalBounds: bounds }), ...(sharedEndpoint && { sharedEndpoint }),
        ...(inheritedTimerPause && { inheritedTimerPause }) });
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

  return Object.freeze(activityBounds ? { ...owned, activityBounds: Object.freeze(copyFields(activityBounds, ['start', 'end'])) } : owned);
}

interface SampleOverride {
  readonly id?: SampleId;
  readonly origin: SampleOrigin;
  readonly evidence?: SampleEvidence;
}

/** Only an owned, unclipped interval with no other provenance can be shared. */
export function plainInterval(evidence?: SampleEvidence): SampleEvidence['interval'] {
  if (!evidence?.interval || evidence.interval.support !== undefined || evidence.coordinateQuality !== undefined) return undefined;

  return Object.keys(evidence).every(key => key === 'interval' || key === 'coordinateQuality') ? evidence.interval : undefined;
}

/** Dense scalar evidence uses numeric columns rather than an object and map entry per observation. */
class ScalarSampleEvidence {
  private counters?: Float64Array;
  private time128?: Uint8Array;
  private accuracy?: Float64Array;
  private sensors?: (string | undefined)[];
  private tracks?: Int32Array;
  private laps?: Int32Array;
  private segments?: Int32Array;
  private records?: Int32Array;
  private snapshots?: Int32Array;
  private sourceClocks?: Float64Array;

  constructor(private readonly length: number) {}

  add(index: number, evidence: SampleEvidence): boolean {
    if (evidence.timestampEdited !== undefined || evidence.cropBoundary !== undefined || evidence.acquisitionSourceTimeMs !== undefined || evidence.movementCropRole !== undefined || evidence.counterResetBefore !== undefined || evidence.relativeCounterValue !== undefined) return false;
    const { sourceCounter, sourceTime128, coordinateQuality, sensorId, sourceTrackId, sourceLapId, segmentId, sourceRecordId, sourceSnapshotId, sourceClockTimeMs } = evidence;

    // Ordinary TCX track ownership is dense. Retain the identifiers without a per-observation object.
    if (sourceTrackId !== undefined && sourceLapId !== undefined && Number.isInteger(sourceTrackId) && Number.isInteger(sourceLapId) &&
      sourceTrackId >= 0 && sourceTrackId <= 0x7fffffff && sourceLapId >= 0 && sourceLapId <= 0x7fffffff &&
      (segmentId === undefined || Number.isInteger(segmentId) && Number(segmentId) >= 0 && Number(segmentId) <= 0x7fffffff) &&
      sourceRecordId === undefined && sourceSnapshotId === undefined && sourceClockTimeMs === undefined &&
      evidence.sourceId === undefined && evidence.discontinuityBefore === undefined && evidence.precisionMs === undefined &&
      evidence.acquisitionPosition === undefined && evidence.sourceValue === undefined && !evidence.interval && sourceCounter === undefined && sourceTime128 === undefined && !coordinateQuality && sensorId === undefined) {
      (this.tracks ??= new Int32Array(this.length).fill(-1))[index] = sourceTrackId;
      (this.laps ??= new Int32Array(this.length).fill(-1))[index] = sourceLapId;

      if (segmentId !== undefined) (this.segments ??= new Int32Array(this.length).fill(-1))[index] = Number(segmentId);

      return true;
    }

    if (sourceRecordId !== undefined && sourceSnapshotId !== undefined && Number.isInteger(sourceRecordId) && Number.isInteger(sourceSnapshotId) &&
      sourceRecordId >= 0 && sourceRecordId <= 0x7fffffff && sourceSnapshotId >= 0 && sourceSnapshotId <= 0x7fffffff &&
      sourceTrackId === undefined && sourceLapId === undefined && segmentId === undefined && evidence.sourceId === undefined &&
      evidence.discontinuityBefore === undefined && evidence.precisionMs === undefined && evidence.acquisitionPosition === undefined &&
      evidence.sourceValue === undefined && !evidence.interval && sourceCounter === undefined && sourceTime128 === undefined && !coordinateQuality && sensorId === undefined) {
      (this.records ??= new Int32Array(this.length).fill(-1))[index] = sourceRecordId;
      (this.snapshots ??= new Int32Array(this.length).fill(-1))[index] = sourceSnapshotId;

      if (sourceClockTimeMs !== undefined) {
        if (!Number.isFinite(sourceClockTimeMs)) throw new RangeError('Invalid source clock');
        (this.sourceClocks ??= new Float64Array(this.length).fill(NaN))[index] = sourceClockTimeMs;
      }

      return true;
    }

    if (evidence.sourceId !== undefined || evidence.segmentId !== undefined || evidence.sourceTrackId !== undefined || evidence.sourceLapId !== undefined || sourceRecordId !== undefined || sourceSnapshotId !== undefined || sourceClockTimeMs !== undefined || evidence.discontinuityBefore !== undefined ||
      evidence.precisionMs !== undefined || evidence.acquisitionPosition !== undefined || evidence.sourceValue !== undefined || evidence.interval ||
      coordinateQuality && (!Number.isFinite(coordinateQuality.horizontalAccuracy) || coordinateQuality.verticalAccuracy !== undefined ||
        coordinateQuality.hdop !== undefined || coordinateQuality.vdop !== undefined || coordinateQuality.pdop !== undefined || coordinateQuality.satellites !== undefined || coordinateQuality.fix !== undefined) ||
      sourceCounter === undefined && sourceTime128 === undefined && !coordinateQuality && sensorId === undefined) return false;

    if (sourceCounter !== undefined) {
      if (!Number.isFinite(sourceCounter)) throw new RangeError('Invalid source counter');
      (this.counters ??= new Float64Array(this.length).fill(NaN))[index] = sourceCounter;
    }

    if (sourceTime128 !== undefined) {
      if (!Number.isInteger(sourceTime128) || sourceTime128 < 0 || sourceTime128 > 254) throw new RangeError('Invalid FIT time128 evidence');
      (this.time128 ??= new Uint8Array(this.length).fill(255))[index] = sourceTime128;
    }

    if (coordinateQuality) {
      (this.accuracy ??= new Float64Array(this.length).fill(NaN))[index] = coordinateQuality.horizontalAccuracy!;
    }

    if (sensorId !== undefined) (this.sensors ??= new Array(this.length))[index] = sensorId;

    return true;
  }

  get(index: number): SampleEvidence | undefined {
    const track = this.tracks?.[index];

    if (track !== undefined && track >= 0) {
      const segment = this.segments?.[index];

      return Object.freeze({ sourceTrackId: track, sourceLapId: this.laps![index], segmentId: segment === -1 ? undefined : segment });
    }

    const record = this.records?.[index];

    if (record !== undefined && record >= 0) {
      const clock = this.sourceClocks?.[index];

      return Object.freeze({ sourceRecordId: record, sourceSnapshotId: this.snapshots![index], sourceClockTimeMs: Number.isFinite(clock) ? clock : undefined });
    }

    const counter = this.counters?.[index];
    const tick = this.time128?.[index];
    const accuracy = this.accuracy?.[index];
    const sensorId = this.sensors?.[index];

    if (!Number.isFinite(counter) && (tick === undefined || tick === 255) && !Number.isFinite(accuracy) && sensorId === undefined) return undefined;

    return Object.freeze({
      sourceCounter: Number.isFinite(counter) ? counter : undefined,
      sourceTime128: tick === 255 ? undefined : tick,
      coordinateQuality: Number.isFinite(accuracy) ? Object.freeze({ horizontalAccuracy: accuracy }) : undefined,
      sensorId
    });
  }
}

/** @internal Ordered decoded measurements with recorded origin and implicit stream-local IDs. */
export interface NativeObservationColumns {
  readonly times: readonly number[];
  /** Importer-proven nondecreasing source clock; native storage still validates each timestamp. */
  readonly ordered?: boolean;
  readonly values: readonly (number | null)[];
  readonly invalid?: readonly boolean[];
  readonly evidence?: readonly (SampleEvidence | undefined)[];
}

/** Legacy clipped support stays within the raw interval. Support outside that
 * orientation requires the actual original acquisition interval to contain it. */
function validateRetainedInterval(time: number, evidence?: SampleEvidence, timing?: NativeTimingEvidence): void {
  const interval = evidence?.interval, support = interval?.support;

  if (!interval || !support) return;
  const exact = support.preciseBounds;

  if (exact !== undefined && (!exact || !Number.isFinite(exact.start) || !Number.isFinite(exact.end) || exact.start > exact.end ||
    shiftRecordingTime(exact.start, -time) !== support.startOffsetMs || shiftRecordingTime(exact.end, -time) !== support.endOffsetMs)) throw new RangeError('Invalid retained interval support');
  const sample = { time, evidence };

  if (support.rebase) {
    const rebased = rawRebasedIntervalBounds(sample);

    if (!exact || !rebased || exact.start < rebased.start || exact.end > rebased.end) throw new RangeError('Invalid retained interval support');

    return;
  }

  const requiresAcquisition = retainedSupportUsesAcquisitionClock(sample);

  if (!requiresAcquisition && !exact) return;
  const projection = requiresAcquisition ? acquisitionProjection(sample, timing, true) : undefined;

  if (requiresAcquisition && !projection?.agrees) throw new RangeError('Invalid retained interval support');

  const unclipped = { time, evidence: { ...evidence, interval: { ...interval, support: undefined } } };

  const original = projection?.agrees && timing?.acquisitionClock ? retainedAcquisitionIntervalBounds(unclipped, projection.position, timing.acquisitionClock)! :
    explicitMeasurementBounds(unclipped)!;

  const actual = explicitMeasurementBounds(sample)!;

  if (actual.start < original.start || actual.end > original.end) throw new RangeError('Invalid retained interval support');
}

/** Source segment membership is validated for both imported columns and identity-based edits. */
function validateSegmentOwnership(segments: ReadonlyMap<string | number, { start: number; end: number }>, time: number, evidence?: SampleEvidence, timing?: NativeTimingEvidence): void {
  const id = evidence?.segmentId;

  if (id === undefined) return;
  const segment = segments.get(id), interval = explicitMeasurementBounds({ time, evidence });

  if (segment && (time >= segment.start && time <= segment.end || interval && interval.start < segment.end && interval.end > segment.start)) return;
  const projection = !evidence?.cropBoundary && acquisitionProjection({ time, evidence }, timing, true);

  if (segment && projection && projection.agrees && projection.expected >= segment.start && projection.expected <= segment.end) return;
  throw new RangeError('Invalid native recording segment ownership');
}

/** The first recording has already validated each ID, timestamp and interval.
 * Reuse that metadata only for the corresponding calculated measurement. */
function pairedGradeValues(raw: readonly NativeSample[], smooth: readonly NativeSampleInput[]): number[] | undefined {
  if (!raw.length || raw.length !== smooth.length) return;
  const values = new Array<number>(smooth.length);

  for (let index = 0; index < smooth.length; index++) {
    const source = raw[index], sample = smooth[index], value = sample.value;

    if (!Object.is(source.id, sample.id) || !Object.is(source.time, sample.time) ||
      source.origin !== 'calculated' || sample.origin !== 'calculated' || source.validity !== 'valid' || sample.validity !== 'valid' ||
      source.evidence !== sample.evidence || plainInterval(source.evidence)?.direction !== 'starting' ||
      value === null || !Number.isFinite(value)) return;
    values[index] = value;
  }

  return values;
}

const chartGrades = new WeakMap<readonly NativeSampleInput[], SampleEvidence>();

/** One raw batch, produced locally. Only this object can use the shared interval. @internal */
export function beginChartGrade(samples: readonly NativeSampleInput[]): SampleEvidence {
  const second = Object.freeze({ interval: Object.freeze({ direction: 'starting' as const, durationMs: 1000 }) });
  chartGrades.set(samples, second);

  return second;
}

function consumeGrade(samples: readonly NativeSampleInput[]): SampleEvidence | undefined {
  const second = chartGrades.get(samples);
  chartGrades.delete(samples);

  return second;
}

// A strictly increasing sequence of explicit numeric IDs needs no duplicate-ID set.
function orderedChartGrade(samples: readonly NativeSampleInput[]): boolean {
  let previous = -Infinity, time = -Infinity;

  for (let index = 0; index < samples.length; index++) {
    const row = samples[index];

    if (!Number.isSafeInteger(row.id) || Number(row.id) <= previous || !Number.isFinite(row.time) || row.time <= time ||
      row.validity !== 'valid' || row.origin !== 'calculated' || !Number.isFinite(row.value)) return false;
    previous = Number(row.id);
    time = row.time;
  }

  return samples.length > 0;
}

const chartAdjustments = new WeakSet<readonly NativeSampleInput[]>();

/** Offer a freshly projected chart adjustment for one construction only. @internal */
export function registerChartAdjustment(samples: readonly NativeSampleInput[]): void {
  chartAdjustments.add(samples);
}

/** Unlike protected evidence, raw observations can carry non-enumerable or
 * inherited source fields. Accept only the producer's plain one-second span. */
function hasChartAdjustmentInterval(evidence?: SampleEvidence): boolean {
  if (!evidence || Object.getPrototypeOf(evidence) !== Object.prototype) return false;
  const fields = Object.getOwnPropertyNames(evidence);

  if (fields.length !== 1 || fields[0] !== 'interval') return false;
  const span = evidence.interval;

  if (!span || Object.getPrototypeOf(span) !== Object.prototype || span.direction !== 'starting' || span.durationMs !== 1000) return false;
  const keys = Object.getOwnPropertyNames(span);

  return keys.length === 2 && keys.includes('direction') && keys.includes('durationMs');
}

function compactChartAdjustment(samples: readonly NativeSampleInput[], timing?: NativeTimingEvidence) {
  if (!samples.length || !timing?.activityBounds || Object.entries(timing).some(([key, value]) =>
    value !== undefined && key !== 'activityBounds' && key !== 'discontinuities')) return;

  const values = new Array<number>(samples.length);
  let start = 0, interval = 1000, previous = -Infinity, regular = true;
  let timestamps: Float64Array | undefined;

  for (let index = 0; index < samples.length; index++) {
    const sample = samples[index], { time, value } = sample;

    if (!Object.is(sample.id, index) || sample.origin !== 'calculated' || sample.validity !== 'valid' ||
      value === null || !Number.isFinite(value) || value < 0 || !Number.isFinite(time) || time < previous ||
      !hasChartAdjustmentInterval(sample.evidence)) return;

    if (index === 0) start = time;
    else if (index === 1) interval = time - start;

    // The support duration is independent of sample spacing. Store exact times
    // from the first tie, gap or rounding difference, without rereading samples.
    const expected = start + index * interval;
    regular &&= interval > 0 && time === expected;

    if (!timestamps && (!regular || !Object.is(time, expected))) {
      timestamps = new Float64Array(samples.length);
      timestamps[0] = start;

      for (let prior = 1; prior < index; prior++) timestamps[prior] = start + prior * interval;
    }

    if (timestamps) timestamps[index] = time;
    previous = time;
    values[index] = value;
  }

  // A grid differing only by the sign of zero is regular to the ordinary
  // constructor. Leave that case to it so both its sampling and visits agree.
  if (regular && timestamps) return;

  return { values, timestamps, start, interval };
}

/** Internal compact native storage. Timestamps are implicit when exactly reconstructible;
 * per-observation metadata is allocated only for observations which differ from the defaults.
 */
export class NativeObservations {
  readonly values: (number | null)[];
  readonly sampling: NativeSampling;
  readonly hasInvalid: boolean;
  readonly hasCalculated: boolean;
  readonly timing?: NativeTimingEvidence;
  private readonly timestamps?: Float64Array;
  private readonly overrides?: Map<number, SampleOverride>;
  private readonly defaultOverride?: SampleOverride;
  private readonly scalarEvidence?: ScalarSampleEvidence;
  private readonly validityOverrides?: Uint8Array;

  constructor(samples: readonly NativeSampleInput[], timing?: NativeTimingEvidence, columns?: NativeObservationColumns, recordingType?: string,
    pair?: { raw: readonly NativeSample[]; source: NativeObservations }) {
    // Consume the producer's offer even if metadata validation throws or falls back.
    const chartGrade = consumeGrade(samples);
    const chartAdjustment = chartAdjustments.delete(samples);
    this.timing = protectTiming(timing);
    const segments = this.timing?.recordingSegments && new Map(this.timing.recordingSegments.map(segment => [segment.id, segment]));

    if (columns) {
      const count = columns.values.length;

      if (columns.times.length !== count) throw new RangeError('Unaligned native observation columns');
      this.values = columns.values.slice();
      const start = columns.times[0] ?? 0;
      const interval = count > 1 ? columns.times[1] - start : 1000;
      let regular = interval > 0, previous = -Infinity, hasInvalid = false;
      let validityOverrides: Uint8Array | undefined;
      let scalarEvidence: ScalarSampleEvidence | undefined;
      let overrides: Map<number, SampleOverride> | undefined;

      for (let index = 0; index < count; index++) {
        const time = columns.times[index], value = columns.values[index];

        if (!Number.isFinite(time) || time < previous) throw new RangeError('Sample times must be finite and ordered');

        if (time !== start + index * interval) regular = false;
        previous = time;

        if (!Number.isFinite(value) && value !== null && !Number.isNaN(value) && value !== Infinity && value !== -Infinity)
          throw new TypeError('Invalid sample value');

        if (columns.invalid?.[index]) {
          hasInvalid = true;

          if (sampleValidity(value) !== 'invalid') (validityOverrides ??= new Uint8Array(count))[index] = validities.indexOf('invalid') + 1;
        } else if (value !== null && !Number.isFinite(value)) hasInvalid = true;
        const evidence = columns.evidence?.[index];

        if (evidence?.timestampEdited !== undefined) throw new RangeError('Invalid timestamp edit evidence');

        if (evidence?.cropBoundary !== undefined || evidence?.movementCropRole !== undefined || evidence?.counterResetBefore !== undefined || evidence?.relativeCounterValue !== undefined) throw new RangeError('Invalid movement crop boundary origin');

        if (evidence?.acquisitionSourceTimeMs !== undefined && !this.timing?.acquisitionClock?.rebase || this.timing?.acquisitionClock?.rebase && acquisitionSourceTime({ time, evidence }, this.timing.acquisitionClock) === undefined)
          throw new RangeError('Invalid retained acquisition association');

        validateRetainedInterval(time, evidence, this.timing);

        if (segments) validateSegmentOwnership(segments, time, evidence, this.timing);

        if (evidence && !(scalarEvidence ??= new ScalarSampleEvidence(count)).add(index, evidence)) {
          (overrides ??= new Map()).set(index, { id: index, origin: 'recorded', evidence: protectEvidence(evidence) });
        }
      }

      this.sampling = regular ? Object.freeze({ kind: 'regular', start, interval }) : Object.freeze({ kind: 'irregular' });

      if (!regular) this.timestamps = Float64Array.from(columns.times);
      this.hasInvalid = hasInvalid;
      this.hasCalculated = false;
      this.overrides = overrides;
      this.scalarEvidence = scalarEvidence;
      this.validityOverrides = validityOverrides;

      return;
    }

    if (pair) {
      const values = pairedGradeValues(pair.raw, samples);

      if (values) {
        this.values = values;
        this.sampling = pair.source.sampling;
        this.timestamps = pair.source.timestamps;
        this.defaultOverride = pair.source.defaultOverride;
        this.overrides = pair.source.overrides;
        this.hasInvalid = false;
        this.hasCalculated = true;

        return;
      }
    }

    if (chartAdjustment && recordingType === DataGradeAdjustedSpeed.type && !pair && !segments) {
      const compact = compactChartAdjustment(samples, this.timing);

      if (compact) {
        this.values = compact.values;
        this.timestamps = compact.timestamps;
        this.sampling = compact.timestamps ? Object.freeze({ kind: 'irregular' }) :
          Object.freeze({ kind: 'regular', start: compact.start, interval: compact.interval });
        this.defaultOverride = { origin: 'calculated', evidence: protectEvidence({ interval: { direction: 'starting', durationMs: 1000 } }) };
        this.hasInvalid = false;
        this.hasCalculated = true;

        return;
      }
    }

    const count = samples.length;
    this.values = new Array(count);
    const start = samples[0]?.time ?? 0;
    const interval = count > 1 ? samples[1].time - start : 1000;
    let regular = interval > 0;
    let previous = -Infinity;
    let hasInvalid = false, hasCalculated = false;
    let overrides: Map<number, SampleOverride> | undefined;
    let defaultOverride: SampleOverride | undefined;
    let scalarEvidence: ScalarSampleEvidence | undefined;
    let validityOverrides: Uint8Array | undefined;
    const ordered = chartGrade && recordingType === 'Grade' && !pair && !segments && orderedChartGrade(samples);
    const explicitIds = ordered ? undefined : new Set<SampleId>();
    let protectedSecond: SampleEvidence | undefined;

    for (let index = 0; index < count; index++) {
      const sample = samples[index];
      const { time, value } = sample;

      if (!Number.isFinite(time) || time < previous)
        throw new RangeError('Sample times must be finite and ordered');

      if (time !== start + index * interval) regular = false;
      previous = time;

      if (
        value !== null &&
        !Number.isFinite(value) &&
        !Number.isNaN(value) &&
        value !== Infinity &&
        value !== -Infinity
      )
        throw new TypeError('Invalid sample value');
      const inferred = sampleValidity(value);
      const validity = sample.validity ?? inferred;
      const origin = sample.origin ?? 'recorded';

      if (
        !validities.includes(validity) ||
        !origins.includes(origin) ||
        (validity === 'valid' && inferred !== 'valid') ||
        (validity === 'missing' && value !== null)
      ) {
        throw new RangeError('Inconsistent native sample validity or origin');
      }

      const id = sample.id ?? index;

      if (explicitIds && sample.id !== undefined) {
        if (
          (String(id) !== id && !Number.isSafeInteger(id)) ||
          explicitIds.has(id) ||
          (Number.isSafeInteger(id) &&
            Number(id) >= 0 &&
            Number(id) < count &&
            id !== index &&
            samples[Number(id)].id === undefined)
        ) {
          throw new RangeError('Duplicate or invalid native sample identity');
        }

        explicitIds.add(id);
      }

      this.values[index] = value;

      if (validity === 'invalid') hasInvalid = true;

      if (origin === 'calculated') hasCalculated = true;
      const inputEvidence = sample.evidence;

      if (inputEvidence?.timestampEdited !== undefined && origin !== 'edited') throw new RangeError('Invalid timestamp edit evidence');

      if (inputEvidence?.cropBoundary && origin !== 'calculated' && origin !== 'edited') throw new RangeError('Invalid movement crop boundary origin');

      if (inputEvidence?.counterResetBefore !== undefined && (recordingType !== DataDistance.type && recordingType !== DataGNSSDistance.type || !this.timing?.activityBounds)) throw new RangeError('Invalid inferred counter reset');

      if (inputEvidence?.relativeCounterValue !== undefined && (origin !== 'edited' || recordingType !== DataDistance.type && recordingType !== DataGNSSDistance.type || !this.timing?.activityBounds || validity !== 'valid')) throw new RangeError('Invalid rebased relative counter measurement');

      if (inputEvidence?.movementCropRole !== undefined) {
        const coordinate = recordingType === DataLatitudeDegrees.type || recordingType === DataLongitudeDegrees.type;
        const movement = coordinate || recordingType === DataDistance.type || recordingType === DataGNSSDistance.type;
        const nonOwner = validity === 'missing' || origin === 'repaired' || coordinate && validity === 'valid';

        if (!movement || !this.timing?.activityBounds || !this.timing.acquisitionClock?.verified && !this.timing.acquisitionClock?.rebase ||
          inputEvidence.movementCropRole === 'non-owner' && !nonOwner) throw new RangeError('Invalid retained movement ownership');
      }

      if (inputEvidence?.acquisitionSourceTimeMs !== undefined && (!this.timing?.acquisitionClock?.rebase || inputEvidence.cropBoundary || inputEvidence.timestampEdited) ||
        this.timing?.acquisitionClock?.rebase && !inputEvidence?.cropBoundary && !inputEvidence?.timestampEdited && acquisitionSourceTime({ time, evidence: inputEvidence }, this.timing.acquisitionClock) === undefined)
        throw new RangeError('Invalid retained acquisition association');

      validateRetainedInterval(time, inputEvidence, this.timing);

      if (segments) validateSegmentOwnership(segments, time, inputEvidence, this.timing);

      const evidence = ordered && inputEvidence && inputEvidence === chartGrade
        ? (protectedSecond ??= protectEvidence(inputEvidence))
        : inputEvidence && !(scalarEvidence ??= new ScalarSampleEvidence(count)).add(index, inputEvidence)
          ? protectEvidence(inputEvidence) : undefined;

      if (validity !== inferred) (validityOverrides ??= new Uint8Array(count))[index] = validities.indexOf(validity) + 1;

      const intervalEvidence = origin === 'calculated' && Object.is(id, index) && (index === 0 || defaultOverride) ? plainInterval(evidence) : undefined;

      if (index === 0 && intervalEvidence) defaultOverride = { origin, evidence };
      const sharedInterval = defaultOverride?.evidence?.interval;

      if (intervalEvidence && sharedInterval && intervalEvidence.direction === sharedInterval.direction && intervalEvidence.durationMs === sharedInterval.durationMs) continue;

      if (id !== index || origin !== 'recorded' || evidence) {
        (overrides ??= new Map()).set(index, {
          id,
          origin,
          evidence
        });
      } else if (defaultOverride) {
        // An ordinary source row needs no override. Restore the earlier
        // shared positions and keep ordinary sparse storage from here on.
        overrides ??= new Map();

        for (let prior = 0; prior < index; prior++) {
          if (!overrides.has(prior)) overrides.set(prior, defaultOverride);
        }

        defaultOverride = undefined;
      }
    }

    this.sampling = regular
      ? Object.freeze({ kind: 'regular', start, interval })
      : Object.freeze({ kind: 'irregular' });

    if (!regular) this.timestamps = Float64Array.from(samples, sample => sample.time);
    this.defaultOverride = defaultOverride;
    this.overrides = overrides;
    this.scalarEvidence = scalarEvidence;
    this.validityOverrides = validityOverrides;
    this.hasInvalid = hasInvalid;
    this.hasCalculated = hasCalculated;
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

  private overrideAt(index: number): SampleOverride | undefined {
    return this.overrides?.get(index) ?? this.defaultOverride;
  }

  forEach(visitor: NativeSampleVisitor, range?: NativeSampleRange): void {
    const start = range?.start === undefined ? 0 : this.lowerBound(range.start);
    const end = range?.end === undefined ? this.values.length : this.lowerBound(range.end);

    for (let index = start; index < end; index++) {
      const value = this.values[index],
        override = this.overrideAt(index);

      visitor(
        value,
        this.timeAt(index),
        override?.id ?? index,
        this.validityAt(index, value),
        override?.origin ?? 'recorded',
        override?.evidence ?? this.scalarEvidence?.get(index)
      );
    }
  }

  private validityAt(index: number, value: number | null): SampleValidity {
    const code = this.validityOverrides?.[index];

    return code ? validities[code - 1] : sampleValidity(value);
  }

  /** Grid projection does not need source metadata or sample identity. */
  forEachValue(visitor: (value: number | null, time: number, validity: SampleValidity) => void, sourceOnly = false): void {
    for (let index = 0; index < this.values.length; index++) {
      if (sourceOnly && this.overrideAt(index)?.origin === 'calculated') continue;
      const value = this.values[index];
      visitor(value, this.timeAt(index), this.validityAt(index, value));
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
