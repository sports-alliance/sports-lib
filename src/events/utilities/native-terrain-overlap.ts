import type { ActivityInterface } from '../../activities/activity.interface';
import { activeRecordingSegments } from '../../activities/active-recording-timeline';
import { compatibilityGridLength, recordingTimeline } from '../../activities/activity-recording-timeline';
import { DataSpeed } from '../../data/data.speed';
import { DataGradeAdjustedSpeed } from '../../data/data.grade-adjusted-speed';
import { DataGrade } from '../../data/data.grade';
import { DataGradeSmooth } from '../../data/data.grade-smooth';
import type { NativeRecordingBreak, NativeSample } from '../../streams/native-stream';
import type { RecordingWindow } from '../../streams/recording-transform';
import type { StreamInterface } from '../../streams/stream.interface';
import { Stream } from '../../streams/stream';
import { projectIntervalSupport } from '../../streams/stream-internal';
import { calculatedMeasurementInterval } from '../../streams/recording-clock';
import { hasNativeRecording, isNativeStream, legacyIntervalSupport, recordedGrid } from '../../streams/stream-views';
import { GradeCalculator } from './grade-calculator/grade-calculator';
import { nativeExtremaWithin, nativeIntervalSummary, nativeMeasurementTiming, type NativeMeasurementInterval, type NativeMeasurementTiming } from './native-measurement-timing';

/** A legacy recording retains its original grid clock and any explicit
 * durations. A native recording never acquires coverage from its display. */
export function terrainMeasurementTiming(activity: ActivityInterface, stream: StreamInterface, active?: readonly RecordingWindow[]): NativeMeasurementTiming {
  const source = isNativeStream(stream) && hasNativeRecording(stream) ? stream :
    new Stream(stream.type, recordedGrid(stream, true), legacyIntervalSupport(stream));

  const speed = stream.type === DataSpeed.type;

  return nativeMeasurementTiming(activity, source, active, value => !speed || value >= 0);
}

/** Sweep speed support against ordered terrain sources. Higher priority
 * layers own only their actual overlap; gaps make the next layer eligible.
 * Returning false stops after the first qualifying piece. */
export function visitTerrainOverlap<S extends RecordingWindow>(speed: readonly S[], layers: readonly (readonly NativeMeasurementInterval[])[],
  visit: (rate: S, start: number, end: number, terrain?: NativeMeasurementInterval, layer?: number) => void | false): void {
  const cursors = layers.map(() => 0);

  for (const rate of speed) {
    let start = rate.start;

    while (start < rate.end) {
      let end = rate.end, terrain: NativeMeasurementInterval | undefined, layer: number | undefined;

      for (let index = 0; index < layers.length; index++) {
        const intervals = layers[index];

        while (cursors[index] < intervals.length && intervals[cursors[index]].end <= start) cursors[index]++;
        const candidate = intervals[cursors[index]];

        if (!candidate) continue;

        if (candidate.start <= start) {
          terrain = candidate;
          layer = index;
          end = Math.min(end, candidate.end);
          break;
        }

        end = Math.min(end, candidate.start);
      }

      if (visit(rate, start, end, terrain, layer) === false) return;
      start = end;
    }
  }
}

/** An alternate generated grade may coexist with a retained adjustment.
 * Require positive overlap in their previous recording support before treating
 * an empty terrain reassessment as conclusive for that adjustment. */
export function retainedTerrainSupportsAdjustment(activity: ActivityInterface, grade: StreamInterface, adjusted: StreamInterface): boolean {
  const active = [recordingTimeline(activity)];
  const grades = terrainMeasurementTiming(activity, grade, active), rates = terrainMeasurementTiming(activity, adjusted, active);
  let overlap = false;

  visitTerrainOverlap(rates.intervals, [grades.intervals], (_rate, _start, _end, terrain) => {
    if (terrain) {
      overlap = true;

      return false;
    }
  });

  return overlap;
}

/** Grade-adjusted display speed uses the existing speed estimator, distinct
 * from graded running cost in training stress. Every piece has native support. */
export function nativeAdjustedSpeedFromGrade(activity: ActivityInterface, speed: StreamInterface, grade: StreamInterface) {
  const active = activeRecordingSegments(activity);
  const rates = terrainMeasurementTiming(activity, speed, active), grades = terrainMeasurementTiming(activity, grade, active);
  const samples: NativeSample[] = [], discontinuities: NativeRecordingBreak[] = [];
  let previousEnd = -Infinity, previousSpeedRun: number | undefined, previousGradeRun: number | undefined;

  visitTerrainOverlap(rates.intervals, [grades.intervals], (rate, start, end, terrain) => {
    const value = rate.sample.value!;

    if (value !== 0 && !terrain) return;
    const adjusted = value === 0 ? 0 : Math.round(GradeCalculator.estimateAdjustedSpeed(value, terrain!.sample.value!) * 100) / 100;

    if (!Number.isFinite(adjusted)) return;

    if (previousEnd === start && (previousSpeedRun !== rate.run || previousGradeRun !== undefined && terrain && previousGradeRun !== terrain.run))
      discontinuities.push({ start, end: start });
    samples.push({ id: samples.length, time: start, value: adjusted, origin: 'calculated', validity: 'valid',
      evidence: { interval: calculatedMeasurementInterval({ start, end }, 'starting') } });
    previousEnd = end;
    previousSpeedRun = rate.run;
    previousGradeRun = terrain?.run;
  });

  const bounds = recordingTimeline(activity), length = compatibilityGridLength(activity.startDate, activity.endDate);
  const projectionEnd = Math.max(bounds.end + 1, +activity.endDate - +activity.startDate + 1);

  const stream = Stream.fromImportedSamples(DataGradeAdjustedSpeed.type, samples, { activityBounds: bounds, discontinuities: discontinuities.length ? discontinuities : undefined },
    length, undefined, undefined, projectionEnd, projectIntervalSupport(samples, length, projectionEnd));

  return { stream, supported: samples.length > 0 };
}

/** Resolve native terrain summaries once from the same interval ownership as
 * their generation. Each lap then clips these intervals to its exact bounds. */
export function nativeTerrainTimings(activity: ActivityInterface, { active, adjustedActive }: {
  active?: readonly RecordingWindow[]; adjustedActive?: readonly RecordingWindow[];
} = {}): ReadonlyMap<string, NativeMeasurementTiming> {
  const streams = activity.getAllStreams(), timings = new Map<string, NativeMeasurementTiming>();
  const grade = streams.find(stream => stream.type === DataGradeSmooth.type) ?? streams.find(stream => stream.type === DataGrade.type);
  const adjusted = streams.find(stream => stream.type === DataGradeAdjustedSpeed.type);

  if (grade && hasNativeRecording(grade)) timings.set(grade.type, terrainMeasurementTiming(activity, grade, active));

  if (adjusted && hasNativeRecording(adjusted)) timings.set(adjusted.type, terrainMeasurementTiming(activity, adjusted, adjustedActive ?? active));

  return timings;
}

export function terrainSummaries(timings: ReadonlyMap<string, NativeMeasurementTiming>, bounds: RecordingWindow, range = bounds) {
  return new Map([...timings].map(([type, timing]) => [type, { average: nativeIntervalSummary(timing.intervals, range).average,
    extrema: nativeExtremaWithin(timing, bounds, range) }]));
}
