import type { ActivityInterface } from '../../activities/activity.interface';
import { activeRecordingDurationMs, activeRecordingSegments, inheritedTimerStops, locatedTimerStops } from '../../activities/active-recording-timeline';
import { recordingTimeline } from '../../activities/activity-recording-timeline';
import { DataPower } from '../../data/data.power';
import { hasNativeRecording, isNativeStream, legacyIntervalSupport, recordedGrid } from '../../streams/stream-views';
import { Stream } from '../../streams/stream';
import type { StreamInterface } from '../../streams/stream.interface';
import type { PowerCoverage } from '../../activities/power-coverage';
import type { RecordingWindow } from '../../streams/recording-transform';
import { secondsFromMilliseconds, shiftRecordingTime } from '../../streams/recording-clock';
import { nativeExtremaWithin, nativeMeasurementTiming, type NativeMeasurementTiming, type NativeTimingInspection } from './native-measurement-timing';
import { firstOverlappingSegment, legacyClosingValue } from './native-measurement-support';
import { resolvedScoringTiming, type ScoringDuration } from './tss/scoring-duration';

export interface PowerIntervals {
  timing: NativeMeasurementTiming;
  bounds: RecordingWindow;
  active: readonly RecordingWindow[];
  timerStops: readonly number[];
  coveredDurationMs: number;
  integral: number;
  support: readonly RecordingWindow[];
  recordingRevision?: number;
  legacyClosingValue?: number;
  coverage: PowerCoverage;
}

/** Integrate each supported piece once. Join adjacent pieces for the duration
 * sum so subdivisions cannot accumulate artificial gaps or coverage. */
function coverageWithin(timing: NativeMeasurementTiming, start: number, end: number, activeDuration: number, scoring?: ScoringDuration) {
  let energy = 0, previousStart = 0, previousEnd = -Infinity;
  const runs: RecordingWindow[] = [];
  const intervals = timing.intervals;

  for (let index = firstOverlappingSegment(intervals, start); index < intervals.length && intervals[index].start < end; index++) {
    const interval = intervals[index];
    const left = Math.max(start, interval.start), right = Math.min(end, interval.end);

    if (right <= left) continue;
    energy += interval.sample.value! * shiftRecordingTime(right, -left);

    if (previousEnd !== left) {
      if (Number.isFinite(previousEnd)) runs.push({ start: previousStart, end: previousEnd });
      previousStart = left;
    }

    previousEnd = right;
  }

  if (Number.isFinite(previousEnd)) runs.push({ start: previousStart, end: previousEnd });

  const covered = activeRecordingDurationMs(runs);
  const durationSeconds = Math.max(secondsFromMilliseconds(activeDuration), scoring?.seconds ?? 0);
  const coveredDurationSeconds = secondsFromMilliseconds(covered);
  const ratio = scoring?.nativeMs === undefined ? coveredDurationSeconds / durationSeconds : covered / Math.max(activeDuration, scoring.nativeMs);

  return { coveredDurationMs: covered, integral: energy, support: runs, coverage: { durationSeconds, coveredDurationSeconds,
    coverageRatio: durationSeconds > 0 ? ratio : 0,
    observedAveragePowerWatts: covered > 0 ? energy / covered : null, observedWorkKilojoules: energy / 1000000 } };
}

/** Resolve native power once per calculation. Historical grid inputs retain
 * their original one-second measurement layout and deliberate shaping. */
export function powerIntervals(activity: ActivityInterface, recording?: StreamInterface,
  appliedTimer?: { active: readonly RecordingWindow[]; stops: readonly number[]; bounds?: RecordingWindow }, inspection?: NativeTimingInspection): PowerIntervals {
  const stream = recording ?? activity.getAllStreams().find(item => item.type === DataPower.type);
  const active = appliedTimer?.active ?? activeRecordingSegments(activity);
  const clock = appliedTimer?.bounds ?? recordingTimeline(activity);

  const native = stream && isNativeStream(stream) && hasNativeRecording(stream);

  const source = native ? stream :
    new Stream(DataPower.type, stream ? recordedGrid(stream, true, inspection?.readOnly) : [], stream && legacyIntervalSupport(stream, inspection?.readOnly));

  const timing = nativeMeasurementTiming(activity, source, active, value => value >= 0, 'forward', false, undefined, undefined, inspection);
  const closing = native ? undefined : legacyClosingValue(activity, source, clock, timing.supportSegments, value => value >= 0);

  const timerStops = appliedTimer ? [...new Set([...appliedTimer.stops, ...inheritedTimerStops(timing.sourceTiming, clock)])].sort((a, b) => a - b) :
    locatedTimerStops(activity, timing.sourceTiming);

  return { timing, bounds: clock, active, timerStops, recordingRevision: native ? stream.getRecordingRevision() : undefined, legacyClosingValue: closing, ...coverageWithin(timing, -Infinity, Infinity, timing.activeDurationMs, resolvedScoringTiming(activity, timing.activeDurationMs)) };
}

/** Lap queries reuse the full activity timing; only locally overlapping pieces
 * and active time are clipped, with no second period inference at a lap edge. */
export function powerCoverageWithin(power: PowerIntervals, range: RecordingWindow): PowerCoverage {
  const active: RecordingWindow[] = [];

  if (range.end <= range.start) return coverageWithin(power.timing, range.start, range.start, 0).coverage;

  for (let index = firstOverlappingSegment(power.active, range.start); index < power.active.length && power.active[index].start < range.end; index++) {
    const segment = power.active[index];
    active.push({ start: Math.max(segment.start, range.start), end: Math.min(segment.end, range.end) });
  }

  return coverageWithin(power.timing, range.start, range.end, activeRecordingDurationMs(active)).coverage;
}

/** Activity and lap extrema use the same resolved original ownership, active
 * timeline and clipped support. Explicit measurements retain supported overlap. */
export function powerExtremaWithin(power: PowerIntervals, range = power.bounds): readonly number[] {
  const extrema = nativeExtremaWithin(power.timing, power.bounds, range, value => value >= 0);
  const closing = power.legacyClosingValue;

  if (closing === undefined || range.end !== power.bounds.end || range.end <= range.start) return extrema;

  return extrema.length ? [Math.min(extrema[0], closing), Math.max(extrema[1], closing)] : [closing, closing];
}
