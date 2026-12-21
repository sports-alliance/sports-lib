import { acquisitionProjection, acquisitionSourceTime, acquisitionTimeAt, explicitMeasurementBounds, retainedSupportUsesAcquisitionClock, shiftRecordingTime } from './recording-clock';
import { DataDistance } from '../data/data.distance';
import { DataGNSSDistance } from '../data/data.gnss-distance';
import { DataHeartRate } from '../data/data.heart-rate';
import { isLengthDerivedSample } from './pool-length-projection';
import { IBIStream } from './ibi-stream';
import { cumulativeSampleOwner, eligibleCumulativeSample, type NativeSample, type NativeTimingEvidence, type SampleEvidence, type SampleId } from './native-stream';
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
  conflicted?: ReadonlySet<SampleId>;
  nonOwners?: ReadonlySet<SampleId>;
  /** Original discontinuities identified before a conflicting group can be clipped. */
  discontinuities?: RecordingWindow[];
  /** Original counter streams rebase each independent monotonic section. */
  counterSource?: { sourceId?: string; sensorId?: string };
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

  if (transform.sourceDiscontinuities?.length) {
    const keys = new Set(discontinuities.map(range => `${range.start}:${range.end}`));

    for (const pause of transform.sourceDiscontinuities) for (const range of transformRange(pause, transform)) {
      const key = `${range.start}:${range.end}`;

      if (!keys.has(key)) {
        keys.add(key);
        discontinuities.push(range);
      }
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

  if (!interval || !window && !interval.support || !window && shift === 0) return interval;

  if (sample.validity !== 'valid') return window ? undefined : interval;

  const bounds = explicitMeasurementBounds(sample, projection?.agrees ? projection.expected : sample.time,
    projection?.agrees ? projection.position : undefined, sourceTiming?.acquisitionClock)!;

  let left = Math.max(bounds.start, window?.start ?? -Infinity, extent?.start ?? -Infinity), right = Math.min(bounds.end, window?.end ?? Infinity, extent?.end ?? Infinity);

  if (window && left >= right) {
    if (pointAnchor === undefined) return undefined;
    left = right = pointAnchor;
  }

  if (left === bounds.start && right === bounds.end && (!interval.support || shift === 0)) return interval;
  const anchor = shiftRecordingTime(sample.time, shift);
  let acquisition = projection ?? acquisitionProjection(sample, sourceTiming, true);
  const originalEvidence = { ...sample.evidence, interval: { ...interval, support: undefined } };

  // A legacy retained interval can be raw-clock based even when its source
  // also supplies acquisition evidence. Preserve its actual original support.
  if (interval.support && acquisition?.agrees && !retainedSupportUsesAcquisitionClock(sample)) {
    const source = explicitMeasurementBounds({ time: sample.time, evidence: originalEvidence }, acquisition.expected, acquisition.position, sourceTiming?.acquisitionClock)!;

    if (bounds.start < source.start || bounds.end > source.end) acquisition = undefined;
  }

  const clock = targetTiming?.acquisitionClock;
  const position = acquisition?.agrees && clock ? acquisition.position : undefined;

  const original = explicitMeasurementBounds({ time: anchor, evidence: originalEvidence },
    position !== undefined && clock ? acquisitionTimeAt(clock, position) : anchor, position, clock)!;

  const start = Math.max(original.start, shiftRecordingTime(left, shift)), end = Math.min(original.end, shiftRecordingTime(right, shift));

  if (end < start) return undefined;
  const startOffsetMs = shiftRecordingTime(start, -anchor), endOffsetMs = shiftRecordingTime(end, -anchor);
  const rawLower = interval.direction === 'ending' ? -interval.durationMs : 0, rawUpper = rawLower + interval.durationMs;

  const preciseBounds = shiftRecordingTime(anchor, startOffsetMs) !== start || shiftRecordingTime(anchor, endOffsetMs) !== end ||
    position === undefined && (startOffsetMs < rawLower || endOffsetMs > rawUpper) ? { start, end } : undefined;

  return { ...interval, support: { startOffsetMs, endOffsetMs, preciseBounds } };
}

function rebasedCounter(sample: NativeSample, offset: number | undefined, boundary = false): NativeSample {
  if (offset === undefined && !boundary) return sample;
  const evidence = { ...sample.evidence, sourceValue: sample.evidence?.cropBoundary ? undefined : sample.evidence?.sourceValue ?? sample.value ?? undefined };

  if (boundary) evidence.discontinuityBefore = true;

  return { ...sample, value: offset === undefined ? sample.value : sample.value! - offset, evidence };
}

/** Retaining raw distance does not turn a reset into a negative counter or
 * connect the last point before a reset to its newly rebased start. */
function rebaseCounterSections(retained: readonly NativeSample[], source: NonNullable<MovementCrop['counterSource']>, position: (sample: NativeSample) => number, movement: MovementCrop): NativeSample[] {
  const resolved = movement.resolvedTimes;
  const boundaries = new Set(movement.boundarySamples.map(sample => sample.id));

  const eligible = (sample?: NativeSample): sample is NativeSample & { value: number } => eligibleCumulativeSample(sample) ||
    !!sample && boundaries.has(sample.id) && sample.validity === 'valid' && sample.value !== null;

  const ordered = retained.filter(sample => !resolved || resolved.has(sample.id) || sample.evidence?.cropBoundary).sort((a, b) => position(a) - position(b));
  const rebased = new Map<SampleId, NativeSample>();

  const sameSource = (a: NativeSample, b: NativeSample) => a.evidence?.segmentId === b.evidence?.segmentId &&
    (a.evidence?.sourceId ?? source.sourceId) === (b.evidence?.sourceId ?? source.sourceId) &&
    (a.evidence?.sensorId ?? source.sensorId) === (b.evidence?.sensorId ?? source.sensorId);

  let previous: NativeSample & { value: number } | undefined, offset = 0;

  for (let first = 0; first < ordered.length;) {
    let next = first + 1, owner = cumulativeSampleOwner(undefined, ordered[first]);

    while (next < ordered.length && position(ordered[next]) === position(ordered[first]) && sameSource(ordered[first], ordered[next]) && !ordered[next].evidence?.discontinuityBefore)
      owner = cumulativeSampleOwner(owner, ordered[next++]);

    // A nonnegative original tied alternative establishes the numeric baseline
    // even when an invalid last-supplied field currently owns the timestamp.
    let basis = owner;

    if (!eligible(basis)) for (let index = first; index < next; index++) {
      if (eligible(ordered[index])) basis = ordered[index];
    }

    if (eligible(basis)) {
      const same = previous && sameSource(previous, basis);
      const reset = !!same && basis.value < previous!.value;
      const boundary = reset || !!ordered[first].evidence?.discontinuityBefore;

      if (!same || boundary) offset = basis.value;
      let mark = boundary;

      for (let index = first; index < next; index++) {
        const sample = ordered[index], supplied = sample.validity !== 'missing';

        rebased.set(sample.id, rebasedCounter(sample, eligible(sample) ? offset : undefined, mark && supplied));

        if (supplied) mark = false;
      }

      previous = basis;
    } else if (owner || ordered[first].evidence?.discontinuityBefore) previous = undefined;
    first = next;
  }

  return retained.map(sample => rebased.get(sample.id) ?? sample);
}

interface SampleTransformOptions {
  movement?: MovementCrop;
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

    const pointAnchor = window && type === DataHeartRate.type && ['recorded', 'unknown', 'edited'].includes(sample.origin) &&
      !isLengthDerivedSample(sample.origin, sample.evidence, timing?.sourceId) && contains(position, window) && contains(position, segment) ? position : undefined;

    const interval = retainedInterval(sample, transform, { projection, sourceTiming: timing, targetTiming: options.targetTiming, extent: window ? segment : undefined, pointAnchor });

    if (window && (sample.evidence?.interval && sample.validity === 'valid' ? !interval : !contains(position, window))) continue;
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

    if (movementCrop?.counterSource) return rebaseCounterSections(retained, movementCrop.counterSource, position, movementCrop);
    let first: NativeSample & { value: number } | undefined;

    for (const sample of retained) if (eligibleCumulativeSample(sample) && (!first || position(sample) < position(first))) first = sample;

    if (first) return retained.map(sample => rebasedCounter(sample, eligibleCumulativeSample(sample) ? first!.value : undefined));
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
  const samples = transformSamples(stream.type, movement, intersectRecordingWindow(source.getNativeTimingEvidence(), transform), { movement: movementCrop, sourceTiming: source.getNativeTimingEvidence(), targetTiming: timing });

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
