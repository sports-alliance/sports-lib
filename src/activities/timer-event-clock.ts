import type { RecordingWindow } from '../streams/recording-transform';
import type { DataEvent } from '../data/data.event';
import { DataStartEvent } from '../data/data.start-event';
import { DataStopEvent } from '../data/data.stop-event';
import { DataStopAllEvent } from '../data/data.stop-all-event';
import { exactDecimal } from '../streams/recording-clock';
import { journalWeakMap, sharedWeakMap } from '../streams/recording-edits';

const preciseTimes = sharedWeakMap<DataEvent, { seconds: number; timeMs: number }>('timer-event-clock');

export function isTimerEventType(type: string): boolean {
  return type === DataStartEvent.type || type === DataStopEvent.type || type === DataStopAllEvent.type;
}

function milliseconds(seconds: number): number {
  if (!Number.isFinite(seconds) || Number.isInteger(seconds)) return seconds * 1000;
  const { coefficient, scale } = exactDecimal(seconds);

  return Number(`${coefficient}e${3 - scale}`);
}

/** An edited public event value supersedes the retained source precision. */
export function preciseTimerTime(event: DataEvent): number | undefined {
  const retained = preciseTimes.get(event);

  return retained?.seconds === event.timestamp ? retained.timeMs : undefined;
}

/** Keep an exact source offset only when the ordinary seconds value cannot reproduce it.
 * A zero-valued inherited state is represented at the precise activity start. */
export function retainTimerTime(event: DataEvent, timeMs: number): void {
  const seconds = event.timestamp;

  if (!isTimerEventType(event.getType()) || !Number.isFinite(seconds) || !Number.isFinite(timeMs) ||
    seconds !== 0 && seconds !== timeMs / 1000 && milliseconds(seconds) !== timeMs) throw new RangeError('Invalid native timer offset');

  journalWeakMap(preciseTimes, event);

  if (milliseconds(seconds) === timeMs) preciseTimes.delete(event);
  else preciseTimes.set(event, { seconds, timeMs });
}

/** Historic zero-time leg markers resolve to the exact recording start. */
export function timerEventTime(event: DataEvent, start: number): number {
  return preciseTimerTime(event) ?? (event.timestamp === 0 ? start : milliseconds(event.timestamp));
}

/** Retained sub-millisecond offsets must belong to the destination leg. A
 * zero-time inherited marker has the destination's exact initial position. */
export function requireTimerOffsetOnClock(seconds: number, timeMs: number, clock: RecordingWindow): void {
  if (!Number.isFinite(clock.start) || !Number.isFinite(clock.end) || timeMs < clock.start || timeMs > clock.end || seconds === 0 && timeMs !== clock.start)
    throw new RangeError('Invalid native timer offset');
}
