import type { ActivityInterface } from '../../activities/activity.interface';
import { activeRecordingSegments } from '../../activities/active-recording-timeline';
import { isGeneratedActivityStream, readActivityState } from '../../activities/activity-calculation-state';
import { counterMovementSource, ownsMovementSource } from '../../activities/activity-movement-ownership';
import { DataDistance } from '../../data/data.distance';
import { DataSpeed } from '../../data/data.speed';
import { isOriginalSampleOrigin, type NativeTimingEvidence } from '../../streams/native-stream';
import { acquisitionProjection, recordingTimeDifference } from '../../streams/recording-clock';
import type { RecordingWindow } from '../../streams/recording-transform';
import { firstObservationAtOrAfter, firstOverlappingSegment } from './native-measurement-support';
import { recordingPeriodSpan, samePeriodSpan } from './native-continuity';
import { nativeMeasurementTiming, type NativeMeasurementTiming } from './native-measurement-timing';
import { nativeMovementStream, withinSource } from './native-movement-clock';
import type { TimingPoint } from './native-point-timing';
import type { NativeSpeedRecording } from './native-speed';
import { fileActiveDuration } from './tss/tss-evaluation';

const maximumGapMs = 5000;
const maximumRelativeRateDifference = 0.1;

interface Gap {
  left: TimingPoint;
  right: TimingPoint;
  uncovered: RecordingWindow;
  maximumCounterGapMs: number;
  rightIndex: number;
  leftIntervalIndex: number;
}

export interface MovingGapSupport {
  windows: readonly RecordingWindow[];
  missingDistance?: true;
}

const noMovingGaps: MovingGapSupport = { windows: [] };

function original(point: TimingPoint, timing: NativeMeasurementTiming): boolean {
  const { sample, time } = point, evidence = sample.evidence;

  const clock = timing.sourceTiming?.acquisitionClock;

  return sample.origin === 'recorded' && sample.validity === 'valid' && sample.value !== null && Number.isFinite(sample.value) &&
    (!clock || clock.verified && point.position !== undefined) && (evidence?.sourceClockTimeMs === undefined || evidence.sourceClockTimeMs === time) &&
    sample.value >= 0 && !evidence?.interval && !evidence?.timestampEdited && !evidence?.cropBoundary && !evidence?.movementCropRole &&
    !evidence?.discontinuityBefore && !evidence?.counterResetBefore && evidence?.relativeCounterValue === undefined &&
    withinSource(time, sample, timing.sourceTiming, timing.sourceExtents);
}

function sameSource(left: TimingPoint, right: TimingPoint, timing?: NativeTimingEvidence): boolean {
  const a = left.sample.evidence, b = right.sample.evidence;

  return (a?.sourceId ?? timing?.sourceId) === (b?.sourceId ?? timing?.sourceId) &&
    (a?.sensorId ?? timing?.sensorId) === (b?.sensorId ?? timing?.sensorId) && a?.segmentId === b?.segmentId &&
    a?.sourceTrackId === b?.sourceTrackId && a?.sourceLapId === b?.sourceLapId;
}

function contained(start: number, end: number, sections: readonly RecordingWindow[]): boolean {
  const section = sections[firstOverlappingSegment(sections, start)];

  return !!section && section.start <= start && end <= section.end;
}

function tied(points: readonly TimingPoint[], index: number): boolean {
  const point = points[index], before = points[index - 1], after = points[index + 1];

  return before?.time === point.time || after?.time === point.time || before?.sample.time === point.sample.time || after?.sample.time === point.sample.time;
}

/** A single ordered issue scan keeps uncertainty distinct from missing support. */
function timingGaps(timing: NativeMeasurementTiming) {
  const issues = [...timing.issues].sort((a, b) => a.start - b.start);
  const stops = [...timing.sourceTiming?.inheritedTimerStopsMs ?? []].sort((a, b) => a - b);
  let index = 0, stopIndex = 0, missing = -Infinity, contrary = -Infinity;

  return (start: number, end: number, requireMissing: boolean) => {
    while (index < issues.length && issues[index].start <= end) {
      const issue = issues[index++];

      if (issue.kind === 'missing' || issue.kind === 'unresolved-timing') missing = Math.max(missing, issue.end);
      else contrary = Math.max(contrary, issue.end);
    }

    while (stopIndex < stops.length && stops[stopIndex] <= start) stopIndex++;

    return contrary < start && !(stops[stopIndex] < end) && (!requireMissing || missing >= start);
  };
}

/** Only an uncovered tail of an ordinary observed speed interval qualifies. */
function candidateGaps(speed: NativeSpeedRecording, threshold: number): Gap[] {
  const timing = speed.timing;

  if (timing.lengthDerived || !timing.issues.some(issue => issue.kind === 'missing' || issue.kind === 'unresolved-timing')) return [];
  const points = timing.observations, intervals = timing.intervals;
  const clear = timingGaps(timing), candidates: Gap[] = [];
  let intervalIndex = 0;

  for (let index = 1; index < points.length; index++) {
    const left = points[index - 1], right = points[index];

    while (intervalIndex < intervals.length && intervals[intervalIndex].end <= left.time) intervalIndex++;
    const interval = intervals[intervalIndex];

    if (!interval || interval.start !== left.time || interval.sample !== left.sample || interval.end >= right.time ||
      intervals[intervalIndex + 1]?.start < right.time) continue;
    const elapsed = recordingTimeDifference(left.time, right.time);

    if (!(elapsed > 0 && elapsed <= maximumGapMs) || !original(left, timing) || !original(right, timing) ||
      left.sample.value! <= threshold || right.sample.value! <= threshold || tied(points, index - 1) || tied(points, index) ||
      !sameSource(left, right, timing.sourceTiming) || !contained(left.time, right.time, timing.supportSegments) || !clear(left.time, right.time, true)) continue;
    candidates.push({ left, right, uncovered: { start: interval.end, end: right.time },
      maximumCounterGapMs: 3 * recordingTimeDifference(interval.start, interval.end), rightIndex: index, leftIntervalIndex: intervalIndex });
  }

  return candidates;
}

/** Sparse counter endpoints alone cannot distinguish variable recording cadence
 * from a missing observation. Require two complete original speed steps on
 * both sides, matching the same supported period and recording section. */
function matchingFlanks(gap: Gap, timing: NativeMeasurementTiming, clear: (start: number, end: number) => boolean): boolean {
  const points = timing.observations, intervals = timing.intervals;
  const right = gap.rightIndex, leftInterval = gap.leftIntervalIndex;
  const first = points[right - 3], last = points[right + 2];

  if (!first || !last || !contained(first.time, last.time, timing.supportSegments)) return false;

  for (let index = right - 3; index <= right + 2; index++) {
    if (!original(points[index], timing) || tied(points, index) || !sameSource(gap.left, points[index], timing.sourceTiming)) return false;
  }

  const period = recordingPeriodSpan(gap.left.time, gap.uncovered.start);

  const matches = (pointIndex: number, intervalIndex: number) => {
    const point = points[pointIndex], next = points[pointIndex + 1], interval = intervals[intervalIndex];

    return !!interval && interval.sample === point.sample && interval.start === point.time && interval.end === next.time &&
      samePeriodSpan(recordingPeriodSpan(interval.start, interval.end), period);
  };

  return matches(right - 3, leftInterval - 2) && matches(right - 2, leftInterval - 1) &&
    matches(right, leftInterval + 1) && matches(right + 1, leftInterval + 2) && clear(first.time, last.time);
}

function recordingSource(source?: string): string | undefined {
  // The field names in these importer paths identify columns of a shared record.
  for (const prefix of ['fit:record:', 'tcx:Trackpoint/', 'gpx:trkpt/', 'suunto:']) if (source?.startsWith(prefix)) return prefix;

  return source;
}

function compatible(speed: TimingPoint, distance: TimingPoint, speedTiming?: NativeTimingEvidence, distanceTiming?: NativeTimingEvidence): boolean {
  const a = speed.sample.evidence, b = distance.sample.evidence;
  const leftSensor = a?.sensorId ?? speedTiming?.sensorId, rightSensor = b?.sensorId ?? distanceTiming?.sensorId;
  const leftSource = recordingSource(a?.sourceId ?? speedTiming?.sourceId), rightSource = recordingSource(b?.sourceId ?? distanceTiming?.sourceId);

  return (leftSource === undefined || rightSource === undefined || leftSource === rightSource) &&
    (leftSensor === undefined || rightSensor === undefined || leftSensor === rightSensor) &&
    (a?.segmentId === undefined || b?.segmentId === undefined || a.segmentId === b.segmentId) &&
    (a?.sourceTrackId === undefined || b?.sourceTrackId === undefined || a.sourceTrackId === b.sourceTrackId) &&
    (a?.sourceLapId === undefined || b?.sourceLapId === undefined || a.sourceLapId === b.sourceLapId) &&
    (a?.sourceRecordId === undefined || b?.sourceRecordId === undefined || a.sourceRecordId === b.sourceRecordId);
}

function counterValue(point: TimingPoint): number {
  return point.sample.evidence?.sourceValue ?? point.sample.value!;
}

function corroborates(gap: Gap, speed: NativeMeasurementTiming, distance: NativeMeasurementTiming, threshold: number, clearFlanks: (start: number, end: number) => boolean): boolean {
  const points = distance.observations;
  const start = firstObservationAtOrAfter(points, gap.left.time);
  const first = points[start];

  if (!first || first.time !== gap.left.time || !original(first, distance) || tied(points, start) ||
    !Number.isFinite(counterValue(first)) || counterValue(first) < 0 ||
    !compatible(gap.left, first, speed.sourceTiming, distance.sourceTiming) || !contained(gap.left.time, gap.right.time, distance.supportSegments)) return false;
  let preceding = first;

  for (let index = start + 1; index < points.length && points[index].time <= gap.right.time; index++) {
    const point = points[index];
    const elapsed = recordingTimeDifference(preceding.time, point.time);
    const delta = counterValue(point) - counterValue(preceding);

    if (!original(point, distance) || tied(points, index) || !sameSource(first, point, distance.sourceTiming) ||
      !(elapsed > 0 && elapsed <= gap.maximumCounterGapMs && Number.isFinite(delta) && delta * 1000 / elapsed > threshold)) return false;
    preceding = point;
  }

  if (preceding.time !== gap.right.time || !compatible(gap.right, preceding, speed.sourceTiming, distance.sourceTiming)) return false;

  if (points[start + 1]?.time === gap.right.time && !matchingFlanks(gap, speed, clearFlanks)) return false;
  const rate = (counterValue(preceding) - counterValue(first)) * 1000 / recordingTimeDifference(first.time, preceding.time);
  const mean = gap.left.sample.value! / 2 + gap.right.sample.value! / 2;

  return Number.isFinite(rate) && rate > threshold && rate >= mean * (1 - maximumRelativeRateDifference) && rate <= mean * (1 + maximumRelativeRateDifference);
}

/** A cadence transition can expose uncovered speed support through a later
 * edit. Transfer admission uses original timestamps and acquisition evidence. */
export function hasIrregularRecordedSpeed(activity: ActivityInterface): boolean {
  if (isGeneratedActivityStream(activity, DataSpeed.type)) return false;
  const speed = nativeMovementStream(activity, DataSpeed.type);

  if (!speed) return false;
  const samples = speed.getSamples().filter(sample => isOriginalSampleOrigin(sample.origin) && !sample.evidence?.timestampEdited);
  const timing = speed.getNativeTimingEvidence();
  const firstRecorded = samples.findIndex(sample => sample.origin === 'recorded');

  // Original-time edits and unknown origins can establish the cadence, but
  // only original recorded speed endpoints can establish an estimated gap.
  if (firstRecorded < 0 || !samples.some((sample, index) => index > firstRecorded && sample.origin === 'recorded')) return false;

  if (timing?.omittedMeasurements?.some(group => group.times.length > 0) || samples.some(sample => sample.validity === 'missing')) return true;

  const period = recordingPeriodSpan(samples[0].time, samples[1].time);
  const nominal = timing?.nominalFrequencyHz === undefined ? undefined : 1000 / timing.nominalFrequencyHz;
  const acquisition = timing?.acquisitionClock;

  if (!Number.isFinite(period.value) || period.value <= 0 ||
    nominal !== undefined && !samePeriodSpan(period, recordingPeriodSpan(0, nominal)) ||
    acquisition && !samePeriodSpan(period, recordingPeriodSpan(0, acquisition.periodNumeratorMs / acquisition.periodDenominator))) return true;
  let positionOffset: number | undefined;

  for (let index = 0; index < samples.length; index++) {
    const sample = samples[index];

    if (index && !samePeriodSpan(recordingPeriodSpan(samples[index - 1].time, sample.time), period)) return true;
    const explicit = sample.evidence?.acquisitionPosition;
    const projected = explicit === undefined && acquisition?.verified ? acquisitionProjection(sample, timing) : undefined;
    const position = explicit ?? (projected?.agrees ? projected.position : undefined);

    if (position === undefined) continue;
    const offset = position - index;

    // Known acquisition positions must advance with the observations even
    // when the intervening positions or the clock declaration are absent.
    if (positionOffset !== undefined && offset !== positionOffset) return true;
    positionOffset = offset;
  }

  return false;
}

/** Existing source ownership distinguishes a detached independent counter from
 * a recording without one, including after a native JSON reopen. */
export function omittedOriginalMovingDistance(activity: ActivityInterface): boolean {
  const owner = readActivityState(activity);

  return !activity.getAllStreams().some(stream => stream.type === DataDistance.type) &&
    (ownsMovementSource(owner?.movement, DataDistance.type) === DataDistance.type || counterMovementSource(activity) === 'counter');
}

/** Prepare only the extra duration support, independently of native speed,
 * distance, pause and other movement calculations. Never create observations. */
export function corroboratedMovingGaps(activity: ActivityInterface, speed: NativeSpeedRecording, threshold: number): MovingGapSupport {
  if (isGeneratedActivityStream(activity, DataSpeed.type) || !nativeMovementStream(activity, DataSpeed.type) ||
    counterMovementSource(activity) === 'geographic' || fileActiveDuration.get(activity) === null) return noMovingGaps;
  const candidates = candidateGaps(speed, threshold);

  if (!candidates.length) return noMovingGaps;
  const counter = nativeMovementStream(activity, DataDistance.type);

  if (!counter) {
    // Distinguish an original counter selected out of a saved recording from
    // a source that never supplied independent native distance.
    return omittedOriginalMovingDistance(activity) ? { windows: candidates.map(gap => gap.uncovered), missingDistance: true } : noMovingGaps;
  }

  if (isGeneratedActivityStream(activity, DataDistance.type)) return noMovingGaps;
  const distance = nativeMeasurementTiming(activity, counter, activeRecordingSegments(activity), undefined, 'observations');
  const clear = timingGaps(distance);
  let flankIssues: ReturnType<typeof timingGaps> | undefined;
  const clearFlanks = (start: number, end: number) => (flankIssues ??= timingGaps(speed.timing))(start, end, false);

  return { windows: candidates.filter(gap => clear(gap.left.time, gap.right.time, false) && corroborates(gap, speed.timing, distance, threshold, clearFlanks)).map(gap => gap.uncovered) };
}
