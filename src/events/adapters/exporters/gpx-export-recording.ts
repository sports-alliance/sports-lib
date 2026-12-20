import type { ActivityInterface } from '../../../activities/activity.interface';
import { recordingTimeline, DATE_PROJECTION_ROUNDOFF_MS, type ActivityRecordingTimeline } from '../../../activities/activity-recording-timeline';
import { isGeneratedActivityStream } from '../../../activities/activity-editing';
import { DataLatitudeDegrees } from '../../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../../data/data.longitude-degrees';
import { DataAltitude } from '../../../data/data.altitude';
import { DataHeartRate } from '../../../data/data.heart-rate';
import { DataCadence } from '../../../data/data.cadence';
import { DataStrokeRate } from '../../../data/data.stroke-rate';
import { DataSpeed } from '../../../data/data.speed';
import { DataPower } from '../../../data/data.power';
import { DataDistance } from '../../../data/data.distance';
import { DataTemperature } from '../../../data/data.temperature';
import type { NativeSample, NativeTimingEvidence, SampleId } from '../../../streams/native-stream';
import type { StreamInterface } from '../../../streams/stream.interface';
import { isNativeStream, recordedGrid } from '../../../streams/stream-views';

export type GPXTiming = 'second' | 'exact';

interface GPXReading { time: number; value: number }

interface GPXPosition {
  time: number;
  latitude: number;
  longitude: number;
  precisionMs?: number;
  segment: SampleId | null;
  trackId?: number;
  offset: number;
  readings: Map<string, GPXReading>;
}

interface GPXSegment {
  order: number;
  part: number;
  points: Map<number, GPXPosition>;
}

interface Recording { samples: readonly NativeSample[]; timing?: NativeTimingEvidence }

interface GPXRecording { segments: GPXPosition[][] }

const sensors = [
  { type: DataAltitude.type, field: 'ele', signed: true },
  { type: DataDistance.type, field: 'distance' },
  { type: DataPower.type, field: 'power' },
  { type: DataTemperature.type, field: 'atemp', signed: true },
  { type: DataHeartRate.type, field: 'hr' },
  { type: DataCadence.type, field: 'cad' },
  { type: DataStrokeRate.type, field: 'cad' },
  { type: DataSpeed.type, field: 'speed' }
];

/** Structural one-second providers retain their actual grid positions, excluding witnessed fills. */
function recording(stream: StreamInterface): Recording {
  if (isNativeStream(stream)) return { samples: stream.getSamples(), timing: stream.getNativeTimingEvidence() };

  const samples = recordedGrid(stream).flatMap((value, index): NativeSample[] => value !== null && Number.isFinite(value)
    ? [{ id: index, time: index * 1000, value, origin: 'unknown', validity: 'valid' }] : []);

  return { samples };
}

function eligible(sample: NativeSample, clock: ActivityRecordingTimeline, generated: boolean, ibiHeartRate = false): boolean {
  return sample.validity === 'valid' && Number.isFinite(sample.value) && sample.time >= clock.start && sample.time <= clock.end &&
    (sample.origin === 'recorded' || sample.origin === 'edited' || sample.origin === 'unknown' && !generated || sample.origin === 'ibi-derived' && ibiHeartRate);
}

function coordinateProvider(source?: string): string | undefined {
  const fit = /^fit:(record|developer:\d+):/.exec(source ?? '');

  return fit ? `fit:${fit[1]}` : /^(gpx|tcx|suunto):/.exec(source ?? '')?.[1];
}

function compatibleCoordinates(latitude: NativeSample, longitude: NativeSample, latitudeTiming?: NativeTimingEvidence, longitudeTiming?: NativeTimingEvidence): boolean {
  const a = latitude.evidence, b = longitude.evidence;

  if (a?.sourceRecordId !== b?.sourceRecordId) return false;
  const aProvider = coordinateProvider(a?.sourceId ?? latitudeTiming?.sourceId), bProvider = coordinateProvider(b?.sourceId ?? longitudeTiming?.sourceId);

  if (aProvider !== undefined && bProvider !== undefined && aProvider !== bProvider) return false;

  const aSensor = a?.sensorId ?? latitudeTiming?.sensorId, bSensor = b?.sensorId ?? longitudeTiming?.sensorId;

  return (aSensor === undefined || bSensor === undefined || aSensor === bSensor) &&
    (a?.sourceTrackId === undefined || b?.sourceTrackId === undefined || a.sourceTrackId === b.sourceTrackId) &&
    (a?.sourceLapId === undefined || b?.sourceLapId === undefined || a.sourceLapId === b.sourceLapId) &&
    (a?.sourceTime128 === undefined || b?.sourceTime128 === undefined || a.sourceTime128 === b.sourceTime128) &&
    (a?.sourceClockTimeMs === undefined || b?.sourceClockTimeMs === undefined || a.sourceClockTimeMs === b.sourceClockTimeMs);
}

function byTime(samples: readonly NativeSample[]): Map<number, NativeSample[]> {
  const result = new Map<number, NativeSample[]>();

  for (const sample of samples) {
    const group = result.get(sample.time);

    if (group) group.push(sample);
    else result.set(sample.time, [sample]);
  }

  return result;
}

/** Segment ownership is explicit when supplied. A clock without a segment can participate only in a unique segment. */
function segmentFor(sample: NativeSample, own: NativeTimingEvidence['recordingSegments'], fallback?: NativeTimingEvidence['recordingSegments']): SampleId | null | undefined {
  const id = sample.evidence?.segmentId;
  const contains = (segment: { start: number; end: number }) => sample.time >= segment.start && sample.time <= segment.end;

  if (id !== undefined) return !own?.length || own.some(segment => segment.id === id && contains(segment)) ? id : undefined;
  const containing = (own ?? fallback)?.filter(contains);

  if (!containing) return null;

  return containing.length === 1 ? containing[0].id : undefined;
}

function boundaries(recording: Recording): number[] {
  const cuts = recording.timing?.discontinuities?.flatMap(range => [range.start, range.end]) ?? [];

  for (const sample of recording.samples) if (sample.evidence?.discontinuityBefore) cuts.push(sample.time);

  return cuts;
}

/** Native GPX positions and matching sensor readings, independently of any prepared chart. */
function boundaryPart(cuts: readonly number[], time: number): number {
  let low = 0, high = cuts.length;

  while (low < high) {
    const middle = Math.floor((low + high) / 2);

    if (cuts[middle] <= time) low = middle + 1;
    else high = middle;
  }

  return low;
}

function elapsedSecond(time: number, start: number): number {
  const index = Math.floor((time - start) / 1000);
  // Use the actual represented boundary when a fractional origin subtraction
  // loses a final bit. Independent measurements are never compared by tolerance.

  if (time < start + index * 1000) return index - 1;

  return time >= start + (index + 1) * 1000 ? index + 1 : index;
}

function precisionDigits(precision?: number): number {
  return precision && precision < 1 ? Math.ceil(-Math.log10(precision)) : 0;
}

/** Recover a decimal UTC source position after rebasing, only at the declared source precision.
 * Exact native equality and structural boundary membership never use this projection. */
function decimalSourceOffset(clock: ActivityRecordingTimeline, time: number, precision: number | undefined, supplied: boolean, rebased: boolean, terminalRoundoff: number): number | undefined {
  const offset = clock.originFractionMs + time;
  const digits = precisionDigits(precision);

  if (!supplied || precision === undefined || digits > 100) return undefined;
  const rounded = Number(offset.toFixed(digits));
  const localRoundoff = 2 * Number.EPSILON * Math.max(1, Math.abs(time), Math.abs(offset), rebased ? clock.end : 0);
  // The retained Date and fractional origin can exhibit cancellation from the
  // larger source window. Use the observed discrepancy, bounded by the shared
  // clock rule, rather than snapping everything within the entire bound.
  const originError = Math.abs(clock.originFractionMs - Number(clock.originFractionMs.toFixed(digits)));
  const rebasingError = rebased && originError <= DATE_PROJECTION_ROUNDOFF_MS ? originError : 0;
  const roundoff = localRoundoff + Math.min(DATE_PROJECTION_ROUNDOFF_MS, 2 * Math.max(rebasingError, terminalRoundoff));

  return Math.abs(rounded - offset) <= roundoff ? rounded : undefined;
}

function isRetainedClock(timing: NativeTimingEvidence | undefined, clock: ActivityRecordingTimeline): boolean {
  return timing?.activityBounds?.start === clock.start && timing.activityBounds.end === clock.end;
}

export function gpxRecordingSegments(activity: ActivityInterface, mode: GPXTiming): GPXRecording | undefined {
  const streams = new Map(activity.getAllStreams().map(stream => [stream.type, stream]));
  const lat = streams.get(DataLatitudeDegrees.type), lon = streams.get(DataLongitudeDegrees.type);

  if (!lat || !lon) return undefined;
  const latitude = recording(lat), longitude = recording(lon), clock = recordingTimeline(activity);
  const latitudeGenerated = isGeneratedActivityStream(activity, lat.type), longitudeGenerated = isGeneratedActivityStream(activity, lon.type);
  const terminal = +activity.endDate - +activity.startDate;
  const terminalError = terminal - (clock.originFractionMs + clock.end);
  const terminalRoundoff = terminalError > 0 && terminalError <= DATE_PROJECTION_ROUNDOFF_MS ? terminalError : 0;
  const latitudeSegments = latitude.timing?.recordingSegments, longitudeSegments = longitude.timing?.recordingSegments;
  const segments = latitudeSegments ?? longitudeSegments;
  const cuts = Array.from(new Set([...boundaries(latitude), ...boundaries(longitude)])).sort((a, b) => a - b);
  const groups = new Map<string, GPXSegment>();

  const bucket = (time: number, decimalOffset?: number) => mode === 'exact' ? time : decimalOffset === undefined
    ? elapsedSecond(time, clock.start) : elapsedSecond(decimalOffset, clock.originFractionMs + clock.start);

  const partAt = (time: number) => boundaryPart(cuts, time);
  const groupKey = (segment: SampleId | null, time: number) => JSON.stringify([segment, partAt(time)]);
  const longitudes = byTime(longitude.samples);
  const coordinateBuckets = mode === 'second' ? new Map<number, number | null>() : undefined;
  const rebased = isRetainedClock(latitude.timing, clock) && isRetainedClock(longitude.timing, clock);

  for (const [time, latitudes] of byTime(latitude.samples)) {
    const candidates = longitudes.get(time);

    if (!candidates) continue;

    const paired = new Set<NativeSample>();

    for (const a of latitudes) {
      const segment = segmentFor(a, latitudeSegments, longitudeSegments);

      if (segment === undefined) continue;
      const matching = candidates.filter(b => !paired.has(b) && segmentFor(b, longitudeSegments, latitudeSegments) === segment && compatibleCoordinates(a, b, latitude.timing, longitude.timing));
      const sameId = matching.find(b => b.id === a.id);
      // Without a shared ID, require a unique compatible pair in both directions.
      // This also permits independent scalar columns with the same original Record.

      const b = sameId ?? (matching.length === 1 && latitudes.filter(other => segmentFor(other, latitudeSegments, longitudeSegments) === segment &&
        compatibleCoordinates(other, matching[0], latitude.timing, longitude.timing)).length === 1 ? matching[0] : undefined);

      if (!b) continue;
      paired.add(b);

      if (!eligible(a, clock, latitudeGenerated) || !eligible(b, clock, longitudeGenerated) || Math.abs(a.value!) > 90 || Math.abs(b.value!) > 180) continue;
      const key = groupKey(segment, time);
      let group = groups.get(key);

      if (!group) {
        const sourceOrder = segments?.findIndex(item => item.id === segment) ?? -1;
        groups.set(key, group = { order: sourceOrder >= 0 ? sourceOrder : groups.size, part: partAt(time), points: new Map() });
      }

      const latPrecision = a.evidence?.precisionMs ?? latitude.timing?.timestampPrecisionMs;
      const lonPrecision = b.evidence?.precisionMs ?? longitude.timing?.timestampPrecisionMs;
      const precision = latPrecision === undefined ? lonPrecision : lonPrecision === undefined ? latPrecision : Math.min(latPrecision, lonPrecision);
      const supplied = a.origin !== 'edited' && b.origin !== 'edited';
      const decimalOffset = decimalSourceOffset(clock, time, precision, supplied, rebased, terminalRoundoff);
      let offset = decimalOffset ?? clock.originFractionMs + time;

      if (supplied && precision === undefined && time === clock.end) {
        if (offset < terminal && terminal - offset <= DATE_PROJECTION_ROUNDOFF_MS) offset = terminal;
      }

      const index = bucket(time, decimalOffset);
      const previousBucket = coordinateBuckets?.get(time);
      coordinateBuckets?.set(time, previousBucket === undefined || previousBucket === index ? index : null);
      group.points.set(index, { time, latitude: a.value!, longitude: b.value!, precisionMs: precision,
        segment, trackId: a.evidence?.sourceTrackId ?? b.evidence?.sourceTrackId, offset, readings: new Map() });
    }
  }

  if (!groups.size) return undefined;
  const positions = new Map<number, GPXPosition[]>();

  for (const group of groups.values()) {
    for (const [index, position] of group.points) {
      const entries = positions.get(index);

      if (entries) entries.push(position);
      else positions.set(index, [position]);
    }
  }

  for (const { type, field, signed } of sensors) {
    const stream = streams.get(type);

    if (!stream) continue;
    const source = recording(stream), sourceCuts = boundaries(source).sort((a, b) => a - b);
    const sourceSegments = source.timing?.recordingSegments;
    const rebasedSource = isRetainedClock(source.timing, clock);
    const generated = isGeneratedActivityStream(activity, type);
    const ibiHeartRate = type === DataHeartRate.type && source.timing?.sourceId === 'suunto:RR:heart-rate';

    for (const sample of source.samples) {
      if (!eligible(sample, clock, generated, ibiHeartRate) || !signed && sample.value! < 0 || field === 'hr' && sample.value === 0) continue;
      const segment = segmentFor(sample, sourceSegments, segments);

      if (segment === undefined) continue;
      const precision = sample.evidence?.precisionMs ?? source.timing?.timestampPrecisionMs;
      const decimalOffset = decimalSourceOffset(clock, sample.time, precision, sample.origin !== 'edited', rebasedSource, terminalRoundoff);
      const track = sample.evidence?.sourceTrackId;
      const sameTrack = (position: GPXPosition) => track !== undefined && position.trackId === track;
      const index = coordinateBuckets?.get(sample.time) ?? bucket(sample.time, decimalOffset);

      const candidates = positions.get(index)?.filter(position =>
        (position.segment === segment || sameTrack(position)) && partAt(position.time) === partAt(sample.time) &&
        boundaryPart(sourceCuts, position.time) === boundaryPart(sourceCuts, sample.time) &&
        (!sourceSegments?.length || sourceSegments.some(extent => extent.id === segment && position.time >= extent.start && position.time <= extent.end)));
      // TCX may continue each metric from a different predecessor at a tied
      // lap boundary. A common original Track establishes the actual association.

      const onTrack = candidates?.filter(sameTrack);
      const point = onTrack?.length === 1 ? onTrack[0] : candidates?.length === 1 ? candidates[0] : undefined;

      if (!point) continue;
      const previous = point.readings.get(field);

      if (!previous || sample.time >= previous.time) point.readings.set(field, { time: sample.time, value: sample.value! });
    }
  }

  return { segments: Array.from(groups.values()).sort((a, b) => a.order - b.order || a.part - b.part).map(group => Array.from(group.points.values())) };
}

/** Compose UTC without adding fractional milliseconds to an epoch-sized number. */
export function gpxRecordingTimestamp(activity: ActivityInterface, point: GPXPosition): string {
  const offset = point.offset;
  const date = new Date(+activity.startDate + Math.floor(offset)).toISOString();
  const [mantissa, exponent] = String(offset).split('e-');
  const fraction = exponent ? '0'.repeat(Number(exponent) - 1) + mantissa.replace('.', '') : mantissa.split('.')[1] ?? '';

  return date.slice(0, -1) + fraction.padEnd(precisionDigits(point.precisionMs), '0') + 'Z';
}
