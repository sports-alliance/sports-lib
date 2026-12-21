import { hasSummaryOnlySpeedSource } from '../../activities/activity-editing';
import { DataDistance } from '../../data/data.distance';
import { DataLatitudeDegrees } from '../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../data/data.longitude-degrees';
import { DataSpeedAvg } from '../../data/data.speed-avg';
import { DataSpeedMax } from '../../data/data.speed-max';
import { addGeneratedStat, isGeneratedStat } from '../../stats/generated-stat-ownership';
import { CompensatedSum } from './compensated-sum';
import type { ActivityInterface } from '../../activities/activity.interface';
import { recordingTimeline } from '../../activities/activity-recording-timeline';
import { DataSpeed } from '../../data/data.speed';
import type { RecordingWindow } from '../../streams/recording-transform';
import { hasNativeRecording, isNativeStream } from '../../streams/stream-views';
import { firstOverlappingSegment } from './native-measurement-support';
import { addExact, exactDecimal, secondsFromMilliseconds, shiftRecordingTime, type ExactDecimal } from '../../streams/recording-clock';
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
  let moving = 0, observed = false;
  let run: RecordingWindow | undefined, exact: ExactDecimal | undefined;

  const addRun = ({ start, end }: RecordingWindow) => {
    const duration = end - start;

    if (!exact && Number.isSafeInteger(start) && Number.isSafeInteger(end) && Number.isSafeInteger(duration) && Number.isSafeInteger(moving + duration)) moving += duration;
    else {
      const left = exactDecimal(start), right = exactDecimal(end);

      exact = addExact(exact ?? exactDecimal(moving), addExact(right, { coefficient: -left.coefficient, scale: left.scale }));
    }
  };

  for (let index = firstOverlappingSegment(intervals, range.start); index < intervals.length && intervals[index].start < range.end; index++) {
    const interval = intervals[index];
    const start = Math.max(range.start, interval.start), end = Math.min(range.end, interval.end);

    if (end <= start) continue;
    observed = true;

    if (interval.sample.value! <= threshold) continue;

    if (run && start <= run.end) run.end = Math.max(run.end, end);
    else {
      if (run) addRun(run);
      run = { start, end };
    }
  }

  if (run) addRun(run);

  if (!observed) return null;

  return exact ? Number(`${exact.coefficient}e${-exact.scale - 3}`) : secondsFromMilliseconds(moving);
}

/** The TCX summary-only fallback has no sample clock to infer. Weight complete
 * independent lap averages by their exact supplied timers. Selective recordings
 * with original movement never acquire this source association. */
export function hydrateSummaryOnlySpeed(activity: ActivityInterface): void {
  if (!hasSummaryOnlySpeedSource(activity)) return;
  const types = new Set(activity.getAllStreams().map(stream => stream.type));

  if (types.has(DataSpeed.type) || types.has(DataDistance.type) || types.has(DataLatitudeDegrees.type) && types.has(DataLongitudeDegrees.type)) return;
  const laps = activity.getLaps();
  const supplied = (type: string) => laps.map(lap => !isGeneratedStat(lap, type) ? lap.getStat<number>(type)?.getValue() : undefined);
  const averages = supplied(DataSpeedAvg.type), maxima = supplied(DataSpeedMax.type);
  const durations = laps.map(lap => lap.getTimer()?.getValue());

  if (!activity.getStat(DataSpeedAvg.type) && averages.length && averages.every(value => value !== undefined) && durations.every(value => value !== undefined && value > 0)) {
    const total = durations.reduce<number>((sum, value) => shiftRecordingTime(sum, value!), 0);
    const weighted = new CompensatedSum();

    averages.forEach((value, index) => weighted.add(value! * durations[index]!));
    addGeneratedStat(activity, new DataSpeedAvg(weighted.value / total));
  }

  if (!activity.getStat(DataSpeedMax.type) && maxima.length && maxima.every(value => value !== undefined))
    addGeneratedStat(activity, new DataSpeedMax(maxima.reduce<number>((maximum, value) => Math.max(maximum, value!), 0)));
}
