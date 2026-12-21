import type { ActivityInterface } from './activity.interface';
import { recordingTimeline } from './activity-recording-timeline';
import type { DataEvent } from '../data/data.event';
import { DataStartEvent } from '../data/data.start-event';
import { DataStopEvent } from '../data/data.stop-event';
import { DataStopAllEvent } from '../data/data.stop-all-event';
import { exactDecimal } from '../streams/recording-clock';
import type { RecordingWindow } from '../streams/recording-transform';
import { isNativeStream } from '../streams/stream-views';

/** Active recording intervals on the native millisecond clock. Only located,
 * leg-owned timer events establish pauses; stream gaps and timer totals do not. */
export function activeRecordingSegments(activity: ActivityInterface): RecordingWindow[] {
  const bounds = recordingTimeline(activity);
  const events = activity.getAllEvents();
  const sourceTimes = events.length ? suuntoPauseEndpoints(activity, bounds) : undefined;

  return timerSegments(events, bounds, false, sourceTimes);
}

/** Suunto retains exact confirmed pause endpoints alongside its seconds-based events.
 * Use only uniquely matching endpoints to recover the source precision of an
 * existing timer event. Stream discontinuities cannot create timer events. */
function suuntoPauseEndpoints(activity: ActivityInterface, bounds: RecordingWindow): ReadonlyMap<string, number | null> {
  const endpoints = new Map<string, number | null>();

  for (const stream of activity.getAllStreams()) {
    if (!isNativeStream(stream)) continue;
    const timing = stream.getNativeTimingEvidence();

    if (!timing?.sourceId?.startsWith('suunto:')) continue;

    for (const pause of timing.discontinuities ?? []) {
      for (const [starts, time] of [[false, pause.start], [true, pause.end]] as const) {
        if (time < bounds.start || time > bounds.end) continue;
        const key = `${starts}:${time / 1000}`;
        const prior = endpoints.get(key);

        endpoints.set(key, prior === undefined || prior === time ? time : null);
      }
    }
  }

  return endpoints;
}

/** Existing grid calculations retain their seconds clock and out-of-bounds timer clamping during migration. */
export function compatibilityTimerSegments(events: readonly DataEvent[], bounds: RecordingWindow): RecordingWindow[] {
  return timerSegments(events, bounds, true);
}

/** The timer state initially runs unless a located stop establishes otherwise.
 * Equal-time events keep source order; a stop followed by a start still splits a run. */
function timerSegments(events: readonly DataEvent[], bounds: RecordingWindow, compatibility: boolean, sourceTimes?: ReadonlyMap<string, number | null>): RecordingWindow[] {
  const timers = events.flatMap(event => {
    const type = event.getType();
    const starts = type === DataStartEvent.type;
    const seconds = event.timestamp;

    if ((!starts && type !== DataStopEvent.type && type !== DataStopAllEvent.type) || !Number.isFinite(seconds)) return [];

    let time = seconds;

    if (!compatibility) {
      // Scale the decimal seconds to milliseconds without introducing a second rounding.
      time *= 1000;

      if (!Number.isInteger(seconds)) {
        const { coefficient, scale } = exactDecimal(seconds);
        time = Number(`${coefficient}e${3 - scale}`);
      }

      time = sourceTimes?.get(`${starts}:${seconds}`) ?? time;

      // Importers may encode an inherited timer state at the leg's Date origin.
      if (seconds === 0) time = bounds.start;
    }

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
