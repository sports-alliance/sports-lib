import type { ActivityInterface } from '../../../activities/activity.interface';
import { DataElapsedTime } from '../../../data/data.elapsed-time';
import { DataDuration } from '../../../data/data.duration';
import { DataMovingTime } from '../../../data/data.moving-time';
import { DataPause } from '../../../data/data.pause';
import { DataTimerTime } from '../../../data/data.timer-time';
import { recordingTimeline } from '../../../activities/activity-recording-timeline';
import { secondsFromMilliseconds, shiftRecordingTime } from '../../../streams/recording-clock';
import { isGeneratedStat } from '../../../stats/generated-stat-ownership';
import { fileActiveDuration } from './tss-evaluation';

function finiteStat(activity: ActivityInterface, type: string): number | null {
  if (isGeneratedStat(activity, type)) return null;
  const value = activity.getStat<number>(type)?.getValue();

  return value !== undefined && Number.isFinite(value) ? value : null;
}

/** Independently supplied score timing, before the native elapsed fallback.
 * Undefined means the activity has no independently supplied duration. */
function independentDuration(activity: ActivityInterface, cropping: boolean): number | null | undefined {
  if (fileActiveDuration.get(activity) === null) return null;
  const timer = finiteStat(activity, DataTimerTime.type);

  if (timer !== null && timer > 0) return timer;

  if (activity.getStat<number>(DataTimerTime.type)?.getValue() === 0 && fileActiveDuration.get(activity) === 0) return 0;
  const sourceActive = fileActiveDuration.get(activity);

  if (cropping && sourceActive !== undefined) return sourceActive;
  const moving = finiteStat(activity, DataMovingTime.type);

  if (moving !== null && moving > 0) return moving;
  const duration = finiteStat(activity, DataDuration.type);

  if (duration !== null && duration > 0) {
    const pause = finiteStat(activity, DataPause.type);

    const unpaused = pause !== null && pause >= 0 ? shiftRecordingTime(duration, -pause) : duration;

    if (cropping && pause !== null && pause >= 0) return unpaused >= 0 ? unpaused : null;

    return unpaused > 0 ? unpaused : duration;
  }

  if (cropping) {
    const elapsed = finiteStat(activity, DataElapsedTime.type), pause = finiteStat(activity, DataPause.type);

    if (elapsed !== null && elapsed >= 0 && pause !== null && pause >= 0) return pause <= elapsed ? shiftRecordingTime(elapsed, -pause) : null;
  }

  return undefined;
}

/** A crop also checks an independent elapsed/pause pair. A newly supplied
 * timer takes precedence over a previously reconstructed file/crop duration. */
export function independentCropDuration(activity: ActivityInterface): number | null | undefined {
  return independentDuration(activity, true);
}

/** Resolve scoring duration independently of the located active timeline. A
 * validated unusable or entirely paused source has no score time. */
export function resolvedScoringDuration(activity: ActivityInterface): number {
  const independent = independentDuration(activity, false);

  if (independent !== undefined) return independent ?? 0;

  if (!Number.isFinite(+activity.startDate) || !Number.isFinite(+activity.endDate) || +activity.endDate < +activity.startDate) return 0;
  const clock = recordingTimeline(activity);

  return secondsFromMilliseconds(shiftRecordingTime(clock.end, -clock.start));
}
