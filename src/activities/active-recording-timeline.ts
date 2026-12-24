import type { ActivityInterface } from './activity.interface';
import { recordingTimeline } from './activity-recording-timeline';
import { addExact, exactDecimal, type ExactDecimal } from '../streams/recording-clock';
import type { DataEvent } from '../data/data.event';
import { DataStartEvent } from '../data/data.start-event';
import { isTimerEventType, preciseTimerTime, requireTimerOffsetOnClock, timerEventTime, retainedTimerBoundary } from './timer-event-clock';
import type { RecordingWindow } from '../streams/recording-transform';
import type { NativeTimingEvidence } from '../streams/native-stream';

/** Active recording intervals on the native millisecond clock. Only located,
 * leg-owned timer events establish pauses; stream gaps and timer totals do not. */
export function activeRecordingSegments(activity: ActivityInterface): RecordingWindow[] {
  return timerSegments(activity.getAllEvents(), recordingTimeline(activity), false);
}

/** Located activity stops and retained source stops share one elapsed clock.
 * Inherited stops affect terminal-window eligibility without changing the
 * destination's active timer or scoring duration. */
export function locatedTimerStops(activity: ActivityInterface, timing?: NativeTimingEvidence): number[] {
  const bounds = recordingTimeline(activity);

  const stops = activity.getAllEvents().flatMap(event => {
    if (!isTimerEventType(event.getType()) || event.getType() === DataStartEvent.type) return [];
    const time = timerEventTime(event, bounds.start);

    return time >= bounds.start && time <= bounds.end ? [time] : [];
  });

  return [...new Set([...stops, ...inheritedTimerStops(timing, bounds)])].sort((left, right) => left - right);
}

/** Retained source stops are independent of later activity timer edits. */
export function inheritedTimerStops(timing: NativeTimingEvidence | undefined, bounds: RecordingWindow): number[] {
  const stops: number[] = [];

  for (const time of timing?.inheritedTimerStopsMs ?? []) if (time >= bounds.start && time <= bounds.end) stops.push(time);

  for (const range of timing?.discontinuities ?? []) if (range.sharedEndpoint && range.start >= bounds.start && range.start <= bounds.end) stops.push(range.start);

  return stops;
}

/** Crop-retained real stops at the initial boundary and real resumes at
 * the terminal boundary can remain HR observations with zero duration. */
export function retainedTimerEndpoints(activity: ActivityInterface, bounds = recordingTimeline(activity)): Set<number> {
  const endpoints = new Set<number>();

  for (const event of activity.getAllEvents()) {
    if (!retainedTimerBoundary(event)) continue;
    const time = timerEventTime(event, bounds.start);

    if (time === (event.getType() === DataStartEvent.type ? bounds.end : bounds.start)) endpoints.add(time);
  }

  return endpoints;
}

/** Existing grid calculations retain their seconds clock and out-of-bounds timer clamping during migration. */
export function compatibilityTimerSegments(events: readonly DataEvent[], bounds: RecordingWindow): RecordingWindow[] {
  return timerSegments(events, bounds, true);
}

/** The timer state initially runs unless a located stop establishes otherwise.
 * Equal-time events keep source order; a stop followed by a start still splits a run. */
function timerSegments(events: readonly DataEvent[], bounds: RecordingWindow, compatibility: boolean): RecordingWindow[] {
  const timers = events.flatMap(event => {
    const type = event.getType();
    const starts = type === DataStartEvent.type;

    if (!isTimerEventType(type) || !Number.isFinite(event.timestamp)) return [];
    const retained = compatibility ? undefined : preciseTimerTime(event);

    if (retained !== undefined) requireTimerOffsetOnClock(event.timestamp, retained, bounds, retainedTimerBoundary(event) ? type : undefined);
    const time = compatibility ? event.timestamp : retained ?? timerEventTime(event, bounds.start);

    return compatibility || (time >= bounds.start && time <= bounds.end) ? [{ time, starts }] : [];
  }).sort((left, right) => left.time - right.time);

  const segments: RecordingWindow[] = [];
  let running = true, start = bounds.start;

  for (const timer of timers) {
    const time = compatibility ? Math.max(bounds.start, Math.min(bounds.end, timer.time)) : timer.time;

    if (timer.starts) {
      if (!running) start = time;
      running = true;
    } else {
      if (running && time > start) segments.push({ start, end: time });
      running = false;
    }
  }

  if (running && bounds.end > start) segments.push({ start, end: bounds.end });

  return segments;
}


/** Sum located active duration using the original decimal recording clock. */
export function activeRecordingDurationMs(segments: readonly RecordingWindow[]): number {
  let milliseconds = 0, exact: ExactDecimal | undefined;

  for (const { start, end } of segments) {
    const duration = end - start;

    if (!exact && Number.isSafeInteger(start) && Number.isSafeInteger(end) && Number.isSafeInteger(milliseconds + duration)) milliseconds += duration;
    else {
      const left = exactDecimal(start), right = exactDecimal(end);

      exact = addExact(exact ?? exactDecimal(milliseconds), addExact(right, { coefficient: -left.coefficient, scale: left.scale }));
    }
  }

  return exact ? Number(`${exact.coefficient}e${-exact.scale}`) : milliseconds;
}

/** Compact, exact comparison of effective located support, including adjacent
 * stop/restart boundaries and the all-paused empty timeline. */
export function recordingSupportKey(segments: readonly RecordingWindow[]): string {
  return segments.map(segment => `${segment.start},${segment.end}`).join(';');
}

/** Parse the exact section encoding. Neither malformed windows nor unordered
 * or overlapping sections can establish prior calculation support. */
function readRecordingSupportKey(key: string, bounds?: RecordingWindow): Map<string, RecordingWindow> {
  const sections = new Map<string, RecordingWindow>();

  if (!key) return sections;
  let previousEnd = bounds?.start ?? -Infinity;

  for (const section of key.split(';')) {
    const [start, end] = section.split(',').map(Number);

    if (!Number.isFinite(start) || !Number.isFinite(end) || section !== `${start},${end}` ||
      end <= start || start < previousEnd || end > (bounds?.end ?? Infinity)) throw new RangeError('Invalid native timer support');
    sections.set(section, { start, end });
    previousEnd = end;
  }

  return sections;
}

/** Validate retained prior support before selection can discard source evidence. */
export function validateTimerSupportKey(key: string, bounds: RecordingWindow): void {
  const parts = key.split('|');
  const [duration, endpoints, stops] = parts;

  if (parts.length > 3 || parts.length === 2 && !endpoints || parts.length === 3 && !stops)
    throw new RangeError('Invalid native timer support');
  readRecordingSupportKey(duration, bounds);

  for (const points of [endpoints, stops]) {
    if (!points) continue;
    let previous = -Infinity;

    for (const point of points.split(',')) {
      const time = Number(point);

      if (!Number.isFinite(time) || point !== String(time) || time <= previous || time < bounds.start || time > bounds.end)
        throw new RangeError('Invalid native timer support');
      previous = time;
    }
  }
}

/** Point timing can depend on neighbors throughout an uninterrupted section.
 * Compare complete old and new sections even when their lap overlaps agree. */
export function changedRecordingSections(previous: string, current: string): RecordingWindow[] {
  const before = readRecordingSupportKey(previous), after = readRecordingSupportKey(current);

  return [...before].flatMap(([key, section]) => after.has(key) ? [] : [section])
    .concat([...after].flatMap(([key, section]) => before.has(key) ? [] : [section]));
}

/** Duration, retained HR endpoints and located stops have separate calculation
 * dependencies. Keep their clock evidence even when a stop leaves duration unchanged. */
export function activityTimerSupportKey(activity: ActivityInterface, segments = activeRecordingSegments(activity)): string {
  const durationKey = recordingSupportKey(segments), endpoints = retainedTimerEndpoints(activity);
  const pointKey = [...endpoints].sort((a, b) => a - b).join(','), stops = locatedTimerStops(activity);

  if (stops.length) return `${durationKey}|${pointKey}|${stops.join(',')}`;

  return pointKey ? `${durationKey}|${pointKey}` : durationKey;
}
