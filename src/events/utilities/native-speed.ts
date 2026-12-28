import { canHydrateSummaryOnlySpeed } from '../../activities/activity-movement-ownership';
import { dependentMovementStream, retireGeneratedSummaryDependents } from '../../activities/activity-movement-families';
import { DataDistance } from '../../data/data.distance';
import { DataLatitudeDegrees } from '../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../data/data.longitude-degrees';
import { DataSpeedAvg } from '../../data/data.speed-avg';
import { DataSpeedMax } from '../../data/data.speed-max';
import { addGeneratedStat, isGeneratedStat, removeGeneratedStat } from '../../stats/generated-stat-ownership';
import { ActivityTypesMoving } from '../../activities/activity.types';
import { lapMovingMethod, lapMovingSummary, type LapMovingSummary } from './lap-moving-time';
import { movingSeconds } from './distance-intervals';
import { validHorizontalSpeed } from '../../stats/speed-derived-stats';
import { CompensatedSum } from './compensated-sum';
import type { ActivityInterface } from '../../activities/activity.interface';
import { recordingTimeline } from '../../activities/activity-recording-timeline';
import type { LapInterface } from '../../laps/lap.interface';
import { DataSpeed } from '../../data/data.speed';
import type { RecordingWindow } from '../../streams/recording-transform';
import { hasNativeRecording, isNativeStream } from '../../streams/stream-views';
import { firstOverlappingSegment } from './native-measurement-support';
import { secondsFromMilliseconds, shiftRecordingTime } from '../../streams/recording-clock';
import { activeRecordingDurationMs } from '../../activities/active-recording-timeline';
import { nativeExtremaWithin, nativeForwardAggregation, nativeIntervalSummary, nativeMeasurementTiming, type NativeMeasurementTiming } from './native-measurement-timing';
import { reuseNativeAdjustmentTiming, type NativeAdjustmentPreparation } from './native-terrain-overlap';

export interface NativeSpeedRecording {
  timing: NativeMeasurementTiming;
  bounds: RecordingWindow;
}

/** Recorded horizontal speed uses shared native point support. Calculated
 * movement and pool lengths preserve their explicit interval ownership. */
export function nativeSpeedRecording(activity: ActivityInterface, active?: readonly RecordingWindow[], stream = activity.getAllStreams().find(item => item.type === DataSpeed.type),
  adjustmentPreparation?: NativeAdjustmentPreparation): NativeSpeedRecording | null {
  if (!stream || !isNativeStream(stream) || !hasNativeRecording(stream)) return null;
  const timing = reuseNativeAdjustmentTiming(adjustmentPreparation, 'speed', activity, stream, active) ?? nativeMeasurementTiming(activity, stream, active, validHorizontalSpeed);

  return { timing, bounds: recordingTimeline(activity) };
}

export function nativeSpeedSummary(speed: NativeSpeedRecording, range = speed.bounds, retainIntegral = false) {
  const summary = nativeIntervalSummary(speed.timing.intervals, range, undefined, false, retainIntegral);
  const aggregation = retainIntegral ? nativeForwardAggregation(summary, false) : undefined;

  return { average: summary.average, extrema: speed.timing.lengthDerived ? summary.extrema : nativeExtremaWithin(speed.timing, speed.bounds, range, validHorizontalSpeed),
    ...(aggregation && { aggregation }) };
}

/** Resolve the same complete lap or recorded-speed support for generation
 * and a read-only event pause. A supplied prepared recording avoids replay. */
export function supportedActivityMovingTime(activity: ActivityInterface, timer: number, speed?: NativeSpeedRecording | null, laps?: LapMovingSummary | null, readOriginalSpeed?: () => NativeSpeedRecording | null): (LapMovingSummary & { method?: ReturnType<typeof lapMovingMethod> }) | null {
  const lapSummary = laps === undefined ? lapMovingSummary(activity, timer) : laps;

  if (lapSummary) return Number.isFinite(lapSummary.seconds) && lapSummary.seconds <= timer ? { ...lapSummary, method: lapMovingMethod(lapSummary) } : null;
  const recording = speed === undefined ? nativeSpeedRecording(activity) ?? readOriginalSpeed?.() ?? null : speed;

  // Activity generation fills eligible missing lap summaries before resolving
  // the activity total. Predict that same complete aggregate in an event read.
  if (speed === undefined && recording && activity.getLaps().length) {
    const projected = lapMovingSummary(activity, timer, (lap, bounds) => nativeLapMovingSeconds(activity, recording, lap, bounds));

    if (projected) return { ...projected, method: lapMovingMethod(projected) };
  }

  const threshold = ActivityTypesMoving.getSpeedThreshold(activity.type);
  const source = recording ? undefined : activity.getAllStreams().find(stream => stream.type === DataSpeed.type);
  const seconds = recording ? nativeMovingSeconds(recording, threshold) : source ? movingSeconds(activity, source, threshold) : null;

  return seconds !== null && Number.isFinite(seconds) && seconds <= timer ? { seconds, independent: false } : null;
}

/** The existing eligibility of a missing native lap movement field. */
export function nativeLapMovingSeconds(activity: ActivityInterface, speed: NativeSpeedRecording, lap: LapInterface, bounds: RecordingWindow): number | null {
  if (+lap.startDate < +activity.startDate || lap.timingValidity?.timerTime !== undefined) return null;

  return nativeMovingSeconds(speed, ActivityTypesMoving.getSpeedThreshold(activity.type), { start: bounds.start, end: Math.min(bounds.end, speed.bounds.end) });
}

/** Supported moving time from the same native horizontal-speed intervals. */
export function nativeMovingSeconds(speed: NativeSpeedRecording, threshold: number, range = speed.bounds): number | null {
  const intervals = speed.timing.intervals;
  const runs: RecordingWindow[] = [];
  let observed = false;
  let run: RecordingWindow | undefined;

  for (let index = firstOverlappingSegment(intervals, range.start); index < intervals.length && intervals[index].start < range.end; index++) {
    const interval = intervals[index];
    const start = Math.max(range.start, interval.start), end = Math.min(range.end, interval.end);

    if (end <= start) continue;
    observed = true;

    if (interval.sample.value! <= threshold) continue;

    if (run && start <= run.end) run.end = Math.max(run.end, end);
    else {
      if (run) runs.push(run);
      run = { start, end };
    }
  }

  if (run) runs.push(run);

  if (!observed) return null;

  return secondsFromMilliseconds(activeRecordingDurationMs(runs));
}

/** The TCX summary-only fallback has no sample clock to infer. Weight eligible
 * independent lap averages by their exact supported timers and retain maxima
 * independently. Selective recordings with original movement never acquire
 * this source association. */
export function hydrateSummaryOnlySpeed(activity: ActivityInterface): void {
  if (!canHydrateSummaryOnlySpeed(activity)) return;
  const types = new Set(activity.getAllStreams().map(stream => stream.type));

  if (types.has(DataDistance.type) || types.has(DataLatitudeDegrees.type) && types.has(DataLongitudeDegrees.type)) return;

  for (const type of types) if (dependentMovementStream(DataSpeed.type, type)) return;
  const needAverage = !activity.getStat(DataSpeedAvg.type) || isGeneratedStat(activity, DataSpeedAvg.type);
  const needMaximum = !activity.getStat(DataSpeedMax.type) || isGeneratedStat(activity, DataSpeedMax.type);

  if (!needAverage && !needMaximum) return;
  const weighted = new CompensatedSum();
  let total = 0, maximum: number | undefined;

  for (const lap of activity.getLaps()) {
    const average = lap.getStat<number>(DataSpeedAvg.type)?.getValue(), timer = lap.getTimer()?.getValue();
    const peak = lap.getStat<number>(DataSpeedMax.type)?.getValue();

    if (needAverage && average !== undefined && Number.isFinite(average) && average >= 0 && !isGeneratedStat(lap, DataSpeedAvg.type) &&
      timer !== undefined && Number.isFinite(timer) && timer > 0) {
      weighted.add(average * timer);
      total = shiftRecordingTime(total, timer);
    }

    if (needMaximum && peak !== undefined && Number.isFinite(peak) && peak >= 0 && !isGeneratedStat(lap, DataSpeedMax.type))
      maximum = Math.max(maximum ?? 0, peak);
  }

  if (needAverage) refreshLapSpeedStat(activity, DataSpeedAvg, total > 0 ? weighted.value / total : undefined);

  if (needMaximum) refreshLapSpeedStat(activity, DataSpeedMax, maximum);
}

/** Retire only generated conversions whose actual parent result changed. */
function refreshLapSpeedStat(activity: ActivityInterface, Stat: typeof DataSpeedAvg | typeof DataSpeedMax, value?: number): void {
  if (Object.is(activity.getStat(Stat.type)?.getValue(), value)) return;

  if (value !== undefined) {
    addGeneratedStat(activity, new Stat(value));

    return;
  }

  removeGeneratedStat(activity, Stat.type);
  retireGeneratedSummaryDependents(activity, Stat.type);
}
