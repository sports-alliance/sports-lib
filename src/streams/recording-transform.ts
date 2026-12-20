import { DataDistance } from '../data/data.distance';
import { DataGNSSDistance } from '../data/data.gnss-distance';
import { DataHeartRate } from '../data/data.heart-rate';
import { IBIStream } from './ibi-stream';
import type { NativeSample, NativeTimingEvidence, SampleEvidence } from './native-stream';
import { Stream, StreamIntervalSupport } from './stream';
import type { StreamInterface } from './stream.interface';
import { cloneRecording, isInternalStream, isNativeStream, isRawIBI, nativeIBI, recordedGrid, legacyIntervalSupport } from './stream-views';

export interface RecordingWindow { start: number; end: number }

/** Offsets and windows use the original recording's elapsed millisecond clock. */
export interface RecordingTransform {
  shift: number;
  window?: RecordingWindow;
  rebaseDistance?: boolean;
  sourceBounds?: RecordingWindow;
  targetBounds?: RecordingWindow;
  sourceDiscontinuities?: readonly RecordingWindow[];
}

function contains(time: number, window?: RecordingWindow): boolean {
  return !window || time >= window.start && time <= window.end;
}

function transformRange<T extends RecordingWindow>(range: T, { window, shift }: RecordingTransform): T[] {
  const start = Math.max(range.start, window?.start ?? -Infinity);
  const end = Math.min(range.end, window?.end ?? Infinity);

  return start <= end ? [{ ...range, start: start + shift, end: end + shift }] : [];
}

/** A second crop cannot extend the timing bounds of an already retained recording. */
export function intersectRecordingWindow(timing: NativeTimingEvidence | undefined, transform: RecordingTransform): RecordingTransform {
  const window = transform.window, bounds = timing?.activityBounds;

  return window && bounds ? { ...transform, window: { start: Math.max(window.start, bounds.start), end: Math.min(window.end, bounds.end) } } : transform;
}

/** Preserve source timing separately from the projected compatibility grid. */
export function transformTiming(timing: NativeTimingEvidence | undefined, transform: RecordingTransform): NativeTimingEvidence {
  const { window, shift } = transform;
  const clock = timing?.acquisitionClock;
  const originalBounds = timing?.activityBounds ?? transform.sourceBounds;
  const bounds = window && originalBounds ? { start: Math.max(window.start, originalBounds.start), end: Math.min(window.end, originalBounds.end) } : window ?? originalBounds;

  const discontinuities = timing?.discontinuities?.flatMap(range => transformRange(range, transform)) ?? [];

  for (const pause of transform.sourceDiscontinuities ?? []) {
    for (const range of transformRange(pause, transform)) {
      if (!discontinuities.some(previous => previous.start === range.start && previous.end === range.end)) discontinuities.push(range);
    }
  }

  const target = transform.targetBounds;
  const original = transform.sourceBounds;

  if (target && original) {
    if (target.start < original.start + shift) discontinuities.push({ start: target.start, end: original.start + shift });

    if (original.end + shift < target.end) discontinuities.push({ start: original.end + shift, end: target.end });
  }

  const values = <T extends { time: number }>(items?: readonly T[]): T[] | undefined => items?.flatMap(item => contains(item.time, window) ? [{ ...item, time: item.time + shift }] : []);

  return {
    ...timing,
    activityBounds: bounds && { start: bounds.start + shift, end: Math.max(bounds.start, bounds.end) + shift },
    acquisitionClock: clock && { ...clock, startOffsetMs: clock.startOffsetMs + shift },
    counterObservations: values(timing?.counterObservations),
    coordinateAccuracy: values(timing?.coordinateAccuracy),
    fractionalCadence: values(timing?.fractionalCadence),
    compressedPowerCounters: values(timing?.compressedPowerCounters),
    recordingSegments: timing?.recordingSegments?.flatMap(range => transformRange(range, transform)),
    discontinuities: discontinuities.length || timing?.discontinuities ? discontinuities : undefined
  };
}

function retainedInterval(sample: NativeSample, window: RecordingWindow): SampleEvidence['interval'] | undefined {
  const interval = sample.evidence?.interval;

  if (!interval || sample.validity !== 'valid') return undefined;
  const start = interval.support?.startOffsetMs ?? (interval.direction === 'ending' ? -interval.durationMs : 0);
  const end = interval.support?.endOffsetMs ?? (interval.direction === 'ending' ? 0 : interval.durationMs);
  const left = Math.max(start, window.start - sample.time), right = Math.min(end, window.end - sample.time);

  if (left >= right) return undefined;

  return left === start && right === end ? interval : { ...interval, support: { startOffsetMs: left, endOffsetMs: right } };
}

/** Use one source-preservation rule for owned streams and detached import evidence. */
export function transformSamples(type: string, samples: readonly NativeSample[], transform: RecordingTransform): NativeSample[] {
  const { window, shift } = transform;
  const retained: NativeSample[] = [];

  for (const sample of samples) {
    const interval = window ? retainedInterval(sample, window) : sample.evidence?.interval;

    if (window && (sample.evidence?.interval && sample.validity === 'valid' ? !interval : !contains(sample.time, window))) continue;
    const evidence = sample.evidence && { ...sample.evidence, interval };

    retained.push({ ...sample, time: sample.time + shift, evidence: evidence && {
      ...evidence, sourceClockTimeMs: evidence.sourceClockTimeMs === undefined ? undefined : evidence.sourceClockTimeMs + shift
    } });
  }

  if (transform.rebaseDistance && (type === DataDistance.type || type === DataGNSSDistance.type)) {
    const start = retained.find(sample => sample.validity === 'valid')?.value;

    if (start != null) return retained.map(sample => sample.validity === 'valid' && sample.value != null ? {
      ...sample, value: sample.value - start,
      evidence: { ...sample.evidence, sourceValue: sample.evidence?.sourceValue ?? sample.value }
    } : sample);
  }

  return retained;
}

/** Legacy weights represent complete one-second grid intervals only. More precise
 * support remains attached to its native observation for the native engine. */
function projectedSupport(samples: readonly NativeSample[], length: number): StreamIntervalSupport | undefined {
  const direction = samples.find(sample => sample.evidence?.interval)?.evidence?.interval?.direction;

  if (!direction) return undefined;
  const durations: (number | null)[] = Array(length).fill(null);

  for (const sample of samples) {
    const index = sample.time / 1000, interval = sample.evidence?.interval;

    if (sample.validity !== 'valid' || !interval || index < 0 || index >= length || !Number.isInteger(index)) continue;

    if (interval.direction !== direction) return undefined;
    const duration = interval.support ? (interval.support.endOffsetMs - interval.support.startOffsetMs) / 1000 : interval.durationMs / 1000;
    const anchored = !interval.support || (direction === 'ending' ? interval.support.endOffsetMs === 0 : interval.support.startOffsetMs === 0);
    const left = direction === 'ending' ? index - duration : index;

    if (anchored && Number.isInteger(duration) && duration > 0 && left >= 0 && left + duration < length) durations[index] = duration;
  }

  return { direction, durations };
}

/** Produce independent recordings before making any activity membership changes. */
export function transformRecording(stream: StreamInterface, transform: RecordingTransform, length: number, projectionEnd: number,
  legacy?: { values: readonly (number | null)[]; support?: StreamIntervalSupport }): StreamInterface {
  if (!transform.window && !transform.targetBounds && transform.shift === 0 && !legacy) return cloneRecording(stream);
  const source = isRawIBI(stream) ? nativeIBI(stream) : isNativeStream(stream) ? stream : new Stream(stream.type, recordedGrid(stream), legacyIntervalSupport(stream));
  const factory = isInternalStream(source) ? source : new Stream(stream.type);
  const timing = transformTiming(source.getNativeTimingEvidence(), transform);
  const samples = transformSamples(stream.type, source.getSamples(), intersectRecordingWindow(source.getNativeTimingEvidence(), transform));

  if (isRawIBI(stream)) return IBIStream.fromRetainedBeats(factory, samples, timing);
  let projection = legacy?.values;

  if (!projection && !transform.window && transform.shift % 1000 === 0) {
    const values: (number | null)[] = Array(length).fill(null);
    recordedGrid(stream).forEach((value, index) => {
      const target = index + transform.shift / 1000;

      if (target >= 0 && target < length) values[target] = value;
    });
    projection = values;
  }

  const result = factory.createLifecycleRecording(samples, timing, length, projection, legacy?.support ?? projectedSupport(samples, length), projectionEnd);

  if (!projection && stream.type === DataHeartRate.type && samples.some(sample => sample.value === 0 && sample.validity === 'invalid')) {
    const values = result.getUnfilteredData().slice();
    const original = source.getUnfilledCompatibilityData?.() ?? source.getUnfilteredData();

    for (const sample of samples) {
      const index = Math.round(sample.time / 1000);

      if (sample.value === 0 && sample.validity === 'invalid' && sample.time >= 0 && sample.time < projectionEnd && original[Math.round((sample.time - transform.shift) / 1000)] === 0)
        values[index] = 0;
    }

    result.setCompatibilityTransform(values);
  }

  return result;
}
