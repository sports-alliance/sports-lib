import type { DataInterface } from '../../data/data.interface';
import { ActivityTypes, ActivityTypeGroups, ActivityTypesHelper } from '../../activities/activity.types';
import { activitySummaryStatSource, compatibleActivityMeasurementGroup } from '../../activities/activity.metric-semantics';
import { DataCadenceAvg } from '../../data/data.cadence-avg';
import { DataCadence } from '../../data/data.cadence';
import { DataStrokeRateAvg } from '../../data/data.stroke-rate-avg';
import type { ActivityInterface } from '../../activities/activity.interface';
import { calculationEvidence, currentGeneratedAggregation, storeGeneratedAggregation, strokeMeanRecording, type NativeAggregationEvidence } from '../../activities/activity-calculation-evidence';
import { pendingAggregationSupport } from '../../activities/activity-editing';
import { DataHeartRate } from '../../data/data.heart-rate';
import { DataHeartRateAvg } from '../../data/data.heart-rate-avg';
import { DataHeartRateMin } from '../../data/data.heart-rate-min';
import { DataHeartRateMax } from '../../data/data.heart-rate-max';
import { generatedStatOwnership, isGeneratedStat } from '../../stats/generated-stat-ownership';
import { combineIntegrals, durationEstimate, roundedIntegralMean, type Integral, type NativeMeanIntegral } from './aggregation-integrals';
import { heartRateRecording, heartRateSummary, nativeHeartRateStream, type HeartRateRecording } from './native-heart-rate';
import { eventAggregationEstimate } from './tss/scoring-duration';
import { recordingTimeline } from '../../activities/activity-recording-timeline';
import { isNativeStream, hasNativeRecording } from '../../streams/stream-views';
import { nativeEnvironmentalSummary, nativeForwardAggregation, nativeIntervalSummary, nativeMeasurementTiming } from './native-measurement-timing';
import { ENVIRONMENTAL_SUMMARY_POLICIES, NATIVE_MEAN_SUMMARY_POLICIES, RATE_SUMMARY_POLICIES } from './stream-summary-policies';

interface MeasurementFamily {
  mean: string;
  minimum: string;
  maximum: string;
  rounded: boolean;
  meanEligible?: (value: number) => boolean;
  minimumEligible?: (value: number) => boolean;
  maximumEligible?: (value: number) => boolean;
  acceptRoundedZero?: boolean;
  pendingSupport: 'heartRate' | 'observations' | 'mean';
  group?: (activity: ActivityInterface) => string | undefined;
  read: (activity: ActivityInterface, sourceFamily: string) => NativeMeanIntegral | null | undefined;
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

export function recordNativeMeanEvidence(activity: ActivityInterface, summaries: ReadonlyMap<string, { aggregation?: NativeMeanIntegral }>): void {
  for (const policy of NATIVE_MEAN_SUMMARY_POLICIES) {
    const source = policy.sourceTypes[0], stat = policy.avg!.target.type;

    if (!isGeneratedStat(activity, stat) || generatedStatOwnership(activity)?.get(stat)?.method) {
      storeGeneratedAggregation(activity, stat);

      continue;
    }

    if (stat === DataStrokeRateAvg.type && strokeMeanRecording(activity) === DataCadence.type) continue;
    const aggregation = summaries.get(source)?.aggregation, value = activity.getStat<number>(stat)?.getValue();

    if (!aggregation || value === undefined || !matchesMean(aggregation.integral, value, policy.avg?.transform === Math.round)) continue;
    const stream = measurementStream(activity, source);

    recordMeanEvidence(activity, stat, source, stream?.getRecordingRevision(), aggregation);
  }
}

function matchesMean(integral: Integral, value: number, rounded: boolean): boolean {
  return rounded ? roundedIntegralMean([integral]) === value :
    integral.numerator / integral.denominator === value || integral.numerator === value * integral.denominator;
}

interface MeasurementField {
  value: number;
  source: string;
  generated: boolean;
}

type ChildSummaryViews = ReadonlyMap<ActivityInterface, ReadonlyMap<string, DataInterface>>;

function measurementField(activity: ActivityInterface, family: string, summaries?: ChildSummaryViews): MeasurementField | undefined {
  const stat = summaries ? summaries.get(activity)?.get(family) : activity.getStat(family);
  const value = stat?.getValue();

  if (!stat || !Number.isFinite(value)) return;
  const source = activitySummaryStatSource(activity, family, stat);

  return { value: Number(value), source, generated: isGeneratedStat(activity, source) };
}

function eligibleField(field: MeasurementField | undefined, eligible?: (value: number) => boolean): field is MeasurementField {
  return !!field && (!eligible || eligible(field.value));
}

interface MeasurementContribution {
  integral: Integral;
  weighting: NativeAggregationEvidence['weighting'];
}

/** A native count fallback never acquires the leg timer's duration. A complete
 * historical recording can prove its contribution independently of saved evidence. */
function contribution(activity: ActivityInterface, policy: MeasurementFamily, field: MeasurementField, pending: boolean): MeasurementContribution | null | undefined {
  const { source: family, value, generated } = field;
  const eligible = !policy.meanEligible || policy.meanEligible(value);

  if (!eligible && !(generated && value === 0 && policy.acceptRoundedZero)) return;
  const estimate = eventAggregationEstimate(activity);

  if (estimate === null || pending && generated) return null;

  if (generated && !generatedStatOwnership(activity)?.get(family)?.method) {
    const proof = currentGeneratedAggregation(activity, family, calculationEvidence(activity)?.aggregations);

    if (proof === null) return null;

    if (proof) {
      const integral = { numerator: proof.numerator!, denominator: proof.denominator!, exact: proof.exact };

      return matchesMean(integral, value, policy.rounded) ? { integral, weighting: proof.weighting } : null;
    }

    const historical = policy.read(activity, family);

    if (historical !== undefined) return historical && matchesMean(historical.integral, value, policy.rounded) ? historical : null;
  }

  if (!eligible) return;
  const integral = durationEstimate(value, estimate?.seconds, policy.rounded);

  return integral && estimate ? { integral, weighting: estimate.weighting } : null;
}

/** Combine compatible measured or estimated contributions across sport legs and transitions. */
function aggregateEventMeasurement(activities: readonly ActivityInterface[], policy: MeasurementFamily, summaries?: ChildSummaryViews) {
  const measured: Integral[] = [], counted: Integral[] = [];
  const meanGroups = new Set<string>(), minimumGroups = new Set<string>(), maximumGroups = new Set<string>();
  let minimum = Infinity, maximum = -Infinity, unresolved = false, unresolvedMinimum = false, unresolvedMaximum = false;

  for (const activity of activities) {
    const group = policy.group?.(activity);

    if (policy.group && group === undefined) continue;
    const avg = measurementField(activity, policy.mean, summaries), min = measurementField(activity, policy.minimum, summaries), max = measurementField(activity, policy.maximum, summaries);
    const generated = avg?.generated || min?.generated || max?.generated;
    const support = generated ? pendingAggregationSupport(activity) : undefined;
    const pending = !!support?.[policy.pendingSupport];

    if (eligibleField(min, policy.minimumEligible)) {
      if (group !== undefined) minimumGroups.add(group);

      if (pending && min.generated) unresolvedMinimum = true;
      else minimum = Math.min(minimum, min.value);
    }

    if (eligibleField(max, policy.maximumEligible)) {
      if (group !== undefined) maximumGroups.add(group);

      if (pending && max.generated) unresolvedMaximum = true;
      else maximum = Math.max(maximum, max.value);
    }

    if (!avg) continue;
    const item = contribution(activity, policy, avg, pending);

    if (item === null) unresolved = true;
    else if (item && item.integral.denominator > 0) {
      if (group !== undefined) meanGroups.add(group);
      (item.weighting === 'sample-count' ? counted : measured).push(item.integral);
    }
  }

  const contributions = measured.length ? measured : counted;
  let mean: number | null = null;

  if (!unresolved && meanGroups.size <= 1) {
    if (policy.rounded) mean = roundedIntegralMean(contributions);
    else {
      const integral = combineIntegrals(contributions);

      if (integral) mean = integral.numerator / integral.denominator;
    }
  }

  return { mean,
    minimum: unresolvedMinimum || minimumGroups.size > 1 || !Number.isFinite(minimum) ? null : minimum,
    maximum: unresolvedMaximum || maximumGroups.size > 1 || !Number.isFinite(maximum) ? null : maximum };
}

export function aggregateEventHeartRate(activities: readonly ActivityInterface[]) {
  return aggregateEventMeasurement(activities, {
    mean: DataHeartRateAvg.type, minimum: DataHeartRateMin.type, maximum: DataHeartRateMax.type, rounded: true, acceptRoundedZero: true, pendingSupport: 'heartRate',
    meanEligible: value => value > 0, minimumEligible: value => value > 0, maximumEligible: value => value > 0,
    read: activity => {
      if (!nativeHeartRateStream(activity)) return;
      const recording = heartRateRecording(activity);

      return recording && heartRateSummary(recording, recording.bounds, true, true).aggregation || null;
    }
  });
}

function environmentalFamily(policy: (typeof ENVIRONMENTAL_SUMMARY_POLICIES)[number]): MeasurementFamily {
  const source = policy.sourceTypes[0];

  return { mean: policy.avg!.target.type, minimum: policy.min!.target.type, maximum: policy.max!.target.type, rounded: false, pendingSupport: 'observations',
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

function cadenceGroup(activity: ActivityInterface): string | undefined {
  if (activity.type === ActivityTypes.Transition) return;
  const group = compatibleActivityMeasurementGroup(activity.type);

  if (group === ActivityTypeGroups.RunningGroup || group === ActivityTypeGroups.CyclingGroup || group === ActivityTypeGroups.WalkingGroup) return group;

  return activity.type;
}

function strokeGroup(activity: ActivityInterface): string | undefined {
  if (activity.type === ActivityTypes.Transition) return;

  if (!ActivityTypesHelper.usesStrokeRate(activity.type)) return activity.type;

  if (ActivityTypesHelper.getActivityGroupForActivityType(activity.type) === ActivityTypeGroups.SwimmingGroup) return ActivityTypeGroups.SwimmingGroup;

  if ([ActivityTypes.Rowing, ActivityTypes.IndoorRowing, ActivityTypes.VirtualRowing].includes(activity.type)) return ActivityTypes.Rowing;

  return ActivityTypes.Paddling;
}

function rateFamily(policy: (typeof RATE_SUMMARY_POLICIES)[number]): MeasurementFamily {
  const mean = policy.avg!.target.type;
  const group = mean === DataCadenceAvg.type ? cadenceGroup : mean === DataStrokeRateAvg.type ? strokeGroup : undefined;

  return { mean, minimum: policy.min!.target.type, maximum: policy.max!.target.type, rounded: policy.avg?.transform === Math.round,
    meanEligible: policy.avg?.isValueValid, minimumEligible: policy.min?.isValueValid, maximumEligible: policy.max?.isValueValid,
    acceptRoundedZero: true, pendingSupport: 'mean', group,
    read: (activity, sourceFamily) => {
      const actual = RATE_SUMMARY_POLICIES.find(candidate => candidate.avg?.target.type === sourceFamily);

      if (!actual) return;
      const stream = measurementStream(activity, actual.sourceTypes[0]);

      if (!stream) return;
      const bounds = recordingTimeline(activity), rounded = actual.avg?.transform === Math.round;
      const timing = nativeMeasurementTiming(activity, stream);
      const summary = nativeIntervalSummary(timing.intervals, bounds, actual.avg?.isValueValid, rounded, true);

      return nativeForwardAggregation(summary, rounded) ?? null;
    } };
}

/** Single-leg event copies keep the original authority and apply the same transition eligibility. */
export function eligibleEventRateStat(activity: ActivityInterface, type: string): boolean {
  if (activity.type !== ActivityTypes.Transition) return true;

  return !RATE_SUMMARY_POLICIES.some(policy => (policy.avg?.target.type === DataCadenceAvg.type || policy.avg?.target.type === DataStrokeRateAvg.type) &&
    [...policy.sourceTypes, policy.avg?.target.type, policy.min?.target.type, policy.max?.target.type].includes(type));
}

export function aggregateEventRates(activities: readonly ActivityInterface[], summaries: ChildSummaryViews) {
  return RATE_SUMMARY_POLICIES.flatMap(policy => {
    const summary = aggregateEventMeasurement(activities, rateFamily(policy), summaries);
    const stats = [];

    if (summary.mean !== null) stats.push(new policy.avg!.target(summary.mean));

    if (summary.maximum !== null) stats.push(new policy.max!.target(summary.maximum));

    if (summary.minimum !== null) stats.push(new policy.min!.target(summary.minimum));

    return stats;
  });
}
