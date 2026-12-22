import type { ActivityInterface } from '../../activities/activity.interface';
import { ActivityTypeGroups, ActivityTypesHelper } from '../../activities/activity.types';
import { activeRecordingSegments, recordingSupportKey } from '../../activities/active-recording-timeline';
import { compatibilityGridLength, recordingTimeline } from '../../activities/activity-recording-timeline';
import { DataAltitude } from '../../data/data.altitude';
import { DataAltitudeSmooth } from '../../data/data.altitude-smooth';
import { DataSpeed } from '../../data/data.speed';
import { DataDistance } from '../../data/data.distance';
import { DataLatitudeDegrees } from '../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../data/data.longitude-degrees';
import { DataGrade } from '../../data/data.grade';
import { DataGradeSmooth } from '../../data/data.grade-smooth';
import { DataGradeAdjustedSpeed } from '../../data/data.grade-adjusted-speed';
import type { StreamInterface } from '../../streams/stream.interface';
import { affectedStreamAndStatTypes } from '../../activities/activity-edit-dependencies';
import type { NativeRecordingBreak, NativeSample } from '../../streams/native-stream';
import { Stream } from '../../streams/stream';
import type { RecordingWindow } from '../../streams/recording-transform';
import { calculatedMeasurementInterval, explicitMeasurementBounds, shiftRecordingTime } from '../../streams/recording-clock';
import { isNativeStream, projectIntervalSupport } from '../../streams/stream-internal';
import { medianFilter } from './helpers';
import { LowPassFilter } from './grade-calculator/low-pass-filter';
import { visitTerrainGrade } from './distance-intervals';
import { nativeTerrainDistanceRecording } from './native-movement';
import { hasTerrainOverlap, terrainMeasurementTiming } from './native-terrain-overlap';
import type { NativeMeasurementInterval } from './native-measurement-timing';
import { CompensatedSum } from './compensated-sum';
import { clipMeasurementWindow, inRecordingGapInterior, mergeRecordingWindows, recordingGapInteriors } from './native-measurement-support';
import { continuousMovement, cumulativeSteps, movementEndpoints, type MovementStep, type NativeDistanceRecording } from './native-movement-intervals';
import { nativeMovementRecording, sourceExtents, withinSource, type NativeMovementStream } from './native-movement-clock';
import type { Endpoint } from './native-coordinate-rows';

export function terrainGradeEnabled(activity: ActivityInterface): boolean {
  return !ActivityTypesHelper.shouldExcludeTerrainSummaryMetrics(activity.type) && !!activity.parseOptions?.streams?.smooth?.grade;
}

export function gradeAdjustedSpeedEligible(activity: ActivityInterface): boolean {
  const group = ActivityTypesHelper.getActivityGroupForActivityType(activity.type);

  return group === ActivityTypeGroups.RunningGroup || group === ActivityTypeGroups.TrailRunningGroup ||
    group === ActivityTypeGroups.CyclingGroup || group === ActivityTypeGroups.MountainBikingGroup;
}

export function smoothTerrainAltitude(values: number[]): number[] {
  // SAFETY: Both filters preserve finite numeric entries without introducing nulls.
  return LowPassFilter.smooth(medianFilter(values, 3)) as number[];
}

interface TerrainInputs {
  source: NativeMovementStream;
  smooth: boolean;
  legacyDistance?: NativeMovementStream;
}

/** A supplied smoothing stream retains authority. A library-owned smoothing
 * stream keeps its native original observations independently of its display
 * transform, including when those originals are retained only in the clone. */
export function nativeTerrainInputs(activity: ActivityInterface, generatedAltitudeSmooth: boolean): TerrainInputs | undefined {
  const streams = activity.getAllStreams();
  const smooth = streams.find(stream => stream.type === DataAltitudeSmooth.type);
  const generated = !!smooth && generatedAltitudeSmooth;
  const raw = streams.find(stream => stream.type === DataAltitude.type);
  const source = smooth && !generated ? smooth : raw ?? smooth;
  const distance = streams.find(stream => stream.type === DataDistance.type);

  const nativeDistance = distance ? !!nativeMovementRecording(distance) : [DataLatitudeDegrees.type, DataLongitudeDegrees.type].every(type =>
    nativeMovementRecording(streams.find(stream => stream.type === type)));

  // Grid-only inputs keep the historical grid calculation. In a mixed
  // recording an owned legacy stream still has its original one-second clock.
  if (!source || !isNativeStream(source) || distance && !isNativeStream(distance) ||
    !nativeDistance && !nativeMovementRecording(source)) return undefined;

  if (!distance && !nativeDistance) return undefined;

  return { source, smooth: generated || !smooth && !!activity.parseOptions?.streams?.smooth?.altitudeSmooth,
    legacyDistance: distance && !nativeDistance ? distance : undefined };
}

interface TerrainPair {
  time: number;
  distance: number;
  altitude: number;
  tick: number;
  deviation: number;
  exact: boolean;
  id: NativeSample['id'];
}

function visitTerrainPairs(altitude: NativeMovementStream, distance: NativeDistanceRecording, active: readonly RecordingWindow[], visit: (pairs: TerrainPair[]) => void): void {
  const { steps, bounds } = distance;
  const timing = altitude.getNativeTimingEvidence(), extents = sourceExtents(timing);
  const discontinuities = timing?.discontinuities ?? [];
  const gaps = mergeRecordingWindows([...discontinuities]), interiors = recordingGapInteriors(discontinuities);
  const sharedAltitudeEndpoints = new Set(gaps.filter(gap => gap.sharedEndpoint).map(gap => gap.start));
  const points = movementEndpoints(altitude);
  let pairs: TerrainPair[] = [], previous: Endpoint | undefined, stepIndex = 0, sum = new CompensatedSum();

  const flush = () => {
    if (pairs.length > 1) visit(pairs);
    pairs = [];
  };

  const startsSection = (next: MovementStep, previousStep: MovementStep): boolean =>
    !!next.breakBefore || next.start !== previousStep.end;

  const advance = () => {
    const previousStep = steps[stepIndex++];
    sum.add(previousStep.meters);
    const next = steps[stepIndex];

    if (next && startsSection(next, previousStep)) {
      flush();
      sum = new CompensatedSum();
    }
  };

  const pair = (point: Endpoint, value: number) => {
    const step = steps[stepIndex];
    const time = point.time, elapsed = shiftRecordingTime(time, -bounds.start), tick = Math.round(elapsed / 1000);
    const fraction = shiftRecordingTime(time, -step.start) / shiftRecordingTime(step.end, -step.start);

    const candidate: TerrainPair = { time, distance: sum.value + fraction * step.meters, altitude: value, tick,
      deviation: Math.abs(shiftRecordingTime(elapsed, -tick * 1000)), exact: time === step.start || time === step.end, id: point.sample.id };

    const last = pairs[pairs.length - 1];

    if (!last || last.tick !== tick) pairs.push(candidate);
    else if (candidate.deviation < last.deviation || candidate.deviation === last.deviation && candidate.exact && !last.exact)
      pairs[pairs.length - 1] = candidate;
  };

  for (const [index, point] of points.entries()) {
    const { sample, time } = point;

    if (time < bounds.start) continue;

    if (time > bounds.end) break;
    const value = sample.value;
    const interval = sample.evidence?.interval?.support && explicitMeasurementBounds({ time: sample.rawTime ?? time, evidence: sample.evidence });

    if (sample.validity !== 'valid' || sample.origin === 'repaired' || value === null || !Number.isFinite(value) ||
      inRecordingGapInterior(interiors, time) || !withinSource(time, sample, timing, extents) || interval && (time < interval.start || time > interval.end)) {
      flush();
      previous = undefined;
      continue;
    }

    if (previous && !continuousMovement(previous, point, active, gaps)) flush();
    previous = point;

    while (stepIndex < steps.length && steps[stepIndex].end < time) advance();
    const step = steps[stepIndex];

    if (!step || time < step.start) {
      flush();
      continue;
    }

    pair(point, value);

    // At a shared section endpoint the closing observation can also anchor the
    // next section. A separately supplied tied observation owns that opening.
    const next = steps[stepIndex + 1];

    const pathChange = time === step.end && next && next.start === time && startsSection(next, step);

    if (pathChange || sharedAltitudeEndpoints.has(time)) {
      if (pathChange) advance();
      else flush();

      if (points[index + 1]?.time !== time) pair(point, value);
    }
  }

  flush();
}

interface TerrainGrades {
  raw: NativeMeasurementInterval[];
  smooth: NativeMeasurementInterval[];
}

/** Pair and filter each uninterrupted section once, with its exact outgoing
 * support. Both generation and lifecycle replacement use this same result. */
function terrainGrades(altitude: TerrainInputs, distance: NativeDistanceRecording, active: readonly RecordingWindow[], smoothGrade: boolean): TerrainGrades {
  const raw: NativeMeasurementInterval[] = [], smooth: NativeMeasurementInterval[] = [];
  let run = 0;

  visitTerrainPairs(altitude.source, distance, active, pairs => {
    if (altitude.smooth) {
      const heights = smoothTerrainAltitude(pairs.map(point => point.altitude));

      for (let index = 0; index < pairs.length; index++) pairs[index].altitude = heights[index];
    }

    visitTerrainGrade(pairs, (index, grade, filtered) => {
      const { time, id } = pairs[index];
      const end = pairs[index + 1].time, periodMs = shiftRecordingTime(end, -time);

      const sample: NativeSample = { id, time, value: grade, validity: 'valid', origin: 'calculated',
        evidence: { interval: calculatedMeasurementInterval({ start: time, end }, 'starting') } };

      raw.push({ start: time, end, sample, periodMs, run });

      if (smoothGrade) smooth.push({ start: time, end, sample: { ...sample, value: filtered }, periodMs, run });
    });
    run++;
  });

  return { raw, smooth };
}

/** A valid paired grade alone cannot replace retained adjusted speed. Require
 * real overlap with the receiving recording's eligible speed support. */
function nativeTerrainReplacementSupport(activity: ActivityInterface, terrain: TerrainInputs, bounds: RecordingWindow,
  active: readonly RecordingWindow[], adjustment?: { speed?: StreamInterface }) {
  const distance = terrain.legacyDistance ? { steps: cumulativeSteps(terrain.legacyDistance, active).steps, bounds, geographic: false } :
    nativeTerrainDistanceRecording(activity, active);

  if (!distance) return { grade: false, adjusted: false };
  const { raw } = terrainGrades(terrain, { ...distance, bounds }, active, false);

  if (!raw.length || !adjustment) return { grade: raw.length > 0, adjusted: false };
  const support: readonly RecordingWindow[] = adjustment.speed ? terrainMeasurementTiming(activity, adjustment.speed, active).intervals : distance.steps;

  return { grade: true, adjusted: hasTerrainOverlap(support, raw, bounds) };
}

interface TerrainRegenerationOptions {
  isGenerated: (type: string) => boolean;
  hasDetachedSpeed: () => boolean;
  receiver?: { activity: ActivityInterface; active: readonly RecordingWindow[] };
  timerEdited?: boolean;
}

/** A changed window changes the filter and look-ahead context. Discard
 * generated terrain only when its input recording is still available. */
export function terrainRegenerationPlan(activity: ActivityInterface, streams: readonly StreamInterface[], bounds: RecordingWindow,
  { isGenerated, hasDetachedSpeed, receiver, timerEdited = false }: TerrainRegenerationOptions) {
  const receiving = receiver?.activity ?? activity;
  const grade = streams.find(stream => stream.type === DataGrade.type);
  const smooth = streams.find(stream => stream.type === DataGradeSmooth.type);
  const speed = streams.find(stream => stream.type === DataSpeed.type && (!timerEdited || !isGenerated(stream.type)));
  const terrain = terrainGradeEnabled(receiving) && (!grade || isGenerated(grade.type)) ? nativeTerrainInputs(activity, isGenerated(DataAltitudeSmooth.type)) : undefined;
  const dependencies = affectedStreamAndStatTypes(new Set([DataGrade.type])).types;
  const adjustedTypes = affectedStreamAndStatTypes(new Set([DataGradeAdjustedSpeed.type])).types;
  const generated = streams.filter(stream => dependencies.has(stream.type) && isGenerated(stream.type));
  const adjusted = generated.filter(stream => adjustedTypes.has(stream.type));
  const refreshSmooth = !!receiving.parseOptions?.streams?.smooth?.gradeSmooth;
  const gradeOutputs = generated.filter(stream => !adjustedTypes.has(stream.type) && (refreshSmooth || stream.type !== DataGradeSmooth.type));
  const adjustedOutputs = gradeAdjustedSpeedEligible(receiving) && (!!speed || !hasDetachedSpeed()) ? adjusted : [];
  const rebuildSmooth = !!terrain && refreshSmooth && (!smooth || isGenerated(smooth.type));
  const replacements = new Set<StreamInterface>();

  if ((!terrain || !gradeOutputs.length) && !adjustedOutputs.length) return { replacements, adjusted };
  const originalActive = activeRecordingSegments(activity);
  const active = receiver ? originalActive.flatMap(segment => clipMeasurementWindow(segment, receiver.active)) : originalActive;

  const support = terrain && (gradeOutputs.length || rebuildSmooth && adjustedOutputs.length) ?
    nativeTerrainReplacementSupport(activity, terrain, bounds, active, rebuildSmooth && adjustedOutputs.length ? { speed } : undefined) : undefined;

  if (support?.grade) for (const stream of gradeOutputs) replacements.add(stream);
  let replaceAdjusted = !!support?.adjusted;

  // A retained independent smoothed grade is unaffected by crop filtering.
  // Timer edits and a receiver with different active support rebuild its
  // adjustment only from the actual retained speed and grade intersection.
  if (!replaceAdjusted && !(support?.grade && rebuildSmooth) && smooth && adjustedOutputs.length &&
    (timerEdited || receiver && recordingSupportKey(active) !== recordingSupportKey(originalActive))) {
    const rates = speed ? terrainMeasurementTiming(activity, speed, active).intervals : nativeTerrainDistanceRecording(activity, active)?.steps ?? [];
    const grades = terrainMeasurementTiming(activity, smooth, active).intervals;
    replaceAdjusted = hasTerrainOverlap(rates, grades, bounds);
  }

  if (replaceAdjusted) for (const stream of adjustedOutputs) replacements.add(stream);

  return { replacements, adjusted };
}

/** Paired terrain is a calculation view on the original clock. Its values
 * own only the interval ending at the next selected observation. */
export function nativeGradeFromDistance(activity: ActivityInterface, altitude: TerrainInputs,
  nativeDistance: NativeDistanceRecording | null, smoothGrade: boolean): Stream[] {
  const bounds = recordingTimeline(activity), active = activeRecordingSegments(activity);

  const distance = altitude.legacyDistance ? { steps: cumulativeSteps(altitude.legacyDistance, active).steps, bounds, geographic: false } :
    nativeDistance ?? { steps: [], bounds, geographic: false };

  const { raw, smooth } = terrainGrades(altitude, distance, active, smoothGrade);
  const length = compatibilityGridLength(activity.startDate, activity.endDate);
  const projectionEnd = Math.max(distance.bounds.end + 1, +activity.endDate - +activity.startDate + 1);

  const create = (type: string, intervals: NativeMeasurementInterval[]) => {
    const samples = intervals.map(interval => interval.sample);

    const discontinuities: NativeRecordingBreak[] = intervals.flatMap((interval, index) => index > 0 && intervals[index - 1].end === interval.start &&
      intervals[index - 1].run !== interval.run ? [{ start: interval.start, end: interval.start }] : []);

    return Stream.fromImportedSamples(type, samples, { activityBounds: distance.bounds, discontinuities: discontinuities.length ? discontinuities : undefined },
      length, undefined, undefined, projectionEnd, projectIntervalSupport(samples, length, projectionEnd));
  };

  const streams = [create(DataGrade.type, raw)];

  if (smoothGrade) streams.push(create(DataGradeSmooth.type, smooth));

  return streams;
}
