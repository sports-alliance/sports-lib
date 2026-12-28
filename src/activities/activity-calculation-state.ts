import type { ActivityInterface } from './activity.interface';
import type { AppliedRecordingWindow } from './activity-recording-timeline';
import type { MovementOwnership } from './activity-movement-ownership';
import type { RollingTailEvidence } from './activity-rolling-evidence';
import type { AltitudeSummarySource } from '../events/utilities/native-altitude';
import type { ScoringDuration } from '../events/utilities/tss/scoring-duration';
import type { SampleValidity } from '../streams/native-stream';
import type { RecordingWindow } from '../streams/recording-transform';
import type { TrainingStressScoreMethodType } from '../data/data.training-stress-score-method';
import { journalWeakMap, sharedWeakMap, type EditJournal } from '../streams/recording-edits';

export interface ImportedHeartRateBoundary {
  time?: number;
  index: number;
  independentEligible: boolean;
  closing?: { value: number | null; validity: SampleValidity };
}

export type OmittedBalanceInput = Readonly<RecordingWindow & { type: string }>;

export interface AppliedTimerClock {
  key: string;
  bounds: AppliedRecordingWindow;
  knownBounds: boolean;
}

export type PendingScoreAttachment = {
  field: 'score' | 'method';
  score: number;
  method: TrainingStressScoreMethodType;
  seconds: number;
  nativeMs?: number;
};

export interface ActivityState {
  depth: number;
  tracking: boolean;
  initialized: boolean;
  stale: boolean;
  changed: Set<string>;
  generatedStreams: Set<string>;
  rrHeartRateSelected?: boolean;
  heartRateBoundary?: ImportedHeartRateBoundary;
  lastTimerSupport?: AppliedTimerClock;
  movement?: MovementOwnership;
  summaryOnlySpeed?: true;
  gradeAdjustmentSource?: 'terrain' | 'supplied';
  gradeSummarySource?: string | null;
  altitudeSummarySource?: AltitudeSummarySource;
  powerBalanceSource?: string;
  powerBalanceOmittedInput?: OmittedBalanceInput;
  powerRollingTails?: RollingTailEvidence;
  paceRollingTails?: RollingTailEvidence;
  paceOmittedInputs?: readonly string[];
  strokeRateOmittedInputs?: readonly string[];
  strokeRateUnresolvedInputs?: readonly string[];
  appliedPaceFallbacks?: boolean;
  observedPaceThreshold?: number | null;
  appliedScoringDuration?: ScoringDuration;
  evaluatedScoringDuration?: ScoringDuration & { inputsChanged?: true };
  pendingScoreAttachment?: PendingScoreAttachment;
}

const states = sharedWeakMap<ActivityInterface, ActivityState>('activity-calculation-state');

/** Inspect existing state without creating a calculation owner. */
export function readActivityState(activity: ActivityInterface): ActivityState | undefined {
  return states.get(activity);
}

/** A pending recording change belongs to the current owner, if any. */
export function hasPendingRecordingChange(activity: ActivityInterface, type: string): boolean {
  return states.get(activity)?.changed.has(type) ?? false;
}

/** Whether the current attached stream is owned by library generation. */
export function isGeneratedActivityStream(activity: ActivityInterface, type: string): boolean {
  return states.get(activity)?.generatedStreams.has(type) ?? false;
}

/** Lazily establish the one owner when a calculation or edit requires it. */
export function ensureActivityState(activity: ActivityInterface): ActivityState {
  let value = states.get(activity);

  if (!value) {
    value = { depth: 0, tracking: false, initialized: false, stale: false, changed: new Set(), generatedStreams: new Set() };
    states.set(activity, value);
  }

  return value;
}

/** Capture the association before its mutable owner and sets. A failed edit
 * restores the same references, or removes a first owner created by the edit. */
export function snapshotActivityState(journal: EditJournal, activity: ActivityInterface): void {
  journalWeakMap(states, activity);
  const owner = states.get(activity);

  if (owner) {
    journal.capture(owner);
    journal.capture(owner.changed);
    journal.capture(owner.generatedStreams);
  }
}
