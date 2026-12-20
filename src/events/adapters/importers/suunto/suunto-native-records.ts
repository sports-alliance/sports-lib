import type { ActivityInterface } from '../../../../activities/activity.interface';
import { ActivityTypesHelper } from '../../../../activities/activity.types';
import { DataCadence } from '../../../../data/data.cadence';
import { DataDistance } from '../../../../data/data.distance';
import { DataEHPE } from '../../../../data/data.ehpe';
import { DataEVPE } from '../../../../data/data.evpe';
import { DataHeartRate } from '../../../../data/data.heart-rate';
import { DataLatitudeDegrees } from '../../../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../../../data/data.longitude-degrees';
import { DataNumberOfSatellites } from '../../../../data/data.number-of-satellites';
import { DataPower } from '../../../../data/data.power';
import { DataSpeed } from '../../../../data/data.speed';
import { DataStrokeRate } from '../../../../data/data.stroke-rate';
import { DataTemperature } from '../../../../data/data.temperature';
import type { NativeSampleInput, NativeTimingEvidence, SampleEvidence } from '../../../../streams/native-stream';
import type { captureImportedSensorFillTimes } from '../../../utilities/imported-sensor-fill-times';
import type { retainImportedSourceEvidence } from '../../../utilities/imported-source-evidence';
import { isNumber, isNumberOrString } from '../../../utilities/helpers';
import { filterRRHeartRate } from '../../../utilities/rr-heart-rate';
import type { addImportedObservations, addImportedRecordedColumns } from '../import-observations';
import { parseXMLPointTime, XMLPointTime } from '../xml-native-records';
import { SuuntoSampleMapper, SuuntoJSONRecord, SuuntoJSONValue } from './suunto-sample-mapper';

interface SourceRecord {
  sample: SuuntoJSONRecord;
  timing: XMLPointTime;
  sourceRecordId: number;
  sourceSnapshotId: number;
  sourceClock?: XMLPointTime;
}

interface Recording {
  times: number[];
  values: (number | null)[];
  invalid: boolean[];
  evidence: SampleEvidence[];
  sourceId: string;
  hasValid: boolean;
  hasZero: boolean;
}

interface Reading {
  value: number | null;
  validity: 'valid' | 'invalid' | 'missing';
}

const mappings = new Map(SuuntoSampleMapper.map(mapping => [mapping.sampleField, mapping]));

const nonnegativeTypes = new Set([
  DataHeartRate.type,
  DataPower.type,
  DataSpeed.type,
  DataDistance.type,
  DataCadence.type,
  DataEHPE.type,
  DataEVPE.type,
  DataNumberOfSatellites.type
]);

const present = (sample: SuuntoJSONRecord, key: string) => Object.prototype.hasOwnProperty.call(sample, key);

function pointTime(raw: SuuntoJSONValue | undefined) {
  return parseXMLPointTime(
    isNumberOrString(raw) && String(raw) === raw && String(raw).trim() ? String(raw) : undefined
  );
}

function compareTime(a: XMLPointTime, b: XMLPointTime): number {
  return a.timestamp - b.timestamp || a.fraction - b.fraction;
}

/** Compare the complete supplied non-clock payload, regardless of selected metrics or object key order. */
function isJSONRecord(value: SuuntoJSONValue | undefined): value is SuuntoJSONRecord {
  return value !== null && value !== undefined && Object(value) === value && !Array.isArray(value);
}

function canonical(value: SuuntoJSONValue): SuuntoJSONValue {
  if (Array.isArray(value)) return value.map(canonical);

  if (isJSONRecord(value))
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map(key => [key, canonical(value[key])])
    );

  return value;
}

export function readSuuntoRecords(samples: SuuntoJSONRecord[]): SourceRecord[] {
  const records: SourceRecord[] = [];
  const snapshots = new Map<string, number>();

  for (let sourceRecordId = 0; sourceRecordId < samples.length; sourceRecordId++) {
    const sample = samples[sourceRecordId];
    const timing = pointTime(sample.TimeISO8601);

    if (!timing) continue;

    const payload = Object.fromEntries(
      Object.entries(sample).filter(([key]) => key !== 'TimeISO8601' && key !== 'UTC' && key !== 'Time')
    );

    const key = JSON.stringify(canonical(payload));
    const sourceSnapshotId = snapshots.get(key) ?? sourceRecordId;
    snapshots.set(key, sourceSnapshotId);
    records.push({ sample, timing, sourceRecordId, sourceSnapshotId, sourceClock: pointTime(sample.UTC) });
  }

  return records;
}

/** An ordinary shared boundary point belongs to the later leg. The final stop is inclusive. */
export function selectSuuntoRecords(
  records: readonly SourceRecord[],
  activity: ActivityInterface,
  rawStart?: string,
  rawNext?: string,
  rawStop?: string
): SourceRecord[] {
  const start = pointTime(rawStart) ?? { timestamp: +activity.startDate, fraction: 0 };
  const following = pointTime(rawNext);
  const stop = pointTime(rawStop);

  return records.filter(
    ({ timing }) =>
      compareTime(timing, start) >= 0 &&
      (following
        ? compareTime(timing, following) < 0
        : stop
          ? compareTime(timing, stop) <= 0
          : timing.timestamp <= +activity.endDate)
  );
}

/** Explicit pause evidence only, without inference from totals or recording gaps. */
export function suuntoPauseRanges(
  records: readonly SourceRecord[],
  activity: ActivityInterface,
  conflicting: boolean
): NativeTimingEvidence['discontinuities'] {
  if (conflicting) return undefined;

  const start = +activity.startDate,
    duration = +activity.endDate - start;

  const events: { time: number; paused: boolean }[] = [];

  for (const { sample, timing } of records) {
    if (!Array.isArray(sample.Events)) continue;

    for (const event of sample.Events) {
      if (!isJSONRecord(event) || !isJSONRecord(event.Pause)) continue;
      const state = event.Pause.State;

      if (state === true || state === false)
        events.push({ time: timing.timestamp - start + timing.fraction, paused: state });
    }
  }

  events.sort((a, b) => a.time - b.time);
  const pauses: { start: number; end: number }[] = [];
  let pausedAt: number | undefined;

  for (const { time, paused } of events) {
    if (time > duration) break;

    if (paused) pausedAt ??= Math.max(0, time);
    else if (pausedAt !== undefined) {
      if (time >= pausedAt) pauses.push({ start: pausedAt, end: time });
      pausedAt = undefined;
    }
  }

  if (pausedAt !== undefined) pauses.push({ start: pausedAt, end: duration });

  return pauses.length ? pauses : undefined;
}

/** The existing causal filter and >10 plausible interval threshold establish the compatibility HR source. */
export function deriveSuuntoHeartRate(
  duration: number,
  intervals: number[],
  sampleTimes: number[]
): NativeSampleInput[] {
  if (!Number.isFinite(duration) || duration <= 0) return [];

  const filtered = filterRRHeartRate(
    intervals.map((interval, index) => ({ interval, time: sampleTimes[index] })),
    duration
  );

  const samples: NativeSampleInput[] = [];
  let plausible = 0;

  for (const sample of filtered) {
    if (sample.heartRate === null) continue;
    const interval = Math.round(sample.interval);

    if (interval >= 250 && interval <= 2000) plausible++;
    samples.push({ time: sample.time, value: (sample.heartRate / 60) * 60, origin: 'ibi-derived' });
  }

  return plausible > 10 ? samples : [];
}

function numericReading(
  raw: SuuntoJSONValue | undefined,
  convert: (value: number) => number = Number,
  valid?: (value: SuuntoJSONValue) => boolean,
  minimum = -Infinity
): Reading {
  if (raw === null || raw === undefined || (isNumberOrString(raw) && !String(raw).trim()))
    return { value: null, validity: 'missing' };
  const value = isNumberOrString(raw) ? convert(Number(raw)) : NaN;

  return {
    value: Number.isFinite(value) ? value : null,
    validity: Number.isFinite(value) && value >= minimum && (!valid || valid(raw!)) ? 'valid' : 'invalid'
  };
}

function add(
  recordings: Map<string, Recording>,
  type: string,
  sourceId: string,
  time: number,
  sample: Reading,
  evidence: SampleEvidence
): void {
  let recording = recordings.get(type);

  if (!recording)
    recordings.set(
      type,
      (recording = { times: [], values: [], invalid: [], evidence: [], sourceId, hasValid: false, hasZero: false })
    );
  const index = recording.times.length;
  recording.times.push(time);
  recording.values.push(sample.value);

  if (sample.validity === 'invalid') recording.invalid[index] = true;
  recording.evidence.push(evidence);
  recording.hasValid ||= sample.validity === 'valid';
  recording.hasZero ||= type === DataHeartRate.type && sample.value === 0;
}

function coordinatePair(
  sample: SuuntoJSONRecord,
  latKey: string,
  lonKey: string,
  convert: (value: number) => number,
  validateRange: boolean,
  fix?: string | number
) {
  if (!present(sample, latKey) && !present(sample, lonKey)) return undefined;

  const lat = numericReading(sample[latKey], convert),
    lon = numericReading(sample[lonKey], convert);

  const bothMissing = lat.validity === 'missing' && lon.validity === 'missing';

  const valid =
    lat.validity === 'valid' &&
    lon.validity === 'valid' &&
    (!validateRange || (Math.abs(lat.value!) <= 90 && Math.abs(lon.value!) <= 180)) &&
    String(fix).toLowerCase() !== 'none';

  const validity = bothMissing ? 'missing' : valid ? 'valid' : 'invalid';

  return [
    { value: lat.value, validity },
    { value: lon.value, validity }
  ] satisfies Reading[];
}

function qualityOf(sample: SuuntoJSONRecord): SampleEvidence['coordinateQuality'] {
  const quality = (name: string) => {
    const reading = numericReading(sample[name], Number, undefined, 0);

    return reading.validity === 'valid' ? reading.value! : undefined;
  };

  const satellites = quality('NumberOfSatellites');
  const fix = sample.GPSFix ?? sample.Fix;

  const evidence = {
    horizontalAccuracy: quality('EHPE'),
    verticalAccuracy: quality('EVPE'),
    hdop: quality('HDOP'),
    vdop: quality('VDOP'),
    pdop: quality('PDOP'),
    satellites: Number.isInteger(satellites) ? satellites : undefined,
    fix: isNumber(fix) ? Number(fix) : isNumberOrString(fix) ? String(fix) : undefined
  };

  return Object.values(evidence).some(value => value !== undefined) ? evidence : undefined;
}

/** Capture each independently supplied field before projection. Only requested types receive native columns. */
export function addSuuntoNativeStreams(
  activity: ActivityInterface,
  records: readonly SourceRecord[],
  pauses: NativeTimingEvidence['discontinuities'],
  derivedHR: readonly NativeSampleInput[],
  allowed: ReadonlySet<string> | undefined,
  attach: typeof addImportedRecordedColumns,
  attachDerived: typeof addImportedObservations,
  retain: typeof retainImportedSourceEvidence,
  captureFillTimes: typeof captureImportedSensorFillTimes
): void {
  const recordings = new Map<string, Recording>();
  const rawPositions = new Map<string, Recording>();
  const eligibleTimes: Date[] = [];

  const start = +activity.startDate,
    projectionEnd = +activity.endDate - start + 1;

  const precision = records[0]?.timing.precisionMs;
  const commonPrecision = records.every(record => record.timing.precisionMs === precision) ? precision : undefined;
  const include = (type: string) => !allowed || allowed.has(type);
  const overrideHR = derivedHR.length > 0;

  for (const { sample, timing, sourceRecordId, sourceSnapshotId, sourceClock } of records) {
    const time = timing.timestamp - start + timing.fraction;

    const evidence: SampleEvidence = {
      sourceRecordId,
      sourceSnapshotId,
      sourceClockTimeMs: sourceClock ? sourceClock.timestamp - start + sourceClock.fraction : undefined,
      precisionMs: commonPrecision === undefined ? timing.precisionMs : undefined
    };

    const quality = qualityOf(sample);

    const coordinates = coordinatePair(
      sample,
      'Latitude',
      'Longitude',
      value => value * (180 / Math.PI),
      true,
      quality?.fix
    );

    const gpsRaw = coordinatePair(sample, 'GPSLatitude', 'GPSLongitude', Number, false, quality?.fix);
    const positionEvidence = quality ? { ...evidence, coordinateQuality: quality } : evidence;
    let eligible = false;

    for (const [index, type] of [DataLatitudeDegrees.type, DataLongitudeDegrees.type].entries()) {
      const field = index === 0 ? 'Latitude' : 'Longitude';
      const coordinate = coordinates?.[index];
      eligible ||= coordinate?.validity === 'valid';

      if (!include(type)) continue;

      if (coordinate) add(recordings, type, `suunto:${field}`, time, coordinate, positionEvidence);
      else if (quality)
        add(
          recordings,
          type,
          `suunto:${field}`,
          time,
          { value: null, validity: 'missing' },
          { ...positionEvidence, sourceId: 'suunto:coordinate-quality' }
        );
      // GPS-prefixed values have independent source ownership. Retain the supplied
      // numeric pairs as raw detached fields without guessing their units or replacing Latitude/Longitude.

      if (gpsRaw) add(rawPositions, `suunto:GPS${field}`, `suunto:GPS${field}`, time, gpsRaw[index], positionEvidence);
    }

    for (const [field, raw] of Object.entries(sample)) {
      const mapping = mappings.get(field);

      if (!mapping || field === 'Latitude' || field === 'Longitude') continue;
      const type = mapping.dataType;

      const reading = numericReading(
        raw,
        mapping.convertSampleValue,
        mapping.isSampleValueValid,
        nonnegativeTypes.has(type) ? 0 : -Infinity
      );

      if (
        (type === DataHeartRate.type && reading.value === 0) ||
        (type === DataTemperature.type && reading.value === -273.15)
      )
        reading.validity = 'invalid';

      if (!overrideHR || type !== DataHeartRate.type)
        eligible ||= reading.validity === 'valid' || (type === DataHeartRate.type && reading.value === 0);

      if (include(type)) add(recordings, type, `suunto:${field}`, time, reading, evidence);
    }

    if (eligible) eligibleTimes.push(new Date(timing.timestamp));
  }

  for (const { dataType } of SuuntoSampleMapper) {
    const recording = recordings.get(dataType);

    if (!recording) continue;

    const timing: NativeTimingEvidence = {
      sourceId: recording.sourceId,
      timestampPrecisionMs: commonPrecision,
      discontinuities: pauses
    };

    const type =
      dataType === DataCadence.type && ActivityTypesHelper.usesStrokeRate(activity.type)
        ? DataStrokeRate.type
        : dataType;

    if ((overrideHR && type === DataHeartRate.type) || (!recording.hasValid && !recording.hasZero)) {
      retain(activity, type, recording, timing);
      continue;
    }

    const stream = attach(activity, type, recording, timing, undefined, false, projectionEnd);

    if (stream && recording.hasZero) {
      const projection = stream.getUnfilteredData().slice();
      stream.forEachSample((value, time, _id, validity) => {
        if (validity !== 'missing' && time >= 0 && time < projectionEnd)
          projection[Math.round(time / 1000)] = validity === 'valid' || value === 0 ? value : null;
      });
      stream.setCompatibilityTransform(projection);
    }
  }

  for (const [type, recording] of rawPositions)
    retain(activity, type, recording, {
      sourceId: recording.sourceId,
      timestampPrecisionMs: commonPrecision,
      discontinuities: pauses
    });

  if (overrideHR) {
    if (include(DataHeartRate.type))
      attachDerived(
        activity,
        DataHeartRate.type,
        [...derivedHR],
        { sourceId: 'suunto:RR:heart-rate', discontinuities: pauses },
        undefined,
        undefined,
        projectionEnd
      );

    for (const sample of derivedHR) eligibleTimes.push(new Date(start + sample.time));
  }

  captureFillTimes(activity, eligibleTimes);
}
