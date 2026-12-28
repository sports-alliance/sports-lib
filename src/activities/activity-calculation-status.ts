import type { ActivityInterface } from './activity.interface';
import { readActivityState, type ActivityState } from './activity-calculation-state';
import { calculationEvidence, confirmedPaceExclusions, strokeMeanRecording } from './activity-calculation-evidence';
import { pendingPacePolicy, pacePolicyScorePresent } from './activity-calculation-scoring';
import { recordTimerEvaluationSupport } from './activity-calculation-timing';
import { geographicFamilies } from './activity-movement-ownership';
import { hasExposedOmittedStrokeRateFields, hasUnresolvedStrokeRateSummary } from '../events/utilities/stream-summary-policies';
import { trainingStressScoreEvaluations } from '../events/utilities/tss/tss-evaluation';
import { DataDurabilityEvidence } from '../data/data.durability-evidence';
import { DataThreeDimensionalStrainEvidence } from '../data/data.three-dimensional-strain-evidence';
import { generatedStatOwnership } from '../stats/generated-stat-ownership';
import { currentEdit } from '../streams/recording-edits';

/** Outstanding recording edits, unresolved sources and policy changes can make the current results stale. */
export function staleCalculationState(
  activity: ActivityInterface,
  owner: Pick<ActivityState, 'stale' | 'strokeRateOmittedInputs' | 'strokeRateUnresolvedInputs' |
    'changed' | 'appliedPaceFallbacks' | 'movement'> | undefined
): boolean {
  const journal = currentEdit(), requested = activity.parseOptions?.streams?.smooth?.geographicSmoothing;

  return !!owner?.stale ||
    !!owner?.strokeRateOmittedInputs?.length && hasExposedOmittedStrokeRateFields(activity, owner.strokeRateOmittedInputs, owner.changed, strokeMeanRecording(activity)) ||
    !!owner?.strokeRateUnresolvedInputs?.length && hasUnresolvedStrokeRateSummary(activity, owner.strokeRateUnresolvedInputs, strokeMeanRecording(activity)) ||
    journal?.activity === activity && journal.changes.size > 0 ||
    pendingPacePolicy(activity, owner) && pacePolicyScorePresent(activity) ||
    !!owner?.movement?.policy && geographicFamilies(owner.movement).length > 0 && requested !== undefined && requested !== owner.movement.policy;
}

/** Existing calculation authority needs edit protection even when current.
 * An allocated but dormant owner alone has no authority. */
export function hasCalculatedState(
  activity: ActivityInterface,
  owner: Pick<ActivityState, 'initialized' | 'stale' | 'pendingScoreAttachment'> | undefined = readActivityState(activity)
): boolean {
  return !!(
    owner?.initialized || owner?.stale || owner?.pendingScoreAttachment ||
    generatedStatOwnership(activity)?.size ||
    trainingStressScoreEvaluations.has(activity) ||
    activity.getStat(DataDurabilityEvidence.type) || activity.getStat(DataThreeDimensionalStrainEvidence.type) ||
    calculationEvidence(activity) || confirmedPaceExclusions(activity).length
  );
}

/** An accepted first proof is already associated with the current recording. */
export function recordRetainedEvidenceSupport(activity: ActivityInterface): void {
  const evidence = calculationEvidence(activity);

  if (evidence?.aggregations?.length || evidence?.powerCapacityWitness) recordTimerEvaluationSupport(activity);
  else {
    const owner = readActivityState(activity);

    if (owner && !owner.generatedStreams.size && !hasCalculatedState(activity, owner)) owner.lastTimerSupport = undefined;
  }
}
