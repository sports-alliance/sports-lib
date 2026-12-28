import type { ActivityInterface } from '../../activities/activity.interface';
import { omittedPaceInputs } from '../../activities/activity-rolling-evidence';
import type { RecordingWindow } from '../../streams/recording-transform';
import { locatedTimerStops } from '../../activities/active-recording-timeline';
import { DataSpeed } from '../../data/data.speed';
import type { NativeMeasurementTiming } from './native-measurement-timing';
import { excludeRunningPaceSupport, hasUnresolvedPaceInputs, prepareRunningPaceSupport, type RunningPaceSupport } from './native-running-pace';
import { normalizeIntervals, unblockedRollingTails, type RollingTailWindow, type RollingNormalization } from './normalized-intervals';
import { gradedRunningSpeed, TssCalculator, type TssCalculationResult } from './tss/tss-calculator';
import { resolvedScoringTiming } from './tss/scoring-duration';
import { meetsCoverageRequirement } from './tss/coverage-comparison';
import type { TrainingStressScoreReason } from './tss/tss-evaluation';

/** Coverage of the union of complete represented running pace windows. */
export interface NativeRunningPaceCoverage {
  /** Distinct elapsed milliseconds represented by complete rolling windows. */
  representedDurationMs: number;
  /** Located active time before confirmed or hypothetical exclusions, in milliseconds. */
  activeDurationMs: number;
  /** Independently resolved full scoring duration in seconds. */
  scoringDurationSeconds: number;
  /** Whether represented support covers at least 90% of both active and scoring duration. */
  meetsMinimum: boolean;
}

interface NativeRunningPaceCandidate {
  result: TssCalculationResult | null;
  reason: TrainingStressScoreReason | null;
  coverage?: NativeRunningPaceCoverage;
  paceEvidence?: { windows: readonly RollingTailWindow[]; inputs: readonly string[] };
}

/** File-first calibration is shared with diagnostics without persisting or exporting it. */
export function nativeRunningPaceThreshold(activity: ActivityInterface): number | null {
  const override = activity.parseOptions?.tss?.overrides?.functionalThresholdPace;

  if (override !== undefined && Number.isFinite(override) && override > 0) return override;
  const threshold = activity.intensityZones.find(zone => zone.type === DataSpeed.type)?.zone5LowerLimit;

  return threshold !== undefined && Number.isFinite(threshold) && threshold > 0 ? threshold : null;
}

export const MINIMUM_RUNNING_PACE_COVERAGE_PERCENT = 90;

/** Resolve one call's pace support and evaluate it with optional uncommitted
 * exclusions. All alternatives share the paired and corrected speed intervals. */
export function prepareNativeRunningPaceCandidate(activity: ActivityInterface, threshold: number | null,
  support: RunningPaceSupport | null): (additionalExclusions?: readonly RecordingWindow[],
    observeRolling?: (rolling: RollingNormalization, coverage: NativeRunningPaceCoverage) => void) => NativeRunningPaceCandidate {
  const unavailable = (): NativeRunningPaceCandidate => ({ result: null, reason: 'missing-pace-inputs' });

  const omitted = omittedPaceInputs(activity);

  if (!support?.eligible || hasUnresolvedPaceInputs(support, omitted)) return unavailable;
  const activeDurationMs = support.timing.activeDurationMs, scoring = resolvedScoringTiming(activity, activeDurationMs);

  if (!(scoring.seconds > 0)) return unavailable;

  const prepared = { ...support, intervals: support.intervals.map(interval => ({ ...interval, sample: {
    ...interval.sample, value: gradedRunningSpeed(interval.sample.value!, interval.grade)
  } })) };

  const activityStops = locatedTimerStops(activity);

  return (additionalExclusions = [], observeRolling) => {
    const { intervals, inheritedStops, inputs } = excludeRunningPaceSupport(prepared, additionalExclusions);
    const stops = [...new Set([...activityStops, ...inheritedStops])].sort((a, b) => a - b);
    const rolling = normalizeIntervals(intervals, stops);
    const meetsMinimum = meetsCoverageRequirement(rolling.representedDurationMs, activeDurationMs, scoring, MINIMUM_RUNNING_PACE_COVERAGE_PERCENT);
    const coverage = { representedDurationMs: rolling.representedDurationMs, activeDurationMs, scoringDurationSeconds: scoring.seconds, meetsMinimum };
    observeRolling?.(rolling, coverage);
    const result = threshold !== null && meetsMinimum ? TssCalculator.calculateNormalizedPaceTss(rolling.value, threshold, scoring.seconds) : null;

    return { result, coverage, reason: threshold === null ? 'missing-pace-inputs' : result === null ? 'calculation-unavailable' : null,
      paceEvidence: result ? { windows: unblockedRollingTails(rolling.tailWindows ?? [], inheritedStops), inputs } : undefined };
  };
}

/** The ordinary calculation owns publication of the resulting score and proof. */
export function nativeRunningPaceCandidate(activity: ActivityInterface, threshold: number | null, speedTiming?: NativeMeasurementTiming, inspect = false): NativeRunningPaceCandidate {
  return prepareNativeRunningPaceCandidate(activity, threshold, prepareRunningPaceSupport(activity, speedTiming, inspect ? { readOnly: true } : undefined))();
}
