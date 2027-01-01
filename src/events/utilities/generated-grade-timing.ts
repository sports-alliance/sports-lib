import type { ActivityInterface } from '../../activities/activity.interface';
import { activeRecordingDurationMs } from '../../activities/active-recording-timeline';
import { recordingTimeline, type ActivityRecordingTimeline } from '../../activities/activity-recording-timeline';
import { DataGradeSmooth } from '../../data/data.grade-smooth';
import { plainInterval, type NativeSample, type NativeTimingEvidence } from '../../streams/native-stream';
import { explicitMeasurementBounds } from '../../streams/recording-clock';
import type { RecordingWindow } from '../../streams/recording-transform';
import type { Stream } from '../../streams/stream';
import { mergeRecordingWindows, recordingSupportSegments } from './native-measurement-support';
import type { NativeMeasurementInterval, NativeMeasurementTiming } from './native-measurement-timing';

type GradeClock = NativeTimingEvidence & { readonly activityBounds: RecordingWindow };

function sameWindow(a: RecordingWindow, b: RecordingWindow): boolean {
  return Object.is(a.start, b.start) && Object.is(a.end, b.end);
}

/** Generated grades have only the leg bounds and point breaks between touching sections. */
export function hasGeneratedGradeClock(timing: NativeTimingEvidence | undefined, bounds: RecordingWindow): timing is GradeClock {
  if (!timing?.activityBounds || !sameWindow(timing.activityBounds, bounds)) return false;

  return Object.entries(timing).every(([key, value]) => value === undefined || key === 'activityBounds' || key === 'discontinuities') &&
    (timing.discontinuities ?? []).every(gap => Object.is(gap.start, gap.end) && Object.keys(gap).length === 2);
}

/** A calculation-local check for the smooth recording that was just generated. */
interface ChartGradeWindow extends RecordingWindow {
  run: number;
  sample: { value: number };
}

// Single-use forward reader. The matched window is borrowed only for the current visit.
type ChartGradeCursor = (start: number) => ChartGradeWindow | undefined;

export interface GeneratedGradeTiming {
  (receiver: ActivityInterface, stream: Stream, active: readonly RecordingWindow[]): NativeMeasurementTiming | undefined;
  chart?: (receiver: ActivityInterface, stream: Stream, active: readonly RecordingWindow[]) => ChartGradeCursor | undefined;
}

export function prepareGeneratedGrade(activity: ActivityInterface, grade: Stream, count: number,
  bounds: ActivityRecordingTimeline, sections: readonly RecordingWindow[]): GeneratedGradeTiming {
  const timing = grade.getNativeTimingEvidence(), startDate = +activity.startDate, endDate = +activity.endDate;
  const windows = sections.map(({ start, end }) => ({ start, end }));

  const eligible = (receiver: ActivityInterface, stream: Stream, active: readonly RecordingWindow[]) => {
    if (receiver !== activity || stream !== grade || grade.type !== DataGradeSmooth.type ||
      !grade.hasNativeObservations() || grade.getRecordingRevision() !== 0 || grade.getNativeTimingEvidence() !== timing ||
      +receiver.startDate !== startDate || +receiver.endDate !== endDate || !hasGeneratedGradeClock(timing, bounds)) return;
    const current = recordingTimeline(receiver);

    if (!Object.is(bounds.originFractionMs, current.originFractionMs) || !sameWindow(bounds, current) ||
      windows.length !== active.length || !windows.every((window, index) => sameWindow(window, active[index]))) return;

    return timing;
  };

  const full: GeneratedGradeTiming = (receiver, stream, active) => {
    const clock = eligible(receiver, stream, active);

    return clock && generatedIntervals(grade, count, clock, active, false);
  };

  full.chart = (receiver, stream, active) => {
    const clock = eligible(receiver, stream, active);

    if (!clock || !Number.isSafeInteger(count) || count < 1 || count > 0x3fffffff) return;

    return generatedIntervals(grade, count, clock, active, true);
  };

  return full;
}

/** The general measurement resolver also handles inferred, clipped and competing
 * intervals. Only reuse explicit outgoing support that needs none of those steps. */
function generatedIntervals(grade: Stream, count: number, timing: GradeClock,
  active: readonly RecordingWindow[], compact: false): NativeMeasurementTiming | undefined;
function generatedIntervals(grade: Stream, count: number, timing: GradeClock,
  active: readonly RecordingWindow[], compact: true): ChartGradeCursor | undefined;
function generatedIntervals(grade: Stream, count: number, timing: GradeClock,
  active: readonly RecordingWindow[], compact: boolean): NativeMeasurementTiming | ChartGradeCursor | undefined {
  const cells = compact ? new Array<number>(count * 4) : undefined;
  let next = 0;
  const breaks = timing.discontinuities ?? [], merged = mergeRecordingWindows([...breaks]);
  const segments = recordingSupportSegments(active, merged, timing.activityBounds);
  const observations: { sample: NativeSample; time: number }[] = [];
  const intervals: (NativeMeasurementInterval & { segment: number; explicit: true })[] = [];
  let segment = 0, priorSegment = -1, priorEnd = -Infinity, run = -1, maximum = 0, uncertain = false;

  grade.forEachSample((value, time, id, validity, origin, evidence) => {
    if (uncertain) return;
    const interval = plainInterval(evidence);

    if (interval?.direction !== 'starting' || origin !== 'calculated' || validity !== 'valid' || value === null || !Number.isFinite(value)) {
      uncertain = true;

      return;
    }

    const sample = { value, time, id, validity, origin, evidence };
    const { start, end } = explicitMeasurementBounds(sample)!;

    while (segment < segments.length && segments[segment].end <= start) segment++;
    const section = segments[segment];

    if (!section || !Number.isFinite(end) || end <= start || start < priorEnd ||
      !Object.is(start, Math.max(start, section.start)) || !Object.is(end, Math.min(end, section.end))) {
      uncertain = true;

      return;
    }

    if (priorEnd !== start || priorSegment !== segment) run++;

    if (cells) {
      cells[next++] = start;
      cells[next++] = end;
      cells[next++] = run;
      cells[next++] = value;
    } else {
      maximum = Math.max(maximum, interval.durationMs);
      observations.push({ sample, time });
      intervals.push({ sample, start, end, periodMs: interval.durationMs, segment, explicit: true, run });
    }

    priorEnd = end;
    priorSegment = segment;
  });

  if (uncertain || !count) return;

  if (cells) {
    if (next !== count * 4) return;

    let offset = 0;
    const window = { start: 0, end: 0, run: 0, sample: { value: 0 } };

    return (at: number) => {
      while (offset < next && cells[offset + 1] <= at) offset += 4;

      if (offset >= next) return;
      window.start = cells[offset];
      window.end = cells[offset + 1];
      window.run = cells[offset + 2];
      window.sample.value = cells[offset + 3];

      return window;
    };
  }

  if (observations.length !== count) return;
  const closing = new Set(active.map(window => window.end));
  closing.add(timing.activityBounds.end);

  for (const gap of merged) closing.delete(gap.start);

  return { observations, supportSegments: segments, closingDisplayTimes: closing, sourceExtents: new Map(),
    maximumExplicitDurationMs: maximum, intervals, issues: breaks.map(gap => ({ kind: 'discontinuity', ...gap })),
    activeDurationMs: activeRecordingDurationMs(active), sourceTiming: timing, lengthDerived: false };
}
