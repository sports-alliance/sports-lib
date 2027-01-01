import type { ActivityInterface } from '../../activities/activity.interface';
import { activeRecordingSegments } from '../../activities/active-recording-timeline';
import { compatibilityGridLength, recordingTimeline } from '../../activities/activity-recording-timeline';
import { DataSpeed } from '../../data/data.speed';
import { DataGradeAdjustedSpeed } from '../../data/data.grade-adjusted-speed';
import { DataGrade } from '../../data/data.grade';
import { DataGradeSmooth } from '../../data/data.grade-smooth';
import { validHorizontalSpeed } from '../../stats/speed-derived-stats';
import { isOriginalSampleOrigin, registerChartAdjustment, type NativeRecordingBreak, type NativeSample, type SampleId } from '../../streams/native-stream';
import type { RecordingWindow } from '../../streams/recording-transform';
import type { NativeStreamInterface, StreamInterface } from '../../streams/stream.interface';
import { Stream } from '../../streams/stream';
import { compatibilityCell, projectIntervalSupport } from '../../streams/stream-internal';
import { calculatedMeasurementInterval } from '../../streams/recording-clock';
import { hasNativeRecording, isInternalStream, isNativeStream, legacyIntervalSupport, recordedGrid } from '../../streams/stream-views';
import type { GeneratedGradeTiming } from './generated-grade-timing';
import { GradeCalculator } from './grade-calculator/grade-calculator';
import { firstObservationAtOrAfter, firstOverlappingSegment, mergeRecordingWindows, ordinaryDurationOwners } from './native-measurement-support';
import { pointIntervalBounds } from './native-point-timing';
import { nativeClosingObservation, nativeMeasurementTiming, visitMeasurementOverlap, type NativeMeasurementInterval, type NativeMeasurementTiming, type NativeTimingInspection } from './native-measurement-timing';

/** Use original native observations or the established legacy measurement grid. */
export function measurementSource(stream: StreamInterface, includeLegacyTransform = true, inspect = false) {
  return isNativeStream(stream) && hasNativeRecording(stream) ? stream :
    new Stream(stream.type, recordedGrid(stream, includeLegacyTransform, inspect), legacyIntervalSupport(stream, inspect));
}

/** A legacy recording retains its original grid clock and any explicit
 * durations. A native recording never acquires coverage from its display. */
export function streamMeasurementTiming(activity: ActivityInterface, stream: StreamInterface, active?: readonly RecordingWindow[],
  pointIntegration: 'forward' | 'midpoint' | 'observations' = 'forward', inspection?: NativeTimingInspection): NativeMeasurementTiming {
  const source = measurementSource(stream, true, inspection?.readOnly);
  const speed = stream.type === DataSpeed.type || stream.type === DataGradeAdjustedSpeed.type;

  return nativeMeasurementTiming(activity, source, active, speed ? validHorizontalSpeed : undefined, pointIntegration, false, undefined, undefined, inspection);
}

function adjustedSpeedValue(speed: number, grade?: number): number | undefined {
  if (speed === 0) return 0;

  if (speed < 0 || grade === undefined) return undefined;
  const value = Math.round(GradeCalculator.estimateAdjustedSpeed(speed, grade) * 100) / 100;

  return validHorizontalSpeed(value) ? value : undefined;
}

function conflictingClock(timing: NativeMeasurementTiming): (time: number) => boolean {
  const conflicts = timing.issues.filter(issue => issue.kind === 'source-conflict');
  const endpoints = new Set(conflicts.flatMap(issue => [issue.start, issue.end]));
  const ranges = mergeRecordingWindows(conflicts);

  return time => endpoints.has(time) || (ranges[firstOverlappingSegment(ranges, time)]?.start ?? Infinity) < time;
}

/** Show an original speed with insufficient timing context only where native
 * terrain actually covers that instant. Sparse display points own no interval. */
function unsupportedSpeedDisplay(speed: NativeStreamInterface | Stream, rates: NativeMeasurementTiming, grades: NativeMeasurementTiming,
  adjusted: Stream, adjustmentSamples: readonly NativeSample[], closing: readonly { time: number; value: number }[], projectionEnd: number): { time: number; value: number }[] {
  const insufficient = new Set(rates.issues.flatMap(issue => issue.kind === 'insufficient-context' && issue.end > issue.start ? [issue.start] : []));

  if (!insufficient.size || !grades.intervals.length) return [];
  const supported = new Set(rates.intervals.map(interval => interval.sample));
  const gradeOwners = ordinaryDurationOwners(grades.observations, point => point.sample.validity);
  const gradePoints = new Map(grades.observations.map(point => [point.sample, point]));
  const rateConflict = conflictingClock(rates), gradeConflict = conflictingClock(grades);
  const grid = recordedGrid(adjusted), closingCells = new Set(closing.map(point => compatibilityCell(point.time, 'valid', projectionEnd)));
  const candidates: { time: number; value: number; index: number; id: SampleId }[] = [];

  for (const { time, sample } of ordinaryDurationOwners(rates.observations, point => point.sample.validity)) {
    if (!insufficient.has(time) || supported.has(sample) || sample.validity !== 'valid' || !validHorizontalSpeed(sample.value) ||
      !isOriginalSampleOrigin(sample.origin) || sample.evidence?.interval || sample.evidence?.timestampEdited || sample.evidence?.cropBoundary || rateConflict(time)) continue;
    // Retain the distinction from genuine closing points without new wire data.
    const previous = adjustmentSamples[firstObservationAtOrAfter(adjustmentSamples, time) - 1];

    if (previous && pointIntervalBounds({ sample: previous, time: previous.time })?.end === time) continue;
    const index = compatibilityCell(time, 'valid', projectionEnd);

    if (index === undefined || index >= grid.length || grid[index] != null || closingCells.has(index) ||
      index !== compatibilityCell(sample.time, 'valid', projectionEnd)) continue;
    const section = rates.supportSegments[firstOverlappingSegment(rates.supportSegments, time)];
    const rate = rates.intervals[firstOverlappingSegment(rates.intervals, time)];
    const terrain = grades.intervals[firstOverlappingSegment(grades.intervals, time)];
    const source = sample.evidence?.segmentId, extent = source === undefined ? undefined : rates.sourceExtents.get(source);

    if (!section || time < section.start || extent && (time < extent.start || time >= extent.end) || rate && rate.start <= time ||
      !terrain || terrain.start > time || terrain.start < Math.max(section.start, extent?.start ?? -Infinity)) continue;
    const gradePoint = gradeOwners[firstObservationAtOrAfter(gradeOwners, time)];
    const gradeAnchor = gradePoints.get(terrain.sample);
    const explicit = gradeAnchor && pointIntervalBounds(gradeAnchor, grades.sourceTiming);

    // A clipped interval may resume after an invalid observation or timer pause.
    // Its supported duration is unchanged, but its earlier slope is not a new local display observation.
    if (explicit && terrain.start > explicit.start ||
      gradePoint?.time === time && (gradePoint.sample.validity !== 'valid' || gradePoint.sample.value !== terrain.sample.value) ||
      gradeConflict(time) || gradeConflict(terrain.sample.time)) continue;
    const value = adjustedSpeedValue(sample.value, terrain.sample.value!);

    if (value !== undefined) candidates.push({ time, value, index, id: sample.id });
  }

  if (!candidates.length) return [];
  // Match the source's final supplied cell owner, including invalid collisions.
  // The actual calculation above always uses the precise native clock.
  const cells = new Set(candidates.map(candidate => candidate.index)), owners = new Map<number, SampleId>();

  for (const sample of speed.getSamples()) {
    const index = compatibilityCell(sample.time, sample.validity, projectionEnd);

    if (index !== undefined && cells.has(index)) owners.set(index, sample.id);
  }

  return candidates.flatMap(({ time, value, index, id }) => owners.get(index) === id ? [{ time, value }] : []);
}

interface NativeAdjustmentInput {
  readonly stream: Stream;
  readonly revision: number;
  readonly timing: NativeMeasurementTiming;
}

/** Forward native speed and smooth-grade support owned by one adjustment calculation. */
export interface NativeAdjustmentPreparation {
  readonly activity: ActivityInterface;
  readonly active: readonly RecordingWindow[];
  readonly speed?: NativeAdjustmentInput;
  readonly grade?: NativeAdjustmentInput;
}

/** Adjustment and summary inputs use uninspected forward timing, with horizontal-speed eligibility for speed. */
export function reuseNativeAdjustmentTiming(preparation: NativeAdjustmentPreparation | undefined, input: 'speed' | 'grade',
  activity: ActivityInterface, stream: StreamInterface, active?: readonly RecordingWindow[]): NativeMeasurementTiming | undefined {
  if (!preparation || preparation.activity !== activity || stream.type !== (input === 'speed' ? DataSpeed.type : DataGradeSmooth.type)) return undefined;
  const prepared = preparation[input];

  if (!prepared || prepared.stream !== stream || !prepared.stream.hasNativeObservations() || prepared.revision !== prepared.stream.getRecordingRevision() ||
    prepared.timing.sourceTiming !== prepared.stream.getNativeTimingEvidence()) return undefined;
  const windows = active ?? activeRecordingSegments(activity);

  return windows.length === preparation.active.length && windows.every((window, index) =>
    Object.is(window.start, preparation.active[index].start) && Object.is(window.end, preparation.active[index].end)) ? prepared.timing : undefined;
}

/** Grade-adjusted display speed uses the existing speed estimator, distinct
 * from graded running cost in training stress. Every native piece has support. */
export function nativeAdjustedSpeedFromGrade(activity: ActivityInterface, speed: StreamInterface, grade: StreamInterface, generatedTiming?: GeneratedGradeTiming, chartOnly = false) {
  const active = activeRecordingSegments(activity);

  const prepare = (stream: StreamInterface, type: string) => {
    const native = stream.type === type && isInternalStream(stream) && stream.hasNativeObservations() ? stream : undefined;
    const revision = native?.getRecordingRevision();
    const reusable = generatedTiming && native && type === DataGradeSmooth.type ? generatedTiming(activity, native, active) : undefined;
    const timing = reusable ?? streamMeasurementTiming(activity, stream, active);
    const prepared: NativeAdjustmentInput | undefined = native && revision !== undefined ? { stream: native, revision, timing } : undefined;

    return { timing, prepared };
  };

  const speedInput = prepare(speed, DataSpeed.type), rates = speedInput.timing;

  // Only the detached chart can discard grade observations. Sparse display needs the original owners.
  const cursor = chartOnly && generatedTiming?.chart && speedInput.prepared && grade.type === DataGradeSmooth.type &&
    isInternalStream(grade) && grade.hasNativeObservations() &&
    !rates.issues.some(issue => issue.kind === 'insufficient-context' && issue.end > issue.start)
    ? generatedTiming.chart(activity, grade, active) : undefined;

  const gradeInput = cursor ? undefined : prepare(grade, DataGradeSmooth.type);
  const grades = gradeInput?.timing;
  const samples: NativeSample[] = [], discontinuities: NativeRecordingBreak[] = [];
  const bounds = recordingTimeline(activity), length = compatibilityGridLength(activity.startDate, activity.endDate);
  const projectionEnd = Math.max(bounds.end + 1, +activity.endDate - +activity.startDate + 1);
  let closingDisplay: { time: number; value: number }[] | undefined;
  let previousEnd = -Infinity, previousSpeedRun: number | undefined, previousGradeRun: number | undefined;
  let previousRate: NativeMeasurementInterval | undefined, previousGrade: number | undefined;

  const closeDisplay = () => {
    if (!previousRate || previousRate.end !== previousEnd) return;
    const point = nativeClosingObservation(rates, previousRate);

    if (!point || point.value === null) return;
    const value = adjustedSpeedValue(point.value, previousGrade);
    const index = compatibilityCell(previousEnd, point.validity, projectionEnd);

    if (value !== undefined && index !== undefined && index < length) (closingDisplay ??= []).push({ time: previousEnd, value });
  };

  type Layer = RecordingWindow & { run: number; sample: { value: number | null } };

  visitMeasurementOverlap<NativeMeasurementInterval, Layer>(rates.intervals, [cursor ?? grades!.intervals], (rate, start, end, terrain) => {
    const slope = terrain ? terrain.sample.value! : undefined;
    const adjusted = adjustedSpeedValue(rate.sample.value!, slope);

    if (adjusted === undefined) return;

    if (previousEnd !== start) closeDisplay();

    if (previousEnd === start && (previousSpeedRun !== rate.run || previousGradeRun !== undefined && terrain && previousGradeRun !== terrain.run))
      discontinuities.push({ start, end: start });
    samples.push({ id: samples.length, time: start, value: adjusted, origin: 'calculated', validity: 'valid',
      evidence: { interval: calculatedMeasurementInterval({ start, end }, 'starting') } });
    previousEnd = end;
    previousSpeedRun = rate.run;
    previousGradeRun = terrain?.run;
    previousRate = rate;
    previousGrade = slope;
  });
  closeDisplay();

  // Project each original overlap before offering the chart batch for compact storage.
  const support = projectIntervalSupport(samples, length, projectionEnd);

  if (generatedTiming) registerChartAdjustment(samples);

  const stream = Stream.fromImportedSamples(DataGradeAdjustedSpeed.type, samples, { activityBounds: bounds, discontinuities: discontinuities.length ? discontinuities : undefined },
    length, undefined, undefined, projectionEnd, support);

  if (grades && isNativeStream(speed) && hasNativeRecording(speed) && hasNativeRecording(grade)) {
    const display = unsupportedSpeedDisplay(speed, rates, grades, stream, samples, closingDisplay ?? [], projectionEnd);

    if (display.length) closingDisplay = [...closingDisplay ?? [], ...display].sort((left, right) => left.time - right.time);
  }

  if (closingDisplay) stream.setClosingDisplayPoints(closingDisplay);

  const preparation: NativeAdjustmentPreparation | undefined = speedInput.prepared || gradeInput?.prepared ?
    { activity, active, speed: speedInput.prepared, grade: gradeInput?.prepared } : undefined;

  return { stream, supported: samples.length > 0, preparation };
}

/** The activity and lap grade summary use the same preferred recording. */
export function gradeSummaryRecording<T extends { type: string }>(streams: readonly T[]): T | undefined {
  return streams.find(stream => stream.type === DataGradeSmooth.type) ?? streams.find(stream => stream.type === DataGrade.type);
}

/** An earlier narrowed raw-only save cannot establish the former absence of
 * a preferred smooth recording. The incoming selection scope is independent
 * of any new selection requested by its reader. */
export function historicalGradeSummaryRecording<T extends { type: string }>(activity: ActivityInterface, streams: readonly T[]): T | undefined {
  const grade = gradeSummaryRecording(streams), prior = activity.parseOptions?.streams?.includeTypes;

  if (grade?.type === DataGrade.type && prior?.length && !prior.includes(DataGradeSmooth.type)) return;

  return grade;
}

export interface NativeTerrainTimingOptions {
  active?: readonly RecordingWindow[];
  adjustedActive?: readonly RecordingWindow[];
  adjustmentPreparation?: NativeAdjustmentPreparation;
}

/** Resolve native terrain summaries once from the same interval ownership as
 * their generation. Each lap then clips these intervals to its exact bounds. */
export function nativeTerrainTimings(activity: ActivityInterface, { active, adjustedActive, adjustmentPreparation }: NativeTerrainTimingOptions = {}): Map<string, NativeMeasurementTiming> {
  const streams = activity.getAllStreams(), timings = new Map<string, NativeMeasurementTiming>();
  const grade = gradeSummaryRecording(streams);
  const adjusted = streams.find(stream => stream.type === DataGradeAdjustedSpeed.type);

  if (grade && hasNativeRecording(grade)) timings.set(grade.type,
    reuseNativeAdjustmentTiming(adjustmentPreparation, 'grade', activity, grade, active) ?? streamMeasurementTiming(activity, grade, active));

  if (adjusted && hasNativeRecording(adjusted)) timings.set(adjusted.type, streamMeasurementTiming(activity, adjusted, adjustedActive ?? active));

  return timings;
}
