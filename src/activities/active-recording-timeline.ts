import type { ActivityInterface } from './activity.interface';
import { recordingTimeline, type AppliedRecordingWindow } from './activity-recording-timeline';
import { addExact, exactDecimal, type ExactDecimal } from '../streams/recording-clock';
import type { DataEvent } from '../data/data.event';
import { DataStartEvent } from '../data/data.start-event';
import { isTimerEventType, preciseTimerTime, requireTimerOffsetOnClock, timerEventTime, retainedTimerBoundary } from './timer-event-clock';
import type { RecordingWindow } from '../streams/recording-transform';
import type { NativeRecordingBreak, NativeTimingEvidence } from '../streams/native-stream';
import { activeObservation, clipMeasurementWindow } from '../events/utilities/native-measurement-support';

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
export function retainedTimerEndpoints(activity: ActivityInterface, bounds: RecordingWindow = recordingTimeline(activity)): Set<number> {
  const endpoints = new Set<number>();

  for (const event of activity.getAllEvents()) {
    if (!retainedTimerBoundary(event)) continue;
    const time = timerEventTime(event, bounds.start);

    if (time === (event.getType() === DataStartEvent.type ? bounds.end : bounds.start)) endpoints.add(time);
  }

  return endpoints;
}

/** Located timer exclusions carried with a derived or transferred recording. */
export function explicitSourcePauses(source: ActivityInterface, from: RecordingWindow, segments = activeRecordingSegments(source)): NativeRecordingBreak[] | undefined {
  if (!source.getAllEvents().some(event => isTimerEventType(event.getType()))) return undefined;

  return sourcePauseRanges(from, segments, retainedTimerEndpoints(source, from));
}

/** Recover source timer gaps within the supplied clock using its applied sections and retained endpoints. */
export function sourcePauseRanges(from: RecordingWindow, segments: readonly RecordingWindow[], endpoints: ReadonlySet<number>): NativeRecordingBreak[] {
  const pauses: NativeRecordingBreak[] = [];
  let cursor = from.start;

  for (const [index, segment] of segments.entries()) {
    // Equal adjacent active endpoints still describe a stop/restart boundary.
    if (segment.start > cursor || index > 0) pauses.push({ start: cursor, end: segment.start,
      sharedEndpoint: segment.start === cursor ? true : undefined,
      inheritedTimerPause: segment.start > cursor ? true : undefined,
      originalBounds: index === 0 && !endpoints.has(cursor) ? { start: null, end: segment.start } : undefined });
    cursor = segment.end;
  }

  if (cursor < from.end) pauses.push({ start: cursor, end: from.end, inheritedTimerPause: true, originalBounds: { start: segments.length || endpoints.has(cursor) ? cursor : null, end: endpoints.has(from.end) ? from.end : null } });

  return pauses;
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
export function activeRecordingDurationMs(segments: readonly RecordingWindow[], retainExact?: false): number;
export function activeRecordingDurationMs(segments: readonly RecordingWindow[], retainExact: true): ExactDecimal;
export function activeRecordingDurationMs(segments: readonly RecordingWindow[], retainExact = false): number | ExactDecimal {
  let milliseconds = 0, exact: ExactDecimal | undefined;

  for (const { start, end } of segments) {
    const duration = end - start;

    if (!exact && Number.isSafeInteger(start) && Number.isSafeInteger(end) && Number.isSafeInteger(milliseconds + duration)) milliseconds += duration;
    else {
      const left = exactDecimal(start), right = exactDecimal(end);

      exact = addExact(exact ?? exactDecimal(milliseconds), addExact(right, { coefficient: -left.coefficient, scale: left.scale }));
    }
  }

  if (retainExact) return exact ?? exactDecimal(milliseconds);

  return exact ? Number(`${exact.coefficient}e${-exact.scale}`) : milliseconds;
}

/** Compact, exact comparison of effective located support, including adjacent
 * stop/restart boundaries and the all-paused empty timeline. */
export function recordingSupportKey(segments: readonly RecordingWindow[]): string {
  return segments.map(segment => `${segment.start},${segment.end}`).join(';');
}

/** Parse the exact section encoding. Neither malformed windows nor unordered
 * or overlapping sections can establish prior calculation support. */
function readRecordingSupportKey(key: string): Map<string, RecordingWindow> {
  const sections = new Map<string, RecordingWindow>();

  if (!key) return sections;
  let previousEnd = 0;

  for (const section of key.split(';')) {
    const [start, end] = section.split(',').map(Number);

    if (!Number.isFinite(start) || !Number.isFinite(end) || section !== `${start},${end}` ||
      end <= start || start < previousEnd) throw new RangeError('Invalid native timer support');
    sections.set(section, { start, end });
    previousEnd = end;
  }

  return sections;
}

function readTimerPointKey(key?: string): number[] {
  if (!key) return [];
  const points: number[] = [];

  for (const point of key.split(',')) {
    const time = Number(point);

    if (!Number.isFinite(time) || point !== String(time) || time < 0 || time <= (points[points.length - 1] ?? -Infinity))
      throw new RangeError('Invalid native timer support');
    points.push(time);
  }

  return points;
}

/** Point changes use the same retained endpoint encoding as the timer key. */
export function changedTimerEndpoints(previous: string, current: string): number[] {
  const before = new Set(readTimerPointKey(previous)), after = new Set(readTimerPointKey(current));

  return [...before, ...after].filter(point => before.has(point) !== after.has(point));
}

/** Validate a possible prior recording timeline. Public Date edits can change
 * the current bounds, so earlier activity ends cannot be inferred from them. */
export function validateTimerSupportKey(key: string): void {
  const parts = key.split('|');
  const [duration, endpoints, stops] = parts;

  if (parts.length > 3 || parts.length === 2 && !endpoints || parts.length === 3 && !stops)
    throw new RangeError('Invalid native timer support');
  const sections = [...readRecordingSupportKey(duration).values()];
  const retained = readTimerPointKey(endpoints), located = readTimerPointKey(stops);
  const first = Math.min(sections[0]?.start ?? Infinity, located[0] ?? Infinity);
  const last = Math.max(sections[sections.length - 1]?.end ?? 0, located[located.length - 1] ?? 0, retained[retained.length - 1] ?? 0);
  const initial = stops === undefined ? Math.min(first, retained[0] ?? Infinity) : first;

  // Retained HR points can only be at a recording edge. A native Date's
  // fractional starting offset is always in the first millisecond. A
  // retained initial point is a stop when located stops are known.
  for (const point of retained) if (point !== last && (point !== initial || point >= 1 || stops !== undefined && point !== located[0]))
    throw new RangeError('Invalid native timer support');

  // Older documents retain duration and HR endpoints without located stops.
  // They cannot establish this stronger association.
  if (stops === undefined) return;

  if (first >= 1) throw new RangeError('Invalid native timer support');
  const stopTimes = new Set(located);
  let index = 0;

  for (const section of sections) {
    if (section.end < last && !stopTimes.has(section.end)) throw new RangeError('Invalid native timer support');

    while (index < located.length && located[index] <= section.start) index++;

    if (index < located.length && located[index] < section.end) throw new RangeError('Invalid native timer support');
  }
}

/** Applied recording support for validating proof retained during a pending timer edit. */
export function readAppliedTimerSupport(key: string) {
  const [duration, endpoints, stops] = key.split('|');

  return { active: Array.from(readRecordingSupportKey(duration).values()), endpoints: readTimerPointKey(endpoints), stops: readTimerPointKey(stops) };
}

/** Prior windows are sparse on the wire. Earlier keys still establish the
 * minimal inclusive envelope needed to read their retained support. */
export function appliedRecordingWindow(key: string, current: RecordingWindow, declared?: AppliedRecordingWindow): AppliedRecordingWindow {
  if (declared) {
    const association = declared.dateAssociation;

    return { start: declared.start, end: declared.end, ...(association && { dateAssociation: {
      dateStart: association.dateStart, dateEnd: association.dateEnd, originFractionMs: association.originFractionMs
    } }) };
  }

  const { active, endpoints, stops } = readAppliedTimerSupport(key);
  const start = Math.min(current.start, active[0]?.start ?? Infinity, endpoints[0] ?? Infinity, stops[0] ?? Infinity);
  const last = active[active.length - 1]?.end ?? 0;
  const end = Math.max(current.end, last, endpoints[endpoints.length - 1] ?? 0, stops[stops.length - 1] ?? 0);

  return { start, end };
}

/** An explicitly retained prior window must describe a possible original
 * clock, including the located stops and genuine retained recording edges. */
export function validateAppliedRecordingWindow(key: string, bounds: RecordingWindow): void {
  const { start, end } = bounds;
  const { active, endpoints, stops } = readAppliedTimerSupport(key);
  const inside = (time: number) => time >= start && time <= end;
  const stopsAt = new Set(stops);

  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= 1 || end < start ||
    active.some(section => !inside(section.start) || !inside(section.end) || section.end < end && !stopsAt.has(section.end)) ||
    stops.some(time => !inside(time)) || endpoints.some(time => time !== start && time !== end) ||
    end > start && (active[0]?.start ?? end) > start && !stopsAt.has(start)) throw new RangeError('Invalid native applied recording window');
}

/** The union of active windows determines original point membership. Adjacent
 * stop/restart sections remain distinct for duration-dependent calculations. */
export function continuousCoverage(sections: Iterable<RecordingWindow>): RecordingWindow[] {
  const coverage: RecordingWindow[] = [];

  for (const section of sections) {
    const previous = coverage[coverage.length - 1];

    if (previous?.end === section.start) previous.end = section.end;
    else coverage.push({ ...section });
  }

  return coverage;
}

/** Compare whole sections for neighbor-dependent calculations, and actual
 * active point coverage for observation-only summaries. Unknown source terminals
 * may close an active window exactly at a lap boundary. */
export function changedRecordingSupport(previous: string, current: string) {
  const before = readRecordingSupportKey(previous), after = readRecordingSupportKey(current);

  const sections = [...before].flatMap(([key, section]) => after.has(key) ? [] : [section])
    .concat([...after].flatMap(([key, section]) => before.has(key) ? [] : [section]));

  const beforeCoverage = continuousCoverage(before.values()), afterCoverage = continuousCoverage(after.values());
  const changedPoint = (time: number) => activeObservation(time, beforeCoverage, time) !== activeObservation(time, afterCoverage, time);

  return {
    sections,
    observationsChanged: (range: RecordingWindow, includesEnd: boolean) =>
      recordingSupportKey(clipMeasurementWindow(range, beforeCoverage)) !== recordingSupportKey(clipMeasurementWindow(range, afterCoverage)) ||
      changedPoint(range.start) || includesEnd && changedPoint(range.end)
  };
}

/** Duration, retained observation endpoints and located stops have separate calculation
 * dependencies. Keep their clock evidence even when a stop leaves duration unchanged. */
export function activityTimerSupportKey(activity: ActivityInterface, segments = activeRecordingSegments(activity)): string {
  const durationKey = recordingSupportKey(segments), endpoints = retainedTimerEndpoints(activity);
  const pointKey = [...endpoints].sort((a, b) => a - b).join(','), stops = locatedTimerStops(activity);

  if (stops.length) return `${durationKey}|${pointKey}|${stops.join(',')}`;

  return pointKey ? `${durationKey}|${pointKey}` : durationKey;
}
