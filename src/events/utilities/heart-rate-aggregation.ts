import type { ActivityInterface } from '../../activities/activity.interface';
import { calculationEvidence, currentGeneratedAggregation, storeGeneratedAggregation, type NativeAggregationEvidence } from '../../activities/activity-calculation-evidence';
import { pendingAggregationSupport } from '../../activities/activity-editing';
import { DataHeartRate } from '../../data/data.heart-rate';
import { DataHeartRateAvg } from '../../data/data.heart-rate-avg';
import { DataHeartRateMin } from '../../data/data.heart-rate-min';
import { DataHeartRateMax } from '../../data/data.heart-rate-max';
import { isGeneratedStat } from '../../stats/generated-stat-ownership';
import { durationEstimate, roundedIntegralMean, type Integral } from './aggregation-integrals';
import { heartRateRecording, heartRateSummary, nativeHeartRateStream, type HeartRateRecording } from './native-heart-rate';
import { eventAggregationEstimate } from './tss/scoring-duration';

type HeartRateAggregation = NonNullable<ReturnType<typeof heartRateSummary>['aggregation']>;

/** Own the same unrounded terms that generated the activity's whole-bpm mean. */
export function recordHeartRateMeanEvidence(activity: ActivityInterface, recording: HeartRateRecording | null, aggregation?: HeartRateAggregation): void {
  const family = DataHeartRateAvg.type;

  if (!isGeneratedStat(activity, family)) {
    storeGeneratedAggregation(activity, family);

    return;
  }

  if (!aggregation || recording?.recordingRevision === undefined) return;
  const { integral, weighting } = aggregation;

  storeGeneratedAggregation(activity, family, { family, evidenceVersion: 1, calculationVersion: 1, provenance: 'calculated', validity: 'valid',
    weighting, ...integral, recordings: [{ type: DataHeartRate.type, revision: recording.recordingRevision }] });
}

function positiveStat(activity: ActivityInterface, family: string): number | undefined {
  const value = activity.getStat<number>(family)?.getValue();

  return value !== undefined && Number.isFinite(value) && value > 0 ? value : undefined;
}

interface HeartRateContribution {
  integral: Integral;
  weighting: NativeAggregationEvidence['weighting'];
}

/** A native count fallback never acquires the leg timer's duration. A complete
 * historical recording can prove its contribution independently of saved evidence. */
function contribution(activity: ActivityInterface, pending: boolean): HeartRateContribution | null | undefined {
  const family = DataHeartRateAvg.type, value = activity.getStat<number>(family)?.getValue();
  const generated = isGeneratedStat(activity, family);

  if (value === undefined || !Number.isFinite(value) || value < 0 || !generated && value === 0) return;
  const estimate = eventAggregationEstimate(activity);

  if (estimate === null || pending && generated) return null;

  if (generated) {
    const proof = currentGeneratedAggregation(activity, family, calculationEvidence(activity)?.aggregations);

    if (proof === null) return null;

    if (proof) {
      const integral = { numerator: proof.numerator!, denominator: proof.denominator!, exact: proof.exact };

      return roundedIntegralMean([integral]) === value ? { integral, weighting: proof.weighting } : null;
    }

    if (nativeHeartRateStream(activity)) {
      const recording = heartRateRecording(activity);
      const summary = recording && heartRateSummary(recording, recording.bounds, true, true);

      return summary && summary.roundedAverage === value && summary.aggregation ? summary.aggregation : null;
    }
  }

  if (value === 0) return;
  const integral = durationEstimate(value, estimate?.seconds, true);

  return integral && estimate ? { integral, weighting: estimate.weighting } : null;
}

/** General HR has compatible meaning across sport legs and transitions. */
export function aggregateEventHeartRate(activities: readonly ActivityInterface[]) {
  const measured: Integral[] = [], counted: Integral[] = [];
  let minimum = Infinity, maximum = -Infinity, unresolved = false, unresolvedMinimum = false, unresolvedMaximum = false;

  for (const activity of activities) {
    const avg = activity.getStat(DataHeartRateAvg.type), min = positiveStat(activity, DataHeartRateMin.type), max = positiveStat(activity, DataHeartRateMax.type);
    const generated = [DataHeartRateAvg.type, DataHeartRateMin.type, DataHeartRateMax.type].some(type => isGeneratedStat(activity, type));
    const pending = generated && pendingAggregationSupport(activity).heartRate;

    if (min !== undefined) {
      if (pending && isGeneratedStat(activity, DataHeartRateMin.type)) unresolvedMinimum = true;
      else minimum = Math.min(minimum, min);
    }

    if (max !== undefined) {
      if (pending && isGeneratedStat(activity, DataHeartRateMax.type)) unresolvedMaximum = true;
      else maximum = Math.max(maximum, max);
    }

    if (!avg) continue;
    const item = contribution(activity, pending);

    if (item === null) unresolved = true;
    else if (item && item.integral.denominator > 0) (item.weighting === 'sample-count' ? counted : measured).push(item.integral);
  }

  return { mean: unresolved ? null : roundedIntegralMean(measured.length ? measured : counted),
    minimum: unresolvedMinimum || !Number.isFinite(minimum) ? null : minimum, maximum: unresolvedMaximum || !Number.isFinite(maximum) ? null : maximum };
}
