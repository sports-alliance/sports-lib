import { NativeObservations, NativeSampleInput, NativeSampling, NativeTimingEvidence, SampleEvidence, SampleId, SampleOrigin, SampleValidity, sampleValidity, validateRecordingBreak } from './native-stream';
import { MAX_JSON_STREAM_VALUES, validRecordingShift } from './recording-clock';
import { compatibilityCell } from './stream-internal';

export { MAX_JSON_STREAM_VALUES } from './recording-clock';

/** Native JSON has a schema version independent of the package version. */
export const NATIVE_JSON_VERSION = 1 as const;
export const MAX_NATIVE_AGGREGATIONS = 1024;

export interface NativeSampleJSONOverride {
  index: number;
  id?: SampleId;
  validity?: SampleValidity;
  origin?: SampleOrigin;
  evidence?: SampleEvidence;
}

/** Compact native timestamps and metadata aligned with the stream's original data values. */
export interface NativeObservationsJSON {
  sampling: NativeSampling;
  timestamps?: number[];
  origin: SampleOrigin;
  overrides?: NativeSampleJSONOverride[];
}

export interface NonFiniteSampleJSON {
  index: number;
  value: 'NaN' | 'Infinity' | '-Infinity';
}

export interface RecordingValuesJSON {
  data: (number | null)[];
  nonFinite?: NonFiniteSampleJSON[];
  holes?: number[];
}

export interface StreamProjectionJSON {
  length?: number;
  decimals?: number;
  end?: number;
  /** Explicit imported or lifecycle projection, never used as native observations. */
  source?: RecordingValuesJSON;
  /** Deliberate compatibility transformation, distinct from a prepared fill or filter. */
  transform?: RecordingValuesJSON;
  heartRateZero?: true;
  /** Historical grid cropping omits partially retained interval weights. */
  legacyIntervalSupport?: true;
  boundary?: { index: number; value: number | null };
  /** Sparse compatibility-only values at exact closing observations. */
  closingPoints?: { time: number; value: number | 'Infinity' | '-Infinity' }[];
  boundaryOnly?: true;
}

/** Recording evidence in native stream JSON; legacy stream JSON has no recording envelope. */
export interface StreamRecordingJSON {
  schemaVersion: typeof NATIVE_JSON_VERSION;
  kind: 'grid' | 'observations' | 'raw-ibi';
  revision: number;
  observations?: NativeObservationsJSON;
  timing?: NativeTimingEvidence;
  nonFinite?: NonFiniteSampleJSON[];
  holes?: number[];
  nextEditId?: number;
  reservedIds?: SampleId[];
  /** Origin of a library-generated regular grid, with sparse explicitly edited indices. */
  calculatedGridEdits?: number[];
  projection?: StreamProjectionJSON;
  nullBeatIsInvalid?: true;
}

/** The runtime passes a string to toJSON during JSON.stringify; only an options object selects a format. */
export interface StreamJSONOptions { format?: 'native' | 'legacy' }

const origins: readonly SampleOrigin[] = ['recorded', 'calculated', 'ibi-derived', 'repaired', 'edited', 'unknown'];
const validities: readonly SampleValidity[] = ['valid', 'invalid', 'missing'];

export function validSampleId(value: unknown): value is SampleId {
  return String(value) === value || Number.isSafeInteger(value);
}

export function requireJSONRecord<T>(value: T): void {
  if (Object.prototype.toString.call(value) !== '[object Object]') throw new TypeError('Expected native JSON object');
}

export function requireJSONArray<T>(value: T, limit = MAX_JSON_STREAM_VALUES): asserts value is T & readonly unknown[] {
  if (!Array.isArray(value) || value.length > limit) throw new RangeError('Invalid or oversized native JSON array');
}

export function requireJSONIndex<T>(value: T, maximum: number): asserts value is T & number {
  if (!Number.isSafeInteger(value) || Number(value) < 0 || Number(value) >= maximum) throw new RangeError('Invalid native JSON index');
}

/** Sparse display metadata is admitted even when its stream is selected out. */
export function validateClosingDisplayJSON(points: NonNullable<StreamProjectionJSON['closingPoints']>, bounds: { length?: number; end?: number }): void {
  requireJSONArray(points);

  if (bounds.length !== undefined) requireJSONIndex(bounds.length, MAX_JSON_STREAM_VALUES + 1);

  if (bounds.end !== undefined && !Number.isFinite(bounds.end)) throw new RangeError('Invalid native closing display point');
  let previous = -Infinity;

  for (const point of points) {
    requireJSONRecord(point);
    const { time, value } = point;
    const index = compatibilityCell(time, 'valid', bounds.end);

    if (!Number.isFinite(time) || time < 0 || time < previous || index === undefined || bounds.length !== undefined && index >= bounds.length ||
      !Number.isFinite(value) && value !== 'Infinity' && value !== '-Infinity') throw new RangeError('Invalid native closing display point');
    previous = time;
  }
}

function validateOptionalString(value?: string): void {
  if (value !== undefined && String(value) !== value) throw new TypeError('Invalid native source identity');
}

function validateOptionalNumber(value?: number): void {
  if (value !== undefined && !Number.isFinite(value)) throw new TypeError('Invalid native source number');
}

function validateSampleEvidence(evidence: SampleEvidence): void {
  requireJSONRecord(evidence);
  validateOptionalString(evidence.sourceId);
  validateOptionalString(evidence.sensorId);

  if (evidence.timestampEdited !== undefined && evidence.timestampEdited !== true) throw new TypeError('Invalid timestamp edit evidence');

  if (evidence.segmentId !== undefined && !validSampleId(evidence.segmentId) || evidence.discontinuityBefore !== undefined && evidence.discontinuityBefore !== true && evidence.discontinuityBefore !== false)
    throw new TypeError('Invalid native segment evidence');

  if (evidence.coordinateQuality !== undefined) {
    requireJSONRecord(evidence.coordinateQuality);
    const { horizontalAccuracy, verticalAccuracy, hdop, vdop, pdop, satellites, fix } = evidence.coordinateQuality;
    [horizontalAccuracy, verticalAccuracy, hdop, vdop, pdop, satellites].forEach(validateOptionalNumber);

    if (fix !== undefined && String(fix) !== fix && !Number.isFinite(fix)) throw new TypeError('Invalid native coordinate fix');
  }

  if (evidence.interval !== undefined) {
    requireJSONRecord(evidence.interval);

    if (evidence.interval.support !== undefined) {
      requireJSONRecord(evidence.interval.support);

      if (evidence.interval.support.preciseBounds !== undefined) requireJSONRecord(evidence.interval.support.preciseBounds);

      const rebase = evidence.interval.support.rebase;

      if (rebase !== undefined) {
        requireJSONRecord(rebase);
        requireJSONArray(rebase.shifts);

        if (!rebase.shifts.every(validRecordingShift)) throw new RangeError('Invalid retained interval rebasing');
      }
    }
  }
}

/** NativeObservations owns and validates numerical ranges; reject malformed shapes before it normalizes them. */
export function validateTimingJSON(timing?: NativeTimingEvidence): void {
  if (timing === undefined) return;
  requireJSONRecord(timing);
  validateOptionalString(timing.sourceId);
  validateOptionalString(timing.sensorId);

  if (timing.acquisitionClock !== undefined) {
    requireJSONRecord(timing.acquisitionClock);

    if (timing.acquisitionClock.rebase !== undefined) {
      requireJSONRecord(timing.acquisitionClock.rebase);
      requireJSONArray(timing.acquisitionClock.rebase.shifts);

      if (timing.acquisitionClock.rebase.shifts.some(shift => !validRecordingShift(shift)))
        throw new RangeError('Invalid native acquisition rebasing');
    }

    if (timing.acquisitionClock.verified !== true && timing.acquisitionClock.verified !== false) throw new TypeError('Invalid acquisition verification');
  }

  if (timing.activityBounds !== undefined) requireJSONRecord(timing.activityBounds);

  if (timing.inheritedTimerStopsMs !== undefined) requireJSONArray(timing.inheritedTimerStopsMs);

  if (timing.omittedMeasurements !== undefined) {
    requireJSONArray(timing.omittedMeasurements);
    let count = 0;

    for (const group of timing.omittedMeasurements) {
      requireJSONRecord(group);
      requireJSONArray(group.times);
      count += group.times.length;
    }

    if (count > MAX_JSON_STREAM_VALUES) throw new RangeError('Oversized omitted source evidence');
  }

  for (const observations of [timing.counterObservations, timing.coordinateAccuracy, timing.fractionalCadence, timing.compressedPowerCounters]) {
    if (observations === undefined) continue;
    requireJSONArray(observations);
    let previous = -Infinity;

    for (const observation of observations) {
      requireJSONRecord(observation);

      if (!Number.isFinite(observation.time) || !Number.isFinite(observation.value) || Number(observation.time) < previous)
        throw new RangeError('Invalid ordered native source observations');

      if ('sensorId' in observation && observation.sensorId !== undefined && String(observation.sensorId) !== observation.sensorId) throw new TypeError('Invalid native source sensor');
      previous = Number(observation.time);
    }
  }

  for (const ranges of [timing.recordingSegments, timing.discontinuities]) {
    if (ranges === undefined) continue;
    requireJSONArray(ranges);

    for (const range of ranges) requireJSONRecord(range);
  }

  for (const range of timing.discontinuities ?? []) if (range.inheritedTimerPause !== undefined) validateRecordingBreak(range);
}

/** Non-finite invalid original numbers need a JSON-safe representation. Legacy undefined grid gaps remain missing. */
export function encodeRecordingValues(values: readonly (number | null)[]): RecordingValuesJSON {
  let nonFinite: NonFiniteSampleJSON[] | undefined, holes: number[] | undefined;

  const data = Array.from(values, (value, index) => {
    if (!(index in values)) (holes ??= []).push(index);

    if (Number.isFinite(value)) return value;

    if (Number.isNaN(value) || value === Infinity || value === -Infinity) (nonFinite ??= []).push({ index, value: Number.isNaN(value) ? 'NaN' : value === Infinity ? 'Infinity' : '-Infinity' });

    return null;
  });

  return { data, nonFinite, holes };
}

export function decodeRecordingValues(data: readonly (number | null)[], nonFinite?: readonly NonFiniteSampleJSON[], holes?: readonly number[]): (number | null)[] {
  requireJSONArray(data);

  const values = Array.from(data, value => {
    if (value !== null && !Number.isFinite(value)) throw new TypeError('Invalid native JSON value');

    return value;
  });

  if (nonFinite !== undefined) {
    requireJSONArray(nonFinite, data.length);
    let previous = -1;

    for (const tag of nonFinite) {
      requireJSONRecord(tag);
      const { index, value } = tag;
      requireJSONIndex(index, values.length);

      if (index <= previous || values[index] !== null || value !== 'NaN' && value !== 'Infinity' && value !== '-Infinity')
        throw new RangeError('Invalid non-finite native JSON value');
      values[index] = Number(value);
      previous = index;
    }
  }

  if (holes !== undefined) {
    requireJSONArray(holes, data.length);
    let previous = -1;

    for (const index of holes) {
      requireJSONIndex(index, values.length);

      if (index <= previous || values[index] !== null) throw new RangeError('Invalid native JSON hole');
      delete values[index];
      previous = index;
    }
  }

  return values;
}

export function decodeProjectionValues(json: RecordingValuesJSON): (number | null)[] {
  requireJSONRecord(json);

  return decodeRecordingValues(json.data, json.nonFinite, json.holes);
}

export function encodeObservations(recording: NativeObservations): NativeObservationsJSON {
  const sampling = recording.sampling;
  const timestamps: number[] | undefined = sampling.kind === 'irregular' ? [] : undefined;
  const overrides: NativeSampleJSONOverride[] = [];
  let origin: SampleOrigin = 'recorded', index = 0;

  recording.forEach((value, time, id, validity, sampleOrigin, evidence) => {
    if (index === 0) origin = sampleOrigin;
    timestamps?.push(time);
    const metadata: NativeSampleJSONOverride = { index };

    if (id !== index) metadata.id = id;

    if (validity !== sampleValidity(value)) metadata.validity = validity;

    if (sampleOrigin !== origin) metadata.origin = sampleOrigin;

    if (evidence) metadata.evidence = evidence;

    if (metadata.id !== undefined || metadata.validity !== undefined || metadata.origin !== undefined || evidence) overrides.push(metadata);
    index++;
  });

  const result: NativeObservationsJSON = { sampling, origin };

  if (timestamps) result.timestamps = timestamps;

  if (overrides.length) result.overrides = overrides;

  return result;
}

export function decodeObservations(values: readonly (number | null)[], json: NativeObservationsJSON, timing?: NativeTimingEvidence, recordingType?: string): NativeObservations {
  requireJSONRecord(json);
  validateTimingJSON(timing);
  const { sampling, timestamps, origin, overrides } = json;
  requireJSONRecord(sampling);

  if (!origins.includes(origin)) throw new RangeError('Invalid native JSON origin');

  if (sampling.kind === 'irregular') {
    requireJSONArray(timestamps, values.length);

    if (timestamps.length !== values.length) throw new RangeError('Unaligned native JSON timestamps');
  } else if (sampling.kind !== 'regular' || timestamps !== undefined || !Number.isFinite(sampling.start) || !Number.isFinite(sampling.interval) || sampling.interval <= 0) {
    throw new RangeError('Invalid native JSON sampling');
  }

  if (overrides !== undefined) requireJSONArray(overrides, values.length);
  let metadataIndex = 0, previousTime = -Infinity;
  const samples: NativeSampleInput[] = [];

  for (let index = 0; index < values.length; index++) {
    const time = sampling.kind === 'regular' ? sampling.start + index * sampling.interval : timestamps![index];

    if (!Number.isFinite(time) || time < previousTime) throw new RangeError('Invalid native JSON timestamps');
    previousTime = time;
    const metadata = overrides?.[metadataIndex];
    let sample: NativeSampleInput = { time, value: values[index], origin };

    if (metadata !== undefined) {
      requireJSONRecord(metadata);
      requireJSONIndex(metadata.index, values.length);

      if (metadata.index < index) throw new RangeError('Unordered native JSON sample metadata');

      if (metadata.index === index) {
        if (metadata.id !== undefined && !validSampleId(metadata.id) || metadata.validity !== undefined && !validities.includes(metadata.validity) || metadata.origin !== undefined && !origins.includes(metadata.origin))
          throw new RangeError('Invalid native JSON sample metadata');

        if (metadata.evidence !== undefined) {
          validateSampleEvidence(metadata.evidence);

        }

        sample = { ...sample, id: metadata.id, validity: metadata.validity, origin: metadata.origin ?? origin, evidence: metadata.evidence };
        metadataIndex++;
      }
    }

    samples.push(sample);
  }

  if (metadataIndex !== (overrides?.length ?? 0)) throw new RangeError('Duplicated native JSON sample metadata');
  const result = new NativeObservations(samples, timing, undefined, recordingType);

  if (result.sampling.kind !== sampling.kind || result.sampling.kind === 'regular' && sampling.kind === 'regular' &&
      (result.sampling.start !== sampling.start || result.sampling.interval !== sampling.interval)) throw new RangeError('Noncanonical native JSON sampling');

  return result;
}

export function validateRecordingJSON(recording: StreamRecordingJSON): void {
  requireJSONRecord(recording);

  if (recording.schemaVersion !== NATIVE_JSON_VERSION || !['grid', 'observations', 'raw-ibi'].includes(recording.kind)) throw new RangeError('Unsupported native stream JSON schema');

  if (recording.observations !== undefined) {
    requireJSONRecord(recording.observations);

    if (recording.holes !== undefined) throw new RangeError('Native observations cannot have missing array positions');
  }

  if (recording.kind === 'observations' && !recording.observations || recording.kind === 'grid' && recording.observations !== undefined)
    throw new RangeError('Invalid native stream recording kind');

  if (recording.kind !== 'raw-ibi' && recording.nullBeatIsInvalid !== undefined || recording.nullBeatIsInvalid !== undefined && recording.nullBeatIsInvalid !== true)
    throw new RangeError('Invalid native beat marker');
  requireJSONIndex(recording.revision, Number.MAX_SAFE_INTEGER);

  if (recording.nextEditId !== undefined) requireJSONIndex(recording.nextEditId, Number.MAX_SAFE_INTEGER);

  if (recording.reservedIds !== undefined) {
    requireJSONArray(recording.reservedIds);

    if (!recording.reservedIds.every(validSampleId) || new Set(recording.reservedIds).size !== recording.reservedIds.length) throw new RangeError('Invalid native JSON reserved identities');
  }

  if (recording.calculatedGridEdits !== undefined) {
    requireJSONArray(recording.calculatedGridEdits);

    if (recording.kind !== 'grid' || recording.calculatedGridEdits.length > recording.revision ||
      new Set(recording.calculatedGridEdits).size !== recording.calculatedGridEdits.length) throw new RangeError('Invalid native calculated grid edits');
  }

  validateTimingJSON(recording.timing);
}
