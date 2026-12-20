import type { ActivityInterface } from '../../../activities/activity.interface';
import { recordingTimeline, type ActivityRecordingTimeline } from '../../../activities/activity-recording-timeline';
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
  suppliedTime: boolean;
  readings: Map<string, GPXReading>;
}

interface GPXSegment {
  order: number;
  part: number;
  points: Map<number, GPXPosition>;
}

interface Recording { samples: readonly NativeSample[]; timing?: NativeTimingEvidence }

interface GPXRecording { clock: ActivityRecordingTimeline; segments: GPXPosition[][] }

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

function fitCoordinateProvider(source?: string): string | undefined {
  return /^fit:(record|developer:\d+):/.exec(source ?? '')?.[1];
}

function compatibleCoordinates(latitude: NativeSample, longitude: NativeSample, latitudeSource?: string, longitudeSource?: string): boolean {
  const a = latitude.evidence, b = longitude.evidence;

  if (a?.sourceRecordId !== b?.sourceRecordId) return false;
  const aProvider = fitCoordinateProvider(a?.sourceId ?? latitudeSource), bProvider = fitCoordinateProvider(b?.sourceId ?? longitudeSource);

  if (aProvider !== undefined && bProvider !== undefined && aProvider !== bProvider) return false;

  return (a?.sensorId === undefined || b?.sensorId === undefined || a.sensorId === b.sensorId) &&
    (a?.sourceTrackId === undefined || b?.sourceTrackId === undefined || a.sourceTrackId === b.sourceTrackId) &&
    (a?.sourceTime128 === undefined || b?.sourceTime128 === undefined || a.sourceTime128 === b.sourceTime128);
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
function segmentFor(sample: NativeSample, segments: NativeTimingEvidence['recordingSegments']): SampleId | null | undefined {
  if (sample.evidence?.segmentId !== undefined) return sample.evidence.segmentId;

  if (!segments?.length) return null;
  const containing = segments.filter(segment => sample.time >= segment.start && sample.time <= segment.end);

  return containing.length === 1 ? containing[0].id : undefined;
}

function boundaries(timing?: NativeTimingEvidence): number[] {
  return timing?.discontinuities?.flatMap(range => [range.start, range.end]) ?? [];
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

export function gpxRecordingSegments(activity: ActivityInterface, mode: GPXTiming): GPXRecording | undefined {
  const streams = new Map(activity.getAllStreams().map(stream => [stream.type, stream]));
  const lat = streams.get(DataLatitudeDegrees.type), lon = streams.get(DataLongitudeDegrees.type);

  if (!lat || !lon) return undefined;
  const latitude = recording(lat), longitude = recording(lon), clock = recordingTimeline(activity);
  const latitudeGenerated = isGeneratedActivityStream(activity, lat.type), longitudeGenerated = isGeneratedActivityStream(activity, lon.type);
  const segments = latitude.timing?.recordingSegments ?? longitude.timing?.recordingSegments;
  const cuts = Array.from(new Set([...boundaries(latitude.timing), ...boundaries(longitude.timing)])).sort((a, b) => a - b);
  const groups = new Map<string, GPXSegment>();
  const bucket = (time: number) => mode === 'exact' ? time : elapsedSecond(time, clock.start);
  const partAt = (time: number) => boundaryPart(cuts, time);
  const groupKey = (segment: SampleId | null, time: number) => JSON.stringify([segment, partAt(time)]);
  const longitudes = byTime(longitude.samples);

  for (const [time, latitudes] of byTime(latitude.samples)) {
    const candidates = longitudes.get(time);

    if (!candidates) continue;

    const paired = new Set<NativeSample>();

    for (const a of latitudes) {
      const segment = segmentFor(a, segments);

      if (segment === undefined) continue;
      const matching = candidates.filter(b => !paired.has(b) && segmentFor(b, segments) === segment && compatibleCoordinates(a, b, latitude.timing?.sourceId, longitude.timing?.sourceId));
      const sameId = matching.find(b => b.id === a.id);
      // Without a shared ID, require a unique compatible pair in both directions.
      // This also permits independent scalar columns with the same original Record.

      const b = sameId ?? (matching.length === 1 && latitudes.filter(other => segmentFor(other, segments) === segment &&
        compatibleCoordinates(other, matching[0], latitude.timing?.sourceId, longitude.timing?.sourceId)).length === 1 ? matching[0] : undefined);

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
      group.points.set(bucket(time), { time, latitude: a.value!, longitude: b.value!, precisionMs: precision, suppliedTime: a.origin !== 'edited' && b.origin !== 'edited', readings: new Map() });
    }
  }

  if (!groups.size) return undefined;

  for (const { type, field, signed } of sensors) {
    const stream = streams.get(type);

    if (!stream) continue;
    const source = recording(stream), sourceCuts = boundaries(source.timing).sort((a, b) => a - b);
    const generated = isGeneratedActivityStream(activity, type);
    const ibiHeartRate = type === DataHeartRate.type && source.timing?.sourceId === 'suunto:RR:heart-rate';

    for (const sample of source.samples) {
      if (!eligible(sample, clock, generated, ibiHeartRate) || !signed && sample.value! < 0 || field === 'hr' && sample.value === 0) continue;
      const segment = segmentFor(sample, segments);

      if (segment === undefined) continue;
      const point = groups.get(groupKey(segment, sample.time))?.points.get(bucket(sample.time));

      if (!point || boundaryPart(sourceCuts, point.time) !== boundaryPart(sourceCuts, sample.time)) continue;
      const previous = point.readings.get(field);

      if (!previous || sample.time >= previous.time) point.readings.set(field, { time: sample.time, value: sample.value! });
    }
  }

  return { clock, segments: Array.from(groups.values()).sort((a, b) => a.order - b.order || a.part - b.part).map(group => Array.from(group.points.values())) };
}

/** Compose UTC without adding fractional milliseconds to an epoch-sized number. */
export function gpxRecordingTimestamp(activity: ActivityInterface, clock: ActivityRecordingTimeline, point: GPXPosition): string {
  const base = +activity.startDate;
  let offset = clock.originFractionMs + point.time;

  const precision = point.precisionMs && point.precisionMs < 1 ? Math.ceil(-Math.log10(point.precisionMs)) : 0;
  const roundoff = 2 * Number.EPSILON * Math.max(1, Math.abs(point.time), Math.abs(offset));

  // Decimal source timestamps survive rebasing with only floating representation
  // noise. Normalize that noise for XML/Date consumers, while leaving genuinely
  // finer aligned times and all intentional edits at their represented precision.
  if (point.suppliedTime && point.precisionMs !== undefined && precision <= 100) {
    const rounded = Number(offset.toFixed(precision));

    if (Math.abs(rounded - offset) <= roundoff) offset = rounded;
  } else if (point.suppliedTime && point.precisionMs === undefined && point.time === clock.end) {
    const terminalDate = +activity.endDate - base;

    if (Math.abs(terminalDate - offset) <= roundoff) offset = terminalDate;
  }

  const date = new Date(base + Math.floor(offset)).toISOString();
  const [mantissa, exponent] = String(offset).split('e-');
  const fraction = exponent ? '0'.repeat(Number(exponent) - 1) + mantissa.replace('.', '') : mantissa.split('.')[1] ?? '';

  return date.slice(0, -1) + fraction.padEnd(precision, '0') + 'Z';
}
