import type { DataInterface } from '../../../data/data.interface';
import { requireJSONArray, requireJSONRecord } from '../../../streams/recording-json';
import { journalWeakMap, sharedWeakMap } from '../../../streams/recording-edits';
import type { ActivityInterface } from '../../../activities/activity.interface';
import { DataElapsedTime } from '../../../data/data.elapsed-time';
import { DataDuration } from '../../../data/data.duration';
import { DataMovingTime } from '../../../data/data.moving-time';
import { DataPause } from '../../../data/data.pause';
import { DataTimerTime } from '../../../data/data.timer-time';
import { activeRecordingDurationMs, activeRecordingSegments } from '../../../activities/active-recording-timeline';
import { recordingTimeline } from '../../../activities/activity-recording-timeline';
import { secondsFromMilliseconds, shiftRecordingTime } from '../../../streams/recording-clock';
import { addGeneratedStat, isGeneratedStat } from '../../../stats/generated-stat-ownership';
import { fileActiveDuration } from './tss-evaluation';

const timingTypes = [DataTimerTime.type, DataDuration.type, DataMovingTime.type, DataElapsedTime.type, DataPause.type];

interface LegacyTimingValue { readonly type: string; readonly value: number }

interface RetainedLegacyTiming extends LegacyTimingValue { readonly stat: DataInterface<number> }

const legacyTiming = sharedWeakMap<ActivityInterface, readonly RetainedLegacyTiming[]>('legacy-crop-timing');

function isRetainedLegacyTiming(activity: ActivityInterface, item: RetainedLegacyTiming): boolean {
  return fileActiveDuration.has(activity) && activity.getStat<number>(item.type) === item.stat && item.stat.getValue() === item.value && !isGeneratedStat(activity, item.type);
}

/** Legacy public summaries remain available, but unchanged former-window
 * timing cannot become independently supplied timing for a later precise crop. */
export function legacyCropTimingToJSON(activity: ActivityInterface): readonly LegacyTimingValue[] | undefined {
  const retained = legacyTiming.get(activity)?.filter(item => isRetainedLegacyTiming(activity, item)).map(({ type, value }) => ({ type, value }));

  return retained;
}

export function restoreLegacyCropTiming(activity: ActivityInterface, input?: readonly LegacyTimingValue[], strict = false): void {
  if (input === undefined) {
    if (legacyTiming.has(activity)) {
      journalWeakMap(legacyTiming, activity);
      legacyTiming.delete(activity);
    }

    return;
  }

  requireJSONArray(input, timingTypes.length);
  const sourceActive = fileActiveDuration.get(activity);

  if (strict && (sourceActive === undefined || sourceActive !== null && (!Number.isFinite(sourceActive) || sourceActive < 0))) throw new RangeError('Historical timer summary lacks current duration evidence');
  const seen = new Set<string>(), retained: RetainedLegacyTiming[] = [];

  for (const item of input) {
    requireJSONRecord(item);

    if (!timingTypes.includes(item.type) || !Number.isFinite(item.value) || seen.has(item.type)) throw new RangeError('Invalid historical timer summary');
    seen.add(item.type);
    const stat = activity.getStat<number>(item.type);

    if (stat && stat.getValue() === item.value && !isGeneratedStat(activity, item.type)) retained.push({ type: item.type, value: item.value, stat });
    else if (strict) throw new RangeError('Stale historical timer summary');
  }

  journalWeakMap(legacyTiming, activity);

  legacyTiming.set(activity, retained);
}

export function retainLegacyCropTiming(activity: ActivityInterface): void {
  const values = timingTypes.flatMap(type => {
    const stat = activity.getStat<number>(type);
    const value = stat?.getValue();

    return value !== undefined && Number.isFinite(value) && !isGeneratedStat(activity, type) ? [{ type, value }] : [];
  });

  restoreLegacyCropTiming(activity, values);
}

function finiteStat(activity: ActivityInterface, type: string, cropping: boolean): number | null {
  if (isGeneratedStat(activity, type) || cropping && legacyTiming.get(activity)?.some(item => item.type === type && isRetainedLegacyTiming(activity, item))) return null;
  const value = activity.getStat<number>(type)?.getValue();

  return value !== undefined && Number.isFinite(value) ? value : null;
}

/** Independently supplied score timing, before the native elapsed fallback.
 * Undefined means the activity has no independently supplied duration. */
function independentDuration(activity: ActivityInterface, cropping: boolean): number | null | undefined {
  if (fileActiveDuration.get(activity) === null && (!cropping || !legacyTiming.has(activity))) return null;
  const timer = finiteStat(activity, DataTimerTime.type, cropping);

  if (timer !== null && timer > 0) return timer;

  if (timer === 0 && fileActiveDuration.get(activity) === 0) return 0;
  const moving = finiteStat(activity, DataMovingTime.type, cropping);

  if (moving !== null && moving > 0) return moving;
  const duration = finiteStat(activity, DataDuration.type, cropping);

  if (duration !== null && duration > 0) {
    const pause = finiteStat(activity, DataPause.type, cropping);

    const unpaused = pause !== null && pause >= 0 ? shiftRecordingTime(duration, -pause) : duration;

    if (cropping && pause !== null && pause >= 0) return unpaused >= 0 ? unpaused : null;

    return unpaused > 0 ? unpaused : duration;
  }

  if (cropping) {
    const elapsed = finiteStat(activity, DataElapsedTime.type, cropping), pause = finiteStat(activity, DataPause.type, cropping);

    if (pause !== null && pause >= 0) {
      const clock = recordingTimeline(activity);
      const span = elapsed ?? secondsFromMilliseconds(shiftRecordingTime(clock.end, -clock.start));

      return span >= pause ? shiftRecordingTime(span, -pause) : null;
    }
  }

  return undefined;
}

/** A crop also checks an independent elapsed/pause pair. A newly supplied
 * timer takes precedence over a previously reconstructed file/crop duration. */
export function independentCropDuration(activity: ActivityInterface): number | null | undefined {
  const independent = independentDuration(activity, true);

  return independent === undefined ? fileActiveDuration.get(activity) : independent;
}

/** Generator ownership and a validated source/crop proof retain exact
 * reconstructed active time independently of rounded compatibility timers. */
export function reconstructedActiveDuration(activity: ActivityInterface): number | undefined {
  const active = fileActiveDuration.get(activity);

  return active != null && !legacyTiming.has(activity) && [DataElapsedTime.type, DataTimerTime.type, DataDuration.type].some(type => isGeneratedStat(activity, type)) ? active : undefined;
}

/** An effective timer edit revises the generated timing from its validated
 * recording clock. Independently supplied timing keeps its own authority. */
export function refreshReconstructedTiming(activity: ActivityInterface): boolean {
  if (reconstructedActiveDuration(activity) === undefined) return false;
  const clock = recordingTimeline(activity);
  const elapsed = secondsFromMilliseconds(shiftRecordingTime(clock.end, -clock.start));
  const active = secondsFromMilliseconds(activeRecordingDurationMs(activeRecordingSegments(activity)));
  journalWeakMap(fileActiveDuration, activity);
  fileActiveDuration.set(activity, active);

  for (const stat of [new DataDuration(active), new DataTimerTime(active), new DataPause(shiftRecordingTime(elapsed, -active)), new DataElapsedTime(elapsed)]) {
    if (!activity.getStat(stat.getType()) || isGeneratedStat(activity, stat.getType())) addGeneratedStat(activity, stat);
  }

  return true;
}

/** Resolve scoring duration independently of the located active timeline. A
 * validated unusable or entirely paused source has no score time. */
export function resolvedScoringDuration(activity: ActivityInterface): number {
  const independent = independentDuration(activity, false);

  if (independent !== undefined) return independent ?? 0;
  const reconstructed = reconstructedActiveDuration(activity);

  if (reconstructed !== undefined) return reconstructed;

  if (!Number.isFinite(+activity.startDate) || !Number.isFinite(+activity.endDate) || +activity.endDate < +activity.startDate) return 0;
  const clock = recordingTimeline(activity);

  return secondsFromMilliseconds(shiftRecordingTime(clock.end, -clock.start));
}
