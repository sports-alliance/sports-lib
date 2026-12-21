import type { ActivityInterface } from '../../../activities/activity.interface';
import { DataDuration } from '../../../data/data.duration';
import { DataMovingTime } from '../../../data/data.moving-time';
import { DataPause } from '../../../data/data.pause';
import { DataTimerTime } from '../../../data/data.timer-time';
import { recordingTimeline } from '../../../activities/activity-recording-timeline';
import { shiftRecordingTime } from '../../../streams/recording-clock';
import { isGeneratedStat } from '../../../stats/generated-stat-ownership';
import { secondsFromMilliseconds } from './coverage-comparison';
import { fileActiveDuration } from './tss-evaluation';

function finiteStat(activity: ActivityInterface, type: string): number | null {
  if (isGeneratedStat(activity, type)) return null;
  const value = activity.getStat<number>(type)?.getValue();

  return value !== undefined && Number.isFinite(value) ? value : null;
}

/** Resolve the existing scoring duration independently of the located active
 * timeline. A validated unusable or entirely paused source has no score time. */
export function resolvedScoringDuration(activity: ActivityInterface): number {
  if (fileActiveDuration.get(activity) === null) return 0;
  const timer = finiteStat(activity, DataTimerTime.type);

  if (timer !== null && timer > 0) return timer;

  if (activity.getStat<number>(DataTimerTime.type)?.getValue() === 0 && fileActiveDuration.get(activity) === 0) return 0;

  const moving = finiteStat(activity, DataMovingTime.type);

  if (moving !== null && moving > 0) return moving;
  const duration = finiteStat(activity, DataDuration.type);

  if (duration !== null && duration > 0) {
    const pause = finiteStat(activity, DataPause.type);

    const unpaused = pause !== null && pause >= 0 ? shiftRecordingTime(duration, -pause) : duration;

    return unpaused > 0 ? unpaused : duration;
  }

  if (!Number.isFinite(+activity.startDate) || !Number.isFinite(+activity.endDate) || +activity.endDate < +activity.startDate) return 0;
  const clock = recordingTimeline(activity);

  return secondsFromMilliseconds(shiftRecordingTime(clock.end, -clock.start));
}
