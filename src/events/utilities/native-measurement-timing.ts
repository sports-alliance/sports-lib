import type { ActivityInterface } from '../../activities/activity.interface';
import { recordingTimeline } from '../../activities/activity-recording-timeline';
import { activeRecordingDurationMs, activeRecordingSegments, retainedTimerEndpoints } from '../../activities/active-recording-timeline';
import { DataSpeed } from '../../data/data.speed';
import { DataHeartRate } from '../../data/data.heart-rate';
import { DataStrokeRate } from '../../data/data.stroke-rate';
import { isOriginalSampleOrigin, type NativeSample, type NativeTimingEvidence } from '../../streams/native-stream';
import type { NativeStreamInterface } from '../../streams/stream.interface';
import type { Stream } from '../../streams/stream';
import type { RecordingWindow } from '../../streams/recording-transform';
import { addExact, exactDecimal, exactRecordingDifference, recordingTimeDifference, shiftRecordingTime } from '../../streams/recording-clock';
import { isLengthDerivedSample } from '../../streams/pool-length-projection';
import { hasNativeRecording } from '../../streams/stream-views';
import { importedSourceEvidence } from './imported-source-evidence';
import { activeObservation, clipMeasurementWindow, firstObservationAtOrAfter, firstOverlappingSegment, inRecordingGapInterior, mergeRecordingWindows, ordinaryDurationOwners, recordingGapInteriors } from './native-measurement-support';
import { acquisitionPoint, mayInferPointSupport, pointIntervalBounds, pointRunSupport, terminalPointSupportEnd, verifiedPointSupportLimit, type NativeTimingIssue, type TimingPoint } from './native-point-timing';
import { multiplyExact, WeightedMean, type VisitExactWeights } from './compensated-sum';
import { captureWeightedIntegral, roundedIntegralMean, type NativeMeanIntegral } from './aggregation-integrals';
import { CLOCK_CONTEXT, environmentalPairWeight, hasDeliveryRecoverySpan } from './native-continuity';
import { nextOmittedRow, sourceRowBounds, sourceRowClocks, sourceRowPeriod } from './native-source-row-timing';
import type { EventMeasurementInterval, EventMeasurementPair } from './event-measurement-overlap-support';

export interface NativeMeasurementInterval extends RecordingWindow {
  /** Original observation identity and provenance, even for recovered delivery. */
  sample: NativeSample;
  periodMs: number;
  /** Adjacent intervals in different runs cannot form one rolling window. */
  run: number;
  /** Calculation-only symmetric pair weight; the sample remains original evidence. */
  summaryPair?: { value: number; weightScale: number; original?: EventMeasurementPair };
}

export interface NativeMeasurementTiming {
  /** Original observations on the resolved clock, including eligible duplicate and zero-duration observations. */
  observations: readonly TimingPoint[];
  /** Located support segments, independent of the presence of measurements. */
  supportSegments: readonly RecordingWindow[];
  /** Locations eligible for a measured closing display, excluding source point breaks. */
  closingDisplayTimes: ReadonlySet<number>;
  sourceExtents: ReadonlyMap<string | number, RecordingWindow>;
  maximumExplicitDurationMs: number;
  intervals: NativeMeasurementInterval[];
  issues: NativeTimingIssue[];
  activeDurationMs: number;
  /** Declarations and counters are preserved separately from inferred local periods. */
  sourceTiming?: NativeTimingEvidence;
  /** Original missing-row clocks already resolved for these observations. */
  sourceRows?: ReturnType<typeof sourceRowClocks>;
  /** Explicit pool lengths own the generated metric independently of sensor alternatives. */
  lengthDerived: boolean;
  /** Optional point eligibility independent of forward duration ownership. */
  pointAvailable?: (point: TimingPoint) => boolean;
}

interface Candidate extends NativeMeasurementInterval {
  segment: number;
  explicit: boolean;
}

/** Subtract observed recording breaks without changing timer-active duration.
 * Zero-length discontinuities retain distinct adjacent support segments. */
function recordingSupportSegments(active: readonly RecordingWindow[], merged: readonly RecordingWindow[], bounds?: RecordingWindow): RecordingWindow[] {
  const available: RecordingWindow[] = [];
  let first = 0;

  for (const segment of active) {
    let cursor = Math.max(segment.start, bounds?.start ?? -Infinity);
    const end = Math.min(segment.end, bounds?.end ?? Infinity);

    if (end <= cursor) continue;

    while (first < merged.length && merged[first].end <= cursor) first++;

    for (let index = first; index < merged.length && merged[index].start < end; index++) {
      const gap = merged[index];

      if (gap.start > cursor) available.push({ start: cursor, end: gap.start });
      cursor = Math.max(cursor, gap.end);

      if (cursor >= end) break;
    }

    if (end > cursor) available.push({ start: cursor, end });
  }

  return available;
}

function eligiblePoint(sample: NativeSample): boolean {
  return isOriginalSampleOrigin(sample.origin) && !sample.evidence?.timestampEdited;
}

function validValue(sample: NativeSample, eligible: (value: number) => boolean): boolean {
  return sample.validity === 'valid' && sample.value !== null && Number.isFinite(sample.value) && eligible(sample.value);
}

/** Resolve candidates in the rare case of competing interval evidence. A valid
 * explicit interval supersedes inferred support; ambiguous overlapping explicit
 * measurements remain unknown. No source measurement can be counted twice. */
function resolveCandidates(candidates: Candidate[], issues: NativeTimingIssue[]): NativeMeasurementInterval[] {
  if (candidates.some((candidate, index) => index > 0 && candidates[index - 1].start > candidate.start))
    candidates.sort((left, right) => left.start - right.start || left.end - right.end);
  const intervals: NativeMeasurementInterval[] = [];
  let previousEnd = -Infinity, previousSegment = -1, run = -1;

  const append = (candidate: Candidate, start = candidate.start, end = candidate.end) => {
    if (previousEnd !== start || previousSegment !== candidate.segment) run++;
    const last = intervals[intervals.length - 1];

    if (last && last.run === run && last.sample === candidate.sample && last.periodMs === candidate.periodMs) last.end = end;
    else intervals.push({ sample: candidate.sample, start, end, periodMs: candidate.periodMs, run,
      ...(candidate.summaryPair && { summaryPair: candidate.summaryPair }) });
    previousEnd = end;
    previousSegment = candidate.segment;
  };

  if (candidates.every((candidate, index) => !index || candidates[index - 1].end <= candidate.start)) {
    for (const candidate of candidates) {
      if (previousEnd !== candidate.start || previousSegment !== candidate.segment) run++;
      candidate.run = run;
      previousEnd = candidate.end;
      previousSegment = candidate.segment;
    }

    return candidates;
  }

  const edges = candidates.flatMap(candidate => [{ time: candidate.start, starts: true, candidate }, { time: candidate.end, starts: false, candidate }])
    .sort((left, right) => left.time - right.time);

  const explicit = new Set<Candidate>(), inferred = new Set<Candidate>();
  let cursor = edges[0].time;

  for (const edge of edges) {
    if (edge.time > cursor) {
      const owners = explicit.size ? explicit : inferred;

      if (owners.size === 1) {
        const candidate = owners.values().next().value;

        if (candidate) append(candidate, cursor, edge.time);
      } else if (owners.size > 1) issues.push({ kind: 'overlap', start: cursor, end: edge.time });
      cursor = edge.time;
    }

    const owners = edge.candidate.explicit ? explicit : inferred;

    if (edge.starts) owners.add(edge.candidate);
    else owners.delete(edge.candidate);
  }

  return intervals;
}

/** Independently timed raw GPS pairs are only diagnostic corroboration of full
 * payload repetition. They never qualify or invalidate another sensor. */
function corroborateSnapshots(activity: ActivityInterface, issues: NativeTimingIssue[]): void {
  const repeated = issues.filter(issue => issue.kind === 'repeated-snapshot' && (issue.observationCount ?? 0) >= 3);

  if (!repeated.length) return;
  const latitude = importedSourceEvidence(activity, 'suunto:GPSLatitude')?.samples;
  const longitude = importedSourceEvidence(activity, 'suunto:GPSLongitude')?.samples;

  if (!latitude || !longitude) return;
  const longitudes = new Map<number, NativeSample>();

  for (const sample of longitude) {
    const id = sample.evidence?.sourceRecordId;

    if (id !== undefined && sample.validity === 'valid') longitudes.set(id, sample);
  }

  const positions = latitude.flatMap(sample => {
    const id = sample.evidence?.sourceRecordId;
    const paired = id === undefined ? undefined : longitudes.get(id);

    return id !== undefined && sample.validity === 'valid' && sample.value !== null && paired?.time === sample.time && paired.value !== null ?
      [{ time: sample.time, id, latitude: sample.value, longitude: paired.value }] : [];
  });

  for (const issue of repeated) {
    const recordIds = new Set(issue.repeatedRecordIds);
    let previous: typeof positions[number] | undefined;
    let first = 0, last = positions.length;

    while (first < last) {
      const middle = Math.floor((first + last) / 2);

      if (positions[middle].time < issue.start) first = middle + 1;
      else last = middle;
    }

    for (let index = first; index < positions.length && positions[index].time < issue.end; index++) {
      const position = positions[index];

      if (recordIds.has(position.id)) continue;

      if (previous && position.time !== previous.time && (position.latitude !== previous.latitude || position.longitude !== previous.longitude)) {
        issue.independentlyChangingGps = true;
        break;
      }

      previous = position;
    }
  }
}

/** Alignment can move a genuine recorded terminal inside a longer activity. */
function observationTerminal(end: number, timing?: NativeTimingEvidence): number {
  return Math.min(end, timing?.activityBounds?.end ?? Infinity);
}

/** Point evidence can survive a crop to a source endpoint or a timer resume
 * even when the retained recording has no positive-duration segment there. */
function observedPointEligibility(active: readonly RecordingWindow[], terminal: number, timing: NativeTimingEvidence | undefined,
  retainedEndpoints: ReadonlySet<number>, extents: ReadonlyMap<string | number, RecordingWindow>): (point: TimingPoint) => boolean {
  const bounds = timing?.activityBounds, interiors = recordingGapInteriors(timing?.discontinuities ?? []);

  return ({ time, sample }) => {
    const id = sample.evidence?.segmentId, extent = id === undefined ? undefined : extents.get(id);
    const retainedTerminal = time === terminal && retainedEndpoints.has(time);

    if (bounds && (time < bounds.start || time > bounds.end) || extent && (time < extent.start || time > extent.end) ||
      (!retainedTerminal && !activeObservation(time, active, terminal)) || inRecordingGapInterior(interiors, time)) return false;
    const gap = interiors.ranges[firstOverlappingSegment(interiors.ranges, time)];

    // Original touching gaps keep their own boundaries for observations.
    // Only a real terminal may close a gap on its stopped side.
    return time === terminal || !gap || gap.start !== time;
  };
}

/** A retained endpoint matters only if an otherwise unavailable original
 * observation can contribute to the summary. No interval needs rebuilding. */
export function retainedObservationDependency(stream: NativeStreamInterface | Stream, active: readonly RecordingWindow[],
  bounds: RecordingWindow, changed: readonly number[], includeIntervalAnchors = false): number | undefined {
  const timing = stream.getNativeTimingEvidence(), terminal = observationTerminal(bounds.end, timing);

  if (!changed.includes(terminal) || activeObservation(terminal, active, terminal)) return undefined;
  const extents = new Map(timing?.recordingSegments?.map(segment => [segment.id, segment]));
  const available = observedPointEligibility(active, terminal, timing, new Set([terminal]), extents);
  const samples = stream.getSamples(), verified = timing?.acquisitionClock?.verified;
  const first = verified ? 0 : firstObservationAtOrAfter(samples, terminal);
  const issues: NativeTimingIssue[] = [];

  for (let index = first; index < samples.length; index++) {
    const sample = samples[index];

    if (!verified && sample.time > terminal) break;

    if (!includeIntervalAnchors && sample.evidence?.interval || !isOriginalSampleOrigin(sample.origin) || !validValue(sample, () => true)) continue;

    const point = acquisitionPoint(sample, timing, issues);

    if (point.time === terminal && available(point)) return terminal;
  }

  return undefined;
}

/** Shared native timing for ordinary measurement families. Callers may reuse
 * the activity's active timeline across streams and supply family eligibility.
 * HR, IBI and cumulative endpoint semantics have their own integration policies. */
export function nativeMeasurementTiming(activity: ActivityInterface, stream: NativeStreamInterface | Stream,
  active: readonly RecordingWindow[] = activeRecordingSegments(activity), eligible: (value: number) => boolean = () => true,
  pointIntegration: 'forward' | 'midpoint' | 'observations' = 'forward', includePointEligibility = false, appliedEndpoints?: ReadonlySet<number>, appliedBounds?: RecordingWindow, capturePairs = false): NativeMeasurementTiming {
  const timing = stream.getNativeTimingEvidence();
  const original = stream.getSamples(), midpoint = pointIntegration === 'midpoint';
  const observationsOnly = pointIntegration === 'observations';

  const lengthDerived = (stream.type === DataSpeed.type || stream.type === DataHeartRate.type || stream.type === DataStrokeRate.type) &&
    original.some(sample => !!sample.evidence?.interval && isLengthDerivedSample(sample.origin, sample.evidence, timing?.sourceId));

  const issues: NativeTimingIssue[] = [];
  const scoped = lengthDerived ? original.filter(sample => !!sample.evidence?.interval && isLengthDerivedSample(sample.origin, sample.evidence, timing?.sourceId)) : original;
  const resolved = scoped.map(sample => lengthDerived ? { sample, time: sample.time } : acquisitionPoint(sample, timing, issues));

  // Distinct verified acquisition positions can share a rounded source clock
  // value. Resolve the real clock before applying ordinary tied-field ownership.
  if (resolved.some((point, index) => index > 0 && point.time < resolved[index - 1].time)) resolved.sort((left, right) => left.time - right.time);
  const owners = lengthDerived || observationsOnly ? resolved : ordinaryDurationOwners(resolved, point => point.sample.validity);
  const breaks: RecordingWindow[] = Array.from(timing?.discontinuities ?? []);
  const invalidity: RecordingWindow[] = [];
  const extents = new Map(timing?.recordingSegments?.map(segment => [segment.id, segment]));
  let latestExtentEnd = -Infinity, maximumExplicitDurationMs = 0;

  for (const extent of extents.values()) latestExtentEnd = Math.max(latestExtentEnd, extent.end);

  for (const point of resolved) {
    maximumExplicitDurationMs = Math.max(maximumExplicitDurationMs, point.sample.evidence?.interval?.durationMs ?? 0);

    if (point.sample.evidence?.discontinuityBefore) breaks.push({ start: point.time, end: point.time });
  }

  let sourceSegment: string | number | undefined;

  for (const point of owners) {
    const sample = point.sample, id = sample.evidence?.segmentId;

    if (sourceSegment !== undefined && id !== undefined && id !== sourceSegment) breaks.push({ start: point.time, end: point.time });

    if (id !== undefined) sourceSegment = id;

    if (!observationsOnly && !validValue(sample, eligible) && !(midpoint && sample.validity === 'missing' && !sample.evidence?.interval)) {
      const bounds = pointIntervalBounds(point, timing) ?? { start: point.time, end: point.time };
      invalidity.push(bounds);
      issues.push({ kind: sample.validity === 'missing' ? 'missing' : 'invalid', ...bounds });
    }
  }

  for (const range of timing?.discontinuities ?? []) if (range.start < range.end || !range.originalBounds) issues.push({ kind: 'discontinuity', ...range });
  const rowClocks = lengthDerived || midpoint || observationsOnly ? undefined : sourceRowClocks(resolved, timing);

  for (const clock of rowClocks?.values() ?? []) {
    for (const time of clock.missing) issues.push({ kind: 'missing', start: time, end: time });
  }

  const mergedBreaks = mergeRecordingWindows(breaks);
  const observationSegments = recordingSupportSegments(active, mergedBreaks, timing?.activityBounds);
  const closingTimes = new Set(active.map(segment => segment.end));

  for (const stop of timing?.inheritedTimerStopsMs ?? []) closingTimes.add(stop);

  if (timing?.activityBounds) closingTimes.add(timing.activityBounds.end);

  for (const gap of mergedBreaks) {
    if (gap.sharedEndpoint) closingTimes.add(gap.start);
    else if (midpoint && gap.start === gap.end) closingTimes.delete(gap.start);
  }

  const legacyPeriod = hasNativeRecording(stream) ? undefined : 1000;
  const observationBounds = midpoint || observationsOnly || includePointEligibility ? appliedBounds ?? recordingTimeline(activity) : undefined;
  const terminal = observationBounds ? observationTerminal(observationBounds.end, timing) : undefined;
  const pointAvailable = terminal === undefined ? undefined : observedPointEligibility(active, terminal, timing, appliedEndpoints ?? retainedTimerEndpoints(activity, observationBounds), extents);

  if (observationsOnly) return { observations: resolved, supportSegments: observationSegments, closingDisplayTimes: closingTimes,
    sourceExtents: extents, maximumExplicitDurationMs, intervals: [], issues, activeDurationMs: activeRecordingDurationMs(active),
    sourceTiming: timing, lengthDerived, pointAvailable };
  const segments = invalidity.length ? recordingSupportSegments(active, mergeRecordingWindows([...mergedBreaks, ...invalidity]), timing?.activityBounds) : observationSegments;
  const candidates: Candidate[] = [];
  const clock = timing?.acquisitionClock;
  const verifiedNumerator = clock?.verified ? clock.periodNumeratorMs : legacyPeriod;
  const verifiedDenominator = clock?.verified ? clock.periodDenominator : 1;
  let points: TimingPoint[] = [];
  let segmentIndex = -1, pointSegment: string | number | undefined;
  let finalBound = Infinity, omission: number | undefined;
  const records = new Set<number>();

  const flush = (boundary: number, laterInSection = false) => {
    if (points.length) {
      const limit = Math.min(boundary, finalBound, omission ?? Infinity);
      const rows = rowClocks?.get(pointSegment);

      const sourceExtent = pointSegment === undefined ? undefined : extents.get(pointSegment);
      const rowBounds = rows && sourceRowBounds(segments, points[0].time, sourceExtent);

      const rowContext = rows && rowBounds && { initialPeriod: sourceRowPeriod(rows, rowBounds, points[0].time),
        terminalPeriod: sourceRowPeriod(rows, rowBounds, points[points.length - 1].time), endsAtOmission: laterInSection && limit === omission && limit < rowBounds.end };

      if (midpoint) {
        const times = points.map(point => point.time);

        for (let index = 1; index < points.length; index++) {
          const left = points[index - 1], right = points[index];
          const duration = shiftRecordingTime(right.time, -left.time);
          const end = Math.min(right.time, limit);

          if (end <= left.time || duration <= 0) continue;
          const weight = environmentalPairWeight(times, index, verifiedNumerator, verifiedDenominator);
          const weightScale = weight / duration;
          const span = capturePairs ? exactRecordingDifference(left.time, right.time) : undefined;

          candidates.push({ sample: right.sample, start: left.time, end, periodMs: weight, segment: segmentIndex,
            explicit: false, run: -1, summaryPair: { value: (left.sample.value! + right.sample.value!) / 2, weightScale,
              ...(span && { original: { start: left.time, end: right.time, left: left.sample.value!, right: right.sample.value!,
                weight: weight === recordingTimeDifference(left.time, right.time) ? span : exactDecimal(weight), span } }) } });
        }
      } else pointRunSupport(points, limit, timing, legacyPeriod, issues, (sample, start, end, periodMs) => {
        const right = Math.min(end, limit);

        if (right > start) candidates.push({ sample, start, end: right, periodMs, segment: segmentIndex, explicit: false, run: -1 });
      }, rowContext);
    }

    points = [];
    omission = undefined;
    records.clear();
  };

  for (const point of owners) {
    const sample = point.sample;
    const id = sample.evidence?.segmentId, extent = id === undefined ? undefined : extents.get(id);
    const valid = validValue(sample, eligible);

    if (midpoint && sample.validity === 'missing' && !sample.evidence?.interval) continue;
    const index = firstOverlappingSegment(segments, point.time);
    const segment = segments[index];

    if (points.length && omission !== undefined && point.time >= omission) {
      const sameSection = id === pointSegment && point.time <= finalBound && valid && (eligiblePoint(sample) || !!sample.evidence?.interval) && !sample.evidence?.discontinuityBefore &&
        (segmentIndex === index && !!segment && point.time >= segment.start || point.time === finalBound && closingTimes.has(point.time));

      flush(point.time, sameSection);
    }

    if (!valid || sample.evidence?.interval || !eligiblePoint(sample)) {
      // Explicit intervals own only their overlap. A valid declared interval
      // does not prevent neighboring environmental observations from pairing.
      if (!midpoint || !valid || !sample.evidence?.interval) flush(point.time);

      const interval = valid ? pointIntervalBounds(point, timing) : undefined;

      if (interval && sample.evidence?.interval) {
        for (const support of clipMeasurementWindow(interval, segments)) {
          const start = Math.max(support.start, extent?.start ?? -Infinity), end = Math.min(support.end, extent?.end ?? Infinity);

          if (end > start) candidates.push({ sample, start, end, periodMs: sample.evidence.interval.durationMs,
            segment: firstOverlappingSegment(segments, start), explicit: true, run: -1 });
        }
      }

      continue;
    }

    const previous = points[points.length - 1];
    const record = sample.evidence?.sourceRecordId;

    // A genuine stop/terminal observation supplies the final observed step
    // without owning forward duration on the closing segment. At a same-time
    // restart the observation can then begin a new run.
    if (previous && point.time === finalBound && point.time > previous.time && id === pointSegment &&
      closingTimes.has(point.time) && (!midpoint || activeObservation(point.time, segments, terminal!)) && !sample.evidence?.discontinuityBefore && (record === undefined || !records.has(record)) && segmentIndex !== index) {
      points.push(point);
      flush(finalBound);
    }

    if (!segment || point.time < segment.start) {
      flush(finalBound);
      continue;
    }

    if (segmentIndex !== index || id !== pointSegment || previous && point.time <= previous.time) {
      if (previous && point.time <= previous.time) issues.push({ kind: 'source-conflict', start: point.time, end: previous.time });
      flush(point.time);
      segmentIndex = index;
      pointSegment = id;
    }

    finalBound = Math.min(segment.end, extent && extent.end < latestExtentEnd ? extent.end : Infinity);

    if (record !== undefined && records.has(record)) {
      flush(point.time);
      issues.push({ kind: 'insufficient-context', start: point.time, end: point.time });
      continue;
    }

    if (record !== undefined) records.add(record);

    if (!points.length) omission = nextOmittedRow(rowClocks?.get(id), point.time);
    points.push(point);
  }

  flush(finalBound);
  corroborateSnapshots(activity, issues);

  for (const gap of mergedBreaks) if (gap.start === gap.end && !gap.sharedEndpoint) closingTimes.delete(gap.start);

  return { observations: resolved, supportSegments: observationSegments, closingDisplayTimes: closingTimes, sourceExtents: extents, maximumExplicitDurationMs, intervals: resolveCandidates(candidates, issues), issues, activeDurationMs: activeRecordingDurationMs(active), sourceTiming: timing, lengthDerived, ...(pointAvailable && { pointAvailable }), ...(rowClocks?.size && { sourceRows: rowClocks }) };
}


/** Bound a possible timer-dependent forward contribution without rebuilding
 * intervals. A regular clock cannot carry one point beyond the next original
 * observation. Irregular delivery may redistribute support within a physical
 * recording section, but can never reach beyond its last point and terminal
 * allowance. Keep that conservative bound when the original is being omitted. */
export function visitPotentialForwardPointSupport(timing: NativeMeasurementTiming, bounds: RecordingWindow, legacyClock: boolean,
  visit: (start: number, end: number, sample: NativeSample) => void): void {
  const source = timing.sourceTiming;
  const points = ordinaryDurationOwners(timing.observations, point => point.sample.validity);
  const usable = ({ sample }: TimingPoint) => !sample.evidence?.interval && eligiblePoint(sample) && validValue(sample, () => true);

  if (!points.length) return;
  const breaks = [...source?.discontinuities ?? []];

  for (let index = 0; index < points.length; index++) {
    const point = points[index], id = point.sample.evidence?.segmentId;

    if (!usable(point) || point.sample.evidence?.discontinuityBefore || index > 0 && id !== points[index - 1].sample.evidence?.segmentId)
      breaks.push({ start: point.time, end: point.time });
  }

  const sections = recordingSupportSegments([bounds], mergeRecordingWindows(breaks), source?.activityBounds);

  let latestExtentEnd = -Infinity;

  for (const extent of timing.sourceExtents.values()) latestExtentEnd = Math.max(latestExtentEnd, extent.end);

  // A timer change can subdivide or join active sections, but cannot join
  // physical runs separated by invalid measurements or known omitted rows.
  for (const span of sections) {
    const after = firstObservationAtOrAfter(points, span.end);
    let index = firstObservationAtOrAfter(points, span.start);

    while (index < after) {
      const first = index, anchor = points[index++];

      if (!usable(anchor)) continue;
      const id = anchor.sample.evidence?.segmentId;
      const extent = id === undefined ? undefined : timing.sourceExtents.get(id);
      const omission = nextOmittedRow(timing.sourceRows?.get(id), anchor.time) ?? Infinity;
      const sameSource = (point: TimingPoint) => point.sample.evidence?.segmentId === id && !point.sample.evidence?.discontinuityBefore;
      let step: number | undefined, regular = true;

      while (index < after && points[index].time < omission && usable(points[index]) && sameSource(points[index]) && points[index].time > points[index - 1].time) {
        const elapsed = shiftRecordingTime(points[index].time, -points[index - 1].time);

        step ??= elapsed;
        regular &&= step === elapsed;
        index++;
      }

      const last = points[index - 1], next = points[index];
      const nextInSection = !!next && next.time <= span.end && sameSource(next);
      const closing = nextInSection && next.time === span.end && next.time < omission && usable(next);
      const count = index - first + (closing ? 1 : 0);

      if (!mayInferPointSupport(count, source, legacyClock)) continue;

      if (closing && step !== undefined) regular &&= shiftRecordingTime(next.time, -last.time) === step;

      // Recovered delivery requires a settled clock on both sides of the
      // irregular step. Only the interior of a physical run can redistribute
      // support, and short or regular runs have no eligible recovery span.
      const recoveryStart = first + CLOCK_CONTEXT, recoveryEnd = first + count - 1 - CLOCK_CONTEXT;
      const recoverable = !legacyClock && !source?.acquisitionClock?.verified && !regular && hasDeliveryRecoverySpan(recoveryStart, recoveryEnd);
      const limit = Math.min(span.end, omission, index < after ? next.time : Infinity, extent && extent.end < latestExtentEnd ? extent.end : Infinity);

      // Later observations in the same physical section can corroborate an
      // earlier terminal period ending exactly at a known omitted row.
      const endsAtOmission = limit === omission && omission < span.end && nextInSection && next.time >= omission &&
        (usable(next) || !!next.sample.evidence?.interval && validValue(next.sample, () => true));

      const runEnd = closing ? limit : terminalPointSupportEnd(last.time, Infinity, limit, endsAtOmission);

      for (let member = first; member < index; member++) {
        const point = points[member];
        const redistributed = recoverable && member >= recoveryStart && member < recoveryEnd;
        const start = redistributed ? points[recoveryStart].time : point.time;
        const nextTime = member + 1 < index ? points[member + 1].time : runEnd;
        const reach = redistributed ? points[recoveryEnd].time : nextTime;
        const end = Math.min(reach, verifiedPointSupportLimit(point, source), limit);

        if (end > start) visit(start, end, point.sample);
      }
    }
  }
}

/** Sweep one measurement against ordered supporting sources. Higher priority
 * layers own only their actual overlap; gaps make the next layer eligible.
 * Returning false stops after the first qualifying piece. */
export function visitMeasurementOverlap<S extends RecordingWindow>(measurements: readonly S[], layers: readonly (readonly NativeMeasurementInterval[])[],
  visit: (rate: S, start: number, end: number, matched?: NativeMeasurementInterval, layer?: number) => void | false): void {
  const cursors = layers.map(() => 0);

  for (const rate of measurements) {
    let start = rate.start;

    while (start < rate.end) {
      let end = rate.end, matched: NativeMeasurementInterval | undefined, layer: number | undefined;

      for (let index = 0; index < layers.length; index++) {
        const intervals = layers[index];

        while (cursors[index] < intervals.length && intervals[cursors[index]].end <= start) cursors[index]++;
        const candidate = intervals[cursors[index]];

        if (!candidate) continue;

        if (candidate.start <= start) {
          matched = candidate;
          layer = index;
          end = Math.min(end, candidate.end);
          break;
        }

        end = Math.min(end, candidate.start);
      }

      if (visit(rate, start, end, matched, layer) === false) return;
      start = end;
    }
  }
}

/** An independently observed point at the exact end of supported duration
 * can supply a compatibility display value without adding measurement time. */
export function nativeClosingObservation(timing: NativeMeasurementTiming, interval: NativeMeasurementInterval): NativeSample | undefined {
  const time = interval.end, points = timing.observations;
  const first = firstObservationAtOrAfter(points, time);

  if (points[first]?.time !== time) return undefined;
  let end = first + 1;

  while (points[end]?.time === time) end++;
  const point = end === first + 1 ? points[first] : ordinaryDurationOwners(points.slice(first, end), value => value.sample.validity)[0];
  const sample = point.sample, source = sample.evidence?.segmentId;

  if (!eligiblePoint(sample) || !validValue(sample, () => true) || sample.evidence?.interval || sample.evidence?.discontinuityBefore ||
    source !== interval.sample.evidence?.segmentId) return undefined;
  const extent = source === undefined ? undefined : timing.sourceExtents.get(source);

  if (extent && (time < extent.start || time > extent.end)) return undefined;
  const segment = timing.supportSegments[firstOverlappingSegment(timing.supportSegments, time)];
  const sameSection = segment && interval.start >= segment.start && time >= segment.start;

  if (!sameSection && !timing.closingDisplayTimes.has(time)) return undefined;

  return sample;
}

/** Summarize actual supported intervals, clipping their duration to a native
 * activity or lap window. Values already passed the family's eligibility rule. */
export function nativeIntervalSummary(intervals: readonly NativeMeasurementInterval[], range: RecordingWindow, eligible?: (value: number) => boolean, roundAverage = false, retainIntegral = false, visitInterval?: (interval: EventMeasurementInterval) => void) {
  const weighted = new WeightedMean();
  let originalIntegers = true;

  const visit = (add: (value: number, start: number, end: number) => void) => {
    for (let index = firstOverlappingSegment(intervals, range.start); index < intervals.length && intervals[index].start < range.end; index++) {
      const interval = intervals[index], value = interval.sample.value!;
      const start = Math.max(interval.start, range.start), end = Math.min(interval.end, range.end);

      if (end > start && (!eligible || eligible(value))) add(value, start, end);
    }
  };

  visit((value, start, end) => {
    weighted.add(value, shiftRecordingTime(end, -start));
    visitInterval?.({ value, start, end });

    if (retainIntegral) originalIntegers &&= Number.isSafeInteger(value) && Number.isSafeInteger(start) && Number.isSafeInteger(end);
  });

  const replay: VisitExactWeights = add => visit((value, start, end) => add(exactDecimal(value), addExact(exactDecimal(end), exactDecimal(-start))));
  const integral = retainIntegral ? captureWeightedIntegral(weighted, replay, originalIntegers) : undefined;
  let roundedAverage: number | null | undefined;

  if (roundAverage) roundedAverage = integral ? roundedIntegralMean([integral]) : weighted.roundedExact(replay, true, Math.max(Math.abs(range.start), Math.abs(range.end)));

  return { extrema: weighted.extrema, average: weighted.value, roundedAverage, integral };
}

/** Keep the supported interval denominator and original unrounded mean. Exact
 * decimal terms are retained for families whose final rounding needs them. */
export function nativeForwardAggregation(summary: ReturnType<typeof nativeIntervalSummary>, rounded: boolean): NativeMeanIntegral | undefined {
  const { integral, average } = summary;

  if (!integral || average === null) return;

  if (rounded) return { integral, weighting: 'measurement-integral' };
  const { numerator, denominator } = integral;

  return { integral: { numerator: numerator / denominator === average ? numerator : average * denominator, denominator }, weighting: 'measurement-integral' };
}

function supportedObservation(timing: NativeMeasurementTiming, point: TimingPoint, bounds: RecordingWindow): boolean {
  return timing.pointAvailable?.(point) ?? activeObservation(point.time, timing.supportSegments, bounds.end);
}

/** A valid original reading can contribute independently of duration. */
export function eligibleOriginalValue(sample: NativeSample, eligible: (value: number) => boolean = () => true): boolean {
  return isOriginalSampleOrigin(sample.origin) && validValue(sample, eligible);
}

/** Original observations can qualify independently of inferred duration. */
export function eligibleSummaryObservation(timing: NativeMeasurementTiming, point: TimingPoint, bounds: RecordingWindow,
  eligible: (value: number) => boolean = () => true): boolean {
  return eligibleOriginalValue(point.sample, eligible) && supportedObservation(timing, point, bounds);
}

/** Eligible original point extrema and actual interval overlap share the
 * resolved clock. Return just the two extrema for summary aggregation. */
export function nativeExtremaWithin(timing: NativeMeasurementTiming, bounds: RecordingWindow, range = bounds,
  eligible: (value: number) => boolean = () => true): number[] {
  let minimum = Infinity, maximum = -Infinity;
  const terminal = range.end === bounds.end;

  const include = (sample: NativeSample, qualified = false) => {
    if (!qualified && !validValue(sample, eligible)) return;
    minimum = Math.min(minimum, sample.value!);
    maximum = Math.max(maximum, sample.value!);
  };

  if (range.end <= range.start) return [];
  const points = timing.observations;
  const earliest = shiftRecordingTime(range.start, -timing.maximumExplicitDurationMs);
  const latest = shiftRecordingTime(range.end, timing.maximumExplicitDurationMs);

  for (let index = firstObservationAtOrAfter(points, earliest); index < points.length; index++) {
    const point = points[index];
    const { sample, time } = point;

    if (time > latest) break;

    if (sample.evidence?.interval) {
      const explicit = pointIntervalBounds(point, timing.sourceTiming);
      const extent = sample.evidence.segmentId === undefined ? undefined : timing.sourceExtents.get(sample.evidence.segmentId);

      if (!explicit) continue;
      const start = Math.max(range.start, explicit.start, extent?.start ?? -Infinity), end = Math.min(range.end, explicit.end, extent?.end ?? Infinity);
      const segment = timing.supportSegments[firstOverlappingSegment(timing.supportSegments, start)];

      if (end > start && segment && segment.start < end) include(sample);
    } else if (time >= range.start && (time < range.end || terminal && time === range.end) &&
      eligibleSummaryObservation(timing, point, bounds, eligible)) include(sample, true);
  }

  const intervals = timing.intervals;

  for (let index = firstOverlappingSegment(intervals, range.start); index < intervals.length && intervals[index].start < range.end; index++) {
    if (!intervals[index].summaryPair) include(intervals[index].sample);
  }

  return minimum <= maximum ? [minimum, maximum] : [];
}

/** Environmental averages use symmetric pairs and explicit local duration.
 * If there is no duration, report only the observed point mean. */
export function nativeEnvironmentalSummary(timing: NativeMeasurementTiming, bounds: RecordingWindow, range: RecordingWindow,
  visitInterval?: (interval: EventMeasurementInterval) => void, visitObservation?: (time: number, value: number) => void) {
  // A fixed reference keeps equivalent reversed or reordered pairs on the
  // same compensated arithmetic path, including signed temperatures.
  const weighted = new WeightedMean(0), intervals = timing.intervals;
  const extrema = nativeExtremaWithin(timing, bounds, range);

  const visit = (add: (value: number, start: number, end: number, scale: number, pair?: EventMeasurementPair) => void) => {
    for (let index = firstOverlappingSegment(intervals, range.start); index < intervals.length && intervals[index].start < range.end; index++) {
      const interval = intervals[index], start = Math.max(interval.start, range.start), end = Math.min(interval.end, range.end);
      const pair = interval.summaryPair;

      if (end > start) add(pair?.value ?? interval.sample.value!, start, end, pair?.weightScale ?? 1, pair?.original);
    }
  };

  visit((value, start, end, scale, pair) => {
    weighted.add(value, shiftRecordingTime(end, -start) * scale);
    visitInterval?.({ start, end, value, pair });
  });

  const summarize = (weighting: NativeMeanIntegral['weighting']) => {
    const average = weighted.value;
    let integral = weighted.integral;
    const values = weighted.extrema, constant = values[0] === values[1];

    // Fractional endpoint subtraction can overstate the entire active clock by a
    // representable step. Replay actual endpoints and the established guard scale,
    // then project the existing unrounded mean onto the corrected measurement weight.
    if (integral && average !== null && weighting === 'measurement-integral' && integral.denominator > timing.activeDurationMs) {
      let weight = exactDecimal(0);
      visit((_value, start, end, scale) => {
        weight = addExact(weight, multiplyExact(addExact(exactDecimal(end), exactDecimal(-start)), exactDecimal(scale)));
      });
      const duration = Number(`${weight.coefficient}e${-weight.scale}`);

      if (duration > 0) integral = { numerator: average * duration, denominator: duration };
    }

    if (integral && average !== null && constant) integral.numerator = average * integral.denominator;
    const aggregation: NativeMeanIntegral | undefined = integral ? { integral, weighting } : undefined;

    return { average, roundedAverage: undefined, extrema, aggregation };
  };

  if (weighted.value !== null || range.end <= range.start) return summarize('measurement-integral');
  const first = firstObservationAtOrAfter(timing.observations, range.start);
  let end = first;

  while (end < timing.observations.length && (timing.observations[end].time < range.end || range.end === bounds.end && timing.observations[end].time === range.end)) end++;
  const owners = ordinaryDurationOwners(timing.observations.slice(first, end), point => point.sample.validity);

  for (const point of owners) {
    const { sample } = point;

    if (!sample.evidence?.interval && eligibleSummaryObservation(timing, point, bounds)) {
      weighted.add(sample.value!, 1);
      visitObservation?.(point.time, sample.value!);
    }
  }

  return summarize('sample-count');
}
