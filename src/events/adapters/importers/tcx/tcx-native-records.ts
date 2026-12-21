import type { ActivityInterface } from '../../../../activities/activity.interface';
import { ActivityTypesHelper } from '../../../../activities/activity.types';
import { DataAltitude } from '../../../../data/data.altitude';
import { DataCadence } from '../../../../data/data.cadence';
import { DataDistance } from '../../../../data/data.distance';
import { DataHeartRate } from '../../../../data/data.heart-rate';
import { DataLatitudeDegrees } from '../../../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../../../data/data.longitude-degrees';
import { DataPace } from '../../../../data/data.pace';
import { DataPower } from '../../../../data/data.power';
import { DataSpeed } from '../../../../data/data.speed';
import { DataStrokeRate } from '../../../../data/data.stroke-rate';
import type { NativeTimingEvidence, SampleEvidence } from '../../../../streams/native-stream';
import { convertSpeedToPace } from '../../../utilities/helpers';
import type { captureImportedSensorFillTimes } from '../../../utilities/imported-sensor-fill-times';
import type { retainImportedSourceEvidence } from '../../../utilities/imported-source-evidence';
import type { addImportedRecordedColumns } from '../import-observations';
import { omittedMeasurements, scopedOmittedMeasurements } from '../omitted-measurement-times';
import { appendXMLObservation, mergeDetachedXMLRecordings, parseXMLPointTime, XMLPointTime, XMLRecording } from '../xml-native-records';
import { getTCXTrackPoints, getTCXTracks, uniqueChild } from './tcx.compatibility';
import { readTCXPoint } from './importer.tcx.mapper';

export { findTCXSpeed, hasCorosDirectSpeed } from './tcx-speed-fields';

interface TCXPoint {
  element: Element;
  timing?: XMLPointTime;
  sourceTrackId: number;
  sourceLapId: number;
  segmentId: number;
  continuationTarget?: number;
}

interface TimedTrack {
  first: XMLPointTime;
  last: XMLPointTime;
  points: TCXPoint[];
}

function compareTime(left: XMLPointTime, right: XMLPointTime): number {
  return left.timestamp - right.timestamp || left.fraction - right.fraction;
}

/** Assign chronological continuity groups without changing original Track and observation identities. */
export function readTCXTracks(laps: readonly Element[]) {
  const points: TCXPoint[] = [];
  let sourceTrackId = 0, hasGpsData = false, nextSegmentId = 0, continuation = 0;
  let terminalTracks: TimedTrack[] = [];

  for (let sourceLapId = 0; sourceLapId < laps.length; sourceLapId++) {
    const timedTracks: TimedTrack[] = [];

    for (const track of getTCXTracks(laps[sourceLapId])) {
      const trackPoints: TCXPoint[] = [];
      let first: XMLPointTime | undefined, last: XMLPointTime | undefined;

      for (const element of getTCXTrackPoints(track)) {
        const namespace = element.namespaceURI || '';
        const time = uniqueChild(element, 'Time', [namespace]);
        const timing = parseXMLPointTime(time?.textContent ?? undefined);
        hasGpsData ||= !!uniqueChild(element, 'Position', [namespace]);
        const point = { element, timing, segmentId: 0, sourceLapId, sourceTrackId };
        points.push(point);
        trackPoints.push(point);

        if (timing) {
          if (!first || compareTime(timing, first) < 0) first = timing;

          if (!last || compareTime(timing, last) > 0) last = timing;
        }
      }

      if (first && last) timedTracks.push({ first, last, points: trackPoints });
      sourceTrackId++;
    }

    if (!timedTracks.length) continue;
    timedTracks.sort((a, b) => compareTime(a.first, b.first) || compareTime(a.last, b.last));

    if (terminalTracks.length > 1) {
      continuation = ++nextSegmentId;

      for (const track of terminalTracks) {
        for (const point of track.points) {
          if (point.timing && compareTime(point.timing, track.last) === 0) point.continuationTarget = continuation;
        }
      }
    }

    terminalTracks = [];

    for (let trackIndex = 0; trackIndex < timedTracks.length; trackIndex++) {
      const track = timedTracks[trackIndex];
      const group = trackIndex === 0 ? continuation : ++nextSegmentId;

      for (const point of track.points) point.segmentId = group;

      // The next ordinary lap continues the Track with the latest endpoint, even
      // when a later-starting Track is nested inside that recording.
      const order = terminalTracks.length ? compareTime(track.last, terminalTracks[0].last) : 1;

      if (order > 0) {
        terminalTracks = [track];
        continuation = group;
      } else if (order === 0) terminalTracks.push(track);
    }
  }

  return { points, hasGpsData, hasBreaks: nextSegmentId > 0 };
}

type ContinuationOwners = Map<number, Map<string, number>>;

function segmentExtents(segments: Map<number, { start: number; end: number }>, continuationOwners: ContinuationOwners, type: string) {
  const merged = new Map<number, { start: number; end: number }>();

  for (const [source, extent] of segments) {
    const group = continuationOwners.get(source)?.get(type) ?? source;
    const bounds = merged.get(group);

    if (bounds) {
      bounds.start = Math.min(bounds.start, extent.start);
      bounds.end = Math.max(bounds.end, extent.end);
    } else merged.set(group, { ...extent });
  }

  return Array.from(merged, ([id, extent]) => ({ id, ...extent })).sort((a, b) => a.id - b.id);
}

/** Retain recorded observations before projection. Only requested fields receive columns. */
export function addTCXRecordedStreams(activity: ActivityInterface, source: ReturnType<typeof readTCXTracks>, corosDirectSpeed: boolean,
  allowed: ReadonlySet<string> | undefined, attach: typeof addImportedRecordedColumns, retain: typeof retainImportedSourceEvidence,
  captureFillTimes: typeof captureImportedSensorFillTimes): void {
  const { points, hasBreaks } = source;
  const recordings = new Map<string, XMLRecording>();
  const suppressed = new Map<string, XMLRecording>();
  const untimed = new Set<string>();
  const segments = new Map<number, { start: number; end: number }>();
  const continuationOwners: ContinuationOwners = new Map();
  const sourceRowTimes: number[] = [];
  const sourceRowSegments = new Map<number, number[]>();
  const missingEndpoints: { type: string; recording: XMLRecording; index: number; target: number }[] = [];
  const times: Date[] = [], eligibleTimes: Date[] = [];
  const precision = points.find(point => point.timing)?.timing?.precisionMs;
  const commonPrecision = points.every(point => !point.timing || point.timing.precisionMs === precision) ? precision : undefined;
  const projectionEnd = +activity.endDate - +activity.startDate + 1;
  let hasPower = false, hasDirectCadence = false;

  for (let pointIndex = 0; pointIndex < points.length; pointIndex++) {
    const { element, timing, sourceTrackId, sourceLapId, segmentId, continuationTarget } = points[pointIndex];
    const { fields, quality, directCadence } = readTCXPoint(element, corosDirectSpeed);
    hasDirectCadence ||= directCadence;
    const time = timing ? timing.timestamp - +activity.startDate + timing.fraction : NaN;

    if (!timing || !Number.isFinite(time)) {
      for (const [type, { primary }] of fields) {
        if ((!allowed || allowed.has(type)) && primary?.validity === 'valid') untimed.add(type);
      }

      continue;
    }

    if (!allowed || allowed.has(DataPower.type) || allowed.has(DataHeartRate.type) || allowed.has(DataSpeed.type)) {
      if (hasBreaks) {
        let rows = sourceRowSegments.get(segmentId);

        if (!rows) sourceRowSegments.set(segmentId, rows = []);
        rows.push(time);
      } else sourceRowTimes.push(time);
    }

    const bounds = segments.get(segmentId);

    if (bounds) {
      bounds.start = Math.min(bounds.start, time);
      bounds.end = Math.max(bounds.end, time);
    } else segments.set(segmentId, { start: time, end: time });

    const evidence: SampleEvidence = { sourceTrackId, sourceLapId, segmentId: hasBreaks ? segmentId : undefined,
      precisionMs: commonPrecision === undefined ? timing.precisionMs : undefined };

    const timestamp = new Date(timing.timestamp);
    const inBounds = time >= 0 && time < projectionEnd;

    if (inBounds) times.push(timestamp);
    let eligible = false;

    for (const [type, { primary, alternatives }] of fields) {
      eligible ||= primary?.validity === 'valid' || type === DataHeartRate.type && primary?.value === 0;
      hasPower ||= inBounds && type === DataPower.type && primary?.validity === 'valid';
      const group = continuationOwners.get(segmentId)?.get(type) ?? segmentId;

      // Only an explicitly supplied field at the shared terminal timestamp owns
      // continuation. Source order resolves ties independently for each metric.
      if (continuationTarget !== undefined && primary && primary.validity !== 'missing') {
        let owners = continuationOwners.get(continuationTarget);

        if (!owners) continuationOwners.set(continuationTarget, owners = new Map());
        owners.set(type, group);
      }

      if (allowed && !allowed.has(type)) continue;
      const fieldEvidence = group === segmentId ? evidence : { ...evidence, segmentId: group };
      const sampleEvidence = quality && (type === DataLatitudeDegrees.type || type === DataLongitudeDegrees.type) ? { ...fieldEvidence, coordinateQuality: quality } : fieldEvidence;

      if (primary) {
        appendXMLObservation(recordings, type, primary, time, sampleEvidence, pointIndex);

        if (primary.validity === 'missing' && continuationTarget !== undefined) {
          const recording = recordings.get(type)!;
          missingEndpoints.push({ type, recording, index: recording.times.length - 1, target: continuationTarget });
        }
      }

      for (const alternative of alternatives) appendXMLObservation(suppressed, type, alternative, time, sampleEvidence, pointIndex, true);
    }

    if (eligible && inBounds) eligibleTimes.push(timestamp);
  }

  // A blank field at a shared endpoint does not own the following metric
  // continuity. Keep its original Track/lap identity and timing; the actual
  // structural extents remain available, including for fields without an owner.
  for (const { type, recording, index, target } of missingEndpoints) {
    const owner = continuationOwners.get(target)?.get(type);
    const evidence = recording.evidence[index];

    if (owner !== undefined && evidence?.segmentId !== owner) recording.evidence[index] = { ...evidence, segmentId: undefined };
  }

  const rowsByGroup = (type: string): Map<number, number[]> => {
    const result = new Map<number, number[]>();

    for (const [segment, rows] of sourceRowSegments) {
      const group = continuationOwners.get(segment)?.get(type) ?? segment;
      let grouped = result.get(group);

      if (!grouped) result.set(group, grouped = []);

      for (const time of rows) grouped.push(time);
    }

    return result;
  };

  const order = [DataLatitudeDegrees.type, DataLongitudeDegrees.type, DataDistance.type, DataAltitude.type,
    ...(hasDirectCadence ? [DataCadence.type, DataHeartRate.type] : [DataHeartRate.type, DataCadence.type]), DataSpeed.type, DataPace.type, DataPower.type];

  for (const type of order) {
    if (allowed && !allowed.has(type)) continue;

    if (type === DataPace.type) {
      // Pace is a compatibility calculation from the actual recorded Speed stream.
      if (activity.hasStreamData(DataSpeed.type)) {
        const pace = activity.createStream(type);
        pace.setData(activity.getStreamData(DataSpeed.type).map(value => value === null ? null : convertSpeedToPace(value)));
        activity.addStream(pace);
      }

      continue;
    }

    const recording = recordings.get(type), alternative = suppressed.get(type);
    const evidenceType = type === DataCadence.type && ActivityTypesHelper.usesStrokeRate(activity.type) ? DataStrokeRate.type : type;

    const timing: NativeTimingEvidence = { sourceId: recording?.sourceId ?? alternative?.sourceId, timestampPrecisionMs: commonPrecision,
      recordingSegments: hasBreaks ? segmentExtents(segments, continuationOwners, type) : undefined,
      omittedMeasurements: (type === DataPower.type || type === DataHeartRate.type || type === DataSpeed.type) && recording?.hasValid ? hasBreaks ?
        scopedOmittedMeasurements(rowsByGroup(type), recording.times, recording.evidence) : omittedMeasurements(sourceRowTimes, recording.times) : undefined };

    if (!recording?.hasValid && !recording?.hasHeartRateZero) {
      if (recording) retain(activity, evidenceType, alternative ? mergeDetachedXMLRecordings(recording, alternative) : recording, timing);
      else if (alternative) retain(activity, evidenceType, alternative, timing);
      // Existing valid untimed fields established an empty compatibility stream.

      if (untimed.has(type)) activity.addStream(activity.createStream(type));
      continue;
    }

    if (alternative) retain(activity, evidenceType, alternative, { ...timing, sourceId: alternative.sourceId });
    const stream = attach(activity, type, recording, timing, undefined, false, projectionEnd);

    if (stream && recording.hasHeartRateZero) stream.applyHeartRateZeroProjection();
  }

  captureFillTimes(activity, hasPower ? times : eligibleTimes);
}
