import type { ActivityInterface } from '../../activities/activity.interface';
import { hasPendingScoringDuration, hasStaleCalculations, isActivityEditPending } from '../../activities/activity-editing';
import { appliedCalculationTiming, hasPendingTimerSupport } from '../../activities/activity-calculation-timing';
import { recordingTimeline } from '../../activities/activity-recording-timeline';
import { DataTrainingStressScore } from '../../data/data.training-stress-score';
import { DataTrainingStressScoreMethod, TrainingStressScoreMethod, type TrainingStressScoreMethodType } from '../../data/data.training-stress-score-method';
import { generatedTrainingStressStatus, importedTrainingStressScore, isGeneratedStat } from '../../stats/generated-stat-ownership';
import { millisecondsFromSeconds } from '../../streams/recording-clock';
import { inspectTrainingStressScore } from './activity.utilities';
import { paceExclusionsWithin } from './native-running-pace';
import { MINIMUM_RUNNING_PACE_COVERAGE_PERCENT } from './native-running-pace-score';
import { resolvedScoringTiming } from './tss/scoring-duration';
import type { TrainingStressScoreEvaluation, TrainingStressScoreEvaluations, TrainingStressScoreHrAlgorithm, TrainingStressScorePreference, TrainingStressScoreReason } from './tss/tss-evaluation';
import type { DiagnosticTimingRange } from './activity-timing-diagnostics';
import type { PowerIntervals } from './power-intervals';
import type { NativeMeasurementTiming } from './native-measurement-timing';

/** Request-local original support already prepared by another diagnostic section. */
export interface ScoringDiagnosticPreparation {
  power?: PowerIntervals;
  speedTiming?: NativeMeasurementTiming;
}

/** How the ordinary score reader resolves the requested activity state. */
export type ScoringEvaluationSource = 'current' | 'cached' | 'imported' | 'unavailable';

/** An independent calibration is available or missing; null means that its method is ineligible for this sport. */
export interface ScoringCalibrationAvailability {
  readonly powerThreshold: boolean | null;
  readonly thresholdHeartRate: boolean | null;
  readonly banisterHeartRate: boolean | null;
  readonly heartRateReason: TrainingStressScoreReason | null;
  readonly runningThreshold: boolean | null;
  readonly swimThreshold: boolean | null;
  readonly metBodyMass: boolean | null;
  readonly metThresholdOverride: boolean | null;
}

/** Current eligible coverage rules, independent of any previous applied score. */
export interface ScoringCoveragePolicies {
  /** Computed power needs the minimum across both located active and resolved scoring duration. */
  readonly power: { readonly kind: 'supported-measurement' | 'reported-normalized-power'; readonly minimumPercent: number | null } | null;
  readonly heartRate: 'observed-intervals' | null;
  /** Only the union of complete rolling windows represents pace scoring coverage. */
  readonly runningPace: { readonly kind: 'representative-rolling'; readonly minimumPercent: number } | null;
  readonly swimPace: 'swim-average' | null;
  readonly met: 'duration-estimate' | null;
}

/** Detached evaluation, including ordinary eligibility and fallback reasons. */
export type DiagnosticScoreEvaluation = Readonly<Omit<TrainingStressScoreEvaluation, 'reasons'>> & {
  readonly reasons: readonly TrainingStressScoreReason[];
};

export interface DiagnosticScoreEvaluations {
  readonly version: 1;
  readonly automatic: DiagnosticScoreEvaluation;
  readonly hr: DiagnosticScoreEvaluation;
  readonly met: DiagnosticScoreEvaluation;
  readonly swimPace?: DiagnosticScoreEvaluation;
  readonly runningPace?: DiagnosticScoreEvaluation;
}

/** Provenance of a saved score, distinct from the evaluation of currently available inputs. */
export interface AppliedScoreDiagnostics {
  readonly score: number | null;
  readonly method: TrainingStressScoreMethodType | null;
  readonly provenance: 'imported' | 'calculated' | null;
  readonly estimateStatus: 'estimated' | 'calculated' | 'historical-unknown' | 'imported' | null;
  readonly hrAlgorithm: TrainingStressScoreHrAlgorithm | null;
  readonly coveragePolicy: 'supported-measurement' | 'reported-normalized-power' | 'observed-intervals' | 'representative-rolling' | 'swim-average' | 'duration-estimate' | 'historical-unknown' | null;
  /** The previous applied duration, null if no actual clock association was retained. */
  readonly scoringDurationMs: number | null;
}

/** Read-only scoring provenance, current evaluation and applicable input policies. */
export interface ActivityScoringDiagnostics {
  readonly source: ScoringEvaluationSource;
  readonly evaluations: DiagnosticScoreEvaluations;
  readonly applied: AppliedScoreDiagnostics;
  readonly calibration: ScoringCalibrationAvailability;
  readonly coveragePolicies: ScoringCoveragePolicies;
  /** Requested alternatives resolved through the ordinary automatic fallback. */
  readonly fallbackPreferences: readonly TrainingStressScorePreference[];
  readonly confirmedPaceExclusions: readonly DiagnosticTimingRange[];
  readonly scoringDurationMs: number;
  readonly stale: boolean;
  readonly pendingTiming: boolean;
  readonly pendingEdit: boolean;
}

const scoringReasons: Record<TrainingStressScoreReason, true> = {
  'imported-score': true,
  'unsupported-sport': true,
  'missing-hr-calibration': true,
  'threshold-hr-fallback': true,
  'requested-hr-algorithm-unavailable': true,
  'invalid-hr-calibration': true,
  'ambiguous-hr-calibration': true,
  'missing-hr-samples': true,
  'missing-met-inputs': true,
  'missing-power-inputs': true,
  'missing-pace-inputs': true,
  'missing-swim-threshold': true,
  'calculation-unavailable': true
};

/** Cached evaluations are returned to consumers by the ordinary getter. Copy
 * only the declared diagnostic primitives, never their application extensions. */
function copyEvaluations(source: TrainingStressScoreEvaluations): DiagnosticScoreEvaluations {
  const allowedReasons = Object.keys(scoringReasons), allowedMethods = Object.values(TrainingStressScoreMethod);
  const preferences: readonly TrainingStressScorePreference[] = ['AUTOMATIC', 'HR', 'MET', 'SWIM_PACE', 'RUNNING_PACE'];
  const has = (target: TrainingStressScoreEvaluation | TrainingStressScoreEvaluations, key: 'hrAlgorithm' | 'swimPace' | 'runningPace') => Object.prototype.hasOwnProperty.call(target, key);

  const copy = (evaluation: TrainingStressScoreEvaluation, expected: TrainingStressScorePreference): DiagnosticScoreEvaluation => {
    const { preference, score, method, estimated, provenance, hrAlgorithm } = evaluation;
    const reasons: TrainingStressScoreReason[] = [];

    if (Array.isArray(evaluation.reasons)) for (let index = 0; index < evaluation.reasons.length; index++) {
      const reason = evaluation.reasons[index];

      if (allowedReasons.includes(reason)) reasons.push(reason);
    }

    return { preference: preferences.includes(preference) ? preference : expected,
      score: score !== null && Number.isFinite(score) ? score : null,
      method: method !== null && allowedMethods.includes(method) ? method : null,
      estimated: estimated === true, provenance: provenance === 'imported' || provenance === 'calculated' ? provenance : null, reasons,
      ...(has(evaluation, 'hrAlgorithm') && (hrAlgorithm === undefined || hrAlgorithm === 'BANISTER' || hrAlgorithm === 'THRESHOLD') && { hrAlgorithm }) };
  };

  return { version: 1, automatic: copy(source.automatic, 'AUTOMATIC'), hr: copy(source.hr, 'HR'), met: copy(source.met, 'MET'),
    ...(has(source, 'swimPace') && { swimPace: source.swimPace ? copy(source.swimPace, 'SWIM_PACE') : undefined }),
    ...(has(source, 'runningPace') && { runningPace: source.runningPace ? copy(source.runningPace, 'RUNNING_PACE') : undefined }) };
}

function appliedScore(activity: ActivityInterface): AppliedScoreDiagnostics {
  const imported = importedTrainingStressScore(activity);

  if (imported !== undefined) return { score: imported, method: 'IMPORTED', provenance: 'imported', estimateStatus: 'imported', hrAlgorithm: null, coveragePolicy: null, scoringDurationMs: null };
  const value = activity.getStat<number>(DataTrainingStressScore.type)?.getValue();
  const rawMethod = activity.getStat(DataTrainingStressScoreMethod.type)?.getValue();
  const method = Object.values(TrainingStressScoreMethod).find(candidate => candidate === rawMethod) ?? null;
  const score = value !== undefined && Number.isFinite(value) && value >= 0 ? value : null;
  const status = generatedTrainingStressStatus(activity);
  const generated = isGeneratedStat(activity, DataTrainingStressScore.type);
  const calculated = score !== null && (status !== undefined || generated || method !== null);

  const estimateStatus = !calculated ? null : status ? status.estimated ? 'estimated' : 'calculated' :
    generated && method === 'MET' ? 'estimated' : generated && (method === 'PACE' || method === 'SWIM_PACE') ? 'calculated' : 'historical-unknown';

  const coveragePolicy = !calculated ? null : method === 'HR' ? 'observed-intervals' : method === 'PACE' ? 'representative-rolling' :
    method === 'SWIM_PACE' ? 'swim-average' : method === 'MET' ? 'duration-estimate' :
      method === 'POWER' && status?.method === 'POWER' ? status.estimated ? 'supported-measurement' : status.powerCoverage ?? 'historical-unknown' : 'historical-unknown';

  return { score, method: score === null ? null : method, provenance: calculated ? 'calculated' : null, estimateStatus,
    hrAlgorithm: status?.method === 'HR' ? status.estimated ? 'THRESHOLD' : 'BANISTER' : null, coveragePolicy,
    scoringDurationMs: calculated ? appliedCalculationTiming(activity).scoringDurationMs : null };
}

function fallbacks(evaluations: DiagnosticScoreEvaluations): TrainingStressScorePreference[] {
  const result: TrainingStressScorePreference[] = [];
  const { hr, met, swimPace, runningPace } = evaluations;

  if (hr.provenance === 'calculated' && hr.method !== 'HR') result.push(hr.preference);

  if (met.provenance === 'calculated' && met.method !== 'MET') result.push(met.preference);

  if (swimPace?.provenance === 'calculated' && swimPace.method !== 'SWIM_PACE') result.push(swimPace.preference);

  if (runningPace?.provenance === 'calculated' && runningPace.method !== 'PACE') result.push(runningPace.preference);

  return result;
}

export function activityScoringDiagnostics(activity: ActivityInterface, prepared?: ScoringDiagnosticPreparation): ActivityScoringDiagnostics {
  const inspected = inspectTrainingStressScore(activity, prepared), evaluations = copyEvaluations(inspected.evaluations);
  const { calibration, computedPower, minimumPowerCoveragePercent, source } = inspected;
  const scoring = resolvedScoringTiming(activity), stale = hasStaleCalculations(activity);

  const coveragePolicies: ScoringCoveragePolicies = {
    power: calibration.powerThreshold === null ? null : computedPower ? { kind: 'supported-measurement', minimumPercent: minimumPowerCoveragePercent } : { kind: 'reported-normalized-power', minimumPercent: null },
    heartRate: calibration.thresholdHeartRate === null ? null : 'observed-intervals',
    runningPace: calibration.runningThreshold === null ? null : { kind: 'representative-rolling', minimumPercent: MINIMUM_RUNNING_PACE_COVERAGE_PERCENT },
    swimPace: calibration.swimThreshold === null ? null : 'swim-average',
    met: calibration.metBodyMass === null ? null : 'duration-estimate'
  };

  return { source, calibration, coveragePolicies, evaluations, applied: appliedScore(activity), fallbackPreferences: fallbacks(evaluations),
    confirmedPaceExclusions: coveragePolicies.runningPace ? paceExclusionsWithin(activity, recordingTimeline(activity)) : [],
    scoringDurationMs: scoring.nativeMs ?? millisecondsFromSeconds(scoring.seconds), stale,
    pendingTiming: hasPendingTimerSupport(activity) || hasPendingScoringDuration(activity), pendingEdit: isActivityEditPending(activity) };
}
