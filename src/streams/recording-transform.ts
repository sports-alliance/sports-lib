import { acquisitionProjection, acquisitionSourceTime, acquisitionTimeAt, explicitMeasurementBounds, retainedAcquisitionIntervalBounds, retainedSupportUsesAcquisitionClock, shiftRecordingTime } from './recording-clock';
import { DataDistance } from '../data/data.distance';
import { DataGNSSDistance } from '../data/data.gnss-distance';
import { DataIBI } from '../data/data.ibi';
import { isLengthDerivedSample } from './pool-length-projection';
import { IBIStream } from './ibi-stream';
import { isOriginalSampleOrigin, rememberRecordingBreak, type NativeRecordingBreak, type NativeSample, type NativeTimingEvidence, type SampleEvidence, type SampleId } from './native-stream';
import { Stream, StreamIntervalSupport } from './stream';
import { rebaseCounterSections, rebaseUnsegmentedCounter } from './counter-rebase';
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
  sourceDiscontinuities?: readonly NativeRecordingBreak[];
  sourceTimerStops?: readonly number[];
}

/** Calculation-only positions used to select and add credible crop endpoints. */
export interface MovementCrop {
  boundarySamples: NativeSample[];
  resolvedTimes?: ReadonlyMap<SampleId, number>;
  conflicted?: ReadonlySet<SampleId>;
  nonOwners?: ReadonlySet<SampleId>;
  /** Original discontinuities identified before a conflicting group can be clipped. */
  discontinuities?: RecordingWindow[];
  /** Original counter streams rebase each independent monotonic section. */
  counterSource?: { sourceId?: string; sensorId?: string };
  /** Original interval owner of a calculated counter boundary, for rebasing. */
  counterBoundaryOwners?: Map<SampleId, SampleId>;
  /** Rejected counters retain their authentic readings without interpolation or rebasing. */
  preserveDistance?: true;
}

function contains(time: number, window?: RecordingWindow): boolean {
  return !window || time >= window.start && time <= window.end;
}

function transformRange<T extends RecordingWindow>(range: T, { window, shift }: RecordingTransform): T[] {
  const start = Math.max(range.start, window?.start ?? -Infinity);
  const end = Math.min(range.end, window?.end ?? Infinity);

  return start <= end ? [{ ...range, start: shiftRecordingTime(start, shift), end: shiftRecordingTime(end, shift) }] : [];
}

/** Retain genuine point breaks and unavailable observations at clipped gap edges. */
function transformDiscontinuity(range: NativeRecordingBreak, transform: RecordingTransform): NativeRecordingBreak[] {
  const [retained] = transformRange(range, transform);

  if (!retained) return [];
  const original = range.originalBounds ?? range;
  const start = original.start === null ? null : shiftRecordingTime(original.start, transform.shift);
  const end = original.end === null ? null : shiftRecordingTime(original.end, transform.shift);

  if (retained.start === retained.end && (range.start < range.end || range.originalBounds) &&
    !((start === null || start < retained.start) && (end === null || end > retained.end))) return [];

  return [{ ...retained, originalBounds: start === retained.start && end === retained.end ? undefined : { start, end } }];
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

  let discontinuities = timing?.discontinuities?.flatMap(range => transformDiscontinuity(range, transform)) ?? [];

  if (transform.sourceDiscontinuities?.length) {
    const breaks = new Map<string, NativeRecordingBreak>();

    for (const range of discontinuities) rememberRecordingBreak(breaks, range);

    for (const pause of transform.sourceDiscontinuities) for (const range of transformDiscontinuity(pause, transform)) rememberRecordingBreak(breaks, range);
    discontinuities = [...breaks.values()];
  }

  const target = transform.targetBounds;
  const original = transform.sourceBounds;

  if (target && original) {
    if (target.start < shiftRecordingTime(original.start, shift)) discontinuities.push({ start: target.start, end: shiftRecordingTime(original.start, shift) });

    if (shiftRecordingTime(original.end, shift) < target.end) discontinuities.push({ start: shiftRecordingTime(original.end, shift), end: target.end });
  }

  const values = <T extends { time: number }>(items?: readonly T[]): T[] | undefined => items?.flatMap(item => contains(item.time, window) ? [{ ...item, time: shiftRecordingTime(item.time, shift) }] : []);

  const inheritedTimerStopsMs = timing?.inheritedTimerStopsMs?.length || transform.sourceTimerStops?.length ?
    [...new Set([...timing?.inheritedTimerStopsMs ?? [], ...transform.sourceTimerStops ?? []].flatMap(time =>
      contains(time, window) ? [shiftRecordingTime(time, shift)] : []))].sort((a, b) => a - b) : undefined;

  return {
    ...timing,
    inheritedTimerStopsMs: inheritedTimerStopsMs?.length ? inheritedTimerStopsMs : undefined,
    activityBounds: bounds && { start: shiftRecordingTime(bounds.start, shift), end: shiftRecordingTime(Math.max(bounds.start, bounds.end), shift) },
    acquisitionClock: clock && { ...clock, startOffsetMs: shiftRecordingTime(clock.startOffsetMs, shift),
      rebase: (clock.verified || clock.rebase) && shift !== 0 ? { startOffsetMs: clock.rebase?.startOffsetMs ?? clock.startOffsetMs, shifts: [...clock.rebase?.shifts ?? [], shift] } : clock.rebase },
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

interface IntervalCropContext {
  projection: ReturnType<typeof acquisitionProjection>;
  sourceTiming?: NativeTimingEvidence;
  targetTiming?: NativeTimingEvidence;
  extent?: RecordingWindow;
  pointAnchor?: number;
}

function retainedInterval(sample: NativeSample, transform: RecordingTransform, context: IntervalCropContext): SampleEvidence['interval'] | undefined {
  const interval = sample.evidence?.interval;
  const { window, shift } = transform;
  const { projection, sourceTiming, targetTiming, extent, pointAnchor } = context;

  if (!interval || !window && shift === 0) return interval;

  const sourceProjection = projection ?? (!sample.evidence?.cropBoundary ? acquisitionProjection(sample, sourceTiming) : undefined);

  const bounds = explicitMeasurementBounds(sample, sourceProjection?.agrees ? sourceProjection.expected : sample.time,
    sourceProjection?.agrees ? sourceProjection.position : undefined, sourceTiming?.acquisitionClock)!;

  let left = Math.max(bounds.start, window?.start ?? -Infinity, extent?.start ?? -Infinity), right = Math.min(bounds.end, window?.end ?? Infinity, extent?.end ?? Infinity);

  if (window && left >= right) {
    if (pointAnchor === undefined) return undefined;
    left = right = pointAnchor;
  }

  if (shift === 0 && left === bounds.start && right === bounds.end) return interval;
  const anchor = shiftRecordingTime(sample.time, shift);
  const start = shiftRecordingTime(left, shift), end = shiftRecordingTime(right, shift);
  const originalEvidence = { ...sample.evidence, interval: { ...interval, support: undefined } };
  const raw = explicitMeasurementBounds({ time: anchor, evidence: originalEvidence })!;
  let acquisition = sourceProjection ?? (interval.support ? acquisitionProjection(sample, sourceTiming, true) : undefined);

  // A legacy retained interval can be raw-clock based even when its source
  // also supplies acquisition evidence. Preserve its actual original support.
  if (interval.support && acquisition?.agrees && sourceTiming?.acquisitionClock && !retainedSupportUsesAcquisitionClock(sample)) {
    const source = retainedAcquisitionIntervalBounds({ time: sample.time, evidence: originalEvidence }, acquisition.position, sourceTiming.acquisitionClock)!;

    if (bounds.start < source.start || bounds.end > source.end) acquisition = undefined;
  }

  const clock = targetTiming?.acquisitionClock;
  const position = acquisition?.agrees && clock ? acquisition.position : undefined;
  const aligned = { time: anchor, evidence: originalEvidence };
  const acquired = position !== undefined && clock ? explicitMeasurementBounds(aligned, acquisitionTimeAt(clock, position), position, clock) : undefined;
  const effective = clock?.verified && acquired ? acquired : raw;

  if (!interval.support && start === effective.start && end === effective.end) return interval;
  const startOffsetMs = shiftRecordingTime(start, -anchor), endOffsetMs = shiftRecordingTime(end, -anchor);
  const outsideRaw = start < raw.start || end > raw.end;
  const rawLower = interval.direction === 'ending' ? -interval.durationMs : 0, rawUpper = rawLower + interval.durationMs;
  const admitted = outsideRaw && interval.support && position !== undefined && clock ? retainedAcquisitionIntervalBounds(aligned, position, clock) : acquired;
  const rawRebase = outsideRaw && (!admitted || start < admitted.start || end > admitted.end);
  const offsetsOutsideRaw = startOffsetMs < rawLower || endOffsetMs > rawUpper;
  const preciseBounds = rawRebase || outsideRaw !== offsetsOutsideRaw || shiftRecordingTime(anchor, startOffsetMs) !== start || shiftRecordingTime(anchor, endOffsetMs) !== end ? { start, end } : undefined;

  if (rawRebase) {
    const rebase = interval.support?.rebase;
    const shifts = [...rebase?.shifts ?? [], ...(shift === 0 ? [] : [shift])];

    return { ...interval, support: { startOffsetMs, endOffsetMs, preciseBounds, rebase: { sourceTimeMs: rebase?.sourceTimeMs ?? sample.time, shifts } } };
  }

  return { ...interval, support: { startOffsetMs, endOffsetMs, preciseBounds } };
}

interface SampleTransformOptions {
  movement?: MovementCrop;
  sourceSamples?: readonly NativeSample[];
  sourceTiming?: NativeTimingEvidence;
  targetTiming?: NativeTimingEvidence;
}

/** Store the original raw timestamp only if reversing the shifted clock would
 * lose its represented source position. Forward replay is exact and validated. */
function retainShiftedAcquisition(sample: NativeSample, shifted: NativeSample, options: SampleTransformOptions): NativeSample {
  const clock = options.sourceTiming?.acquisitionClock, targetClock = options.targetTiming?.acquisitionClock;

  if (!clock || !clock.verified && !clock.rebase || !targetClock?.rebase || sample.evidence?.cropBoundary || sample.evidence?.timestampEdited) return shifted;
  const original = acquisitionSourceTime(sample, clock);
  const evidence = { ...shifted.evidence, acquisitionSourceTimeMs: undefined };

  if (original === undefined) throw new RangeError('Invalid retained acquisition association');
  const recovered = acquisitionSourceTime({ time: shifted.time, evidence }, targetClock);

  if (recovered === original) return shifted.evidence?.acquisitionSourceTimeMs === undefined ? shifted : { ...shifted, evidence };

  return { ...shifted, evidence: { ...evidence, acquisitionSourceTimeMs: original } };
}

/** Use one source-preservation rule for owned streams and detached import evidence. */
export function transformSamples(type: string, samples: readonly NativeSample[], transform: RecordingTransform, options: SampleTransformOptions = {}): NativeSample[] {
  const { window, shift } = transform;
  const movementCrop = options.movement, resolvedTimes = movementCrop?.resolvedTimes;
  const retained: NativeSample[] = [];
  const timing = options.sourceTiming;
  const segments = timing?.recordingSegments && new Map(timing.recordingSegments.map(segment => [segment.id, segment]));

  for (const sample of samples) {
    const originalPosition = resolvedTimes?.get(sample.id);
    const segment = sample.evidence?.segmentId === undefined ? undefined : segments?.get(sample.evidence.segmentId);
    const retainedSource = timing?.acquisitionClock?.verified === false && !!segment && (sample.time < segment.start || sample.time > segment.end);
    const projection = window && (originalPosition === undefined || sample.evidence?.interval) && !sample.evidence?.cropBoundary ? acquisitionProjection(sample, timing) : undefined;
    const admitted = retainedSource ? acquisitionProjection(sample, timing, true) : undefined;
    const position = originalPosition ?? (projection?.agrees ? projection.expected : admitted?.agrees ? admitted.expected : sample.time);

    // Original point identity survives at a retained boundary even if its own
    // interval lies outside. Beat and pool length intervals own duration only.
    const pointAnchor = window && sample.evidence?.interval && type !== DataIBI.type && isOriginalSampleOrigin(sample.origin) &&
      !isLengthDerivedSample(sample.origin, sample.evidence, timing?.sourceId) && contains(position, window) && contains(position, segment) ? position : undefined;

    const interval = retainedInterval(sample, transform, { projection, sourceTiming: timing, targetTiming: options.targetTiming, extent: window ? segment : undefined, pointAnchor });

    if (window && (sample.evidence?.interval ? !interval : !contains(position, window))) continue;
    const movementCropRole = movementCrop?.conflicted?.has(sample.id) ? 'clock-conflict' : movementCrop?.nonOwners?.has(sample.id) ? 'non-owner' : sample.evidence?.movementCropRole;
    const evidence = sample.evidence || movementCropRole ? { ...sample.evidence, interval, movementCropRole } : undefined;

    const shifted = { ...sample, time: shiftRecordingTime(sample.time, shift), evidence: evidence && {
      ...evidence, sourceClockTimeMs: evidence.sourceClockTimeMs === undefined ? undefined : shiftRecordingTime(evidence.sourceClockTimeMs, shift)
    } };

    retained.push(retainShiftedAcquisition(sample, shifted, options));
  }

  if (transform.rebaseDistance && !movementCrop?.preserveDistance && (type === DataDistance.type || type === DataGNSSDistance.type)) {
    const position = (sample: NativeSample) => {
      const resolved = resolvedTimes?.get(sample.id);

      return resolved === undefined ? sample.time : shiftRecordingTime(resolved, shift);
    };

    const rebased = samples.some(sample => sample.evidence?.sourceValue !== undefined || sample.evidence?.relativeCounterValue !== undefined || sample.evidence?.counterResetBefore ||
      sample.evidence?.cropBoundary && !movementCrop?.boundarySamples.some(boundary => boundary.id === sample.id));

    if (movementCrop?.counterSource) return rebaseCounterSections(retained, movementCrop.counterSource, position, {
      resolved: movementCrop.resolvedTimes, boundarySamples: movementCrop.boundarySamples, rebased,
      prior: rebased && options.sourceSamples ? { samples: options.sourceSamples, position: sample => resolvedTimes?.get(sample.id) ?? sample.time,
        boundaryOwners: movementCrop.counterBoundaryOwners } : undefined
    });

    return rebaseUnsegmentedCounter(retained, position, rebased);
  }

  return retained;
}

/** Produce independent recordings before making any activity membership changes. */
export function transformRecording(stream: StreamInterface, transform: RecordingTransform, length: number, projectionEnd: number,
  legacy?: { values: readonly (number | null)[]; support?: StreamIntervalSupport }, movementCrop?: MovementCrop): StreamInterface {
  if (!transform.window && !transform.targetBounds && transform.shift === 0 && !legacy) return cloneRecording(stream);
  const source = isRawIBI(stream) ? nativeIBI(stream) : isNativeStream(stream) ? stream : new Stream(stream.type, recordedGrid(stream), legacyIntervalSupport(stream));
  const factory = isInternalStream(source) ? source : new Stream(stream.type);
  const effective = movementCrop?.discontinuities?.length ? { ...transform, sourceDiscontinuities: [...transform.sourceDiscontinuities ?? [], ...movementCrop.discontinuities] } : transform;
  const timing = transformTiming(source.getNativeTimingEvidence(), effective);
  const originals = source.getSamples();
  const movement = movementCrop?.boundarySamples.length ? [...originals, ...movementCrop.boundarySamples].sort((a, b) => a.time - b.time) : originals;
  const samples = transformSamples(stream.type, movement, intersectRecordingWindow(source.getNativeTimingEvidence(), transform), { movement: movementCrop, sourceSamples: originals, sourceTiming: source.getNativeTimingEvidence(), targetTiming: timing });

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
  const closingPoints = factory.getClosingDisplayPoints();

  if (closingPoints) result.setClosingDisplayPoints(closingPoints.flatMap(point => contains(point.time, transform.window) ?
    [{ time: shiftRecordingTime(point.time, transform.shift), value: point.value }] : []));

  return result;
}
