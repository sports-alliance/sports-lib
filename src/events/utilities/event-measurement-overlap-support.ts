import type { ActivityInterface } from '../../activities/activity.interface';
import type { RecordingWindow } from '../../streams/recording-transform';
import { addExact, exactDecimal, type ExactDecimal } from '../../streams/recording-clock';
import type { Integral } from './aggregation-integrals';

/** Shared contributor coordinates and compact proof associations. Numerical
 * reconciliation is independent of event membership and native selection. */
export interface EventObservationMember {
  activity: ActivityInterface;
  integral: Integral;
  basis: string;
  owner: object | undefined;
  origin: ExactDecimal;
  recording: RecordingWindow;
  support: readonly RecordingWindow[];
  fingerprint?: string;
  legacyFingerprint?: string;
  points?: readonly { time: number; value: number }[];
  observedBounds?: RecordingWindow;
  extrema?: { minimum: number; maximum: number };
}

export interface ObservationAssociation {
  basis: string;
  fingerprint?: string;
  bounds?: RecordingWindow;
  individual?: Integral;
}

export interface StoredOverlap {
  family: string;
  members: (ObservationAssociation & { activity: ActivityInterface; owner?: object })[];
  reconciledFingerprint?: string;
  associationFingerprint?: string;
  result: Integral | null;
}

export interface EventObservationComponent {
  family: string;
  members: EventObservationMember[];
  offsets: ExactDecimal[];
  windows: { start: ExactDecimal; end: ExactDecimal }[];
  proof?: StoredOverlap;
}

export function possibleWindows(component: EventObservationComponent, leg: number, observed?: RecordingWindow) {
  const support = component.members[leg].support, offset = component.offsets[leg];

  if (observed) return [{ start: addExact(offset, exactDecimal(observed.start)), end: addExact(offset, exactDecimal(observed.end)) }];

  // An original source can terminate at an active endpoint. A closed window
  // therefore bounds possible observations even when its exact source is omitted.
  return support.length ? support.map(window => ({ start: addExact(offset, exactDecimal(window.start)), end: addExact(offset, exactDecimal(window.end)) })) : [component.windows[leg]];
}

export function subset(component: EventObservationComponent, indices: readonly number[]): EventObservationComponent {
  return { family: component.family, members: indices.map(index => component.members[index]), offsets: indices.map(index => component.offsets[index]), windows: indices.map(index => component.windows[index]) };
}

/** Canonical absolute decimal positions compare across different recording
 * origins and fractional scales without projection to an absolute Number. */
export function exactPositionKey(position: ExactDecimal): string {
  if (position.coefficient === BigInt(0)) return '0';
  const digits = String(position.coefficient), canonical = digits.replace(/0+$/, '');

  return `${canonical}e${digits.length - canonical.length - position.scale}`;
}
