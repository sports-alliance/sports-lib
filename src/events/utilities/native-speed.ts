import { canHydrateSummaryOnlySpeed } from '../../activities/activity-editing';
import { dependentMovementStream, movementSummaryConversion, movementSummaryFields } from '../../activities/activity-movement-families';
import { DataDistance } from '../../data/data.distance';
import { DataLatitudeDegrees } from '../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../data/data.longitude-degrees';
import { DataSpeedAvg } from '../../data/data.speed-avg';
import { DataSpeedMax } from '../../data/data.speed-max';
import { DataSWOLF25m } from '../../data/data.swolf-25m';
import { DataSWOLF50m } from '../../data/data.swolf-50m';
import { retireSpeedDerivedStats } from '../../stats/speed-derived-stats';
import { addGeneratedStat, isGeneratedStat, removeGeneratedStat } from '../../stats/generated-stat-ownership';
import { CompensatedSum } from './compensated-sum';
import type { ActivityInterface } from '../../activities/activity.interface';
import { recordingTimeline } from '../../activities/activity-recording-timeline';
import { DataSpeed } from '../../data/data.speed';
import type { RecordingWindow } from '../../streams/recording-transform';
import { hasNativeRecording, isNativeStream } from '../../streams/stream-views';
import { firstOverlappingSegment } from './native-measurement-support';
import { secondsFromMilliseconds, shiftRecordingTime } from '../../streams/recording-clock';
import { activeRecordingDurationMs } from '../../activities/active-recording-timeline';
import { nativeExtremaWithin, nativeIntervalSummary, nativeMeasurementTiming, type NativeMeasurementTiming } from './native-measurement-timing';

export interface NativeSpeedRecording {
  timing: NativeMeasurementTiming;
  bounds: RecordingWindow;
}

/** Recorded horizontal speed uses shared native point support. Calculated
 * movement and pool lengths preserve their explicit interval ownership. */
export function nativeSpeedRecording(activity: ActivityInterface, active?: readonly RecordingWindow[]): NativeSpeedRecording | null {
  const stream = activity.getAllStreams().find(item => item.type === DataSpeed.type);

  if (!stream || !isNativeStream(stream) || !hasNativeRecording(stream)) return null;
  const timing = nativeMeasurementTiming(activity, stream, active, value => value >= 0);

  return { timing, bounds: recordingTimeline(activity) };
}

export function nativeSpeedSummary(speed: NativeSpeedRecording, range = speed.bounds) {
  const summary = nativeIntervalSummary(speed.timing.intervals, range);

  return { average: summary.average, extrema: speed.timing.lengthDerived ? summary.extrema : nativeExtremaWithin(speed.timing, speed.bounds, range, value => value >= 0) };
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
  const changed = new Set([Stat.type, ...retireSpeedDerivedStats(activity, Stat.type)]);

  for (const type of movementSummaryFields(DataSpeed.type)) {
    const unit = movementSummaryConversion(type);

    if (unit && changed.has(unit.source)) removeGeneratedStat(activity, type);
  }

  if (Stat.type === DataSpeedAvg.type) {
    removeGeneratedStat(activity, DataSWOLF25m.type);
    removeGeneratedStat(activity, DataSWOLF50m.type);
  }
}
