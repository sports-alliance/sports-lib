import type { ActivityInterface } from './activity.interface';
import { journalWeakMap, sharedWeakMap } from '../streams/recording-edits';

/** Exact activity clock. A native sample time is relative to the Date origin plus originFractionMs. */
export interface ActivityRecordingTimeline {
  readonly originFractionMs: number;
  readonly start: number;
  readonly end: number;
}

interface TimelineEntry {
  dateStart: number;
  dateEnd: number;
  clock: ActivityRecordingTimeline;
}

const timelines = sharedWeakMap<ActivityInterface, TimelineEntry>('activity-recording-timeline');

export function recordingTimeline(activity: ActivityInterface): ActivityRecordingTimeline {
  const entry = timelines.get(activity);

  if (entry?.dateStart === +activity.startDate && entry.dateEnd === +activity.endDate) return entry.clock;

  return { originFractionMs: 0, start: 0, end: +activity.endDate - +activity.startDate };
}

export function setRecordingTimeline(activity: ActivityInterface, clock: ActivityRecordingTimeline): void {
  journalWeakMap(timelines, activity);
  timelines.set(activity, { dateStart: +activity.startDate, dateEnd: +activity.endDate, clock: Object.freeze({ ...clock }) });
}
