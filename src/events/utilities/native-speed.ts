import type { ActivityInterface } from '../../activities/activity.interface';
import { recordingTimeline } from '../../activities/activity-recording-timeline';
import { DataSpeed } from '../../data/data.speed';
import type { RecordingWindow } from '../../streams/recording-transform';
import { hasNativeRecording, isNativeStream } from '../../streams/stream-views';
import { firstOverlappingSegment } from './native-measurement-support';
import { secondsFromMilliseconds, shiftRecordingTime } from '../../streams/recording-clock';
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

  for (let index = firstOverlappingSegment(intervals, range.start); index < intervals.length && intervals[index].start < range.end; index++) {
    const interval = intervals[index];
    const overlap = shiftRecordingTime(Math.min(range.end, interval.end), -Math.max(range.start, interval.start));

    if (overlap <= 0) continue;
    observed = true;

    if (interval.sample.value! > threshold) moving = shiftRecordingTime(moving, overlap);
  }

  return observed ? secondsFromMilliseconds(moving) : null;
}
