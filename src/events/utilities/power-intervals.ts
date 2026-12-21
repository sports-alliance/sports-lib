import type { ActivityInterface } from '../../activities/activity.interface';
import { activeRecordingSegments } from '../../activities/active-recording-timeline';
import { recordingTimeline } from '../../activities/activity-recording-timeline';
import { isTimerEventType, timerEventTime } from '../../activities/timer-event-clock';
import { DataStartEvent } from '../../data/data.start-event';
import { DataPower } from '../../data/data.power';
import { hasNativeRecording, isNativeStream, legacyIntervalSupport, recordedGrid } from '../../streams/stream-views';
import { Stream } from '../../streams/stream';
import type { PowerCoverage } from '../../activities/power-coverage';
import type { RecordingWindow } from '../../streams/recording-transform';
import { secondsFromMilliseconds, shiftRecordingTime } from '../../streams/recording-clock';
import { nativeExtremaWithin, nativeMeasurementTiming, type NativeMeasurementTiming } from './native-measurement-timing';
import { activeObservation, firstObservationAtOrAfter, firstOverlappingSegment } from './native-measurement-support';
import { resolvedScoringDuration } from './tss/scoring-duration';

export interface PowerIntervals {
  timing: NativeMeasurementTiming;
  bounds: RecordingWindow;
  active: readonly RecordingWindow[];
  timerStops: readonly number[];
  coveredDurationMs: number;
  legacyClosingValue?: number;
  coverage: PowerCoverage;
}

/** Integrate each supported piece once. Join adjacent pieces for the duration
 * sum so subdivisions cannot accumulate artificial gaps or coverage. */
function coverageWithin(timing: NativeMeasurementTiming, start: number, end: number, activeDuration: number, scoringDurationSeconds = 0) {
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

  const durationSeconds = Math.max(secondsFromMilliseconds(activeDuration), scoringDurationSeconds);
  const coveredDurationSeconds = secondsFromMilliseconds(covered);

  return { coveredDurationMs: covered, coverage: { durationSeconds, coveredDurationSeconds,
    coverageRatio: durationSeconds > 0 ? coveredDurationSeconds / durationSeconds : 0,
    observedAveragePowerWatts: covered > 0 ? energy / covered : null, observedWorkKilojoules: energy / 1000000 } };
}

/** Resolve native power once per calculation. Historical grid inputs retain
 * their original one-second measurement layout and deliberate shaping. */
export function powerIntervals(activity: ActivityInterface): PowerIntervals {
  const stream = activity.getAllStreams().find(item => item.type === DataPower.type);
  const active = activeRecordingSegments(activity);
  const clock = recordingTimeline(activity);

  const native = stream && isNativeStream(stream) && hasNativeRecording(stream);

  const source = native ? stream :
    new Stream(DataPower.type, stream ? recordedGrid(stream, true) : [], stream && legacyIntervalSupport(stream));

  const timing = nativeMeasurementTiming(activity, source, active, value => value >= 0);
  let legacyClosingValue: number | undefined;

  // A legacy grid slot rounded up from the activity endpoint is a closing
  // observation for historical extrema only. It never owns native duration.
  if (!native) {
    const projectedEnd = activity.getDateIndex(activity.endDate) * 1000;

    if (projectedEnd > clock.end && activeObservation(clock.end, timing.supportSegments, clock.end)) {
      const point = timing.observations[firstObservationAtOrAfter(timing.observations, projectedEnd)];
      const sample = point?.sample;

      if (point?.time === projectedEnd && sample?.origin === 'unknown' && sample.validity === 'valid' && sample.value !== null && Number.isFinite(sample.value) && sample.value >= 0)
        legacyClosingValue = sample.value;
    }
  }

  const timerStops = activity.getAllEvents().flatMap(event => {
    if (!isTimerEventType(event.getType()) || event.getType() === DataStartEvent.type) return [];
    const time = timerEventTime(event, clock.start);

    return time >= clock.start && time <= clock.end ? [time] : [];
  }).sort((left, right) => left - right);

  return { timing, bounds: clock, active, timerStops, legacyClosingValue, ...coverageWithin(timing, -Infinity, Infinity, timing.activeDurationMs, resolvedScoringDuration(activity)) };
}

/** Lap queries reuse the full activity timing; only locally overlapping pieces
 * and active time are clipped, with no second period inference at a lap edge. */
export function powerCoverageWithin(power: PowerIntervals, range: RecordingWindow): PowerCoverage {
  let activeDuration = 0;

  if (range.end <= range.start) return coverageWithin(power.timing, range.start, range.start, 0).coverage;

  for (let index = firstOverlappingSegment(power.active, range.start); index < power.active.length && power.active[index].start < range.end; index++) {
    const segment = power.active[index];
    activeDuration = shiftRecordingTime(activeDuration, shiftRecordingTime(Math.min(segment.end, range.end), -Math.max(segment.start, range.start)));
  }

  return coverageWithin(power.timing, range.start, range.end, activeDuration).coverage;
}

/** Activity and lap extrema use the same resolved original ownership, active
 * timeline and clipped support. Explicit measurements retain supported overlap. */
export function powerExtremaWithin(power: PowerIntervals, range = power.bounds): readonly number[] {
  const extrema = nativeExtremaWithin(power.timing, power.bounds, range, value => value >= 0);
  const closing = power.legacyClosingValue;

  if (closing === undefined || range.end !== power.bounds.end || range.end <= range.start) return extrema;

  return extrema.length ? [Math.min(extrema[0], closing), Math.max(extrema[1], closing)] : [closing, closing];
}
