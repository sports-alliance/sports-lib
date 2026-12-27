import type { ActivityInterface } from '../../activities/activity.interface';
import type { LapInterface } from '../../laps/lap.interface';
import type { RecordingWindow } from '../../streams/recording-transform';
import { DataMovingTime } from '../../data/data.moving-time';
import { isGeneratedStat } from '../../stats/generated-stat-ownership';
import { addExact, exactDecimal, scaledExactDecimal, secondsFromMilliseconds, shiftRecordingTime, type ExactDecimal } from '../../streams/recording-clock';
import { recordingRowBounds, recordingTimeline } from '../../activities/activity-recording-timeline';
import { activeRecordingDurationMs, activeRecordingSegments } from '../../activities/active-recording-timeline';
import { hasResolvedTimingReconstruction, resolvedScoringDuration, resolvedScoringTiming } from './tss/scoring-duration';

/** Retain the established timer limit for moving time, including the native
 * reconstructed origin when the caller has the current located duration. */
export function movingTimeLimit(activity: ActivityInterface, activeMs?: number): number {
  if (!hasResolvedTimingReconstruction(activity)) return activity.getTimer()?.getValue() ?? NaN;

  return activeMs === undefined ? resolvedScoringDuration(activity) : resolvedScoringTiming(activity, activeMs).seconds;
}

export interface LapMovingSummary { seconds: number; independent: boolean; mixed?: true }

/** A complete supplied aggregate has separate authority from one that still
 * depends on the original recording for some of its lap values. */
export function lapMovingMethod(summary: LapMovingSummary) {
  return summary.independent ? 'attached-laps' as const : summary.mixed ? 'recording-laps' as const : undefined;
}

/** Resolve a current complete aggregate using the reconstructed active bound. */
export function currentLapMovingSummary(activity: ActivityInterface): LapMovingSummary | null {
  if (!activity.getLaps().length) return null;
  const active = hasResolvedTimingReconstruction(activity) ? activeRecordingDurationMs(activeRecordingSegments(activity)) : undefined;

  return lapMovingSummary(activity, movingTimeLimit(activity, active));
}

/** Whole, nonoverlapping lap summaries can supply moving time independently
 * of the speed recording. Track whether every contributing value was supplied. */
export function lapMovingSummary(activity: ActivityInterface, timerSeconds: number, readMissing?: (lap: LapInterface, bounds: RecordingWindow) => number | null): LapMovingSummary | null {
  const clock = recordingTimeline(activity);
  const laps = activity.getLaps().map(lap => ({ lap, bounds: recordingRowBounds(activity, lap, clock) })).sort((left, right) => left.bounds.start - right.bounds.start);

  if (!laps.length || laps[0].bounds.start !== clock.start || laps[laps.length - 1].bounds.end !== clock.end) return null;
  let seconds = 0, independent = true, supplied = false, exact: ExactDecimal | undefined;

  for (const [index, { lap, bounds }] of laps.entries()) {
    const stat = lap.getStat<number>(DataMovingTime.type);
    const value = stat ? stat.getValue() : readMissing?.(lap, bounds);

    if (value == null || !Number.isFinite(value) || value < 0 || value > secondsFromMilliseconds(shiftRecordingTime(bounds.end, -bounds.start)) ||
      index > 0 && bounds.start !== laps[index - 1].bounds.end) return null;

    if (!exact && Number.isSafeInteger(value) && Number.isSafeInteger(seconds + value)) seconds += value;
    else exact = addExact(exact ?? exactDecimal(seconds), exactDecimal(value));
    const provided = !!stat && !isGeneratedStat(lap, DataMovingTime.type);

    independent &&= provided;
    supplied ||= provided;
  }

  if (exact) {
    if (Number.isFinite(timerSeconds)) {
      const limit = exactDecimal(timerSeconds), scale = Math.max(exact.scale, limit.scale);

      if (scaledExactDecimal(exact, scale) > scaledExactDecimal(limit, scale)) return null;
    }

    seconds = Number(`${exact.coefficient}e${-exact.scale}`);
  }

  return Number.isFinite(seconds) && seconds <= timerSeconds ? { seconds, independent, ...(supplied && !independent && { mixed: true as const }) } : null;
}
