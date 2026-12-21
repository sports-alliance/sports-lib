import { shiftRecordingTime } from './recording-clock';
import { DataDistance } from '../data/data.distance';
import { DataGNSSDistance } from '../data/data.gnss-distance';
import { IBIStream } from './ibi-stream';
import type { NativeSample, NativeTimingEvidence, SampleEvidence, SampleId } from './native-stream';
import { Stream, StreamIntervalSupport } from './stream';
import { projectIntervalSupport } from './stream-internal';
import type { StreamInterface } from './stream.interface';
import { cloneRecording, isInternalStream, isNativeStream, isRawIBI, nativeIBI, recordedGrid, unfilledGrid, legacyIntervalSupport } from './stream-views';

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

/** Calculation-only positions used to select and add credible crop endpoints. */
export interface MovementCrop {
  boundarySamples: NativeSample[];
  resolvedTimes?: ReadonlyMap<SampleId, number>;
}

function contains(time: number, window?: RecordingWindow): boolean {
  return !window || time >= window.start && time <= window.end;
}

function transformRange<T extends RecordingWindow>(range: T, { window, shift }: RecordingTransform): T[] {
  const start = Math.max(range.start, window?.start ?? -Infinity);
  const end = Math.min(range.end, window?.end ?? Infinity);

  return start <= end ? [{ ...range, start: shiftRecordingTime(start, shift), end: shiftRecordingTime(end, shift) }] : [];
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
    if (target.start < shiftRecordingTime(original.start, shift)) discontinuities.push({ start: target.start, end: shiftRecordingTime(original.start, shift) });

    if (shiftRecordingTime(original.end, shift) < target.end) discontinuities.push({ start: shiftRecordingTime(original.end, shift), end: target.end });
  }

  const values = <T extends { time: number }>(items?: readonly T[]): T[] | undefined => items?.flatMap(item => contains(item.time, window) ? [{ ...item, time: shiftRecordingTime(item.time, shift) }] : []);

  return {
    ...timing,
    activityBounds: bounds && { start: shiftRecordingTime(bounds.start, shift), end: shiftRecordingTime(Math.max(bounds.start, bounds.end), shift) },
    acquisitionClock: clock && { ...clock, startOffsetMs: shiftRecordingTime(clock.startOffsetMs, shift) },
    omittedMeasurements: timing?.omittedMeasurements?.flatMap(group => {
      const times = group.times.flatMap(time => contains(time, window) ? [shiftRecordingTime(time, shift)] : []);

      return times.length ? [{ segmentId: group.segmentId, times }] : [];
    }),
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
  const left = Math.max(start, shiftRecordingTime(window.start, -sample.time)), right = Math.min(end, shiftRecordingTime(window.end, -sample.time));

  if (left >= right) return undefined;

  return left === start && right === end ? interval : { ...interval, support: { startOffsetMs: left, endOffsetMs: right } };
}

/** Use one source-preservation rule for owned streams and detached import evidence. */
export function transformSamples(type: string, samples: readonly NativeSample[], transform: RecordingTransform, resolvedTimes?: ReadonlyMap<SampleId, number>): NativeSample[] {
  const { window, shift } = transform;
  const retained: NativeSample[] = [];

  for (const sample of samples) {
    const interval = window ? retainedInterval(sample, window) : sample.evidence?.interval;

    if (window && (sample.evidence?.interval && sample.validity === 'valid' ? !interval : !contains(resolvedTimes?.get(sample.id) ?? sample.time, window))) continue;
    const evidence = sample.evidence && { ...sample.evidence, interval };

    retained.push({ ...sample, time: shiftRecordingTime(sample.time, shift), evidence: evidence && {
      ...evidence, sourceClockTimeMs: evidence.sourceClockTimeMs === undefined ? undefined : shiftRecordingTime(evidence.sourceClockTimeMs, shift)
    } });
  }

  if (transform.rebaseDistance && (type === DataDistance.type || type === DataGNSSDistance.type)) {
    let first: NativeSample | undefined, firstTime = Infinity;

    for (const sample of retained) {
      if (sample.validity !== 'valid') continue;
      const position = resolvedTimes?.get(sample.id);
      const time = position === undefined ? sample.time : shiftRecordingTime(position, shift);

      if (time < firstTime) {
        first = sample;
        firstTime = time;
      }
    }

    const start = first?.value;

    if (start != null) return retained.map(sample => sample.validity === 'valid' && sample.value != null ? {
      ...sample, value: sample.value - start,
      evidence: { ...sample.evidence, sourceValue: sample.evidence?.cropBoundary ? undefined : sample.evidence?.sourceValue ?? sample.value }
    } : sample);
  }

  return retained;
}

/** Produce independent recordings before making any activity membership changes. */
export function transformRecording(stream: StreamInterface, transform: RecordingTransform, length: number, projectionEnd: number,
  legacy?: { values: readonly (number | null)[]; support?: StreamIntervalSupport }, movementCrop?: MovementCrop): StreamInterface {
  if (!transform.window && !transform.targetBounds && transform.shift === 0 && !legacy) return cloneRecording(stream);
  const source = isRawIBI(stream) ? nativeIBI(stream) : isNativeStream(stream) ? stream : new Stream(stream.type, recordedGrid(stream), legacyIntervalSupport(stream));
  const factory = isInternalStream(source) ? source : new Stream(stream.type);
  const timing = transformTiming(source.getNativeTimingEvidence(), transform);
  const originals = source.getSamples();
  const movement = movementCrop?.boundarySamples.length ? [...originals, ...movementCrop.boundarySamples].sort((a, b) => a.time - b.time) : originals;
  const samples = transformSamples(stream.type, movement, intersectRecordingWindow(source.getNativeTimingEvidence(), transform), movementCrop?.resolvedTimes);

  if (isRawIBI(stream)) return IBIStream.fromRetainedBeats(factory, samples, timing);
  let projection = legacy?.values, support = legacy?.support;
  let legacyProjection = !!legacy;

  if (!legacy && !transform.window && transform.shift % 1000 === 0) {
    const shiftGrid = (values: readonly (number | null)[]): (number | null)[] => {
      const shifted: (number | null)[] = Array(length).fill(null);
      values.forEach((value, index) => {
        const target = index + transform.shift / 1000;

        if (target >= 0 && target < length) shifted[target] = value;
      });

      return shifted;
    };
    // A clipped source-specific display projection may outlive its original endpoints.

    projection = shiftGrid(unfilledGrid(stream));

    if (isInternalStream(stream) && stream.hasLegacyIntervalProjection()) {
      legacyProjection = true;
      const original = stream.getUnfilteredIntervalSupport();

      if (original) support = { direction: original.direction, durations: shiftGrid(original.durations) };
    }
  }

  const result = factory.createLifecycleRecording(samples, timing, length, projection, legacyProjection ? support : projectIntervalSupport(samples, length, projectionEnd), projectionEnd, legacyProjection);

  if (!legacy) result.reprojectHeartRateZero();

  return result;
}
