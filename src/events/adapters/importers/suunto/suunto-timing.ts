import { secondsFromMilliseconds, shiftRecordingTime } from '../../../../streams/recording-clock';
import type { NativeRecordingBreak } from '../../../../streams/native-stream';
import { parseXMLPointTime } from '../xml-native-records';
import { isNumberOrString } from '../../../utilities/helpers';

/** Private source evidence for Suunto JSON/SML timing; never serialized. */
export interface SuuntoTimingSource {
  firstActivity: number;
  firstActivityFraction: number;
  lastSample: number;
  lastSampleTime?: string;
  pauses: { time: number; fraction: number; paused: boolean | null }[];
  malformedPauses: boolean;
  malformedPauseTimes: { time: number; fraction: number }[];
}
export interface SuuntoTiming {
  elapsed: number;
  active: number | null;
  pause: number | null;
}
const nonnegative = (value: unknown): number | undefined => {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return undefined;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
};


const timestamp = (value: unknown): number =>
  typeof value === 'string' && value.trim() ? new Date(value).getTime() : NaN;

export function readSuuntoTimingSource(samples: any[]): SuuntoTimingSource {
  let firstActivity = Infinity;
  let firstActivityFraction = Infinity;
  let lastSample = -Infinity;
  let lastSampleFraction = -Infinity;
  let lastSampleTime: string | undefined;
  const pauses: SuuntoTimingSource['pauses'] = [];
  let malformedPauses = false;
  const malformedPauseTimes: SuuntoTimingSource['malformedPauseTimes'] = [];

  for (const sample of samples) {
    const timing = parseXMLPointTime(isNumberOrString(sample.TimeISO8601) && String(sample.TimeISO8601) === sample.TimeISO8601 && String(sample.TimeISO8601).trim() ? String(sample.TimeISO8601) : undefined);
    const time = timing?.timestamp ?? NaN;

    if (timing && (time > lastSample || time === lastSample && timing.fraction > lastSampleFraction)) {
      lastSample = time;
      lastSampleFraction = timing.fraction;
      lastSampleTime = sample.TimeISO8601;
    }

    for (const event of Array.isArray(sample.Events) ? sample.Events : []) {
      if (event?.Activity && timing && (time < firstActivity || time === firstActivity && timing.fraction < firstActivityFraction)) {
        firstActivity = time;
        firstActivityFraction = timing.fraction;
      }

      if (!event || !Object.prototype.hasOwnProperty.call(event, 'Pause')) continue;

      if (!Number.isFinite(time) || (event.Pause?.State !== true && event.Pause?.State !== false)) {
        if (timing) malformedPauseTimes.push({ time, fraction: timing.fraction });
        else malformedPauses = true;
        continue;
      }

      pauses.push({ time, fraction: timing?.fraction ?? 0, paused: event.Pause.State });
    }
  }

  pauses.sort((a, b) => a.time - b.time || a.fraction - b.fraction);

  const states: SuuntoTimingSource['pauses'] = [];

  for (let index = 0; index < pauses.length;) {
    const first = pauses[index];
    let next = index + 1, contradictory = false;

    while (next < pauses.length && pauses[next].time === first.time && pauses[next].fraction === first.fraction) {
      contradictory ||= pauses[next].paused !== first.paused;
      next++;
    }

    if (contradictory) states.push({ ...first, paused: null });
    else for (let position = index; position < next; position++) states.push(pauses[position]);
    index = next;
  }

  return { firstActivity, firstActivityFraction, lastSample, lastSampleTime, pauses: states, malformedPauses, malformedPauseTimes };
}

interface TimerBounds { start: number; end: number }

/** A contradictory simultaneous state ends the known timer segment until the
 * next unambiguous observation. Preserve confirmed pauses on both sides, and
 * expose the unknown interval to the source-duration resolver. */
export function readSuuntoTimerWindow(source: SuuntoTimingSource, origin: number, bounds: TimerBounds, final = true) {
  const events: { time: number; paused: boolean; observedBoundary?: true }[] = [];
  const ranges: NativeRecordingBreak[] = [];
  let state: boolean | null = false, started = false, uncertain = false;
  let cursor = bounds.start, pausedAt = bounds.start, observedPauseStart = false;
  const first = Number.isFinite(source.firstActivity) ? source.firstActivity - origin + source.firstActivityFraction : bounds.start;

  const appendPause = (end: number, observedEnd: boolean) => {
    const originalBounds = observedPauseStart && observedEnd ? undefined : { start: observedPauseStart ? pausedAt : null, end: observedEnd ? end : null };

    ranges.push({ start: pausedAt, end, originalBounds });
  };

  const malformed = source.malformedPauses || source.malformedPauseTimes.some(event => {
    const time = event.time - origin + event.fraction;

    return time >= first && time < bounds.end;
  });

  for (const event of source.pauses) {
    const time = event.time - origin + event.fraction;

    if (time < first) continue;

    if (time < bounds.start) {
      state = event.paused;
      continue;
    }

    if (!started) {
      if (state === true && time > bounds.start) events.push({ time: 0, paused: true });
      started = true;
    }

    if (time > bounds.end || !final && time === bounds.end) break;
    uncertain ||= state === null && time > cursor;

    if (state === true && event.paused !== true && time > pausedAt) {
      appendPause(time, true);
      // A conflicting state ends the confirmed pause in the compatibility
      // timeline without asserting a validated active-time summary.

      if (event.paused === null) events.push({ time, paused: false });
    }

    if (event.paused !== null) {
      const observedBoundary = state !== null && event.paused !== state && time === (event.paused ? bounds.start : bounds.end);

      events.push({ time, paused: event.paused, observedBoundary: observedBoundary ? true : undefined });
    }

    if (event.paused === true && state !== true) {
      pausedAt = time;
      observedPauseStart = true;
    }

    state = event.paused;
    cursor = time;
  }

  if (!started && state === true) events.push({ time: 0, paused: true });

  if (state === true && bounds.end > pausedAt) appendPause(bounds.end, false);
  uncertain ||= state === null && bounds.end > cursor;

  return { events, ranges: malformed ? undefined : ranges.length ? ranges : undefined, uncertain, malformed };
}

export function suuntoActivityBounds(origin: number, end: number, rawStart?: string, rawEnd?: string, fallbackDuration?: number): TimerBounds {
  const start = parseXMLPointTime(rawStart);
  const stop = parseXMLPointTime(rawEnd);
  const localStart = start ? start.timestamp - origin + start.fraction : 0;
  const localEnd = Number.isFinite(fallbackDuration) ? localStart + Number(fallbackDuration) : stop ? stop.timestamp - origin + stop.fraction : end - origin;

  return { start: localStart, end: localEnd };
}

/** Resolve one owned window. Activity/lap windows without PauseDuration report
 * active time; header/SML windows with PauseDuration report elapsed time.
 * A contradictory summary never becomes an assumed full-duration workout. */
export function resolveSuuntoTiming(
  start: number,
  end: number,
  window: any,
  source: SuuntoTimingSource,
  header?: any,
  ambiguousWindow = false,
  bounds: TimerBounds = { start: 0, end: end - start }
): SuuntoTiming {
  const span = (end - start) / 1000;
  const unavailable = { elapsed: span, active: null, pause: null };
  if (!Number.isFinite(span) || span < 0) return unavailable;
  const total = nonnegative(window?.Duration);
  const hasPause = window?.PauseDuration !== undefined;
  const pause = hasPause ? nonnegative(window.PauseDuration) : 0;
  const active = total !== undefined && pause !== undefined && pause <= total ? shiftRecordingTime(total, -pause) : undefined;

  if (!ambiguousWindow && active !== undefined && active <= span) {
    // An explicit elapsed/pause pair retains its own precision and semantics.
    // It must fit this leg; a parent-sized window cannot donate elapsed time.
    if (!hasPause || total! <= span || Math.fround(total!) === Math.fround(span)) {
      const elapsed = hasPause ? total! : span;

      return { elapsed, active, pause: hasPause ? pause! : shiftRecordingTime(elapsed, -active) };
    }
  }
  if (!ambiguousWindow && active !== undefined && header && timestamp(header.DateTime) === start) {
    const elapsed = nonnegative(header.Duration);
    const headerPause = header.PauseDuration === undefined ? 0 : nonnegative(header.PauseDuration);
    // A single-leg header may corroborate float32 window duration. Require its
    // complete elapsed interval inside the recorded sample envelope; do not
    // extend timestamps, borrow a multisport total, or accept an impossible clock.
    if (
      elapsed !== undefined &&
      headerPause !== undefined &&
      headerPause <= elapsed &&
      start + elapsed * 1000 <= source.lastSample &&
      Math.fround(shiftRecordingTime(elapsed, -headerPause)) === Math.fround(active)
    ) {
      return { elapsed, active: shiftRecordingTime(elapsed, -headerPause), pause: headerPause };
    }
  }
  if (!ambiguousWindow && !hasPause && active !== undefined && Math.fround(active) === Math.fround(span)) {
    // Equality at the source float32 precision is numeric quantization, not a
    // physiological/time cutoff. Retain active precision instead of a negative pause.
    return { elapsed: active, active, pause: 0 };
  }

  const timer = readSuuntoTimerWindow(source, start, bounds);

  if (!timer.malformed && !timer.uncertain && source.firstActivity <= start && end <= source.lastSample &&
    source.pauses.some(p => p.paused !== null && (p.time > source.firstActivity || p.time === source.firstActivity && p.fraction >= source.firstActivityFraction) && p.time <= source.lastSample)) {
    const elapsedMs = shiftRecordingTime(bounds.end, -bounds.start);
    const pauseMs = (timer.ranges ?? []).reduce((total, range) => shiftRecordingTime(total, shiftRecordingTime(range.end, -range.start)), 0);

    return { elapsed: secondsFromMilliseconds(elapsedMs), active: secondsFromMilliseconds(shiftRecordingTime(elapsedMs, -pauseMs)), pause: secondsFromMilliseconds(pauseMs) };
  }

  if (!ambiguousWindow && !timer.malformed && !timer.uncertain && window?.Duration === undefined && !hasPause) {
    // Preserve the existing samples-only compatibility fallback. A present but
    // invalid/conflicting summary must not enter this missing-input branch.
    const elapsed = secondsFromMilliseconds(shiftRecordingTime(bounds.end, -bounds.start));

    return { elapsed, active: elapsed, pause: 0 };
  }
  return unavailable;
}
