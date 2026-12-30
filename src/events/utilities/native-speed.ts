import { canHydrateSummaryOnlySpeed } from '../../activities/activity-movement-ownership';
import { dependentMovementStream, retireGeneratedSummaryDependents } from '../../activities/activity-movement-families';
import { DataDistance } from '../../data/data.distance';
import { DataMovingTime } from '../../data/data.moving-time';
import { DataLatitudeDegrees } from '../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../data/data.longitude-degrees';
import { DataSpeedAvg } from '../../data/data.speed-avg';
import { DataSpeedMax } from '../../data/data.speed-max';
import { addGeneratedStat, isGeneratedStat, removeGeneratedStat } from '../../stats/generated-stat-ownership';
import { ActivityTypesMoving } from '../../activities/activity.types';
import { lapMovingMethod, lapMovingSummary, movingTimeLimit, type LapMovingSummary } from './lap-moving-time';
import { movingSeconds } from './distance-intervals';
import { defaultTimerSeconds, reconstructedActiveDuration } from './tss/scoring-duration';
import { validHorizontalSpeed } from '../../stats/speed-derived-stats';
import { CompensatedSum } from './compensated-sum';
import type { ActivityInterface } from '../../activities/activity.interface';
import { recordingRowBounds, recordingTimeline } from '../../activities/activity-recording-timeline';
import type { LapInterface } from '../../laps/lap.interface';
import { DataSpeed } from '../../data/data.speed';
import type { RecordingWindow } from '../../streams/recording-transform';
import { hasNativeRecording, isNativeStream } from '../../streams/stream-views';
import { clipMeasurementWindow, firstOverlappingSegment } from './native-measurement-support';
import { corroboratedMovingGaps, hasIrregularRecordedSpeed, omittedOriginalMovingDistance, type MovingGapSupport } from './native-moving-gaps';
import { secondsFromMilliseconds, shiftRecordingTime } from '../../streams/recording-clock';
import { activeRecordingDurationMs } from '../../activities/active-recording-timeline';
import { nativeExtremaWithin, nativeForwardAggregation, nativeIntervalSummary, nativeMeasurementTiming, type NativeMeasurementTiming } from './native-measurement-timing';
import { reuseNativeAdjustmentTiming, type NativeAdjustmentPreparation } from './native-terrain-overlap';

export interface NativeSpeedRecording {
  timing: NativeMeasurementTiming;
  bounds: RecordingWindow;
  /** Calculation-local moving duration support, shared across the current lap reads. */
  movingGaps?: MovingGapSupport;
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
    const prepared = prepareNativeLapMovingSeconds(activity, recording, false, timer);
    const projected = lapMovingSummary(activity, timer, (lap, bounds) => prepared ? prepared.get(lap) ?? null : nativeLapMovingSeconds(activity, recording, lap, bounds));

    if (projected) return { ...projected, method: lapMovingMethod(projected) };
  }

  const threshold = ActivityTypesMoving.getSpeedThreshold(activity.type);
  const source = recording ? undefined : activity.getAllStreams().find(stream => stream.type === DataSpeed.type);
  const seconds = recording ? supportedNativeMovingDuration(activity, recording, threshold, recording.bounds, timer, speed !== undefined).seconds : source ? movingSeconds(activity, source, threshold) : null;

  return seconds !== null && Number.isFinite(seconds) && seconds <= timer ? { seconds, independent: false } : null;
}


/** An omitted recorded counter can be required to resolve the current moving support. */
export function hasDetachedMovingGapSupport(activity: ActivityInterface): boolean {
  if (!omittedOriginalMovingDistance(activity)) return false;
  const speed = nativeSpeedRecording(activity);

  return !!speed && corroboratedMovingGaps(activity, speed, ActivityTypesMoving.getSpeedThreshold(activity.type)).missingDistance === true;
}

/** Transfers cannot carry a detached counter's corroboration to a receiver.
 * Irregular original speed requires the counter for later support changes. */
export function requireMovingTimeTransferSource(activity: ActivityInterface): void {
  if (omittedOriginalMovingDistance(activity) && hasIrregularRecordedSpeed(activity))
    throw new RangeError('Changing moving-time support requires the original native Distance recording');
}

interface MovingDuration {
  strict: number | null;
  seconds: number | null;
}

/** The same timer that activity generation will use after lap preparation. */
function preparedMovingTimeLimit(activity: ActivityInterface, speed: NativeSpeedRecording): number {
  if (activity.getTimer()) return movingTimeLimit(activity, speed.timing.activeDurationMs);
  const reconstructed = reconstructedActiveDuration(activity, speed.timing.activeDurationMs);
  const duration = activity.getDuration()?.getValue() ?? secondsFromMilliseconds(shiftRecordingTime(speed.bounds.end, -speed.bounds.start));

  return reconstructed ?? defaultTimerSeconds(duration);
}

/** The existing eligibility of a missing native lap movement field. */
export function nativeLapMovingSeconds(activity: ActivityInterface, speed: NativeSpeedRecording, lap: LapInterface, bounds: RecordingWindow, requireOriginal = false): number | null {
  return nativeLapMovingDuration(activity, speed, lap, bounds, requireOriginal).seconds;
}

function nativeLapMovingDuration(activity: ActivityInterface, speed: NativeSpeedRecording, lap: LapInterface, bounds: RecordingWindow, requireOriginal: boolean): MovingDuration {
  if (+lap.startDate < +activity.startDate || lap.timingValidity?.timerTime !== undefined) return { strict: null, seconds: null };
  const limit = Math.min(preparedMovingTimeLimit(activity, speed), lap.getTimer()?.getValue() ?? Infinity);

  return supportedNativeMovingDuration(activity, speed, ActivityTypesMoving.getSpeedThreshold(activity.type),
    { start: bounds.start, end: Math.min(bounds.end, speed.bounds.end) }, limit, requireOriginal);
}

/** Resolve all missing lap estimates together when extra support exists. A
 * valid strict activity or complete mixed lap aggregate keeps priority if
 * adding the inferred duration would exceed the known activity timer. */
export function prepareNativeLapMovingSeconds(activity: ActivityInterface, speed: NativeSpeedRecording, requireOriginal: boolean,
  timer = preparedMovingTimeLimit(activity, speed)): ReadonlyMap<LapInterface, number | null> | undefined {
  const laps = activity.getLaps();

  if (!laps.some(lap => !lap.getStat(DataMovingTime.type))) return undefined;
  const threshold = ActivityTypesMoving.getSpeedThreshold(activity.type);
  const support = speed.movingGaps ??= corroboratedMovingGaps(activity, speed, threshold);

  if (!support.windows.length) return undefined;

  if (!support.missingDistance && Number.isFinite(timer) && (nativeMovingSeconds(speed, threshold, speed.bounds, support.windows) ?? 0) > timer) {
    speed.movingGaps = { windows: [] };

    return undefined;
  }

  const clock = recordingTimeline(activity);
  const missing = laps.filter(lap => !lap.getStat(DataMovingTime.type));
  const results = new Map(missing.map(lap => [lap, nativeLapMovingDuration(activity, speed, lap, recordingRowBounds(activity, lap, clock), requireOriginal)]));

  const keepStrict = Number.isFinite(timer) && !lapMovingSummary(activity, timer, lap => results.get(lap)?.seconds ?? null) &&
    !!lapMovingSummary(activity, timer, lap => results.get(lap)?.strict ?? null);

  return new Map(Array.from(results, ([lap, result]) => [lap, keepStrict ? result.strict : result.seconds]));
}

function supportedNativeMovingDuration(activity: ActivityInterface, speed: NativeSpeedRecording, threshold: number, range: RecordingWindow, limit: number, requireOriginal: boolean): MovingDuration {
  const support = speed.movingGaps ??= corroboratedMovingGaps(activity, speed, threshold);
  const extra = support.windows.length ? clipMeasurementWindow(range, support.windows) : support.windows;

  if (support.missingDistance && extra.length) {
    if (requireOriginal) throw new RangeError('Changing moving-time support requires the original native Distance recording');

    return { strict: null, seconds: null };
  }

  return nativeMovingDuration(speed, threshold, range, extra, limit);
}

/** Supported moving time from the same native horizontal-speed intervals. */
export function nativeMovingSeconds(speed: NativeSpeedRecording, threshold: number, range = speed.bounds, extra: readonly RecordingWindow[] = [], limit = Infinity): number | null {
  return nativeMovingDuration(speed, threshold, range, extra, limit).seconds;
}

function nativeMovingDuration(speed: NativeSpeedRecording, threshold: number, range: RecordingWindow, extra: readonly RecordingWindow[], limit: number): MovingDuration {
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
  const strict = observed ? secondsFromMilliseconds(activeRecordingDurationMs(runs)) : null;

  if (!extra.length) return { strict, seconds: strict };
  const estimated = secondsFromMilliseconds(activeRecordingDurationMs([...runs, ...extra]));

  return { strict, seconds: estimated <= limit ? estimated : strict };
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
