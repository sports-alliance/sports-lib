import type { GeographicSmoothing } from '../../activities/activity-parsing-options';
import { cumulativeContinuity, cumulativeSampleOwner, eligibleCumulativeSample, type NativeRecordingBreak, type NativeSample, type NativeSampleInput } from '../../streams/native-stream';
import type { RecordingWindow } from '../../streams/recording-transform';
import { isLengthDerivedSample } from '../../streams/pool-length-projection';
import { shiftRecordingTime } from '../../streams/recording-clock';
import { CompensatedSum } from './compensated-sum';
import { geographicDisplacement, sameGeographicPosition, smoothGeographicSection, type GeographicCoordinate } from './geographic-smoothing';
import { firstOverlappingSegment, mergeRecordingWindows } from './native-measurement-support';
import { resolvedMovementSamples, sourceExtents, withinSource, type CoordinateRecording, type NativeMovementStream } from './native-movement-clock';
import { sameSection, visitCoordinates, type Endpoint, type MovementSample } from './native-coordinate-rows';

function continuousRecording(left: Endpoint, right: Endpoint, breaks: readonly NativeRecordingBreak[]): boolean {
  if (right.time <= left.time || !sameSection(left, right) || right.breakBefore) return false;
  const gap = breaks[firstOverlappingSegment(breaks, left.time)];

  return !gap || gap.start > right.time || gap.start === right.time && (gap.end > gap.start || gap.sharedEndpoint === true);
}

/** Timer exclusions limit active displacement without erasing an original path. */
function structuralMovementBreaks(original: readonly NativeRecordingBreak[], merged: readonly NativeRecordingBreak[]): readonly NativeRecordingBreak[] {
  return original.some(gap => gap.inheritedTimerPause || gap.sharedEndpoint) ?
    mergeRecordingWindows(original.filter(gap => !gap.inheritedTimerPause && !gap.sharedEndpoint)) : merged;
}

function withinActiveMovement(left: Endpoint, right: Endpoint, active: readonly RecordingWindow[]): boolean {
  const segment = active[firstOverlappingSegment(active, left.time)];

  return !!segment && left.time >= segment.start && right.time <= segment.end;
}

/** Cumulative endpoints own a whole observed displacement or none. A timer or
 * structural break cannot be proportionally interpolated from two positions. */
export function continuousMovement(left: Endpoint, right: Endpoint, active: readonly RecordingWindow[], breaks: readonly NativeRecordingBreak[]): boolean {
  return continuousRecording(left, right, breaks) && withinActiveMovement(left, right, active);
}

/** Timer sections may share a real endpoint without losing either observed
 * displacement. Source point breaks retain their stronger arrival semantics. */
function sharedMovementEndpoints(active: readonly RecordingWindow[], breaks: readonly NativeRecordingBreak[]): Set<number> {
  const endpoints = new Set<number>();

  for (let index = 1; index < active.length; index++) if (active[index].start === active[index - 1].end) endpoints.add(active[index].start);

  for (const gap of breaks) if (gap.sharedEndpoint) endpoints.add(gap.start);

  return endpoints;
}

export interface MovementStep extends RecordingWindow {
  meters: number;
  id: NativeSample['id'];
  breakBefore?: boolean;
  calculatedBoundary?: true;
}

export interface GeographicMovement {
  samples: NativeSampleInput[];
  steps: MovementStep[];
  distance: number;
  sourceInterval: boolean;
  sections?: GeographicSection[];
  sharedEndpoints: ReadonlySet<number>;
}

interface GeographicSection {
  points: GeographicCoordinate[];
  sharedStart?: true;
}

interface GeographicMovementOptions {
  range: RecordingWindow;
  retainSteps?: boolean;
  retainSamples?: boolean;
  captureSections?: boolean;
  visitStep?: (left: Endpoint, right: Endpoint) => void;
  visitPoint?: (point: Endpoint, eligible: boolean) => void;
  visitTimerExcludedArrival?: (id: NativeSample['id']) => void;
}

export function geographicMovement(recording: CoordinateRecording, active: readonly RecordingWindow[],
  { range, retainSteps = true, retainSamples = true, captureSections = false, visitStep, visitPoint, visitTimerExcludedArrival }: GeographicMovementOptions): GeographicMovement {
  const sum = new CompensatedSum(), samples: NativeSampleInput[] = [], steps: MovementStep[] = [];
  const sections: GeographicSection[] | undefined = captureSections ? [] : undefined;
  const sharedEndpoints = sharedMovementEndpoints(active, recording.breaks);
  const structuralBreaks = structuralMovementBreaks([...(recording.latitudeTiming?.discontinuities ?? []), ...(recording.longitudeTiming?.discontinuities ?? [])], recording.breaks);
  let previous: Endpoint | undefined, previousConnected = false, sourceInterval = false;

  visitCoordinates(recording, point => {
    if (point.time < range.start || point.time > range.end) return;

    if (!point.position || !withinSource(point.time, point.sample, recording.latitudeTiming, recording.latitudeExtents) || !withinSource(point.time, point.sample, recording.longitudeTiming, recording.longitudeExtents)) {
      visitPoint?.(point, false);
      previous = undefined;
      previousConnected = false;

      return;
    }

    visitPoint?.(point, true);
    const connected = previous && continuousMovement(previous, point, active, recording.breaks);
    const sourceConnected = !!previous && (connected || continuousRecording(previous, point, structuralBreaks));
    sourceInterval ||= sourceConnected;

    if (sourceConnected && !connected) visitTimerExcludedArrival?.(point.sample.id);
    const startsAtSharedEndpoint = connected && previous && sharedEndpoints.has(previous.time);
    let stationaryBefore: true | undefined;

    if (connected && previous?.position) {
      const meters = geographicDisplacement(previous.position, point.position);
      sum.add(meters);
      stationaryBefore = meters === 0 ? true : undefined;
      visitStep?.(previous, point);

      if (retainSteps) steps.push({ start: previous.time, end: point.time, meters, id: point.sample.id, breakBefore: !previousConnected || !!startsAtSharedEndpoint,
        calculatedBoundary: previous.sample.evidence?.cropBoundary || point.sample.evidence?.cropBoundary ? true : undefined });
    }

    if (retainSamples || captureSections) samples.push({ id: point.sample.id, time: point.time, value: sum.value, origin: 'calculated',
      evidence: samples.length && !sourceConnected ? { discontinuityBefore: true } : undefined });

    if (sections) {
      if (!connected) sections.push({ points: [] });
      else if (startsAtSharedEndpoint) {
        const preceding = sections[sections.length - 1].points;
        sections.push({ points: [{ ...preceding[preceding.length - 1], stationaryBefore: undefined }], sharedStart: true });
      }

      sections[sections.length - 1].points.push({ time: point.time, position: point.position, distance: sum.value, stationaryBefore });
    }

    previous = point;
    previousConnected = !!connected;
  });

  return { samples, steps, distance: sum.value, sourceInterval, sections, sharedEndpoints };
}

/** Re-evaluate displacement on fitted coordinates without modifying the source
 * positions, timestamps or the recording boundaries used by the default path. */
export function selectedGeometry(raw: GeographicMovement, policy: GeographicSmoothing, retainSteps: boolean, observeFit?: () => void): GeographicMovement {
  if (policy === 'raw' || !raw.sections) return raw;
  const sum = new CompensatedSum(), samples: NativeSampleInput[] = [], steps: MovementStep[] = [];
  let sampleIndex = 0;

  for (const { points: section, sharedStart } of raw.sections) {
    const positions = smoothGeographicSection(section, policy);

    for (let index = sharedStart ? 1 : 0; index < section.length; index++) {
      const sample = raw.samples[sampleIndex++];

      if (observeFit && !sameGeographicPosition(section[index].position, positions[index])) observeFit();

      if (index > 0) {
        const meters = section[index].stationaryBefore ? 0 : geographicDisplacement(positions[index - 1], positions[index]);
        sum.add(meters);

        if (retainSteps) steps.push({ start: section[index - 1].time, end: sample.time, meters, id: sample.id!, breakBefore: index === 1 });
      }

      samples.push({ ...sample, value: sum.value });
    }
  }

  return { samples, steps, distance: sum.value, sourceInterval: raw.sourceInterval, sharedEndpoints: raw.sharedEndpoints };
}

export interface CounterSteps {
  steps: MovementStep[];
  distance: number;
  sourceInterval: boolean;
  sharedEndpoints: ReadonlySet<number>;
  plateau?: { start: number; end: number; total: number; jumpEnd: number };
  /** Original counter interruptions independent of located timer coverage. */
  sectionStarts?: number[];
}

interface CounterOptions {
  retainSteps?: boolean;
  range?: RecordingWindow;
  captureSectionStarts?: boolean;
  /** Returning false ends the scan at the first qualifying interval. */
  visitStep?: (left: Endpoint, right: Endpoint) => void | false;
  visitBackwardChange?: (left: Endpoint, right: Endpoint) => void;
  resolved?: readonly MovementSample[];
  lengthOnly?: boolean;
}

/** Resolve tied scalar rows before testing a family's numerical eligibility. */
export function movementEndpoints(source: NativeMovementStream, resolved = resolvedMovementSamples(source), lengthOnly?: boolean): Endpoint[] {
  const timing = source.getNativeTimingEvidence();
  const points: Endpoint[] = [];
  let pendingBreak: Endpoint | undefined;

  for (const sample of resolved) {
    if (lengthOnly !== undefined && isLengthDerivedSample(sample.origin, sample.evidence, timing?.sourceId) !== lengthOnly) continue;

    const point = { time: sample.time, sample, source: sample.evidence?.sourceId ?? timing?.sourceId,
      sensor: sample.evidence?.sensorId ?? timing?.sensorId, breakBefore: sample.evidence?.discontinuityBefore };

    if (cumulativeContinuity(sample) === 'omitted') {
      if (point.breakBefore || sample.evidence?.counterResetBefore) pendingBreak = point;
      continue;
    }

    if (pendingBreak && sameSection(pendingBreak, point)) point.breakBefore = true;
    pendingBreak = undefined;
    const last = points[points.length - 1];

    if (last && last.time === point.time && sameSection(last, point) && !point.breakBefore) {
      if (cumulativeSampleOwner(last.sample, sample) === last.sample) {
        last.breakBefore ||= !!sample.evidence?.counterResetBefore;
        continue;
      }

      point.breakBefore = last.breakBefore || !!sample.evidence?.counterResetBefore;
      points[points.length - 1] = point;
    } else {
      point.breakBefore ||= !!sample.evidence?.counterResetBefore;
      points.push(point);
    }
  }

  return points;
}

export function cumulativeSteps(source: NativeMovementStream, active: readonly RecordingWindow[],
  { retainSteps = true, range, captureSectionStarts = false, visitStep, visitBackwardChange, resolved = resolvedMovementSamples(source), lengthOnly = false }: CounterOptions = {}): CounterSteps {
  const timing = source.getNativeTimingEvidence(), originalBreaks = timing?.discontinuities ?? [], extents = sourceExtents(timing);
  const breaks = mergeRecordingWindows([...originalBreaks]);

  // The receiving altitude support already splits at retained timer gaps. A
  // counter's intrinsic section restarts only on actual recording breaks.
  const structuralBreaks = structuralMovementBreaks(originalBreaks, breaks);

  const points = movementEndpoints(source, resolved, lengthOnly);
  const sharedEndpoints = sharedMovementEndpoints(active, breaks);

  const steps: MovementStep[] = [], sum = new CompensatedSum();
  const sectionStarts: number[] | undefined = captureSectionStarts ? [] : undefined;
  let previous: Endpoint | undefined, first: NativeSample | undefined, positive = 0, continuousRecord = true, previousConnected = false, sourceInterval = false;
  let firstStep: MovementStep | undefined, lastEnd = 0, lastMeters = 0, stepCount = 0;

  for (const point of points) {
    const sample = point.sample;

    if (!eligibleCumulativeSample(sample) || !withinSource(sample.time, sample, timing, extents)) {
      if (sectionStarts && previous && withinSource(sample.time, sample, timing, extents)) sectionStarts.push(point.time);
      previous = undefined;
      continuousRecord = false;
      previousConnected = false;
      continue;
    }

    const nondecreasing = previous && sample.value >= previous.sample.value!;

    if (visitBackwardChange && previous && !nondecreasing && continuousRecording(previous, point, breaks)) visitBackwardChange(previous, point);
    const sourceConnected = nondecreasing && previous && continuousRecording(previous, point, breaks);
    const connected = sourceConnected && previous && withinActiveMovement(previous, point, active);
    sourceInterval ||= !!nondecreasing && !!previous && (!range || previous.time >= range.start && point.time <= range.end) &&
      (sourceConnected || continuousRecording(previous, point, structuralBreaks));

    if (sectionStarts && first && !sourceConnected &&
      (structuralBreaks === breaks || !nondecreasing || !previous || !continuousRecording(previous, point, structuralBreaks))) sectionStarts.push(point.time);
    first ??= sample;

    if (connected && previous) {
      if (visitStep?.(previous, point) === false) break;
      const meters = sample.value - previous.sample.value!;

      if (meters > 0) positive++;
      sum.add(meters);
      stepCount++;
      lastEnd = point.time;
      lastMeters = meters;

      if (!firstStep) firstStep = { start: previous.time, end: point.time, meters, id: sample.id, calculatedBoundary: previous.sample.evidence?.cropBoundary || sample.evidence?.cropBoundary ? true : undefined };

      if (retainSteps) steps.push({ start: previous.time, end: point.time, meters, id: sample.id, breakBefore: !previousConnected || sharedEndpoints.has(previous.time) });
    } else if (previous) continuousRecord = false;

    previous = point;
    previousConnected = !!connected;
  }

  const plateau = continuousRecord && positive === 1 && first?.value === 0 && !first.evidence?.sourceValue && firstStep && !firstStep.calculatedBoundary && firstStep.meters > 0 && stepCount >= 3 && lastMeters === 0 ?
    { start: firstStep.start, end: lastEnd, total: firstStep.meters, jumpEnd: firstStep.end } : undefined;

  return { steps, plateau, distance: sum.value, sourceInterval, sharedEndpoints, sectionStarts };
}

/** Use the same eligibility as distance and speed without constructing a path. */
export function hasSupportedCounterMovement(source: NativeMovementStream, active: readonly RecordingWindow[]): boolean {
  let supported = false;

  cumulativeSteps(source, active, { retainSteps: false, visitStep: () => {
    supported = true;

    return false;
  } });

  return supported;
}

export interface NativeDistanceRecording {
  steps: readonly MovementStep[];
  bounds: RecordingWindow;
  geographic: boolean;
  /** An eligible original interval exists even if the current timer excludes it. */
  sourceInterval: boolean;
  /** Original path used for a captured movement profile. */
  pathSource?: 'counter' | 'coordinates';
  sectionStarts?: readonly number[];
  lengthDerived?: boolean;
}

export function distanceWithinSteps(steps: readonly MovementStep[], range: RecordingWindow): number | null {
  const sum = new CompensatedSum();
  let covered = false;

  for (let index = firstOverlappingSegment(steps, range.start); index < steps.length && steps[index].start < range.end; index++) {
    const step = steps[index];
    const overlap = shiftRecordingTime(Math.min(range.end, step.end), -Math.max(range.start, step.start));

    if (overlap <= 0) continue;
    covered = true;
    sum.add(step.meters * (overlap / shiftRecordingTime(step.end, -step.start)));
  }

  return covered ? sum.value : null;
}

export function nativeDistanceWithin(recording: NativeDistanceRecording, range = recording.bounds): number | null {
  const distance = distanceWithinSteps(recording.steps, range);

  return distance !== null && recording.geographic ? Math.round(distance * 100) / 100 : distance;
}
