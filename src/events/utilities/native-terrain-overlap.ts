import type { ActivityInterface } from '../../activities/activity.interface';
import { activeRecordingSegments } from '../../activities/active-recording-timeline';
import { compatibilityGridLength, recordingTimeline } from '../../activities/activity-recording-timeline';
import { DataSpeed } from '../../data/data.speed';
import { DataGradeAdjustedSpeed } from '../../data/data.grade-adjusted-speed';
import { DataGrade } from '../../data/data.grade';
import { DataGradeSmooth } from '../../data/data.grade-smooth';
import { validHorizontalSpeed } from '../../stats/speed-derived-stats';
import type { NativeRecordingBreak, NativeSample } from '../../streams/native-stream';
import type { RecordingWindow } from '../../streams/recording-transform';
import type { StreamInterface } from '../../streams/stream.interface';
import { Stream } from '../../streams/stream';
import { compatibilityCell, projectIntervalSupport } from '../../streams/stream-internal';
import { calculatedMeasurementInterval } from '../../streams/recording-clock';
import { hasNativeRecording, isNativeStream, legacyIntervalSupport, recordedGrid } from '../../streams/stream-views';
import { GradeCalculator } from './grade-calculator/grade-calculator';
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

function adjustedSpeedValue(speed: number, grade?: NativeMeasurementInterval): number | undefined {
  if (speed === 0) return 0;

  if (speed < 0 || !grade) return undefined;
  const value = Math.round(GradeCalculator.estimateAdjustedSpeed(speed, grade.sample.value!) * 100) / 100;

  return validHorizontalSpeed(value) ? value : undefined;
}

/** Grade-adjusted display speed uses the existing speed estimator, distinct
 * from graded running cost in training stress. Every native piece has support. */
export function nativeAdjustedSpeedFromGrade(activity: ActivityInterface, speed: StreamInterface, grade: StreamInterface) {
  const active = activeRecordingSegments(activity);
  const rates = streamMeasurementTiming(activity, speed, active), grades = streamMeasurementTiming(activity, grade, active);
  const samples: NativeSample[] = [], discontinuities: NativeRecordingBreak[] = [];
  const bounds = recordingTimeline(activity), length = compatibilityGridLength(activity.startDate, activity.endDate);
  const projectionEnd = Math.max(bounds.end + 1, +activity.endDate - +activity.startDate + 1);
  let closingDisplay: { time: number; value: number }[] | undefined;
  let previousEnd = -Infinity, previousSpeedRun: number | undefined, previousGradeRun: number | undefined;
  let previousRate: NativeMeasurementInterval | undefined, previousGrade: NativeMeasurementInterval | undefined;

  const closeDisplay = () => {
    if (!previousRate || previousRate.end !== previousEnd) return;
    const point = nativeClosingObservation(rates, previousRate);

    if (!point || point.value === null) return;
    const value = adjustedSpeedValue(point.value, previousGrade);
    const index = compatibilityCell(previousEnd, point.validity, projectionEnd);

    if (value !== undefined && index !== undefined && index < length) (closingDisplay ??= []).push({ time: previousEnd, value });
  };

  visitMeasurementOverlap(rates.intervals, [grades.intervals], (rate, start, end, terrain) => {
    const adjusted = adjustedSpeedValue(rate.sample.value!, terrain);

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
    previousGrade = terrain;
  });
  closeDisplay();

  const stream = Stream.fromImportedSamples(DataGradeAdjustedSpeed.type, samples, { activityBounds: bounds, discontinuities: discontinuities.length ? discontinuities : undefined },
    length, undefined, undefined, projectionEnd, projectIntervalSupport(samples, length, projectionEnd));

  if (closingDisplay) stream.setClosingDisplayPoints(closingDisplay);

  return { stream, supported: samples.length > 0 };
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

/** Resolve native terrain summaries once from the same interval ownership as
 * their generation. Each lap then clips these intervals to its exact bounds. */
export function nativeTerrainTimings(activity: ActivityInterface, { active, adjustedActive }: {
  active?: readonly RecordingWindow[]; adjustedActive?: readonly RecordingWindow[];
} = {}): Map<string, NativeMeasurementTiming> {
  const streams = activity.getAllStreams(), timings = new Map<string, NativeMeasurementTiming>();
  const grade = gradeSummaryRecording(streams);
  const adjusted = streams.find(stream => stream.type === DataGradeAdjustedSpeed.type);

  if (grade && hasNativeRecording(grade)) timings.set(grade.type, streamMeasurementTiming(activity, grade, active));

  if (adjusted && hasNativeRecording(adjusted)) timings.set(adjusted.type, streamMeasurementTiming(activity, adjusted, adjustedActive ?? active));

  return timings;
}
