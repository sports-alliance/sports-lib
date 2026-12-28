import type { ActivityInterface } from '../../activities/activity.interface';
import { activeRecordingSegments, continuousCoverage } from '../../activities/active-recording-timeline';
import { recordingTimeline } from '../../activities/activity-recording-timeline';
import { pendingEventRecordingWindow } from '../../activities/activity-calculation-timing';
import type { RecordingWindow } from '../../streams/recording-transform';
import { addExact, compareExactDecimals, exactDecimal, type ExactDecimal } from '../../streams/recording-clock';
import { DataSpeedAvg } from '../../data/data.speed-avg';
import { DataPaceAvg } from '../../data/data.pace-avg';
import { DataSwimPaceAvg } from '../../data/data.swim-pace-avg';
import type { Integral } from './aggregation-integrals';
import type { ExactWindow } from './event-recording-timing';
import type { EventObservationOverlapJSON } from '../event.json.interface';
import type { RollingWindow } from './normalized-intervals';
import { partitionWindowIndices, recordingSupportSegments } from './native-measurement-support';

export type OverlapWeighting = EventObservationOverlapJSON['weighting'];

export function invalidObservationEvidence(): never {
  throw new RangeError('Invalid native observation overlap evidence');
}

export function invalidIntervalEvidence(): never {
  throw new RangeError('Invalid native interval overlap evidence');
}

/** Shared contributor coordinates and compact proof associations. Numerical
 * reconciliation is independent of event membership and native selection. */
export interface EventMeasurementPair {
  start: number;
  end: number;
  left: number;
  right: number;
  weight: ExactDecimal;
  span: ExactDecimal;
  /** HR's integer rounding uses the exact midpoint of the original readings. */
  exactMidpoint?: true;
}

export interface EventMeasurementInterval extends RecordingWindow {
  value: number;
  /** Actual uninterrupted support section, used only while comparing originals. */
  run?: number;
  breakBefore?: boolean;
  /** Original value when a dependent interval summary uses a different unit. */
  sourceValue?: number;
  pair?: EventMeasurementPair;
  /** Whole observed cumulative increment, never apportioned by duration. */
  increment?: ExactDecimal;
}

export interface EventObservationMember {
  activity: ActivityInterface;
  integral: Integral;
  basis: string;
  owner: object | undefined;
  origin: ExactDecimal;
  recording: RecordingWindow;
  support: readonly RecordingWindow[];
  /** Current and prior possible windows for an edited reported estimate. */
  reportedSupport?: readonly ExactWindow[];
  fingerprint?: string;
  legacyFingerprint?: string;
  points?: readonly { time: number; value: number }[];
  intervals?: readonly EventMeasurementInterval[];
  rolling?: readonly RollingWindow[];
  observedBounds?: RecordingWindow;
  gaps?: readonly RecordingWindow[];
  extrema?: { minimum: number; maximum: number };
}

/** Share the applied clock and exact placement before resolving the family's
 * source-specific evidence. */
export function overlapRecordingPlacement(activity: ActivityInterface, clock?: { bounds: RecordingWindow; active: readonly RecordingWindow[] }, preparedCoverage?: readonly RecordingWindow[]) {
  const current = recordingTimeline(activity), bounds = clock?.bounds ?? current;
  const date = clock ? pendingEventRecordingWindow(activity)?.dateAssociation : undefined;
  const coverage = preparedCoverage ?? continuousCoverage(clock?.active ?? activeRecordingSegments(activity));
  const origin = addExact(exactDecimal(date?.dateStart ?? +activity.startDate), exactDecimal(date?.originFractionMs ?? current.originFractionMs));

  return { current, bounds, date, coverage, origin };
}

export interface ObservationAssociation {
  basis: string;
  fingerprint?: string;
  bounds?: RecordingWindow;
  gaps?: readonly RecordingWindow[];
  individual?: Integral;
  coversUnion?: true;
}

export interface StoredOverlap {
  family: string;
  weighting?: OverlapWeighting;
  members: (ObservationAssociation & { activity: ActivityInterface; owner?: object })[];
  reconciledFingerprint?: string;
  associationFingerprint?: string;
  result: Integral | null;
  partial?: true;
  /** In-memory count of distinct validated complete measurement contributions. */
  completeContributionCount?: number;
}

export interface EventObservationComponent {
  family: string;
  weighting?: OverlapWeighting;
  members: EventObservationMember[];
  offsets: ExactDecimal[];
  windows: { start: ExactDecimal; end: ExactDecimal }[];
  retainSingleton?: true;
  proof?: StoredOverlap;
}

/** Yield internal holes between eligible original intervals. An explicit
 * measurement at a later timestamp cannot establish intervening support. */
function* intervalGaps(intervals: readonly EventMeasurementInterval[]): Generator<RecordingWindow> {
  let end = intervals[0]?.end;

  for (const interval of intervals) {
    if (end !== undefined && interval.start > end) yield { start: end, end: interval.start };
    end = Math.max(end ?? interval.end, interval.end);
  }
}

/** Capture internal holes only for an interval contributor whose originals
 * are being omitted in an affected event component. */
export function retainedIntervalGaps(member: EventObservationMember): RecordingWindow[] | undefined {
  if (!member.intervals?.length) return;
  const gaps: RecordingWindow[] = [], support = member.support.length ? member.support : [member.recording];
  let index = 0;

  for (const gap of intervalGaps(member.intervals)) {
    while (support[index] && support[index].end <= gap.start) index++;

    if (support[index] && support[index].start < gap.end) gaps.push(gap);
  }

  return gaps.length ? gaps : undefined;
}

export function validIntervalGaps(member: EventObservationMember, bounds: RecordingWindow | undefined, gaps: readonly RecordingWindow[]): boolean {
  if (!bounds || !gaps.length) return false;
  let end = bounds.start;

  for (const gap of gaps) {
    if (!Number.isFinite(gap.start) || !Number.isFinite(gap.end) || gap.start <= end || gap.end <= gap.start || gap.end >= bounds.end) return false;
    end = gap.end;
  }

  if (!member.intervals) return true;
  let index = 0;

  for (const actual of intervalGaps(member.intervals)) {
    if (gaps[index]?.start === actual.start && gaps[index].end === actual.end) index++;
  }

  return index === gaps.length;
}

/** An observed extent restricts each active section independently. It cannot
 * convert a pause separating two eligible readings into possible support. */
export function boundedMeasurementWindows(member: EventObservationMember, observed: RecordingWindow, closed: boolean): RecordingWindow[] {
  const support = member.support.length ? member.support : [member.recording];

  return support.flatMap(window => {
    const start = Math.max(window.start, observed.start), end = Math.min(window.end, observed.end);

    return start < end || closed && start === end ? [{ start, end }] : [];
  });
}

export function possibleWindows(component: EventObservationComponent, leg: number, observed?: RecordingWindow, located = false, gaps?: readonly RecordingWindow[]) {
  const member = component.members[leg], offset = component.offsets[leg];

  if (member.reportedSupport) return member.reportedSupport.map(window => ({ start: addExact(offset, window.start), end: addExact(offset, window.end) }));

  if (!observed && !member.support.length) return [component.windows[leg]];

  const support = located && member.intervals ? continuousCoverage(member.intervals) :
    observed ? boundedMeasurementWindows(member, observed, component.weighting === undefined) : member.support;

  return (gaps ? recordingSupportSegments(support, gaps) : support).map(window => ({ start: addExact(offset, exactDecimal(window.start)), end: addExact(offset, exactDecimal(window.end)) }));
}

export function subset(component: EventObservationComponent, indices: readonly number[]): EventObservationComponent {
  return { family: component.family, weighting: component.weighting, members: indices.map(index => component.members[index]), offsets: indices.map(index => component.offsets[index]), windows: indices.map(index => component.windows[index]) };
}

export interface OwnedComponent { proof: StoredOverlap; indices: number[] }

/** Each leg owns one indivisible count. Connect only intersecting possible
 * observation windows, including all sections of a leg that joins components. */
export function supportComponents(component: EventObservationComponent, established: readonly OwnedComponent[] = [], includeSingles = false,
  useObserved = established.length > 0, located = established.length > 0): EventObservationComponent[] {
  const associations = new Map<number, { group: OwnedComponent; member: ObservationAssociation }>();

  for (const group of established) group.indices.forEach((leg, index) => associations.set(leg, { group, member: group.proof.members[index] }));

  const saved = located && component.proof ? new Map(component.proof.members.map(member => [member.activity, member])) : undefined;

  const windows = component.members.flatMap((member, leg) => {
    const evidence = associations.get(leg)?.member ?? saved?.get(member.activity);
    const observed = useObserved ? member.observedBounds ?? evidence?.bounds : undefined;

    return possibleWindows(component, leg, observed, located, useObserved ? evidence?.gaps ?? member.gaps : undefined).map(window => ({ ...window, leg }));
  });

  const groups = partitionWindowIndices(component.members.length, windows, compareExactDecimals, component.weighting === undefined, established.map(group => group.indices));

  return groups.flatMap(indices => {
    if (!includeSingles && indices.length < 2) return [];
    const group = subset(component, indices), established = associations.get(indices[0])?.group;

    if (established?.indices.length === indices.length) group.proof = established.proof;


    return [group];
  });
}

/** Canonical absolute decimal positions compare across different recording
 * origins and fractional scales without projection to an absolute Number. */
export function exactPositionKey(position: ExactDecimal): string {
  if (position.coefficient === BigInt(0)) return '0';
  const digits = String(position.coefficient), canonical = digits.replace(/0+$/, '');

  return `${canonical}e${digits.length - canonical.length - position.scale}`;
}

/** Both reducers retain original evidence only while it is actually available. */
export function hasOriginalSupport(member: EventObservationMember): boolean {
  return member.points !== undefined || member.intervals !== undefined;
}

/** Bounds belong to the eligible source clock, independent of how that
 * source contributes observations or intervals. */
export function validMeasurementBounds(member: EventObservationMember, bounds: RecordingWindow, fingerprint?: string): boolean {
  const support = member.support.length ? member.support : [member.recording], contains = (time: number) => support.some(window => time >= window.start && time <= window.end);

  return !!fingerprint && Number.isFinite(bounds.start) && Number.isFinite(bounds.end) && bounds.end >= bounds.start && bounds.start >= member.recording.start && bounds.end <= member.recording.end &&
    contains(bounds.start) && contains(bounds.end) && (!member.observedBounds || bounds.start === member.observedBounds.start && bounds.end === member.observedBounds.end);
}

/** Pace projections share the same horizontal-speed integral with a
 * narrower eligible contributor set. */
export const horizontalOverlapFamilies = [DataSpeedAvg.type, DataPaceAvg.type, DataSwimPaceAvg.type] as const;

export function relatedOverlapFamilies(family: string): readonly string[] {
  return horizontalOverlapFamilies.some(type => type === family) ? horizontalOverlapFamilies : [family];
}
