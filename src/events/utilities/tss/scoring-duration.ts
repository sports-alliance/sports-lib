import type { DataInterface } from '../../../data/data.interface';
import { requireJSONArray, requireJSONRecord } from '../../../streams/recording-json';
import { journalWeakMap, sharedWeakMap } from '../../../streams/recording-edits';
import type { ActivityInterface } from '../../../activities/activity.interface';
import { DataElapsedTime } from '../../../data/data.elapsed-time';
import { DataDuration } from '../../../data/data.duration';
import { DataMovingTime } from '../../../data/data.moving-time';
import { DataPause } from '../../../data/data.pause';
import { DataTimerTime } from '../../../data/data.timer-time';
import { TIMER_ELAPSED_ROUNDING_TOLERANCE_SECONDS } from '../../../duration/timing-validity';
import { activeRecordingDurationMs, activeRecordingSegments } from '../../../activities/active-recording-timeline';
import { recordingTimeline, type AppliedRecordingWindow } from '../../../activities/activity-recording-timeline';
import type { RecordingWindow } from '../../../streams/recording-transform';
import { compareProducts, secondsFromMilliseconds, shiftRecordingTime } from '../../../streams/recording-clock';
import { addGeneratedStat, generatedStatOwnership, isGeneratedStat, markGeneratedStat, removeGeneratedStat } from '../../../stats/generated-stat-ownership';
import { fileActiveDuration } from './tss-evaluation';

const elapsedClockStatTypes = [DataElapsedTime.type, DataDuration.type, DataTimerTime.type];

export const TIMING_STAT_TYPES = [DataTimerTime.type, DataDuration.type, DataMovingTime.type, DataElapsedTime.type, DataPause.type] as const;

/** An explicit elapsed and timer pair supplies pause independently of movement. */
export function elapsedTimerPause(activity: ActivityInterface): number | undefined {
  const elapsed = activity.getStat<number>(DataElapsedTime.type)?.getValue(), timer = activity.getStat<number>(DataTimerTime.type)?.getValue();

  return elapsed !== undefined && timer !== undefined && Number.isFinite(elapsed) && Number.isFinite(timer) ? Math.max(0, shiftRecordingTime(elapsed, -timer)) : undefined;
}

/** Resolve a generated pause from its current source. A held reconstruction
 * retains its applied value only while the located clock remains current. */
export function generatedActivityPause(activity: ActivityInterface, pending?: { clock: boolean; mean: boolean }, reconstructed?: number, readMoving?: (stored?: number) => number | null | undefined): number | undefined {
  if (reconstructed !== undefined) {
    const clock = recordingTimeline(activity);
    const elapsed = secondsFromMilliseconds(shiftRecordingTime(clock.end, -clock.start));

    return Math.max(0, shiftRecordingTime(elapsed, -reconstructed));
  }

  if (pending && hasResolvedTimingReconstruction(activity)) return pending.mean ? undefined : activity.getPause()?.getValue();
  const source = elapsedTimerPause(activity);

  if (source !== undefined) return pending?.clock && (isGeneratedStat(activity, DataElapsedTime.type) || isGeneratedStat(activity, DataTimerTime.type)) ? undefined : source;

  // Regeneration will establish the missing timer before it decides the
  // elapsed/timer pause. Until then the applied pause and movement fallback
  // cannot settle that pair.
  if (pending && !activity.getStat(DataTimerTime.type) && Number.isFinite(activity.getStat<number>(DataElapsedTime.type)?.getValue())) return;

  const storedMoving = activity.getStat<number>(DataMovingTime.type)?.getValue();

  if (pending?.mean && isGeneratedStat(activity, DataMovingTime.type)) return;
  const moving = readMoving ? readMoving(storedMoving) : storedMoving;

  if (moving === null || pending?.clock && !!moving && isGeneratedStat(activity, DataDuration.type)) return;
  const duration = activity.getDuration()?.getValue();

  return !moving ? 0 : duration === undefined ? undefined : Math.round(Math.max(duration - moving, 0) * 100) / 100;
}

/** Independent former-window timing summary retained by legacy cropping. */
export interface LegacyTimingValue { readonly type: string; readonly value: number }

interface RetainedLegacyTiming extends LegacyTimingValue { readonly stat: DataInterface<number> }

/** A current reconstructed clock or the independent former-window summaries
 * still exposed on a legacy crop. The file duration holds the resolved value
 * (or null when the original active time could not be located). */
export type TimingReconstructionJSON = 'current' | readonly LegacyTimingValue[];

const reconstruction = sharedWeakMap<ActivityInterface, 'current' | readonly RetainedLegacyTiming[]>('timing-reconstruction');

export function hasTimingReconstruction(activity: ActivityInterface): boolean {
  return reconstruction.has(activity);
}

function historicalTiming(activity: ActivityInterface): readonly RetainedLegacyTiming[] | undefined {
  const retained = reconstruction.get(activity);

  return retained === 'current' ? undefined : retained;
}

function isRetainedLegacyTiming(activity: ActivityInterface, item: RetainedLegacyTiming): boolean {
  return activity.getStat<number>(item.type) === item.stat && item.stat.getValue() === item.value && !isGeneratedStat(activity, item.type);
}

export function timingReconstructionToJSON(activity: ActivityInterface): TimingReconstructionJSON | undefined {
  const retained = reconstruction.get(activity);

  return retained === 'current' ? retained : retained?.filter(item => isRetainedLegacyTiming(activity, item)).map(({ type, value }) => ({ type, value }));
}

/** A located reconstruction remains resolved even when timer events are
 * edited before recalculation. Null still denotes unresolved source timing. */
export function hasResolvedTimingReconstruction(activity: ActivityInterface): boolean {
  return hasTimingReconstruction(activity) && fileActiveDuration.get(activity) != null;
}

/** Current represented active time for a resolved reconstruction. Read-only
 * callers must not advance the prior calculation association or public stats. */
export function reconstructedActiveDuration(activity: ActivityInterface, activeMs?: number): number | undefined {
  return hasResolvedTimingReconstruction(activity) ? secondsFromMilliseconds(activeMs ?? activeRecordingDurationMs(activeRecordingSegments(activity))) : undefined;
}

/** Retain independently supplied file timing and unresolved timing verbatim. */
export function currentFileActiveDuration(activity: ActivityInterface, activeMs?: number): number | null | undefined {
  return reconstructedActiveDuration(activity, activeMs) ?? fileActiveDuration.get(activity);
}

export function restoreTimingReconstruction(activity: ActivityInterface, input?: TimingReconstructionJSON, strict = false): void {
  journalWeakMap(reconstruction, activity);

  if (input === undefined) {
    reconstruction.delete(activity);

    return;
  }

  const sourceActive = fileActiveDuration.get(activity);

  if (strict && (sourceActive === undefined || sourceActive !== null && sourceActive !== secondsFromMilliseconds(activeRecordingDurationMs(activeRecordingSegments(activity)))))
    throw new RangeError('Reconstructed timer disagrees with active recording support');

  if (input === 'current') {
    reconstruction.set(activity, input);

    return;
  }

  requireJSONArray(input, TIMING_STAT_TYPES.length);
  const seen = new Set<string>(), retained: RetainedLegacyTiming[] = [];

  for (const item of input) {
    requireJSONRecord(item);

    if (!TIMING_STAT_TYPES.some(type => type === item.type) || !Number.isFinite(item.value) || seen.has(item.type)) throw new RangeError('Invalid historical timer summary');
    seen.add(item.type);
    const stat = activity.getStat<number>(item.type);

    if (stat && stat.getValue() === item.value && !isGeneratedStat(activity, item.type)) retained.push({ type: item.type, value: item.value, stat });
    else if (strict) throw new RangeError('Stale historical timer summary');
  }

  reconstruction.set(activity, retained);
}

/** Direct elapsed summaries use the public millisecond Date bounds. They
 * establish no located active timer support. */
export function elapsedDateSeconds(activity: Pick<ActivityInterface, 'startDate' | 'endDate'>): number {
  return (+activity.endDate - +activity.startDate) / 1000;
}

export function elapsedDateStatTypes(activity: ActivityInterface): string[] {
  const ownership = generatedStatOwnership(activity);

  return elapsedClockStatTypes.filter(type => ownership?.get(type)?.method === 'elapsed-date' && isGeneratedStat(activity, type));
}

export function restoreElapsedDateTiming(activity: ActivityInterface, types: readonly string[], applied: AppliedRecordingWindow): void {
  requireJSONArray(types, elapsedClockStatTypes.length);
  const dates = applied.dateAssociation;

  if (!types.length || !dates || hasTimingReconstruction(activity) || new Set(types).size !== types.length)
    throw new RangeError('Invalid native elapsed Date timing');
  const elapsed = (dates.dateEnd - dates.dateStart) / 1000;

  for (const type of types) {
    const stat = activity.getStat<number>(type);

    if (!elapsedClockStatTypes.includes(type) || !stat || !isGeneratedStat(activity, type) || stat.getValue() !== elapsed)
      throw new RangeError('Invalid native elapsed Date summary');
    markGeneratedStat(activity, type, stat, 'elapsed-date');
  }
}

/** Assign the retained clock's duration independently of the public
 * compatibility fields, which are kept untouched for legacy crops. */
export function setReconstructedTiming(activity: ActivityInterface, active: number | null, legacy = false): void {
  for (const type of elapsedDateStatTypes(activity)) markGeneratedStat(activity, type, activity.getStat(type)!);
  journalWeakMap(fileActiveDuration, activity);
  fileActiveDuration.set(activity, active);

  const input = legacy ? TIMING_STAT_TYPES.flatMap(type => {
    const stat = activity.getStat<number>(type);
    const value = stat?.getValue();

    return value !== undefined && Number.isFinite(value) && !isGeneratedStat(activity, type) ? [{ type, value }] : [];
  }) : 'current';

  restoreTimingReconstruction(activity, input);
}

function currentTimingStat(activity: ActivityInterface, type: string): number | undefined {
  if (historicalTiming(activity)?.some(item => item.type === type && isRetainedLegacyTiming(activity, item))) return;

  return activity.getStat<number>(type)?.getValue();
}

interface EventAggregationEstimate {
  seconds: number;
  weighting: 'active-timer-estimate' | 'elapsed-duration-estimate';
}

/** A valid active-duration estimate, undefined for genuinely absent timing and
 * null for unresolved or contradictory timing. Exact native integrals only
 * require the absence of contradictory timing; they never use this estimate. */
export function eventAggregationEstimate(activity: ActivityInterface): EventAggregationEstimate | null | undefined {
  const source = currentFileActiveDuration(activity);

  if (source === null) return null;
  const reconstructed = hasResolvedTimingReconstruction(activity);
  const timer = currentTimingStat(activity, DataTimerTime.type);
  const active = reconstructed && isGeneratedStat(activity, DataTimerTime.type) ? source : timer ?? source;
  const duration = active ?? currentTimingStat(activity, DataDuration.type);

  if (duration === undefined) return;

  if (!Number.isFinite(duration) || duration < 0 || !Number.isFinite(+activity.startDate) || !Number.isFinite(+activity.endDate) || +activity.endDate < +activity.startDate) return null;
  const clock = recordingTimeline(activity);
  const span = secondsFromMilliseconds(shiftRecordingTime(clock.end, -clock.start));
  const elapsed = isGeneratedStat(activity, DataElapsedTime.type) ? undefined : currentTimingStat(activity, DataElapsedTime.type);
  const envelope = elapsed !== undefined && Number.isFinite(elapsed) && elapsed >= 0 ? Math.min(span, elapsed) : span;

  return shiftRecordingTime(duration, -envelope) <= TIMER_ELAPSED_ROUNDING_TOLERANCE_SECONDS ?
    { seconds: duration, weighting: active === undefined ? 'elapsed-duration-estimate' : 'active-timer-estimate' } : null;
}

export function eventAggregationDuration(activity: ActivityInterface): number | null | undefined {
  const estimate = eventAggregationEstimate(activity);

  return estimate === null ? null : estimate?.seconds;
}

function finiteStat(activity: ActivityInterface, type: string): number | null {
  if (isGeneratedStat(activity, type)) return null;
  const value = currentTimingStat(activity, type);

  return value !== undefined && Number.isFinite(value) ? value : null;
}

/** Independently supplied score timing, before the native elapsed fallback.
 * Undefined means the activity has no independently supplied duration. */
function independentDuration(activity: ActivityInterface, cropping: boolean, sourceActive: number | null | undefined, elapsedMs?: number): number | null | undefined {
  if (sourceActive === null && !hasTimingReconstruction(activity)) return null;
  const timer = finiteStat(activity, DataTimerTime.type);

  if (timer !== null && timer > 0) return timer;

  if (sourceActive === 0 && (timer === 0 || hasTimingReconstruction(activity))) return 0;
  const moving = finiteStat(activity, DataMovingTime.type);

  if (moving !== null && moving > 0) return moving;
  const duration = finiteStat(activity, DataDuration.type);

  if (duration !== null && duration > 0) {
    const pause = finiteStat(activity, DataPause.type);

    const unpaused = pause !== null && pause >= 0 ? shiftRecordingTime(duration, -pause) : duration;

    if (cropping && pause !== null && pause >= 0) return unpaused >= 0 ? unpaused : null;

    return unpaused > 0 ? unpaused : duration;
  }

  if (cropping || hasTimingReconstruction(activity)) {
    const elapsed = finiteStat(activity, DataElapsedTime.type), pause = finiteStat(activity, DataPause.type);

    if (pause !== null && pause >= 0) {
      const span = elapsed ?? secondsFromMilliseconds(elapsedMs ?? nativeElapsedMilliseconds(activity));

      return span >= pause ? shiftRecordingTime(span, -pause) : null;
    }
  }

  return undefined;
}

/** A crop also checks an independent elapsed/pause pair. A newly supplied
 * timer takes precedence over a previously reconstructed file/crop duration. */
export function independentCropDuration(activity: ActivityInterface, activeMs?: number): number | null | undefined {
  const active = currentFileActiveDuration(activity, activeMs);
  const independent = independentDuration(activity, true, active);

  return independent === undefined ? active : independent;
}

/** Effective timer edits refresh current reconstructed timing. An unresolved
 * crop can become resolved when independently supplied current-window timing
 * agrees with located support. Historical source values stay untouched. */
export function refreshReconstructedTiming(activity: ActivityInterface, segments?: readonly RecordingWindow[]): boolean {
  if (!hasTimingReconstruction(activity) || fileActiveDuration.get(activity) === undefined) return false;
  const active = secondsFromMilliseconds(activeRecordingDurationMs(segments ?? activeRecordingSegments(activity)));

  if (fileActiveDuration.get(activity) === null && independentDuration(activity, true, null) !== active) return false;
  journalWeakMap(fileActiveDuration, activity);
  fileActiveDuration.set(activity, active);

  if (historicalTiming(activity)) return false;
  const clock = recordingTimeline(activity);
  const elapsed = secondsFromMilliseconds(shiftRecordingTime(clock.end, -clock.start));

  for (const stat of [new DataDuration(active), new DataTimerTime(active), new DataPause(shiftRecordingTime(elapsed, -active)), new DataElapsedTime(elapsed)]) {
    if (!activity.getStat(stat.getType()) || isGeneratedStat(activity, stat.getType())) addGeneratedStat(activity, stat);
  }

  return true;
}

/** Preserve the existing two-decimal default timer estimate when only a
 * duration summary is available. */
export function defaultTimerSeconds(duration: number): number {
  return Math.round(duration * 100) / 100;
}

/** A changed elapsed window refreshes only the clock summaries that derive
 * from it. Explicit file timing and historical reconstruction retain authority. */
export function refreshGeneratedElapsedTiming(activity: ActivityInterface): boolean {
  if (hasTimingReconstruction(activity) || fileActiveDuration.get(activity) === null) return false;
  const owned = elapsedClockStatTypes.filter(type => isGeneratedStat(activity, type));

  if (!owned.length) return false;
  const clock = recordingTimeline(activity);
  const elapsed = secondsFromMilliseconds(shiftRecordingTime(clock.end, -clock.start));
  const dateOwned = elapsedDateStatTypes(activity), dateElapsed = elapsedDateSeconds(activity);
  const derivedDuration = dateOwned.includes(DataDuration.type) ? dateElapsed : elapsed;
  const duration = owned.includes(DataDuration.type) ? derivedDuration : activity.getDuration()?.getValue() ?? elapsed;
  const timer = dateOwned.includes(DataTimerTime.type) ? dateElapsed : defaultTimerSeconds(duration);
  let changed = false;

  for (const stat of [new DataElapsedTime(dateOwned.includes(DataElapsedTime.type) ? dateElapsed : elapsed), new DataDuration(duration), new DataTimerTime(timer)]) {
    if (!owned.includes(stat.getType()) || Object.is(activity.getStat(stat.getType())?.getValue(), stat.getValue())) continue;
    addGeneratedStat(activity, stat, dateOwned.includes(stat.getType()) ? 'elapsed-date' : undefined);
    changed = true;
  }

  if (changed) removeGeneratedStat(activity, DataPause.type);

  return changed;
}

/** Scoring time in the same original unit used to establish its authority. */
export interface ScoringDuration {
  seconds: number;
  nativeMs?: number;
}

function nativeElapsedMilliseconds(activity: ActivityInterface): number {
  const clock = recordingTimeline(activity);

  return shiftRecordingTime(clock.end, -clock.start);
}

function resolveScoringTime(activity: ActivityInterface, activeMs?: number, elapsedMs?: number): ScoringDuration {
  const nativeActiveMs = activeMs ?? (hasResolvedTimingReconstruction(activity) ? activeRecordingDurationMs(activeRecordingSegments(activity)) : undefined);
  const reconstructed = reconstructedActiveDuration(activity, nativeActiveMs);
  const sourceActive = reconstructed ?? fileActiveDuration.get(activity);

  if (sourceActive === null) return { seconds: 0 };
  const independent = independentDuration(activity, false, sourceActive, elapsedMs);

  if (independent !== undefined) return { seconds: independent ?? 0 };

  if (reconstructed !== undefined) return { seconds: reconstructed, nativeMs: nativeActiveMs };

  if (!Number.isFinite(+activity.startDate) || !Number.isFinite(+activity.endDate) || +activity.endDate < +activity.startDate) return { seconds: 0 };
  const nativeMs = elapsedMs ?? nativeElapsedMilliseconds(activity);

  return { seconds: secondsFromMilliseconds(nativeMs), nativeMs };
}

/** Resolve scoring duration independently of the located active timeline. A
 * validated unusable or entirely paused source has no score time. */
export function resolvedScoringDuration(activity: ActivityInterface): number {
  return resolveScoringTime(activity).seconds;
}

/** Comparisons additionally retain the native active or elapsed origin. A
 * caller supplying T already established its located native support. */
export function resolvedScoringTiming(activity: ActivityInterface, activeMs?: number, elapsedMs?: number): ScoringDuration {
  return resolveScoringTime(activity, activeMs, elapsedMs);
}


/** Compare the represented scoring duration in the same units used for coverage. */
export function sameScoringDuration(left: ScoringDuration, right: ScoringDuration): boolean {
  if (left.seconds !== right.seconds) return false;

  return left.nativeMs === right.nativeMs || compareProducts(left.nativeMs ?? left.seconds, left.nativeMs === undefined ? 1000 : 1,
    right.nativeMs ?? right.seconds, right.nativeMs === undefined ? 1000 : 1) === 0;
}
