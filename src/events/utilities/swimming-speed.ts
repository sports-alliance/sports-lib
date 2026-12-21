import type { ActivityInterface } from '../../activities/activity.interface';
import { ActivityTypeGroups, ActivityTypesHelper } from '../../activities/activity.types';
import { recordingTimeline } from '../../activities/activity-recording-timeline';
import { DataSpeed } from '../../data/data.speed';
import type { RecordingWindow } from '../../streams/recording-transform';
import { hasNativeRecording, isNativeStream } from '../../streams/stream-views';
import { nativeExtremaWithin, nativeIntervalSummary, nativeMeasurementTiming, type NativeMeasurementTiming } from './native-measurement-timing';

export interface SwimmingSpeedRecording {
  timing: NativeMeasurementTiming;
  bounds: RecordingWindow;
  lengthDerived: boolean;
}

/** Pool length estimates own their explicit intervals. Original open-water
 * speed uses ordinary native measurement support and the same timer clock. */
export function nativeSwimmingSpeed(activity: ActivityInterface, active?: readonly RecordingWindow[]): SwimmingSpeedRecording | null {
  if (ActivityTypesHelper.getActivityGroupForActivityType(activity.type) !== ActivityTypeGroups.SwimmingGroup) return null;
  const stream = activity.getAllStreams().find(item => item.type === DataSpeed.type);

  if (!stream || !isNativeStream(stream) || !hasNativeRecording(stream)) return null;
  const timing = nativeMeasurementTiming(activity, stream, active, value => value >= 0);
  const lengthDerived = timing.sourceTiming?.sourceId === 'fit:length';

  if (lengthDerived) timing.intervals = timing.intervals.filter(interval => !!interval.sample.evidence?.interval);

  return { timing, bounds: recordingTimeline(activity), lengthDerived };
}

export function swimmingSpeedSummary(speed: SwimmingSpeedRecording, range = speed.bounds) {
  const summary = nativeIntervalSummary(speed.timing.intervals, range);

  return { average: summary.average, extrema: speed.lengthDerived ? summary.extrema : nativeExtremaWithin(speed.timing, speed.bounds, range, value => value >= 0) };
}
