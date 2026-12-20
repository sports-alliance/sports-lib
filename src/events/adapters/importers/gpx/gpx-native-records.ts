import type { ActivityInterface } from '../../../../activities/activity.interface';
import { DataHeartRate } from '../../../../data/data.heart-rate';
import { DataLatitudeDegrees } from '../../../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../../../data/data.longitude-degrees';
import { DataPower } from '../../../../data/data.power';
import { ParsingEventLibError } from '../../../../errors/parsing-event-lib.error';
import type { NativeTimingEvidence, SampleEvidence } from '../../../../streams/native-stream';
import { isNumberOrString } from '../../../utilities/helpers';
import type { captureImportedSensorFillTimes } from '../../../utilities/imported-sensor-fill-times';
import type { retainImportedSourceEvidence } from '../../../utilities/imported-source-evidence';
import type { addImportedRecordedColumns } from '../import-observations';
import { coordinates, GPXObservation, GPXSampleMapper } from './importer.gpx.mapper';
import { GPX_POINT_EVIDENCE } from './gx-parser';
import type { GPXPointEvidence } from './gpx-point-evidence';

export { createGPXPointEvidenceReader } from './gpx-point-evidence';

interface GPXPoint {
  sample: any;
  timestamp: number;
  fraction: number;
  precisionMs?: number;
  segment: number;
}

interface GPXPointTiming {
  segmentId?: number;
  precisionMs?: number;
}

interface GPXRecording {
  sourceId: string;
  times: number[];
  values: (number | null)[];
  invalid: boolean[];
  evidence: (SampleEvidence | undefined)[];
  hasValid: boolean;
  hasHeartRateZero: boolean;
  pointOrder?: number[];
  fieldOrder?: number[];
}

function pointTime(sample: any, segment: number): GPXPoint {
  const raw = Array.isArray(sample.time) ? sample.time[0] : undefined;
  const value = isNumberOrString(raw) ? String(raw) : undefined;
  const unixMilliseconds = value !== undefined && /^\d{13}$/.test(value);
  const timestamp = value === undefined ? NaN : unixMilliseconds ? Number(value) : Date.parse(value);

  if (!Number.isFinite(timestamp)) throw new ParsingEventLibError('GPX track points contain invalid timestamps');
  // Date retains the milliseconds used by legacy activity dates. Keep the remaining decimal fraction separately
  // so an epoch-sized number cannot round away genuine sub-millisecond source precision.
  const match = value !== undefined ? /[T ]\d{2}:\d{2}:\d{2}(?:\.(\d+))?(?:Z|[+-]\d{2}:?\d{2})?$/i.exec(value) : null;
  const digits = match?.[1] ?? '';
  const fraction = digits.length > 3 ? Number(`0.${digits.slice(3)}`) : 0;
  const precisionMs = unixMilliseconds ? 1 : match ? 10 ** (3 - digits.length) : undefined;

  return { sample, timestamp, fraction, precisionMs: precisionMs && Number.isFinite(precisionMs) ? precisionMs : undefined, segment };
}

function append(recordings: Map<string, GPXRecording>, type: string, observation: GPXObservation, time: number, evidence: SampleEvidence, pointPosition?: number, keepOrder = false): void {
  let recording = recordings.get(type);

  if (!recording) {
    recording = { sourceId: observation.sourceId, times: [], values: [], invalid: [], evidence: [], hasValid: false, hasHeartRateZero: false };
    recordings.set(type, recording);
  }

  const index = recording.values.length;
  const { value, validity, sourceId } = observation;
  recording.hasValid ||= validity === 'valid';
  recording.hasHeartRateZero ||= type === DataHeartRate.type && value === 0;

  if (validity === 'invalid') recording.invalid[index] = true;

  if (sourceId !== recording.sourceId || evidence.segmentId !== undefined || evidence.precisionMs !== undefined || evidence.coordinateQuality) {
    recording.evidence[index] = { ...evidence, sourceId: sourceId === recording.sourceId ? undefined : sourceId };
  }

  recording.times.push(time);
  recording.values.push(value);

  if (pointPosition !== undefined && (keepOrder || !recording.hasValid && !recording.hasHeartRateZero)) {
    (recording.pointOrder ??= []).push(pointPosition);
    (recording.fieldOrder ??= []).push(observation.ordinal ?? 0);
  } else if (recording.pointOrder) {
    recording.pointOrder = undefined;
    recording.fieldOrder = undefined;
  }
}

/** If no primary stream is usable, retain all eligible field readings in original point and field order. */
function mergeDetached(primary: GPXRecording, suppressed: GPXRecording) {
  const rows = [...primary.times.map((_, index) => ({ recording: primary, index })),
    ...suppressed.times.map((_, index) => ({ recording: suppressed, index }))];

  rows.sort((a, b) => a.recording.pointOrder![a.index] - b.recording.pointOrder![b.index] ||
    a.recording.fieldOrder![a.index] - b.recording.fieldOrder![b.index]);
  const ordered = { times: new Array<number>(), values: new Array<number | null>(), invalid: new Array<boolean>(), evidence: new Array<SampleEvidence | undefined>() };

  for (const { recording, index } of rows) {
    ordered.times.push(recording.times[index]);
    ordered.values.push(recording.values[index]);
    ordered.invalid.push(recording.invalid[index]);
    const evidence = recording.evidence[index];
    const sourceId = evidence?.sourceId ?? recording.sourceId;
    ordered.evidence.push(sourceId === primary.sourceId ? evidence : { ...evidence, sourceId });
  }

  return ordered;
}

interface GPXTrack {
  points: GPXPoint[];
  first: number;
  last: number;
  multipleSegments: boolean;
}

export function readGPXTrack(track: any): GPXTrack | undefined {
  const points: GPXPoint[] = [];
  let first = Infinity, last = -Infinity;

  for (let segment = 0; segment < (track.trkseg?.length ?? 0); segment++) {
    for (const sample of track.trkseg[segment].trkpt ?? []) {
      if (!sample.time) continue;
      const point = pointTime(sample, segment);
      first = Math.min(first, point.timestamp);
      last = Math.max(last, point.timestamp);
      points.push(point);
    }
  }

  return points.length ? { points, first, last, multipleSegments: track.trkseg.length > 1 } : undefined;
}

/** Attach selected native recordings without pulling the activity/calculation runtime into other lazy consumers. */
export function addGPXRecordedStreams(activity: ActivityInterface, source: GPXTrack, allowedTypes: ReadonlySet<string> | undefined,
  attach: typeof addImportedRecordedColumns, retain: typeof retainImportedSourceEvidence, captureFillTimes: typeof captureImportedSensorFillTimes): void {
  const { points, first, multipleSegments } = source;
  const segments = new Map<number, { start: number; end: number }>();
  const recordings = new Map<string, GPXRecording>();
  const suppressed = new Map<string, GPXRecording>();
  const firstPrecision = points[0].precisionMs;
  const commonPrecision = points.every(point => point.precisionMs === firstPrecision) ? firstPrecision : undefined;
  const eligibleTimes: Date[] = [];
  let hasPower = false;

  // Source order is retained until the common attachment path assigns recording identities and sorts by timestamp.
  for (let pointIndex = 0; pointIndex < points.length; pointIndex++) {
    const { sample, timestamp, fraction, precisionMs, segment } = points[pointIndex];
    const time = timestamp - first + fraction;
    const bounds = segments.get(segment);

    if (bounds) {
      bounds.start = Math.min(bounds.start, time);
      bounds.end = Math.max(bounds.end, time);
    } else segments.set(segment, { start: time, end: time });

    const sampleEvidence: GPXPointTiming = {};

    if (multipleSegments) sampleEvidence.segmentId = segment;

    if (commonPrecision === undefined && precisionMs !== undefined) sampleEvidence.precisionMs = precisionMs;

    const position = coordinates(sample);
    const pointEvidence: GPXPointEvidence | undefined = sample[GPX_POINT_EVIDENCE];
    const quality = pointEvidence?.quality;
    const positionEvidence = quality ? { ...sampleEvidence, coordinateQuality: quality } : sampleEvidence;
    let eligible = false;

    for (const mapping of GPXSampleMapper) {
      const type = mapping.dataType;
      const latitude = type === DataLatitudeDegrees.type, longitude = type === DataLongitudeDegrees.type;
      const supplied = latitude ? position?.latitude : longitude ? position?.longitude : mapping.getObservations(sample);
      const observation = Array.isArray(supplied) ? supplied[0] : supplied;

      if (!observation) continue;
      eligible ||= observation.validity === 'valid' || type === DataHeartRate.type && observation.value === 0;
      hasPower ||= type === DataPower.type && observation.validity === 'valid';

      if (allowedTypes && !allowedTypes.has(type)) continue;
      append(recordings, type, observation, time, latitude || longitude ? positionEvidence : sampleEvidence, mapping.hasAliases ? pointIndex : undefined);

      if (Array.isArray(supplied)) {
        const ordered = supplied.slice(1).sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0));

        for (const alternative of ordered) append(suppressed, type, alternative, time, sampleEvidence, pointIndex, true);
      }
    }

    if (eligible) eligibleTimes.push(new Date(timestamp));
  }

  const discontinuities: { start: number; end: number }[] = [];
  let previous: { start: number; end: number } | undefined;

  for (const bounds of segments.values()) {
    if (previous) discontinuities.push({ start: Math.min(previous.end, bounds.start), end: bounds.start });
    previous = bounds;
  }

  for (const { dataType } of GPXSampleMapper) {
    const recording = recordings.get(dataType);

    if (!recording) continue;

    const timing: NativeTimingEvidence = { sourceId: recording.sourceId, timestampPrecisionMs: commonPrecision,
      discontinuities: discontinuities.length ? discontinuities : undefined };

    const alternative = suppressed.get(dataType);

    if (!recording.hasValid && !recording.hasHeartRateZero) {
      retain(activity, dataType, alternative ? mergeDetached(recording, alternative) : recording, timing);
      continue;
    }

    if (alternative) retain(activity, dataType, alternative, { ...timing, sourceId: alternative.sourceId });
    const stream = attach(activity, dataType, recording, timing);
    // HR zero remains a visible compatibility dropout marker and an invalid native observation.

    if (stream && recording.hasHeartRateZero) {
      const projection = stream.getUnfilteredData().slice();
      stream.forEachSample((value, time, _id, validity) => {
        if (validity !== 'missing') projection[Math.round(time / 1000)] = validity === 'valid' || value === 0 ? value : null;
      });
      stream.setCompatibilityTransform(projection);
    }
  }

  captureFillTimes(activity, hasPower ? points.map(point => new Date(point.timestamp)) : eligibleTimes);
}
