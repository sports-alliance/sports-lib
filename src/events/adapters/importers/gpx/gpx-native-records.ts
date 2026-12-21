import { setRecordingTimeline } from '../../../../activities/activity-recording-timeline';
import type { ActivityInterface } from '../../../../activities/activity.interface';
import { DataHeartRate } from '../../../../data/data.heart-rate';
import { DataLatitudeDegrees } from '../../../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../../../data/data.longitude-degrees';
import { DataPower } from '../../../../data/data.power';
import { DataSpeed } from '../../../../data/data.speed';
import { ParsingEventLibError } from '../../../../errors/parsing-event-lib.error';
import type { NativeTimingEvidence } from '../../../../streams/native-stream';
import { isNumberOrString } from '../../../utilities/helpers';
import type { captureImportedSensorFillTimes } from '../../../utilities/imported-sensor-fill-times';
import type { retainImportedSourceEvidence } from '../../../utilities/imported-source-evidence';
import type { addImportedRecordedColumns } from '../import-observations';
import { omittedMeasurements, scopedOmittedMeasurements } from '../omitted-measurement-times';
import { coordinates, GPXSampleMapper } from './importer.gpx.mapper';
import { GPX_POINT_EVIDENCE } from './gx-parser';
import type { GPXPointEvidence } from './gpx-point-evidence';
import { appendXMLObservation, mergeDetachedXMLRecordings, parseXMLPointTime, XMLRecording } from '../xml-native-records';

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

function pointTime(sample: any, segment: number): GPXPoint {
  const raw = Array.isArray(sample.time) ? sample.time[0] : undefined;
  const timing = parseXMLPointTime(isNumberOrString(raw) ? String(raw) : undefined, true);

  if (!timing) throw new ParsingEventLibError('GPX track points contain invalid timestamps');

  return { sample, segment, ...timing };
}

interface GPXTrack {
  points: GPXPoint[];
  first: number;
  last: number;
  firstFraction: number;
  lastFraction: number;
  multipleSegments: boolean;
}

export function readGPXTrack(track: any): GPXTrack | undefined {
  const points: GPXPoint[] = [];
  let first = Infinity, last = -Infinity, firstFraction = 0, lastFraction = 0;

  for (let segment = 0; segment < (track.trkseg?.length ?? 0); segment++) {
    for (const sample of track.trkseg[segment].trkpt ?? []) {
      if (!sample.time) continue;
      const point = pointTime(sample, segment);

      if (point.timestamp < first || point.timestamp === first && point.fraction < firstFraction) {
        first = point.timestamp;
        firstFraction = point.fraction;
      }

      if (point.timestamp > last || point.timestamp === last && point.fraction > lastFraction) {
        last = point.timestamp;
        lastFraction = point.fraction;
      }

      points.push(point);
    }
  }

  return points.length ? { points, first, last, firstFraction, lastFraction, multipleSegments: track.trkseg.length > 1 } : undefined;
}

/** Attach selected native recordings without pulling the activity/calculation runtime into other lazy consumers. */
export function addGPXRecordedStreams(activity: ActivityInterface, source: GPXTrack, allowedTypes: ReadonlySet<string> | undefined,
  attach: typeof addImportedRecordedColumns, retain: typeof retainImportedSourceEvidence, captureFillTimes: typeof captureImportedSensorFillTimes): void {
  const { points, first, multipleSegments } = source;

  if (source.firstFraction !== 0 || source.lastFraction !== 0)
    setRecordingTimeline(activity, { originFractionMs: 0, start: source.firstFraction, end: source.last - first + source.lastFraction });
  const segments = new Map<number, { start: number; end: number }>();
  const recordings = new Map<string, XMLRecording>();
  const suppressed = new Map<string, XMLRecording>();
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
      appendXMLObservation(recordings, type, observation, time, latitude || longitude ? positionEvidence : sampleEvidence, mapping.hasAliases ? pointIndex : undefined);

      if (Array.isArray(supplied)) {
        const ordered = supplied.slice(1).sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0));

        for (const alternative of ordered) appendXMLObservation(suppressed, type, alternative, time, sampleEvidence, pointIndex, true);
      }
    }

    if (eligible) eligibleTimes.push(new Date(timestamp));
  }

  const rowsByGroup = new Map<number, number[]>();
  const needsSourceRows = [DataPower.type, DataHeartRate.type, DataSpeed.type].some(type => recordings.get(type)?.hasValid);

  if (multipleSegments && needsSourceRows) {
    for (const point of points) {
      let rows = rowsByGroup.get(point.segment);

      if (!rows) rowsByGroup.set(point.segment, rows = []);
      rows.push(point.timestamp - first + point.fraction);
    }
  }

  const sourceRows = !multipleSegments && needsSourceRows ? points.map(point => point.timestamp - first + point.fraction) : [];
  const recordingSegments = multipleSegments ? Array.from(segments, ([id, extent]) => ({ id, ...extent })) : undefined;

  for (const { dataType } of GPXSampleMapper) {
    const recording = recordings.get(dataType);

    if (!recording) continue;

    const timing: NativeTimingEvidence = { sourceId: recording.sourceId, timestampPrecisionMs: commonPrecision,
      recordingSegments, omittedMeasurements: (dataType === DataPower.type || dataType === DataHeartRate.type || dataType === DataSpeed.type) && recording.hasValid ? multipleSegments ?
        scopedOmittedMeasurements(rowsByGroup, recording.times, recording.evidence) : omittedMeasurements(sourceRows, recording.times) : undefined };

    const alternative = suppressed.get(dataType);

    if (!recording.hasValid && !recording.hasHeartRateZero) {
      retain(activity, dataType, alternative ? mergeDetachedXMLRecordings(recording, alternative) : recording, timing);
      continue;
    }

    if (alternative) retain(activity, dataType, alternative, { ...timing, sourceId: alternative.sourceId });
    const stream = attach(activity, dataType, recording, timing);
    // HR zero remains a visible compatibility dropout marker and an invalid native observation.

    if (stream && recording.hasHeartRateZero) stream.applyHeartRateZeroProjection();
  }

  captureFillTimes(activity, hasPower ? points.map(point => new Date(point.timestamp)) : eligibleTimes);
}
