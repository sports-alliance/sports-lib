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
import { compatibilityCell, projectIntervalSupport } from '../../streams/stream-internal';
import { calculatedMeasurementInterval } from '../../streams/recording-clock';
import { hasNativeRecording, isNativeStream, legacyIntervalSupport, recordedGrid } from '../../streams/stream-views';
import { GradeCalculator } from './grade-calculator/grade-calculator';
import { nativeClosingObservation, nativeExtremaWithin, nativeIntervalSummary, nativeMeasurementTiming, type NativeMeasurementInterval, type NativeMeasurementTiming } from './native-measurement-timing';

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

function adjustedSpeedValue(speed: number, grade?: NativeMeasurementInterval): number | undefined {
  if (speed === 0) return 0;

  if (speed < 0 || !grade) return undefined;
  const value = Math.round(GradeCalculator.estimateAdjustedSpeed(speed, grade.sample.value!) * 100) / 100;

  return Number.isFinite(value) ? value : undefined;
}

/** Grade-adjusted display speed uses the existing speed estimator, distinct
 * from graded running cost in training stress. Every native piece has support. */
export function nativeAdjustedSpeedFromGrade(activity: ActivityInterface, speed: StreamInterface, grade: StreamInterface) {
  const active = activeRecordingSegments(activity);
  const rates = terrainMeasurementTiming(activity, speed, active), grades = terrainMeasurementTiming(activity, grade, active);
  const samples: NativeSample[] = [], discontinuities: NativeRecordingBreak[] = [];
  const bounds = recordingTimeline(activity), length = compatibilityGridLength(activity.startDate, activity.endDate);
  const projectionEnd = Math.max(bounds.end + 1, +activity.endDate - +activity.startDate + 1);
  let closingDisplay: Map<number, number> | undefined;
  let previousEnd = -Infinity, previousSpeedRun: number | undefined, previousGradeRun: number | undefined;
  let previousRate: NativeMeasurementInterval | undefined, previousGrade: NativeMeasurementInterval | undefined;

  const closeDisplay = () => {
    if (!previousRate || previousRate.end !== previousEnd) return;
    const point = nativeClosingObservation(rates, previousRate);

    if (!point || point.value === null) return;
    const value = adjustedSpeedValue(point.value, previousGrade);
    const index = compatibilityCell(previousEnd, point.validity, projectionEnd);

    if (value !== undefined && index !== undefined && index < length) (closingDisplay ??= new Map()).set(index, value);
  };

  visitTerrainOverlap(rates.intervals, [grades.intervals], (rate, start, end, terrain) => {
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

  if (closingDisplay) {
    const projection = recordedGrid(stream).slice();

    for (const [index, value] of closingDisplay) if (projection[index] == null) projection[index] = value;
    stream.setCompatibilityTransform(projection);
  }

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
