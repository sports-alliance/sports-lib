import type { RecordingWindow } from '../streams/recording-transform';
import type { DataEvent } from '../data/data.event';
import { DataStartEvent } from '../data/data.start-event';
import { DataStopEvent } from '../data/data.stop-event';
import { DataStopAllEvent } from '../data/data.stop-all-event';
import { millisecondsFromSeconds } from '../streams/recording-clock';
import { journalWeakMap, sharedWeakMap } from '../streams/recording-edits';

const preciseTimes = sharedWeakMap<DataEvent, { seconds: number; timeMs: number; observedBoundary?: true }>('timer-event-clock');

export function isTimerEventType(type: string): boolean {
  return type === DataStartEvent.type || type === DataStopEvent.type || type === DataStopAllEvent.type;
}

/** Reads reflect the current event without changing its retained source state. */
function currentTimerMetadata(event: DataEvent) {
  const retained = preciseTimes.get(event);

  return retained?.seconds === event.timestamp ? retained : undefined;
}

/** A completed timestamp edit retires former source evidence. Within a
 * coordinated edit, the journal restores it if recalculation fails. */
export function retireEditedTimerMetadata(events: readonly DataEvent[]): void {
  for (const event of events) {
    const retained = preciseTimes.get(event);

    if (!retained || retained.seconds === event.timestamp) continue;
    journalWeakMap(preciseTimes, event);
    preciseTimes.delete(event);
  }
}

export function preciseTimerTime(event: DataEvent): number | undefined {
  return currentTimerMetadata(event)?.timeMs;
}

/** A clipped timer endpoint is observed if the original active interval
 * met it, even when that interval no longer has duration in the retained leg. */
export function retainedTimerBoundary(event: DataEvent): boolean {
  return currentTimerMetadata(event)?.observedBoundary === true;
}

/** Keep an exact source offset only when needed for precision or a clipped
 * observed endpoint. A synthetic inherited state does not establish one. */
export function retainTimerTime(event: DataEvent, timeMs: number, observedBoundary = false): void {
  const seconds = event.timestamp;

  if (!isTimerEventType(event.getType()) || !Number.isFinite(seconds) || !Number.isFinite(timeMs) ||
    seconds !== 0 && seconds !== timeMs / 1000 && millisecondsFromSeconds(seconds) !== timeMs) throw new RangeError('Invalid native timer offset');

  journalWeakMap(preciseTimes, event);

  if (!observedBoundary && millisecondsFromSeconds(seconds) === timeMs) preciseTimes.delete(event);
  else preciseTimes.set(event, { seconds, timeMs, observedBoundary: observedBoundary ? true : undefined });
}

/** Historic zero-time leg markers resolve to the exact recording start. */
export function timerEventTime(event: DataEvent, start: number): number {
  return preciseTimerTime(event) ?? (event.timestamp === 0 ? start : millisecondsFromSeconds(event.timestamp));
}

/** Retained sub-millisecond offsets must belong to the destination leg. A
 * zero-time inherited marker has the destination's exact initial position. */
export function requireTimerOffsetOnClock(seconds: number, timeMs: number, clock: RecordingWindow, observedBoundaryType?: string): void {
  if (!Number.isFinite(clock.start) || !Number.isFinite(clock.end) || timeMs < clock.start || timeMs > clock.end || seconds === 0 && timeMs !== clock.start ||
    observedBoundaryType !== undefined && timeMs !== (observedBoundaryType === DataStartEvent.type ? clock.end : clock.start))
    throw new RangeError('Invalid native timer offset');
}
