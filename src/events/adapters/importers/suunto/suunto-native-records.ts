import type { ImportedHeartRateBoundary } from '../../../../activities/activity-editing';
import type { ActivityInterface } from '../../../../activities/activity.interface';
import { ActivityTypesHelper } from '../../../../activities/activity.types';
import { DataAltitude } from '../../../../data/data.altitude';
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
import { deriveSuuntoHeartRate } from '../../../utilities/rr-heart-rate';
import { importedSourceEvidence, retainImportedNativeSamples } from '../../../utilities/imported-source-evidence';
import { replaceImportedHeartRateFillTimes } from '../../../utilities/imported-sensor-fill-times';
import { isInternalStream, isRawIBI } from '../../../../streams/stream-views';
import { DataIBI } from '../../../../data/data.ibi';
import { collectRRIntervals, isRRIntervalInBounds } from '../../../utilities/rr-timing';
import type { RRIntervalSample } from '../../../utilities/rr-analysis';
import { Stream } from '../../../../streams/stream';
import type { addImportedObservations, addImportedRecordedColumns } from '../import-observations';
import { parseXMLPointTime, XMLPointTime } from '../xml-native-records';
import type { SuuntoSampleMapper } from './importer.suunto.json';
import { suuntoActivityBounds } from './suunto-timing';

import { isJSONRecord } from './suunto-source-values';
import type { SuuntoJSONValue, SuuntoJSONRecord, SuuntoSourceRecord } from './suunto-source-values';

export type { SuuntoJSONValue, SuuntoJSONRecord } from './suunto-source-values';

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

export function readSuuntoRecords(samples: SuuntoJSONRecord[], sourceRecords?: readonly SuuntoSourceRecord[]): SourceRecord[] {
  const records: SourceRecord[] = [];
  const snapshots = new Map<string, number>();

  if (sourceRecords && (sourceRecords.length !== samples.length || new Set(sourceRecords.map(record => record.sourceRecordId)).size !== samples.length ||
    sourceRecords.some(record => !Number.isSafeInteger(record.sourceRecordId) || record.sourceRecordId < 0 ||
      record.precisionMs !== undefined && (!Number.isFinite(record.precisionMs) || record.precisionMs <= 0)))) throw new RangeError('Invalid adapter source record identities');

  for (let index = 0; index < samples.length; index++) {
    const sample = samples[index];
    const source = sourceRecords?.[index];
    const sourceRecordId = source?.sourceRecordId ?? index;
    const timing = pointTime(sample.TimeISO8601);

    if (!timing) continue;

    if (source?.precisionMs !== undefined) timing.precisionMs = source.precisionMs;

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
export function selectSuuntoRecords(records: readonly SourceRecord[], activity: ActivityInterface, rawStart?: string, rawNext?: string, rawStop?: string, fallbackDuration?: number) {
  const start = pointTime(rawStart) ?? { timestamp: +activity.startDate, fraction: 0 };
  const following = pointTime(rawNext);
  const stop = pointTime(rawStop);
  const owned: SourceRecord[] = [], terminal: SourceRecord[] = [];
  const fallbackEnd = start.timestamp - +activity.startDate + start.fraction + (fallbackDuration ?? 0);

  for (const record of records) {
    const { timing } = record;

    if (compareTime(timing, start) < 0) continue;

    if (following) {
      const order = compareTime(timing, following);

      if (order < 0) owned.push(record);
      else if (order === 0) terminal.push(record);
    } else if (stop ? compareTime(timing, stop) <= 0 : Number.isFinite(fallbackDuration)
      ? timing.timestamp - +activity.startDate + timing.fraction <= fallbackEnd : timing.timestamp <= +activity.endDate) owned.push(record);
  }

  return { owned, terminal };
}

function relativeTime(raw: SuuntoJSONValue | undefined, origin: number, fallback: number): number {
  const time = pointTime(raw);

  return time ? time.timestamp - origin + time.fraction : fallback - origin;
}

/** Work on a small relative clock so the header's sub-millisecond digits survive beat accumulation. */
type SuuntoRRBatch = Parameters<typeof collectRRIntervals>[0][number] & { sourceTimeISO8601?: string };

export function readSuuntoRRIntervals(data: readonly SuuntoJSONValue[], batches: readonly SuuntoRRBatch[] | undefined,
  rawHeader: SuuntoJSONValue | undefined, origin: number): RRIntervalSample[] {
  const anchor = relativeTime(rawHeader, origin, origin);

  const relative = batches?.map(batch => {
    const source = pointTime(batch.sourceTimeISO8601);
    const time = source ? source.timestamp - origin + source.fraction : batch.time !== null && Number.isFinite(batch.time) ? batch.time - origin : null;

    const fraction = batch.sourceTimeISO8601 && /[T ]\d{2}:\d{2}:\d{2}\.(\d+)(?:Z|[+-]\d{2}:?\d{2})?$/i.exec(batch.sourceTimeISO8601)?.[1];
    const sourceClock = source ? { milliseconds: source.timestamp - origin, fractionDigits: fraction?.slice(3) ?? '' } : undefined;

    return { time, intervals: batch.intervals, sourceClock };
  });

  return collectRRIntervals(relative ?? [{ time: anchor, intervals: data }], anchor);
}

/** Timestamp-only invalid beats have one owner. Positive intervals retain overlapping coverage. */
export function selectSuuntoRR(recorded: readonly RRIntervalSample[] | undefined, activity: ActivityInterface, origin: number,
  rawStart: string | undefined, rawEnd: string | undefined, final: boolean, derive: boolean, fallbackDuration?: number) {
  const activityOrigin = +activity.startDate;
  const dateOffset = activityOrigin - origin;
  const { start: localStart, end: localEnd } = suuntoActivityBounds(activityOrigin, +activity.endDate, rawStart, rawEnd, fallbackDuration);
  const start = dateOffset + localStart, end = dateOffset + localEnd;
  const selected = recorded?.filter(sample => isRRIntervalInBounds(sample, start, end, final)) ?? [];
  const ibiData = selected.map(sample => sample.interval);
  const sampleTimes = selected.map(sample => sample.time - dateOffset);
  const derived = derive ? deriveSuuntoHeartRate(localEnd - localStart, ibiData, selected.map(sample => sample.time - start), localStart) : [];

  return { ibiData, sampleTimes, derived, activityBounds: { start: localStart, end: localEnd } };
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

function boundaryDisplay(stream: Stream, type: string, index: number, eligible: boolean, reading?: Reading): void {
  const fill = type === DataAltitude.type || type === DataHeartRate.type || type === DataCadence.type || type === DataStrokeRate.type;
  const value = reading?.validity === 'valid' || type === DataHeartRate.type && reading?.value === 0 ? reading.value : null;

  if (reading && (!fill || value !== null || !eligible)) {
    stream.setBoundaryDisplay(index, value);

    return;
  }

  if (!fill || !eligible) return;
  const source = stream.getUnfilledCompatibilityData();

  for (let position = Math.min(index, source.length - 1); position >= 0; position--) {
    if (Number.isFinite(source[position])) {
      stream.setBoundaryDisplay(index, source[position]);

      return;
    }
  }
}

function projectInvalidZero(stream: Stream, projectionEnd: number): void {
  const projection = stream.getUnfilteredData().slice();
  stream.forEachSample((value, time, _id, validity) => {
    if (validity !== 'missing' && time >= 0 && time < projectionEnd)
      projection[Math.round(time / 1000)] = validity === 'valid' || value === 0 ? value : null;
  });
  stream.setCompatibilityTransform(projection);
}

/** Capture each independently supplied field before projection. Only requested types receive native columns. */
export function addSuuntoNativeStreams(
  activity: ActivityInterface,
  records: readonly SourceRecord[],
  terminal: readonly SourceRecord[],
  pauses: NativeTimingEvidence['discontinuities'],
  derivedHR: readonly NativeSampleInput[],
  allowed: ReadonlySet<string> | undefined,
  sampleMappings: typeof SuuntoSampleMapper,
  attach: typeof addImportedRecordedColumns,
  attachDerived: typeof addImportedObservations,
  retain: typeof retainImportedSourceEvidence,
  captureFillTimes: typeof captureImportedSensorFillTimes
): ImportedHeartRateBoundary {
  const mappings = new Map(sampleMappings.map(mapping => [mapping.sampleField, mapping]));
  const recordings = new Map<string, Recording>();
  const rawPositions = new Map<string, Recording>();
  const eligibleTimes: Date[] = [], independentTimes: Date[] = [];
  const terminalReadings = new Map<string, Reading>();
  let terminalEligible = false, terminalIndependentEligible = false;

  const start = +activity.startDate,
    projectionEnd = +activity.endDate - start + 1;

  const precision = records[0]?.timing.precisionMs;
  const commonPrecision = records.every(record => record.timing.precisionMs === precision) ? precision : undefined;
  const include = (type: string) => !allowed || allowed.has(type);
  const overrideHR = derivedHR.length > 0;

  for (let ordinal = 0; ordinal < records.length + terminal.length; ordinal++) {
    const displayOnly = ordinal >= records.length;
    const { sample, timing, sourceRecordId, sourceSnapshotId, sourceClock } = displayOnly ? terminal[ordinal - records.length] : records[ordinal];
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
    let eligible = false, heartRateEligible = false;

    for (const [index, type] of [DataLatitudeDegrees.type, DataLongitudeDegrees.type].entries()) {
      const field = index === 0 ? 'Latitude' : 'Longitude';
      const coordinate = coordinates?.[index];
      eligible ||= coordinate?.validity === 'valid';

      if (!include(type)) continue;

      if (displayOnly) {
        if (coordinate && coordinate.validity !== 'missing') terminalReadings.set(type, coordinate);
        continue;
      }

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

      if (type === DataHeartRate.type) heartRateEligible ||= reading.validity === 'valid' || reading.value === 0;
      else eligible ||= reading.validity === 'valid';

      if (!include(type)) continue;

      if (displayOnly) {
        if (reading.validity !== 'missing') terminalReadings.set(type, reading);
      } else add(recordings, type, `suunto:${field}`, time, reading, evidence);
    }

    const selectedEligible = eligible || !overrideHR && heartRateEligible;

    if (displayOnly) {
      terminalEligible ||= selectedEligible;
      terminalIndependentEligible ||= eligible;
    } else if (selectedEligible) {
      const timestamp = new Date(timing.timestamp);
      eligibleTimes.push(timestamp);

      if (eligible) independentTimes.push(timestamp);
    }
  }

  const terminalTime = terminal[0]?.timing;
  const terminalIndex = terminalTime ? Math.round((terminalTime.timestamp - start + terminalTime.fraction) / 1000) : -1;

  for (const { dataType, sampleField } of sampleMappings) {
    const recording = recordings.get(dataType);
    const closing = terminalReadings.get(dataType);
    const displayAvailable = closing?.validity === 'valid' || dataType === DataHeartRate.type && closing?.value === 0;

    if (!recording && !displayAvailable) continue;

    const timing: NativeTimingEvidence = {
      sourceId: recording?.sourceId ?? `suunto:${sampleField}`,
      timestampPrecisionMs: commonPrecision,
      discontinuities: pauses
    };

    const type = dataType === DataCadence.type && ActivityTypesHelper.usesStrokeRate(activity.type) ? DataStrokeRate.type : dataType;

    const owned = recording?.hasValid || recording?.hasZero ? recording : undefined;

    if (recording && (overrideHR && type === DataHeartRate.type || !owned)) retain(activity, type, recording, timing);

    if (overrideHR && type === DataHeartRate.type || !owned && !displayAvailable) continue;

    const stream = attach(activity, type, owned ?? { times: [], values: [] }, timing, undefined, false, projectionEnd, displayAvailable);

    if (!stream) continue;

    if (recording?.hasZero) projectInvalidZero(stream, projectionEnd);

    if (terminalIndex >= 0) boundaryDisplay(stream, type, terminalIndex, terminalEligible, closing);
  }

  for (const [type, recording] of rawPositions)
    retain(activity, type, recording, {
      sourceId: recording.sourceId,
      timestampPrecisionMs: commonPrecision,
      discontinuities: pauses
    });

  if (overrideHR) {
    if (include(DataHeartRate.type)) {
      const derivedStream = attachDerived(
        activity,
        DataHeartRate.type,
        [...derivedHR],
        { sourceId: 'suunto:RR:heart-rate', discontinuities: pauses },
        undefined,
        undefined,
        projectionEnd
      );

      if (derivedStream && terminalIndex >= 0) boundaryDisplay(derivedStream, DataHeartRate.type, terminalIndex, terminalEligible);
    }

    for (const sample of derivedHR) eligibleTimes.push(new Date(start + sample.time));
  }

  captureFillTimes(activity, eligibleTimes, false, independentTimes);

  return { time: terminalTime ? terminalTime.timestamp - start + terminalTime.fraction : undefined, index: terminalIndex, independentEligible: terminalIndependentEligible, closing: terminalReadings.get(DataHeartRate.type) };
}

export { getStats, setIntensityZones, getSettings } from './suunto-summary';

export { readSuuntoTimingSource, resolveSuuntoTiming, readSuuntoTimerWindow, suuntoActivityBounds } from './suunto-timing';

export { resolveSuuntoMultisportLaps } from './suunto-laps';

/** Reuse the importer's existing causal filter and source-selection threshold. */
export function refreshSuuntoHeartRate(activity: ActivityInterface, boundary: ImportedHeartRateBoundary): void {
  const heart = activity.getAllStreams().find(stream => stream.type === DataHeartRate.type);
  const beats = activity.getAllStreams().find(stream => stream.type === DataIBI.type);
  const detached = !beats ? importedSourceEvidence(activity, DataIBI.type) : undefined;
  const source = beats && isInternalStream(beats) ? beats.getNativeTimingEvidence() : detached?.timing;
  const bounds = source?.activityBounds ?? { start: 0, end: +activity.endDate - +activity.startDate };
  const samples = beats && isRawIBI(beats) && isInternalStream(beats) ? beats.getSamples() : detached?.samples ?? [];

  const derived = deriveSuuntoHeartRate(bounds.end - bounds.start, samples.map(sample => sample.validity === 'valid' ? sample.value ?? NaN : NaN),
    samples.map(sample => sample.time - bounds.start), bounds.start);

  const length = Math.ceil((+activity.endDate - +activity.startDate) / 1000) + 1;
  const projectionEnd = +activity.endDate - +activity.startDate + 1;

  let selected = heart && isInternalStream(heart) ? heart : undefined;

  if (derived.length) {
    if (selected) {
      const recorded = selected.getSamples();

      if (recorded.length) retainImportedNativeSamples(activity, DataHeartRate.type, recorded, selected.getNativeTimingEvidence());
      activity.removeStream(selected);
    }

    selected = Stream.fromImportedSamples(DataHeartRate.type, derived, { sourceId: 'suunto:RR:heart-rate', discontinuities: source?.discontinuities }, length, undefined, undefined, projectionEnd);

    if (boundary.index >= 0) boundaryDisplay(selected, DataHeartRate.type, boundary.index, boundary.independentEligible);
    activity.addStream(selected);
  } else if (!selected) {
    const prior = importedSourceEvidence(activity, DataHeartRate.type);
    const recorded = prior?.samples.some(sample => sample.validity === 'valid' || sample.value === 0) ? prior.samples : [];
    const closingAvailable = boundary.closing?.validity === 'valid' || boundary.closing?.value === 0;

    if (recorded.length || closingAvailable) {
      selected = Stream.fromImportedSamples(DataHeartRate.type, recorded, prior?.timing ?? { sourceId: 'suunto:HR', discontinuities: source?.discontinuities }, length, undefined, undefined, projectionEnd);

      if (recorded.some(sample => sample.value === 0)) projectInvalidZero(selected, projectionEnd);

      if (boundary.index >= 0) boundaryDisplay(selected, DataHeartRate.type, boundary.index, boundary.independentEligible || closingAvailable, boundary.closing);
      activity.addStream(selected);
    }
  }

  const times = selected?.getSamples().filter(sample => sample.validity === 'valid' || sample.value === 0)
    .map(sample => new Date(+activity.startDate + sample.time)) ?? [];

  replaceImportedHeartRateFillTimes(activity, times);
}
