import type { ActivityInterface } from '../../activities/activity.interface';
import { calculationEvidence, currentGeneratedAggregation, storeGeneratedAggregation, type NativeAggregationEvidence } from '../../activities/activity-calculation-evidence';
import { pendingAggregationSupport } from '../../activities/activity-editing';
import { DataHeartRate } from '../../data/data.heart-rate';
import { DataHeartRateAvg } from '../../data/data.heart-rate-avg';
import { DataHeartRateMin } from '../../data/data.heart-rate-min';
import { DataHeartRateMax } from '../../data/data.heart-rate-max';
import { isGeneratedStat } from '../../stats/generated-stat-ownership';
import { combineIntegrals, durationEstimate, roundedIntegralMean, type Integral, type NativeMeanIntegral } from './aggregation-integrals';
import { heartRateRecording, heartRateSummary, nativeHeartRateStream, type HeartRateRecording } from './native-heart-rate';
import { eventAggregationEstimate } from './tss/scoring-duration';
import { recordingTimeline } from '../../activities/activity-recording-timeline';
import { isNativeStream, hasNativeRecording } from '../../streams/stream-views';
import { nativeEnvironmentalSummary, nativeMeasurementTiming } from './native-measurement-timing';
import { ENVIRONMENTAL_SUMMARY_POLICIES } from './stream-summary-policies';

interface MeasurementFamily {
  mean: string;
  minimum: string;
  maximum: string;
  rounded: boolean;
  positive: boolean;
  pendingSupport: 'heartRate' | 'observations';
  read: (activity: ActivityInterface) => NativeMeanIntegral | null | undefined;
}

/** Own the same unrounded terms that generated the activity's mean. */
function recordMeanEvidence(activity: ActivityInterface, family: string, source: string, revision: number | undefined, aggregation?: NativeMeanIntegral): void {
  if (!isGeneratedStat(activity, family)) {
    storeGeneratedAggregation(activity, family);

    return;
  }

  if (!aggregation || revision === undefined) return;
  const { integral, weighting } = aggregation;

  storeGeneratedAggregation(activity, family, { family, evidenceVersion: 1, calculationVersion: 1, provenance: 'calculated', validity: 'valid',
    weighting, ...integral, recordings: [{ type: source, revision }] });
}

export function recordHeartRateMeanEvidence(activity: ActivityInterface, recording: HeartRateRecording | null, aggregation?: NativeMeanIntegral): void {
  recordMeanEvidence(activity, DataHeartRateAvg.type, DataHeartRate.type, recording?.recordingRevision, aggregation);
}

function measurementStream(activity: ActivityInterface, type: string) {
  const stream = activity.getAllStreams().find(item => item.type === type);

  return stream && isNativeStream(stream) && hasNativeRecording(stream) ? stream : undefined;
}

export function recordEnvironmentalMeanEvidence(activity: ActivityInterface, summaries: ReadonlyMap<string, { aggregation?: NativeMeanIntegral }>): void {
  for (const policy of ENVIRONMENTAL_SUMMARY_POLICIES) {
    const source = policy.sourceTypes[0], stat = policy.avg!.target.type;

    if (!isGeneratedStat(activity, stat)) {
      storeGeneratedAggregation(activity, stat);

      continue;
    }

    const aggregation = summaries.get(source)?.aggregation, value = activity.getStat<number>(stat)?.getValue();

    if (!aggregation || value === undefined || !matchesMean(aggregation.integral, value, false)) continue;
    const stream = measurementStream(activity, source);

    recordMeanEvidence(activity, stat, source, stream?.getRecordingRevision(), aggregation);
  }
}

function matchesMean(integral: Integral, value: number, rounded: boolean): boolean {
  return rounded ? roundedIntegralMean([integral]) === value :
    integral.numerator / integral.denominator === value || integral.numerator === value * integral.denominator;
}

function eligibleStat(activity: ActivityInterface, family: string, positive: boolean): number | undefined {
  const value = activity.getStat<number>(family)?.getValue();

  return value !== undefined && Number.isFinite(value) && (!positive || value > 0) ? value : undefined;
}

interface MeasurementContribution {
  integral: Integral;
  weighting: NativeAggregationEvidence['weighting'];
}

/** A native count fallback never acquires the leg timer's duration. A complete
 * historical recording can prove its contribution independently of saved evidence. */
function contribution(activity: ActivityInterface, policy: MeasurementFamily, pending: boolean): MeasurementContribution | null | undefined {
  const family = policy.mean, value = activity.getStat<number>(family)?.getValue();
  const generated = isGeneratedStat(activity, family);

  if (value === undefined || !Number.isFinite(value) || policy.positive && (value < 0 || !generated && value === 0)) return;
  const estimate = eventAggregationEstimate(activity);

  if (estimate === null || pending && generated) return null;

  if (generated) {
    const proof = currentGeneratedAggregation(activity, family, calculationEvidence(activity)?.aggregations);

    if (proof === null) return null;

    if (proof) {
      const integral = { numerator: proof.numerator!, denominator: proof.denominator!, exact: proof.exact };

      return matchesMean(integral, value, policy.rounded) ? { integral, weighting: proof.weighting } : null;
    }

    const historical = policy.read(activity);

    if (historical !== undefined) return historical && matchesMean(historical.integral, value, policy.rounded) ? historical : null;
  }

  if (policy.positive && value === 0) return;
  const integral = durationEstimate(value, estimate?.seconds, policy.rounded);

  return integral && estimate ? { integral, weighting: estimate.weighting } : null;
}

/** Combine compatible measured or estimated contributions across sport legs and transitions. */
function aggregateEventMeasurement(activities: readonly ActivityInterface[], policy: MeasurementFamily) {
  const measured: Integral[] = [], counted: Integral[] = [];
  let minimum = Infinity, maximum = -Infinity, unresolved = false, unresolvedMinimum = false, unresolvedMaximum = false;

  for (const activity of activities) {
    const avg = activity.getStat(policy.mean), min = eligibleStat(activity, policy.minimum, policy.positive), max = eligibleStat(activity, policy.maximum, policy.positive);
    const generated = [policy.mean, policy.minimum, policy.maximum].some(type => isGeneratedStat(activity, type));
    const support = generated ? pendingAggregationSupport(activity) : undefined;
    const pending = !!support?.[policy.pendingSupport];

    if (min !== undefined) {
      if (pending && isGeneratedStat(activity, policy.minimum)) unresolvedMinimum = true;
      else minimum = Math.min(minimum, min);
    }

    if (max !== undefined) {
      if (pending && isGeneratedStat(activity, policy.maximum)) unresolvedMaximum = true;
      else maximum = Math.max(maximum, max);
    }

    if (!avg) continue;
    const item = contribution(activity, policy, pending);

    if (item === null) unresolved = true;
    else if (item && item.integral.denominator > 0) (item.weighting === 'sample-count' ? counted : measured).push(item.integral);
  }

  const contributions = measured.length ? measured : counted;
  let mean: number | null = null;

  if (!unresolved) {
    if (policy.rounded) mean = roundedIntegralMean(contributions);
    else {
      const integral = combineIntegrals(contributions);

      if (integral) mean = integral.numerator / integral.denominator;
    }
  }

  return { mean,
    minimum: unresolvedMinimum || !Number.isFinite(minimum) ? null : minimum, maximum: unresolvedMaximum || !Number.isFinite(maximum) ? null : maximum };
}

export function aggregateEventHeartRate(activities: readonly ActivityInterface[]) {
  return aggregateEventMeasurement(activities, {
    mean: DataHeartRateAvg.type, minimum: DataHeartRateMin.type, maximum: DataHeartRateMax.type, rounded: true, positive: true, pendingSupport: 'heartRate',
    read: activity => {
      if (!nativeHeartRateStream(activity)) return;
      const recording = heartRateRecording(activity);

      return recording && heartRateSummary(recording, recording.bounds, true, true).aggregation || null;
    }
  });
}

function environmentalFamily(policy: (typeof ENVIRONMENTAL_SUMMARY_POLICIES)[number]): MeasurementFamily {
  const source = policy.sourceTypes[0];

  return { mean: policy.avg!.target.type, minimum: policy.min!.target.type, maximum: policy.max!.target.type, rounded: false, positive: false, pendingSupport: 'observations',
    read: activity => {
      const stream = measurementStream(activity, source);

      if (!stream) return;
      const bounds = recordingTimeline(activity);

      return nativeEnvironmentalSummary(nativeMeasurementTiming(activity, stream, undefined, undefined, 'midpoint'), bounds, bounds).aggregation ?? null;
    } };
}

export function aggregateEventEnvironment(activities: readonly ActivityInterface[]) {
  return ENVIRONMENTAL_SUMMARY_POLICIES.flatMap(policy => {
    const summary = aggregateEventMeasurement(activities, environmentalFamily(policy));
    const stats = [];

    if (summary.mean !== null) stats.push(new policy.avg!.target(summary.mean));

    if (summary.maximum !== null) stats.push(new policy.max!.target(summary.maximum));

    if (summary.minimum !== null) stats.push(new policy.min!.target(summary.minimum));

    return stats;
  });
}
