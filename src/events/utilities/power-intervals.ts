import type { ActivityInterface } from '../../activities/activity.interface';
import { activeRecordingSegments } from '../../activities/active-recording-timeline';
import { recordingTimeline } from '../../activities/activity-recording-timeline';
import { isTimerEventType, timerEventTime } from '../../activities/timer-event-clock';
import { DataStartEvent } from '../../data/data.start-event';
import { DataTimerTime } from '../../data/data.timer-time';
import { DataPower } from '../../data/data.power';
import { hasNativeRecording, isNativeStream, legacyIntervalSupport, recordedGrid } from '../../streams/stream-views';
import { Stream } from '../../streams/stream';
import type { PowerCoverage } from '../../activities/power-coverage';
import type { RecordingWindow } from '../../streams/recording-transform';
import { shiftRecordingTime } from '../../streams/recording-clock';
import { activeDistanceSegments } from './distance-intervals';
import { nativeMeasurementTiming, type NativeMeasurementTiming } from './native-measurement-timing';
import { firstOverlappingSegment } from './native-measurement-support';

export interface PowerIntervals {
  timing: NativeMeasurementTiming;
  active: readonly RecordingWindow[];
  timerStops: readonly number[];
  coverage: PowerCoverage;
}

/** Integrate each supported piece once. Join adjacent pieces for the duration
 * sum so subdivisions cannot accumulate artificial gaps or coverage. */
function coverageWithin(timing: NativeMeasurementTiming, start: number, end: number, activeDuration: number, suppliedDurationSeconds = 0): PowerCoverage {
  let covered = 0, energy = 0, previousStart = 0, previousEnd = -Infinity;
  const intervals = timing.intervals;

  for (let index = firstOverlappingSegment(intervals, start); index < intervals.length && intervals[index].start < end; index++) {
    const interval = intervals[index];
    const left = Math.max(start, interval.start), right = Math.min(end, interval.end);

    if (right <= left) continue;
    energy += interval.sample.value! * shiftRecordingTime(right, -left);

    if (previousEnd !== left) {
      if (Number.isFinite(previousEnd)) covered = shiftRecordingTime(covered, shiftRecordingTime(previousEnd, -previousStart));
      previousStart = left;
    }

    previousEnd = right;
  }

  if (Number.isFinite(previousEnd)) covered = shiftRecordingTime(covered, shiftRecordingTime(previousEnd, -previousStart));

  const durationSeconds = Math.max(activeDuration / 1000, suppliedDurationSeconds);
  const coveredDurationSeconds = covered / 1000;

  return { durationSeconds, coveredDurationSeconds,
    coverageRatio: durationSeconds > 0 ? coveredDurationSeconds / durationSeconds : 0,
    observedAveragePowerWatts: covered > 0 ? energy / covered : null, observedWorkKilojoules: energy / 1000000 };
}

/** Resolve native power once per calculation. Historical grid inputs retain
 * their original one-second measurement layout and deliberate shaping. */
export function powerIntervals(activity: ActivityInterface): PowerIntervals {
  const stream = activity.getAllStreams().find(item => item.type === DataPower.type);
  const active = activeRecordingSegments(activity);
  const clock = recordingTimeline(activity);

  const source = stream && isNativeStream(stream) && hasNativeRecording(stream) ? stream :
    new Stream(DataPower.type, stream ? recordedGrid(stream, true) : [], stream && legacyIntervalSupport(stream));

  const timing = nativeMeasurementTiming(activity, source, active, value => value >= 0);
  const timer = activity.getStat<number>(DataTimerTime.type)?.getValue();
  const supplied = timer !== undefined && Number.isFinite(timer) && timer > 0 ? timer : 0;

  const timerStops = activity.getAllEvents().flatMap(event => {
    if (!isTimerEventType(event.getType()) || event.getType() === DataStartEvent.type) return [];
    const time = timerEventTime(event, clock.start);

    return time >= clock.start && time <= clock.end ? [time] : [];
  }).sort((left, right) => left - right);

  return { timing, active, timerStops, coverage: coverageWithin(timing, -Infinity, Infinity, timing.activeDurationMs, supplied) };
}

/** Lap queries reuse the full activity timing; only locally overlapping pieces
 * and active time are clipped, with no second period inference at a lap edge. */
export function powerCoverageWithin(power: PowerIntervals, range: RecordingWindow): PowerCoverage {
  let activeDuration = 0;

  if (range.end <= range.start) return coverageWithin(power.timing, range.start, range.start, 0);

  for (let index = firstOverlappingSegment(power.active, range.start); index < power.active.length && power.active[index].start < range.end; index++) {
    const segment = power.active[index];
    activeDuration = shiftRecordingTime(activeDuration, shiftRecordingTime(Math.min(segment.end, range.end), -Math.max(segment.start, range.start)));
  }

  return coverageWithin(power.timing, range.start, range.end, activeDuration);
}

/** Original readings for extrema, including an independently supported reading
 * which overlaps a fractional lap boundary and a terminal observation. */
export function powerExtremaWithin(activity: ActivityInterface, power: PowerIntervals, range?: RecordingWindow): readonly (number | null)[] {
  const stream = activity.getStream(DataPower.type);

  if (!range) {
    if (!isNativeStream(stream) || !hasNativeRecording(stream)) return recordedGrid(stream, true);

    const clock = recordingTimeline(activity);
    const values: (number | null)[] = [];

    stream.forEachSample((value, time, _id, validity) => {
      if (validity === 'valid' && value !== null && value >= 0 && time <= clock.end) values.push(value);
    }, { start: clock.start });

    return values;
  }

  if (range.end <= range.start) return [];
  const terminal = range.end >= recordingTimeline(activity).end;
  const values: (number | null)[] = [];

  if (isNativeStream(stream) && hasNativeRecording(stream)) {
    stream.forEachSample((value, time, _id, validity) => {
      if (validity === 'valid' && value !== null && value >= 0 && (time < range.end || terminal && time === range.end)) values.push(value);
    }, terminal ? { start: range.start } : { start: range.start, end: range.end });
  } else {
    const from = Math.ceil(range.start / 1000), to = terminal ? Math.floor(range.end / 1000) + 1 : Math.ceil(range.end / 1000);
    const grid = recordedGrid(stream, true);

    for (let index = from; index < Math.min(to, grid.length); index++) values.push(grid[index]);
  }

  const intervals = power.timing.intervals;

  for (let index = firstOverlappingSegment(intervals, range.start); index < intervals.length && intervals[index].start < range.end; index++) {
    const interval = intervals[index];

    if (interval.sample.time < range.start || interval.sample.time >= range.end) values.push(interval.sample.value);
  }

  return values;
}

/** Historical whole-second curve input remains isolated until exact curve
 * placement and the curve-specific safeguard migrate to native intervals. */
export function legacyCurveWatts(activity: ActivityInterface): number[] {
  const stream = activity.getAllStreams().find(item => item.type === DataPower.type);
  const raw = stream ? recordedGrid(stream, true) : [];
  const length = Math.min(raw.length, Math.max(0, Math.ceil((+activity.endDate - +activity.startDate) / 1000)));
  const watts = Array(length).fill(NaN);

  for (const segment of activeDistanceSegments(activity)) {
    for (let index = Math.max(0, Math.floor(segment.start)); index < Math.min(length, Math.ceil(segment.end)); index++) {
      const value = raw[index];
      const support = Math.min(index + 1, segment.end) - Math.max(index, segment.start);

      if (value !== null && Number.isFinite(value) && value >= 0 && support >= 1 - 1e-9) watts[index] = value;
    }
  }

  return watts;
}

/** Complete contiguous windows, retaining real zeroes. A missing bin invalidates its whole window. */
export function meanMaxPower(watts: number[], duration: number): number | null {
  if (!Number.isSafeInteger(duration) || duration <= 0 || duration > watts.length) return null;
  let sum = 0,
    count = 0,
    best: number | null = null;
  for (let i = 0; i < watts.length; i++) {
    if (!Number.isFinite(watts[i]) || watts[i] < 0) {
      sum = 0;
      count = 0;
      continue;
    }
    sum += watts[i];
    if (++count > duration) sum -= watts[i - duration];
    if (count >= duration) best = Math.max(best ?? 0, Math.max(0, sum) / duration);
  }
  return best;
}
