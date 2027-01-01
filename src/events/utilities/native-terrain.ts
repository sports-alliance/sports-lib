import type { ActivityInterface } from '../../activities/activity.interface';
import { ActivityTypeGroups, ActivityTypesHelper } from '../../activities/activity.types';
import { activeRecordingSegments } from '../../activities/active-recording-timeline';
import { compatibilityGridLength, recordingTimeline } from '../../activities/activity-recording-timeline';
import { DataAltitude } from '../../data/data.altitude';
import { DataAltitudeSmooth } from '../../data/data.altitude-smooth';
import { DataDistance } from '../../data/data.distance';
import { DataLatitudeDegrees } from '../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../data/data.longitude-degrees';
import { DataGrade } from '../../data/data.grade';
import { DataGradeSmooth } from '../../data/data.grade-smooth';
import type { StreamInterface } from '../../streams/stream.interface';
import { beginChartGrade, type NativeRecordingBreak, type NativeSample } from '../../streams/native-stream';
import { Stream } from '../../streams/stream';
import type { RecordingWindow } from '../../streams/recording-transform';
import { calculatedMeasurementInterval, explicitMeasurementBounds, shiftRecordingTime } from '../../streams/recording-clock';
import { chartGradePair, isNativeStream, projectIntervalSupport } from '../../streams/stream-internal';
import { smoothTerrainAltitude, visitTerrainGrade } from './distance-intervals';
import { nativeTerrainDistanceRecording } from './native-movement';
import { CompensatedSum } from './compensated-sum';
import { prepareGeneratedGrade, type GeneratedGradeTiming } from './generated-grade-timing';
import { elapsedSecondPosition, inRecordingGapInterior, mergeRecordingWindows, recordingGapInteriors } from './native-measurement-support';
import { continuousMovement, cumulativeSteps, movementEndpoints, type MovementStep, type NativeDistanceRecording } from './native-movement-intervals';
import { nativeMovementRecording, sourceExtents, withinSource, type NativeMovementStream } from './native-movement-clock';
import type { Endpoint } from './native-coordinate-rows';

export { smoothTerrainAltitude };

export function terrainGradeEnabled(activity: ActivityInterface): boolean {
  return !ActivityTypesHelper.shouldExcludeTerrainSummaryMetrics(activity.type) && !!activity.parseOptions?.streams?.smooth?.grade;
}

export function gradeAdjustedSpeedEligible(activity: ActivityInterface): boolean {
  const group = ActivityTypesHelper.getActivityGroupForActivityType(activity.type);

  return group === ActivityTypeGroups.RunningGroup || group === ActivityTypeGroups.TrailRunningGroup ||
    group === ActivityTypeGroups.CyclingGroup || group === ActivityTypeGroups.MountainBikingGroup;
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
    const time = point.time, position = elapsedSecondPosition(time, bounds.start);
    const fraction = shiftRecordingTime(time, -step.start) / shiftRecordingTime(step.end, -step.start);

    const candidate: TerrainPair = { time, distance: sum.value + fraction * step.meters, altitude: value, ...position,
      exact: time === step.start || time === step.end, id: point.sample.id };

    const last = pairs[pairs.length - 1];

    if (!last || last.tick !== position.tick) pairs.push(candidate);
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

/** Pair sections are monotonic in distance. A positive first-to-last
 * displacement is equivalent to an eligible positive grade look-ahead. */
function hasPairedDisplacement(pairs: readonly TerrainPair[]): boolean {
  return pairs.length > 1 && pairs[pairs.length - 1].distance > pairs[0].distance;
}

interface TerrainGrades {
  raw: NativeSample[];
  smooth: NativeSample[];
  discontinuities: NativeRecordingBreak[];
}

/** Pair and filter each uninterrupted section once, with its exact outgoing
 * support. Both generation and lifecycle replacement use this same result. */
function terrainGrades(altitude: TerrainInputs, distance: NativeDistanceRecording, active: readonly RecordingWindow[], smoothGrade: boolean, chartPair: boolean): TerrainGrades {
  const raw: NativeSample[] = [], smooth: NativeSample[] = [];
  const second = chartPair ? beginChartGrade(raw) : undefined;
  const discontinuities: NativeRecordingBreak[] = [];
  let previousEnd: number | undefined;

  visitTerrainPairs(altitude.source, distance, active, pairs => {
    if (!hasPairedDisplacement(pairs)) return;

    if (altitude.smooth) {
      const heights = smoothTerrainAltitude(pairs.map(point => point.altitude));

      for (let index = 0; index < pairs.length; index++) pairs[index].altitude = heights[index];
    }

    let first = true;

    visitTerrainGrade(pairs, (index, grade, filtered) => {
      const { time, id } = pairs[index];
      const end = pairs[index + 1].time;

      // Only emitted intervals can establish a touching section boundary.
      if (first && previousEnd === time) discontinuities.push({ start: time, end: time });
      first = false;
      previousEnd = end;

      const interval = calculatedMeasurementInterval({ start: time, end }, 'starting');
      const evidence = second && interval.durationMs === 1000 && interval.support === undefined ? second : { interval };
      const sample: NativeSample = { id, time, value: grade, validity: 'valid', origin: 'calculated', evidence };

      raw.push(sample);

      if (smoothGrade) smooth.push({ ...sample, value: filtered });
    });
  });

  return { raw, smooth, discontinuities };
}

interface TerrainRegenerationOptions {
  isGenerated: (type: string) => boolean;
  receiver?: { activity: ActivityInterface; active: readonly RecordingWindow[] };
}

/** A changed window changes the filter and look-ahead context. Only replace
 * generated grade with available paired terrain. Adjustments are reconciled
 * after the receiving activity has generated its actual rate and grade. */
export function terrainRegenerationPlan(activity: ActivityInterface, streams: readonly StreamInterface[], bounds: RecordingWindow,
  { isGenerated, receiver }: TerrainRegenerationOptions): ReadonlySet<StreamInterface> {
  const receiving = receiver?.activity ?? activity;
  const grade = streams.find(stream => stream.type === DataGrade.type);
  const terrain = terrainGradeEnabled(receiving) && (!grade || isGenerated(grade.type)) ? nativeTerrainInputs(activity, isGenerated(DataAltitudeSmooth.type)) : undefined;
  const refreshSmooth = !!receiving.parseOptions?.streams?.smooth?.gradeSmooth;
  const generated = streams.filter(stream => (stream.type === DataGrade.type || refreshSmooth && stream.type === DataGradeSmooth.type) && isGenerated(stream.type));

  if (!terrain || !generated.length) return new Set();
  const active = receiver?.active ?? activeRecordingSegments(activity);

  const distance = terrain.legacyDistance ? { ...cumulativeSteps(terrain.legacyDistance, active), bounds, geographic: false } :
    nativeTerrainDistanceRecording(activity, active);

  let supported = false;

  if (distance) visitTerrainPairs(terrain.source, { ...distance, bounds }, active, pairs => {
    supported ||= hasPairedDisplacement(pairs);
  });

  return new Set(supported ? generated : []);
}

/** Paired terrain is a calculation view on the original clock. Its values
 * own only the interval ending at the next selected observation. */
export function nativeGradeFromDistance(activity: ActivityInterface, altitude: TerrainInputs,
  nativeDistance: NativeDistanceRecording | null, smoothGrade: boolean, chartOnly = false,
  provide?: (timing: GeneratedGradeTiming) => void): Stream[] {
  const bounds = recordingTimeline(activity), active = activeRecordingSegments(activity);

  const distance = altitude.legacyDistance ? { ...cumulativeSteps(altitude.legacyDistance, active), bounds, geographic: false } :
    nativeDistance ?? { steps: [], bounds, geographic: false, sourceInterval: false };

  const { raw, smooth, discontinuities } = terrainGrades(altitude, distance, active, smoothGrade,
    chartOnly && smoothGrade && !altitude.legacyDistance && !!chartGradePair.create);

  const length = compatibilityGridLength(activity.startDate, activity.endDate);
  const projectionEnd = Math.max(distance.bounds.end + 1, +activity.endDate - +activity.startDate + 1);

  const timing = { activityBounds: distance.bounds, discontinuities: discontinuities.length ? discontinuities : undefined };

  if (chartOnly && smoothGrade && !altitude.legacyDistance && raw.length && chartGradePair.create) {
    const pair = chartGradePair.create(DataGrade.type, DataGradeSmooth.type, raw, smooth, timing, length, projectionEnd);

    if (provide && pair[0].getNativeSampling() === pair[1].getNativeSampling()) {
      provide(prepareGeneratedGrade(activity, pair[1], smooth.length, bounds, active));
    }

    return pair;
  }

  const create = (type: string, samples: NativeSample[]) => Stream.fromImportedSamples(type, samples, timing,
    length, undefined, undefined, projectionEnd, projectIntervalSupport(samples, length, projectionEnd));

  const streams = [create(DataGrade.type, raw)];

  if (smoothGrade) streams.push(create(DataGradeSmooth.type, smooth));

  return streams;
}
