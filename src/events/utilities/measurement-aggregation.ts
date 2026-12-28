import { requireJSONArray } from '../../streams/recording-json';
import { createActivitySpeedDerivedStat, eventPaceGroup, eventPaceScope, eventPaceScopeMatches, eventPaceStats, hasInvalidSpeedDerivedSource, isHorizontalSpeedSummary, validHorizontalSpeed, type EventPaceScope } from '../../stats/speed-derived-stats';
import { effortPaceSummaryUnitTypes, summaryUnitConversion, validSummaryUnitSource } from '../../activities/activity-movement-families';
import { DataEffortPace } from '../../data/data.effort-pace';
import { DataFeeling } from '../../data/data.feeling';
import { DataRPE } from '../../data/data.rpe';
import { DataSpeed } from '../../data/data.speed';
import { DataDistance } from '../../data/data.distance';
import { DataGNSSDistance } from '../../data/data.gnss-distance';
import { DataGradeAdjustedSpeed } from '../../data/data.grade-adjusted-speed';
import { DataAltitude } from '../../data/data.altitude';
import { DataAltitudeAvg } from '../../data/data.altitude-avg';
import { DataAltitudeSmooth } from '../../data/data.altitude-smooth';
import { DynamicDataLoader } from '../../data/data.store';
import type { DataInterface } from '../../data/data.interface';
import { ActivityTypes, ActivityTypeGroups, ActivityTypesHelper } from '../../activities/activity.types';
import { activitySummaryStats, activitySummaryStatSource, compatibleActivityMeasurementGroup } from '../../activities/activity.metric-semantics';
import { DataCadenceAvg } from '../../data/data.cadence-avg';
import { DataCadence } from '../../data/data.cadence';
import { DataStrokeRate } from '../../data/data.stroke-rate';
import { DataStrokeRateAvg } from '../../data/data.stroke-rate-avg';
import type { ActivityInterface } from '../../activities/activity.interface';
import { aggregationEvidenceEntries, calculationEvidence, currentGeneratedAggregation, calculatedAltitudeEvidence, generatedAltitudeEvidence, hasAggregationEvidenceCapacity, reserveSelectionEvidence, altitudeMeanSourceAssociation, storeAltitudeMeanSourceAssociation, type AltitudeMeanSourceAssociation, storeGeneratedAggregation, strokeMeanRecording, nativeAggregationSource, unknownAltitudeMeanEvidence, type NativeAggregationEvidence, type EvidenceRecordingRevision } from '../../activities/activity-calculation-evidence';
import { pendingAggregationSupport, pendingEventRecordingWindow, pendingRecordingChanges, gradeSummarySourceForCalculation, currentAltitudeSummarySource, isGeneratedActivityStream, counterMovementSource, ownsGeographicOutput } from '../../activities/activity-editing';
import { activeRecordingSegments, activityTimerSupportKey, continuousCoverage, readAppliedTimerSupport, recordingSupportKey, retainedTimerEndpoints } from '../../activities/active-recording-timeline';
import type { RecordingWindow } from '../../streams/recording-transform';
import { DataHeartRate } from '../../data/data.heart-rate';
import { DataHeartRateAvg } from '../../data/data.heart-rate-avg';
import { DataHeartRateMin } from '../../data/data.heart-rate-min';
import { DataHeartRateMax } from '../../data/data.heart-rate-max';
import { generatedStatOwnership, isGeneratedStat } from '../../stats/generated-stat-ownership';
import type { IntegralRounding } from './compensated-sum';
import { durationEstimate, exactTerms, matchesIntegralMean, roundedIntegralMean, sameIntegral, unroundedIntegralMean, type Integral, type NativeMeanIntegral } from './aggregation-integrals';
import { heartRateRecording, heartRateSummary, nativeHeartRateStream, type HeartRateRecording } from './native-heart-rate';
import { capturePowerOverlapMembers, eligibleEventPowerValue, isEventPowerSummary, powerOverlapComponents, powerOverlapFamilies } from './power-aggregation';
import { eventAggregationEstimate } from './tss/scoring-duration';
import { recordingTimeline } from '../../activities/activity-recording-timeline';
import { isNativeStream, hasNativeRecording } from '../../streams/stream-views';
import { nativeEnvironmentalSummary, nativeForwardAggregation, nativeIntervalSummary, nativeMeasurementTiming, type NativeMeasurementTiming } from './native-measurement-timing';
import { ALTITUDE_SUMMARY_POLICY, ENVIRONMENTAL_SUMMARY_POLICIES, EVENT_OBSERVATION_SUMMARY_POLICIES, GRADE_SUMMARY_POLICY, NATIVE_MEAN_SUMMARY_POLICIES, RATE_SUMMARY_POLICIES, SPEED_SUMMARY_POLICIES, STREAM_SUMMARY_FAMILY_POLICIES, nativeObservationAggregation, streamSummaryTargets } from './stream-summary-policies';

import { altitudeSummarySourceInputs, altitudeSummaryWithin, replayAltitudeProfile, type NativeAltitudeProfile, type AltitudeSummarySource, type AltitudeMeanProfile } from './native-altitude';
import { CapacityFingerprint } from './capacity-fingerprint';
import { reconcilePlaceableContributions, observationComponents, observationFingerprints, hasRetainedObservationOverlaps, hasRetainedObservationMembers, retainedObservationActivities, reconcileObservationContributions, restoreObservationOverlaps, serializeObservationOverlaps, type EventObservationComponent, type EventObservationMember, type MeasurementOverlapPlacement } from './event-observation-overlap';
import type { EventInterface } from '../event.interface';
import type { EventObservationOverlapJSON } from '../event.json.interface';
import { activeObservation } from './native-measurement-support';
import { groupOverlappingLegs, overlappingEventLegs, pendingEventLegGroups, possibleReportedMeasurementSupport, type ExactWindow } from './event-recording-timing';
import { addExact, decimalNumber, exactDecimal, exactRecordingDifference } from '../../streams/recording-clock';
import { measurementIntervalFingerprints, locatedIntervalMember } from './event-interval-reconciliation';
import { nativeDistanceRecording } from './native-movement';
import { nativeDistanceWithin } from './native-movement-intervals';
import { nativeMovementStream } from './native-movement-clock';
import { horizontalOverlapFamilies, overlapRecordingPlacement, type EventMeasurementInterval } from './event-measurement-overlap-support';

interface MeanRecordingClock {
  active: readonly RecordingWindow[];
  bounds: RecordingWindow;
  endpoints: ReadonlySet<number>;
}

export interface MeasurementFamily {
  mean: string;
  minimum?: string;
  maximum?: string;
  rounding?: IntegralRounding;
  meanEligible?: (value: number) => boolean;
  minimumEligible?: (value: number) => boolean;
  maximumEligible?: (value: number) => boolean;
  infiniteMaximum?: boolean;
  acceptRoundedZero?: boolean;
  pendingSupport: 'heartRate' | 'observations' | 'points' | 'mean';
  preferCounts?: boolean;
  group?: (activity: ActivityInterface) => string | undefined;
  recording?: (activity: ActivityInterface) => string | undefined;
  observationPolicy?: SummaryPolicy;
  intervalSupport?: true;
  pairedSupport?: true;
  overlapFamily?: string;
  read: (activity: ActivityInterface, sourceFamily: string, clock?: MeanRecordingClock, prepared?: Map<string, NativeMeasurementTiming>, visitInterval?: (interval: EventMeasurementInterval) => void, visitObservation?: (time: number, value: number) => void) => NativeMeanIntegral | null | undefined;
}

/** Own the same unrounded terms that generated the activity's mean. */
function recordMeanEvidence(activity: ActivityInterface, family: string, recordings: readonly EvidenceRecordingRevision[] | undefined, aggregation?: NativeMeanIntegral, bounds?: RecordingWindow, altitudeProfile?: AltitudeMeanProfile): boolean {
  if (!isGeneratedStat(activity, family)) {
    return storeGeneratedAggregation(activity, family);
  }

  if (!aggregation || !recordings?.length) return false;
  const { integral, weighting } = aggregation;

  return storeGeneratedAggregation(activity, family, { family, evidenceVersion: 1, calculationVersion: 1, provenance: 'calculated', validity: 'valid',
    weighting, ...integral, recordings, ...(altitudeProfile !== undefined && { altitudeProfile }) }, bounds);
}

export function recordHeartRateMeanEvidence(activity: ActivityInterface, recording: HeartRateRecording | null, aggregation?: NativeMeanIntegral): void {
  const revision = recording?.recordingRevision;
  recordMeanEvidence(activity, DataHeartRateAvg.type, revision !== undefined ? [{ type: DataHeartRate.type, revision }] : undefined, aggregation);
}

function measurementStream(activity: ActivityInterface, type: string, allowGrid = false) {
  const stream = activity.getAllStreams().find(item => item.type === type);

  return stream && isNativeStream(stream) && (allowGrid || hasNativeRecording(stream)) ? stream : undefined;
}

export function recordNativeMeanEvidence(activity: ActivityInterface, summaries: ReadonlyMap<string, { aggregation?: NativeMeanIntegral }>, gradeGenerated = false): void {
  for (const policy of NATIVE_MEAN_SUMMARY_POLICIES) {
    if (policy === ALTITUDE_SUMMARY_POLICY) continue;
    const source = policy.sourceTypes.find(type => summaries.has(type)) ?? policy.sourceTypes[0], stat = policy.avg!.target.type;

    if (!isGeneratedStat(activity, stat) || generatedStatOwnership(activity)?.get(stat)?.method) {
      storeGeneratedAggregation(activity, stat);

      continue;
    }

    if (stat === DataStrokeRateAvg.type && strokeMeanRecording(activity) === DataCadence.type) continue;

    // A surviving grade field is not regenerated merely because a different
    // attached recording has an equal mean. Earlier complete sources can still
    // establish a missing proof when their actual precedence is available.
    if (policy === GRADE_SUMMARY_POLICY && !gradeGenerated) {
      if (gradeSummarySourceForCalculation(activity) !== source) continue;
    }

    const aggregation = summaries.get(source)?.aggregation, value = activity.getStat<number>(stat)?.getValue();

    if (SPEED_SUMMARY_POLICIES.includes(policy) && value !== undefined && value < 0) {
      storeGeneratedAggregation(activity, stat);

      continue;
    }

    if (!aggregation || value === undefined || !matchesIntegralMean(aggregation.integral, value, policy.avg?.transform === Math.round)) continue;
    const stream = measurementStream(activity, source, policy.eventObservation !== undefined);

    recordMeanEvidence(activity, stat, stream ? [{ type: source, revision: stream.getRecordingRevision() }] : undefined, aggregation);
  }
}

/** Capture the actual observed heights, without preparing the profile again. */
export function recordAltitudeMeanEvidence(activity: ActivityInterface, altitude: NativeAltitudeProfile | undefined, aggregation: NativeMeanIntegral | undefined, generated: boolean): void {
  if (!isGeneratedStat(activity, DataAltitudeAvg.type)) {
    storeGeneratedAggregation(activity, DataAltitudeAvg.type);
    storeAltitudeMeanSourceAssociation(activity);
  } else if (generated && !recordMeanEvidence(activity, DataAltitudeAvg.type, altitude?.recordings, aggregation, undefined, altitude?.summarySource ?? 'raw')) {
    storeGeneratedAggregation(activity, DataAltitudeAvg.type);
    storeAltitudeMeanSourceAssociation(activity, !hasAggregationEvidenceCapacity(activity) && altitude?.recordings?.length && aggregation ?
      { altitudeProfile: altitude.summarySource ?? 'raw', recordings: altitude.recordings } : undefined);
  }
}

interface MeasurementField {
  value: number;
  source: string;
  generated: boolean;
}

type ChildSummaryViews = ReadonlyMap<ActivityInterface, ReadonlyMap<string, DataInterface>>;

type PreparedAggregationSupport = Map<ActivityInterface, ReturnType<typeof pendingAggregationSupport>>;

function measurementField(activity: ActivityInterface, family: string | undefined, summaries?: ChildSummaryViews, positiveInfinity = false): MeasurementField | undefined {
  if (!family) return;
  const stat = summaries ? summaries.get(activity)?.get(family) : activity.getStat(family);
  const value = stat?.getValue();

  if (!stat || !Number.isFinite(value) && !(positiveInfinity && value === Infinity)) return;
  const source = activitySummaryStatSource(activity, family, stat);

  return { value: Number(value), source, generated: isGeneratedStat(activity, source) };
}

function eligibleField(field: MeasurementField | undefined, eligible?: (value: number) => boolean): field is MeasurementField {
  return !!field && (!eligible || eligible(field.value));
}

export interface MeasurementContribution {
  integral: Integral;
  weighting: NativeAggregationEvidence['weighting'];
}

interface MeasurementInput {
  activity: ActivityInterface;
  field: MeasurementField;
  integral: Integral;
  clock?: MeanRecordingClock;
  priorTimer?: string;
}

/** A native count fallback never acquires the leg timer's duration. A complete
 * historical recording can prove its contribution independently of saved evidence. */
function contribution(activity: ActivityInterface, policy: MeasurementFamily, field: MeasurementField, pending: boolean, applied?: MeanRecordingClock, proofs?: readonly NativeAggregationEvidence[]): MeasurementContribution | null | undefined {
  const { source: family, value, generated } = field;
  const eligible = !policy.meanEligible || policy.meanEligible(value);

  if (!eligible && !(generated && value === 0 && policy.acceptRoundedZero)) return;
  const estimate = applied ? undefined : eventAggregationEstimate(activity);

  if (estimate === null || pending && generated && !applied) return null;

  if (generated && !generatedStatOwnership(activity)?.get(family)?.method) {
    const proof = currentGeneratedAggregation(activity, family, proofs ?? aggregationEvidenceEntries(calculationEvidence(activity)));

    if (proof === null) return null;

    if (proof?.validity === 'valid' && (family !== DataAltitudeAvg.type || proof.altitudeProfile !== undefined)) {
      const integral = { numerator: proof.numerator!, denominator: proof.denominator!, exact: proof.exact };

      return matchesIntegralMean(integral, value, policy.rounding === 'nearest') ? { integral, weighting: proof.weighting } : null;
    }

    if (!proof) {
      if (applied && policy.observationPolicy && pendingRecordingChanges(activity).has(policy.observationPolicy.sourceTypes[0])) return null;
      const historical = policy.read(activity, family, applied);

      if (historical !== undefined) return historical && matchesIntegralMean(historical.integral, value, policy.rounding === 'nearest') ? historical : null;
    }
  }

  if (!eligible || applied) return;
  const integral = durationEstimate(value, estimate?.seconds, policy.rounding !== undefined);

  return integral && estimate ? { integral, weighting: estimate.weighting } : null;
}

export interface MeasurementSummary {
  mean: number | null;
  minimum: number | null;
  maximum: number | null;
}

interface WeightedMeasurement extends MeasurementInput {
  weighting: MeasurementContribution['weighting'];
}

export interface MeasurementAccumulator {
  measured: WeightedMeasurement[];
  counted: MeasurementInput[];
  meanGroups: Set<string>;
  minimumGroups: Set<string>;
  maximumGroups: Set<string>;
  minimum: number;
  maximum: number;
  unresolved: boolean;
  unresolvedCount?: number;
  pendingCount?: number;
  unresolvedMinimum: boolean;
  unresolvedMaximum: boolean;
}

/** Each leg's evidence is read once, even when general speed and an eligible
 * sport-specific pace use the same contribution. */
function aggregateEventMeasurements(activities: readonly ActivityInterface[], policy: MeasurementFamily, groups: readonly MeasurementFamily['group'][],
  summaries?: ChildSummaryViews, prepared?: PreparedAggregationSupport, event?: EventInterface, placement?: MeasurementOverlapPlacement, familyKeys?: readonly string[]): MeasurementSummary[] {
  const results: MeasurementAccumulator[] = groups.map(() => ({ measured: [], counted: [], meanGroups: new Set<string>(), minimumGroups: new Set<string>(), maximumGroups: new Set<string>(),
    minimum: Infinity, maximum: -Infinity, unresolved: false, unresolvedMinimum: false, unresolvedMaximum: false }));

  for (const activity of activities) {
    const scoped = groups.map(group => group?.(activity));

    if (groups.every((group, index) => group && scoped[index] === undefined)) continue;
    const avg = measurementField(activity, policy.mean, summaries), min = measurementField(activity, policy.minimum, summaries), max = measurementField(activity, policy.maximum, summaries, policy.infiniteMaximum);
    const generated = avg?.generated || min?.generated || max?.generated;
    const support = generated ? prepared?.get(activity) ?? pendingAggregationSupport(activity) : undefined;

    if (support) prepared?.set(activity, support);
    const pending = !!support?.[policy.pendingSupport];
    const item = avg && contribution(activity, policy, avg, pending);

    for (let index = 0; index < results.length; index++) {
      const group = scoped[index], result = results[index];

      if (groups[index] && group === undefined) continue;

      if (eligibleField(min, policy.minimumEligible)) {
        if (group !== undefined) result.minimumGroups.add(group);

        if (pending && min.generated) result.unresolvedMinimum = true;
        else result.minimum = Math.min(result.minimum, min.value);
      }

      if (eligibleField(max, policy.maximumEligible)) {
        if (group !== undefined) result.maximumGroups.add(group);

        if (pending && max.generated) result.unresolvedMaximum = true;
        else result.maximum = Math.max(result.maximum, max.value);
      }

      if (item === null) {
        result.unresolved = true;

        if (placement?.inspection) {
          result.unresolvedCount = (result.unresolvedCount ?? 0) + 1;

          if (pending && avg?.generated) result.pendingCount = (result.pendingCount ?? 0) + 1;
        }
      }
      else if (item && item.integral.denominator > 0) {
        if (group !== undefined) result.meanGroups.add(group);

        if (item.weighting === 'sample-count') result.counted.push({ activity, field: avg!, integral: item.integral });
        else result.measured.push({ activity, field: avg!, integral: item.integral, weighting: item.weighting });
      }
    }
  }

  let intervalMembers: Map<ActivityInterface, EventObservationMember> | undefined;

  const readInterval = (item: WeightedMeasurement) => {
    intervalMembers ??= new Map();
    let member = intervalMembers.get(item.activity);

    if (!member) {
      member = intervalMember(policy, item, placement?.reportedWindows?.get(item.activity), placement?.priorReported?.windows.get(item.activity));
      intervalMembers.set(item.activity, member);
    }

    return member;
  };

  // General speed and a matching pace scope can have precisely the same
  // contributor list. Reuse its resolved terms instead of sweeping it again.
  const reconciledIntervals: { items: readonly WeightedMeasurement[]; terms: Integral[] | null; family: string }[] = [];

  const requiresScopedProofs = groups.length > 1 && results.some((result, index) => index > 0 && result.measured.length > 1 &&
    result.meanGroups.size <= 1 && (!result.unresolved || placement?.inspection));

  const scopePlacement: MeasurementOverlapPlacement | undefined = requiresScopedProofs && placement ? { ...placement, relatedProofs: new Map() } : placement;
  const unplacedFamilies = placement?.inspection ? new Set<string>() : undefined;

  const intervalTerms = (items: readonly WeightedMeasurement[], family: string, prepareOnly = false) => {
    const previous = groups.length > 1 ? reconciledIntervals.find(entry => entry.items.length === items.length && entry.items.every((item, index) => item.activity === items[index].activity)) : undefined;

    if (previous) {
      placement?.inspection?.reuseOverlap(previous.family, family);

      if (unplacedFamilies?.has(previous.family)) unplacedFamilies.add(family);

      return previous.terms;
    }

    const estimated = (item: WeightedMeasurement) => item.weighting !== 'measurement-integral';

    const prepare = scopePlacement?.relatedProofs && family === horizontalOverlapFamilies[0] ? (available: readonly WeightedMeasurement[], placed?: MeasurementOverlapPlacement) => {
      if (hasRetainedObservationMembers(available.map(item => item.activity), event)) observationComponents(available, family, readInterval, false, event, false, 'measurement-integral', placed);
    } : undefined;

    const terms = reconcilePlaceableContributions(items, estimated, scopePlacement,
      (available, placed) => {
        if (!prepareOnly) return reconcileObservationContributions(available, family, readInterval, event, 'measurement-integral', placed);
        prepare?.(available, placed);

        return null;
      }, unplacedFamilies && (() => { unplacedFamilies.add(family); }), prepare);

    if (!prepareOnly && groups.length > 1) reconciledIntervals.push({ items, terms, family });

    return terms;
  };

  return results.map((result, index) => {
    let mean: number | null = null, contributions: Integral[] | null = null;
    const useCounts = policy.preferCounts && result.counted.length > 0 || !result.measured.length;
    const family = familyKeys?.[index] ?? policy.mean;

    if (result.unresolved && !placement?.inspection && scopePlacement?.relatedProofs && family === horizontalOverlapFamilies[0]) intervalTerms(result.measured, family, true);

    if ((!result.unresolved || placement?.inspection) && result.meanGroups.size <= 1) {
      if (useCounts) {
        contributions = policy.preferCounts || policy.pairedSupport ? reconcileObservationContributions(result.counted, policy.mean, item => observationMember(policy, item), event, undefined, placement) : result.counted.map(item => item.integral);
      } else if (policy.intervalSupport || policy.preferCounts) {
        contributions = intervalTerms(result.measured, family);
      } else contributions = result.measured.map(item => item.integral);

      if (result.unresolved) contributions = null;
      else if (contributions && policy.rounding) mean = roundedIntegralMean(contributions, policy.rounding);
      else if (contributions) mean = unroundedIntegralMean(contributions);
    }

    const minimum = result.unresolvedMinimum || result.minimumGroups.size > 1 || !Number.isFinite(result.minimum) ? null : result.minimum;
    const maximum = result.unresolvedMaximum || result.maximumGroups.size > 1 || !Number.isFinite(result.maximum) && !(policy.infiniteMaximum && result.maximum === Infinity) ? null : result.maximum;

    placement?.inspection?.measurement({ family, policy, result, value: { mean, minimum, maximum }, useCounts,
      terms: contributions, unplaced: unplacedFamilies?.has(family) === true });

    return { mean, minimum, maximum };
  });
}

function aggregateEventMeasurement(activities: readonly ActivityInterface[], policy: MeasurementFamily, summaries?: ChildSummaryViews, prepared?: PreparedAggregationSupport, event?: EventInterface, placement?: MeasurementOverlapPlacement): MeasurementSummary {
  return aggregateEventMeasurements(activities, policy, [policy.group], summaries, prepared, event, placement)[0];
}

type SummaryPolicy = (typeof RATE_SUMMARY_POLICIES)[number];

function materializeMeasurementStats(policy: SummaryPolicy, summary: MeasurementSummary): DataInterface[] {
  const stats: DataInterface[] = [];

  if (summary.mean !== null) stats.push(new policy.avg!.target(summary.mean));

  if (summary.maximum !== null) stats.push(new policy.max!.target(summary.maximum));

  if (summary.minimum !== null) stats.push(new policy.min!.target(summary.minimum));

  return stats;
}

function heartRateFamily(): MeasurementFamily {
  return {
    mean: DataHeartRateAvg.type, minimum: DataHeartRateMin.type, maximum: DataHeartRateMax.type, rounding: 'nearest', acceptRoundedZero: true, pendingSupport: 'heartRate',
    intervalSupport: true, pairedSupport: true,
    meanEligible: value => value > 0, minimumEligible: value => value > 0, maximumEligible: value => value > 0,
    read: (activity, _source, clock, _prepared, visitInterval, visitObservation) => {
      if (!nativeHeartRateStream(activity)) return;
      const recording = heartRateRecording(activity, true, clock?.active, clock?.endpoints, clock?.bounds);

      return recording && heartRateSummary(recording, recording.bounds, true, true, visitInterval, visitObservation).aggregation || null;
    }
  };
}

export function aggregateEventHeartRate(activities: readonly ActivityInterface[], event?: EventInterface, placement?: MeasurementOverlapPlacement) {
  return aggregateEventMeasurement(activities, heartRateFamily(), undefined, undefined, event, placement);
}

function environmentalFamily(policy: (typeof ENVIRONMENTAL_SUMMARY_POLICIES)[number]): MeasurementFamily {
  const source = policy.sourceTypes[0];

  return { mean: policy.avg!.target.type, minimum: policy.min!.target.type, maximum: policy.max!.target.type, pendingSupport: 'observations', intervalSupport: true, pairedSupport: true,
    read: (activity, _source, clock, _prepared, visitInterval, visitObservation) => {
      const stream = measurementStream(activity, source);

      if (!stream) return;
      const bounds = clock?.bounds ?? recordingTimeline(activity);

      const timing = nativeMeasurementTiming(activity, stream, clock?.active, undefined, 'midpoint', false, clock?.endpoints, bounds, visitInterval ? { capturePairs: true } : undefined);

      return nativeEnvironmentalSummary(timing, bounds, bounds, visitInterval, visitObservation).aggregation ?? null;
    } };
}

export function aggregateEventEnvironment(activities: readonly ActivityInterface[], event?: EventInterface, placement?: MeasurementOverlapPlacement) {
  return ENVIRONMENTAL_SUMMARY_POLICIES.flatMap(policy => materializeMeasurementStats(policy, aggregateEventMeasurement(activities, environmentalFamily(policy), undefined, undefined, event, placement)));
}

function observationSportGroup(activity: ActivityInterface): string | undefined {
  return compatibleActivityMeasurementGroup(activity.type);
}

function observationFamily(policy: SummaryPolicy): MeasurementFamily {
  const source = policy.sourceTypes[0];

  return { mean: policy.avg!.target.type, minimum: policy.min!.target.type, maximum: policy.max!.target.type,
    pendingSupport: 'points', preferCounts: true, infiniteMaximum: source === DataEffortPace.type, group: policy.eventObservation === 'sport' ? observationSportGroup : undefined,
    observationPolicy: policy,
    read: (activity, _source, clock) => {
      const stream = measurementStream(activity, source, true);

      return stream && nativeObservationAggregation(activity, policy, stream, clock?.active, clock?.endpoints, clock?.bounds);
    } };
}

export function aggregateEventObservations(activities: readonly ActivityInterface[], summaries: ChildSummaryViews, event?: EventInterface, placement?: MeasurementOverlapPlacement): DataInterface[] {
  const prepared: PreparedAggregationSupport = new Map();

  return EVENT_OBSERVATION_SUMMARY_POLICIES.flatMap(policy => materializeMeasurementStats(policy,
    aggregateEventMeasurement(activities, observationFamily(policy), summaries, prepared, event, placement)));
}

/** Reported ratings are estimated by the same leg timer, with one final ceiling. */
export function aggregateEventRatings(activities: readonly ActivityInterface[], placement?: MeasurementOverlapPlacement): DataInterface[] {
  return [DataFeeling, DataRPE].flatMap(target => {
    const { mean } = aggregateEventMeasurement(activities, { mean: target.type, rounding: 'ceiling', pendingSupport: 'observations', read: () => undefined }, undefined, undefined, undefined, placement);

    return mean === null ? [] : [new target(mean)];
  });
}

function cadenceGroup(activity: ActivityInterface): string | undefined {
  const group = compatibleActivityMeasurementGroup(activity.type);

  if (group === undefined) return;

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

  return { mean, minimum: policy.min!.target.type, maximum: policy.max!.target.type, rounding: policy.avg?.transform === Math.round ? 'nearest' : undefined,
    meanEligible: policy.avg?.isValueValid, minimumEligible: policy.min?.isValueValid, maximumEligible: policy.max?.isValueValid,
    acceptRoundedZero: true, pendingSupport: 'mean', group, intervalSupport: true,
    read: (activity, sourceFamily, clock, prepared, visitInterval) => {
      const family = sourceFamily === DataStrokeRateAvg.type && strokeMeanRecording(activity) === DataCadence.type ? DataCadenceAvg.type : sourceFamily;
      const actual = RATE_SUMMARY_POLICIES.find(candidate => candidate.avg?.target.type === family);

      if (!actual) return;
      const stream = measurementStream(activity, actual.sourceTypes[0]);

      if (!stream) return;
      const bounds = clock?.bounds ?? recordingTimeline(activity), rounded = actual.avg?.transform === Math.round;
      const rateTimings = stream.type === DataCadence.type || stream.type === DataStrokeRate.type ? prepared : undefined;
      const timing = rateTimings?.get(stream.type) ?? nativeMeasurementTiming(activity, stream, clock?.active, undefined, 'forward', false, clock?.endpoints, bounds);

      rateTimings?.set(stream.type, timing);
      const summary = nativeIntervalSummary(timing.intervals, bounds, actual.avg?.isValueValid, rounded, true, visitInterval);

      return nativeForwardAggregation(summary, rounded) ?? null;
    } };
}

/** Single-leg event copies retain field authority and share transition eligibility. */
export function eligibleEventSummaryStat(activity: ActivityInterface, type: string): boolean {
  if (activity.type !== ActivityTypes.Transition) return true;
  const parent = summaryUnitConversion(type)?.source ?? type;

  if (eventPaceScope(parent) !== undefined || isEventPowerSummary(parent)) return false;

  return !STREAM_SUMMARY_FAMILY_POLICIES.some(policy => (policy.eventObservation === 'sport' ||
    policy.sourceTypes.some(source => [DataGradeAdjustedSpeed.type, DataCadence.type, DataStrokeRate.type].includes(source))) &&
    [...policy.sourceTypes, ...streamSummaryTargets(policy)].includes(parent));
}

export function aggregateEventRates(activities: readonly ActivityInterface[], summaries: ChildSummaryViews, event?: EventInterface, placement?: MeasurementOverlapPlacement) {
  return RATE_SUMMARY_POLICIES.flatMap(policy => materializeMeasurementStats(policy, aggregateEventMeasurement(activities, rateFamily(policy), summaries, undefined, event, placement)));
}

function speedFamily(policy: SummaryPolicy): MeasurementFamily {
  const source = policy.sourceTypes[0];

  return { mean: policy.avg!.target.type, minimum: policy.min!.target.type, maximum: policy.max!.target.type, pendingSupport: 'mean', intervalSupport: true,
    meanEligible: validHorizontalSpeed, minimumEligible: validHorizontalSpeed, maximumEligible: validHorizontalSpeed,
    group: source === DataGradeAdjustedSpeed.type ? activity => eventPaceGroup(activity.type, 'grade') : undefined,
    read: (activity, _source, clock, _prepared, visitInterval) => {
      const stream = measurementStream(activity, source);

      if (!stream) return;
      const bounds = clock?.bounds ?? recordingTimeline(activity);
      const timing = nativeMeasurementTiming(activity, stream, clock?.active, validHorizontalSpeed, 'forward', false, clock?.endpoints, bounds);

      return nativeForwardAggregation(nativeIntervalSummary(timing.intervals, bounds, validHorizontalSpeed, false, true, visitInterval), false) ?? null;
    } };
}

function gradeEvidenceRecording(activity: ActivityInterface) {
  const streams = activity.getAllStreams(), source = gradeSummarySourceForCalculation(activity, streams);

  return streams.find(stream => stream.type === source);
}

/** A grade mean is weighted by its actual represented native intervals. */
function gradeFamily(): MeasurementFamily {
  return { mean: GRADE_SUMMARY_POLICY.avg!.target.type, pendingSupport: 'mean', intervalSupport: true,
    recording: activity => gradeEvidenceRecording(activity)?.type,
    read: (activity, _source, clock, _prepared, visitInterval) => {
      const grade = gradeEvidenceRecording(activity);

      if (!grade || !isNativeStream(grade) || !hasNativeRecording(grade)) return;
      const bounds = clock?.bounds ?? recordingTimeline(activity);
      const timing = nativeMeasurementTiming(activity, grade, clock?.active, undefined, 'forward', false, clock?.endpoints, bounds);

      return nativeForwardAggregation(nativeIntervalSummary(timing.intervals, bounds, undefined, false, true, visitInterval), false) ?? null;
    } };
}

export function aggregateEventGrade(activities: readonly ActivityInterface[], summaries: ChildSummaryViews, event?: EventInterface, placement?: MeasurementOverlapPlacement): number | null {
  return aggregateEventMeasurement(activities, gradeFamily(), summaries, undefined, event, placement).mean;
}

function historicalAltitudeProfile(activity: ActivityInterface, clock?: MeanRecordingClock): NativeAltitudeProfile | undefined {
  const retained = altitudeMeanSourceAssociation(activity);

  if (retained) {
    if (retained.altitudeProfile === 'unresolved') return;
    const source = retained.altitudeProfile === 'raw' ? undefined : retained.altitudeProfile;
    const height = retained.recordings[0].type;

    if (height === DataAltitudeSmooth.type && (source === 'supplied-smooth') === isGeneratedActivityStream(activity, height)) return;
    const profile = replayAltitudeProfile(activity, source, source !== undefined && source !== 'supplied-smooth', clock, height);

    if (profile && profile.summarySource === source && profile.recordings?.length === retained.recordings.length &&
      profile.recordings.every((recording, index) => recording.type === retained.recordings[index].type && recording.revision === retained.recordings[index].revision)) return profile;

    return;
  }

  const known = currentAltitudeSummarySource(activity);
  const streams = activity.getAllStreams(), smooth = streams.find(stream => stream.type === DataAltitudeSmooth.type);
  const scope = activity.parseOptions?.streams?.includeTypes;
  const generatedSmooth = known ? known !== 'supplied-smooth' : !!smooth && isGeneratedActivityStream(activity, DataAltitudeSmooth.type);

  if (!known && (generatedSmooth || scope?.length && !smooth && !scope.includes(DataAltitudeSmooth.type))) return;
  const source = known ?? (smooth ? 'supplied-smooth' : undefined);
  const profile = replayAltitudeProfile(activity, source, generatedSmooth, clock);

  return profile?.summarySource === source ? profile : undefined;
}

/** Resolve an earlier mean from its original heights without assigning the
 * profile of a regenerated sibling to it. An unavailable association retains
 * any known originals but does not claim their contribution. */
function historicalAltitudeEvidence(activity: ActivityInterface, value: number, declaredSource?: AltitudeSummarySource,
  applied?: MeanRecordingClock, external = false, visit?: (time: number, value: number) => void): NativeAggregationEvidence {
  const retained = altitudeMeanSourceAssociation(activity);

  if (retained?.altitudeProfile === 'unresolved') return unknownAltitudeMeanEvidence(retained.recordings);
  const smooth = activity.getAllStreams().find(stream => stream.type === DataAltitudeSmooth.type);

  if (!retained && declaredSource === undefined && smooth && isGeneratedActivityStream(activity, smooth.type)) {
    const pathTypes = [...altitudeSummarySourceInputs('counter'), ...altitudeSummarySourceInputs('coordinates')];
    const scope = activity.parseOptions?.streams?.includeTypes, source = currentAltitudeSummarySource(activity);
    const candidates = [DataAltitude.type, ...(source ? altitudeSummarySourceInputs(source) : [])];

    const complete = (!scope?.length || [DataAltitude.type, DataAltitudeSmooth.type, ...pathTypes].every(type => scope.includes(type))) &&
      (source !== undefined || !activity.getAllStreams().some(stream => pathTypes.includes(stream.type)));

    const recordings = complete ? candidates.flatMap(type => {
      const stream = measurementStream(activity, type, true);

      return stream ? [{ type, revision: stream.getRecordingRevision() }] : [];
    }) : [];

    return unknownAltitudeMeanEvidence(recordings.length === candidates.length ? recordings : []);
  }

  const bounds = applied?.bounds ?? recordingTimeline(activity), profile = historicalAltitudeProfile(activity, applied);

  if (!profile?.recordings) return unknownAltitudeMeanEvidence();
  const changed = pendingRecordingChanges(activity);
  const integral = profile.recordings.some(recording => changed.has(recording.type)) ? null : altitudeSummaryWithin(profile, bounds, bounds, visit).aggregation;
  const source = profile.summarySource;

  if (!retained && source && source !== 'supplied-smooth') {
    const raw = replayAltitudeProfile(activity, undefined, false, applied, DataAltitude.type);
    const alternate = raw && altitudeSummaryWithin(raw, bounds).aggregation;

    if (!alternate || matchesIntegralMean(alternate.integral, value, false) && (!integral || !sameIntegral(alternate.integral, integral.integral)))
      return unknownAltitudeMeanEvidence(alternate ? profile.recordings : []);
  }

  if (external && !retained || !integral || !matchesIntegralMean(integral.integral, value, false)) return unknownAltitudeMeanEvidence(profile.recordings);

  return { family: DataAltitudeAvg.type, evidenceVersion: 1, calculationVersion: 1, provenance: 'calculated', validity: 'valid',
    weighting: integral.weighting, ...integral.integral, recordings: profile.recordings, altitudeProfile: source ?? 'raw' };
}

/** Capture earlier support before pruning only when there is room for it.
 * Selection at capacity can proceed if the measured contribution is still
 * recoverable, or if the earlier mean never established a measured weight. */
export function restoreHistoricalAltitudeMeanEvidence(activity: ActivityInterface, declaredSource?: AltitudeSummarySource,
  retained?: ReadonlySet<string>, association?: AltitudeMeanSourceAssociation): void {
  const family = DataAltitudeAvg.type, value = activity.getStat<number>(family)?.getValue();
  const existing = aggregationEvidenceEntries(calculationEvidence(activity));

  if (association !== undefined) storeAltitudeMeanSourceAssociation(activity, association);

  if (!isGeneratedStat(activity, family) || value === undefined || !Number.isFinite(value) ||
    existing?.some(generatedAltitudeEvidence)) return;
  const external = existing?.some(calculatedAltitudeEvidence);
  const applied = historicalMeanClock(activity), proof = historicalAltitudeEvidence(activity, value, declaredSource, applied, external);

  if (association && association.altitudeProfile !== 'unresolved' && proof.validity !== 'valid') throw new RangeError('Native altitude mean source does not match the original recording support');

  if (hasAggregationEvidenceCapacity(activity)) {
    if (!storeGeneratedAggregation(activity, family, proof, applied?.bounds)) throw new RangeError('Native aggregation evidence limit prevents preserving selected measurement support');
  } else {
    if (proof.validity === 'valid' && retained && proof.recordings.some(recording => !retained.has(recording.type)))
      throw new RangeError('Native aggregation evidence limit prevents preserving selected measurement support');
    const recordings = proof.altitudeProfile === 'unresolved' && retained && proof.recordings.some(recording => !retained.has(recording.type)) ? [] : proof.recordings;

    storeAltitudeMeanSourceAssociation(activity, { altitudeProfile: proof.altitudeProfile!, recordings });
  }
}

function altitudeFamily(): MeasurementFamily {
  return { mean: DataAltitudeAvg.type, pendingSupport: 'points', preferCounts: true, read: (activity, _source, clock) => {
    const value = activity.getStat<number>(DataAltitudeAvg.type)?.getValue();

    if (value === undefined || !Number.isFinite(value)) return;
    const proof = historicalAltitudeEvidence(activity, value, currentAltitudeSummarySource(activity), clock);

    if (proof.validity === 'valid') return { weighting: 'sample-count', integral: { numerator: proof.numerator!, denominator: proof.denominator! } };
  } };
}

/** A detached mean can borrow generated extrema only when the registry and
 * actual retained recording establish one common source and eligibility. A
 * family with competing profiles can retain a mean while separately refreshing
 * an extremum from another profile. Its missing originals cannot prove a range. */
function observationExtrema(activity: ActivityInterface, policy: SummaryPolicy, recordings?: readonly EvidenceRecordingRevision[]): EventObservationMember['extrema'] {
  if (policy.sourceTypes.length !== 1 || recordings?.length !== 1 || recordings[0].type !== policy.sourceTypes[0] ||
    !policy.min || !policy.max || policy.min.isValueValid !== policy.avg?.isValueValid || policy.max.isValueValid !== policy.avg?.isValueValid) return;
  const minimum = measurementField(activity, policy.min.target.type), maximum = measurementField(activity, policy.max.target.type);

  if (minimum?.generated && maximum?.generated && minimum.value <= maximum.value) return { minimum: minimum.value, maximum: maximum.value };
}

function recordingRevisionKey(recordings?: readonly EvidenceRecordingRevision[]) {
  return recordings?.map(recording => [recording.type, recording.revision]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
}

/** Recover the same eligible observations that established an owned count. A
 * detached altitude profile has no substitute in another attached height stream. */
function observationMember(policy: MeasurementFamily, item: MeasurementInput): EventObservationMember {
  const { activity, field, integral, clock } = item;
  const { current, bounds, date, coverage, origin } = overlapRecordingPlacement(activity, clock);
  const proof = currentGeneratedAggregation(activity, field.source, aggregationEvidenceEntries(calculationEvidence(activity)));
  const points: { time: number; value: number }[] = [];
  const visit = (time: number, value: number) => points.push({ time, value });
  let recordings = proof?.recordings, profile = proof?.altitudeProfile;
  let reproduced: NativeMeanIntegral | null | undefined;

  if (policy.observationPolicy) {
    const stream = measurementStream(activity, policy.observationPolicy.sourceTypes[0], true);

    if (stream) {
      recordings ??= [{ type: stream.type, revision: stream.getRecordingRevision() }];
      reproduced = nativeObservationAggregation(activity, policy.observationPolicy, stream, clock?.active, clock?.endpoints, bounds, visit);
    }
  } else if (policy.mean === DataAltitudeAvg.type) {
    if (proof?.validity === 'valid' && profile && profile !== 'unresolved') {
      const source = profile === 'raw' ? undefined : profile;
      const selected = replayAltitudeProfile(activity, source, source !== undefined && source !== 'supplied-smooth', clock, recordings?.[0]?.type);

      if (selected?.summarySource === source && selected?.recordings?.length === recordings?.length && selected?.recordings?.every(recording => recordings?.some(expected => expected.type === recording.type && expected.revision === recording.revision)))
        reproduced = altitudeSummaryWithin(selected, bounds, bounds, visit).aggregation;
    } else {
      const historical = historicalAltitudeEvidence(activity, field.value, currentAltitudeSummarySource(activity), clock, false, visit);

      if (historical.validity === 'valid') {
        recordings = historical.recordings;
        profile = historical.altitudeProfile;
        reproduced = { weighting: 'sample-count', integral: { numerator: historical.numerator!, denominator: historical.denominator! } };
      }
    }
  } else if (policy.pairedSupport) {
    const source = nativeAggregationSource(field.source), stream = source && measurementStream(activity, source);

    if (stream) {
      recordings ??= [{ type: stream.type, revision: stream.getRecordingRevision() }];

      if (recordings.length === 1 && recordings[0].type === stream.type && recordings[0].revision === stream.getRecordingRevision())
        reproduced = policy.read(activity, field.source, clock, undefined, undefined, visit);
    }
  }

  const revisionKey = recordingRevisionKey(recordings);
  const hash = new CapacityFingerprint();
  const endpoints = [...(clock?.endpoints ?? retainedTimerEndpoints(activity))].filter(time => !activeObservation(time, coverage, time)).sort((a, b) => a - b);
  const clockSupport = profile && profile !== 'raw' && profile !== 'supplied-smooth' ? item.priorTimer ?? activityTimerSupportKey(activity) : [recordingSupportKey(coverage), endpoints];

  hash.add('basis', JSON.stringify([field.source, field.value, activity.getID(), activity.type, date?.dateStart ?? +activity.startDate, date?.dateEnd ?? +activity.endDate,
    date?.originFractionMs ?? current.originFractionMs, bounds.start, bounds.end, clockSupport, revisionKey, profile, integral.numerator, integral.denominator]));

  const known = recordings?.length && reproduced?.weighting === 'sample-count' && sameIntegral(reproduced.integral, integral);

  let observedBounds: { start: number; end: number } | undefined, extrema: EventObservationMember['extrema'];

  if (known && points.length) {
    observedBounds = { start: points[0].time, end: points[0].time };
    extrema = { minimum: points[0].value, maximum: points[0].value };

    for (const point of points) {
      observedBounds.start = Math.min(observedBounds.start, point.time);
      observedBounds.end = Math.max(observedBounds.end, point.time);
      extrema.minimum = Math.min(extrema.minimum, point.value);
      extrema.maximum = Math.max(extrema.maximum, point.value);
    }
  }

  if (!policy.pairedSupport) extrema ??= observationExtrema(activity, policy.observationPolicy ?? ALTITUDE_SUMMARY_POLICY, recordings);

  return { activity, integral, owner: activity.getStat(field.source) || undefined, origin, recording: bounds, observedBounds, extrema, basis: hash.digest('observation-basis-v1'),
    support: [...coverage, ...endpoints.map(time => ({ start: time, end: time }))],
    ...(known && { points, ...observationFingerprints(points, origin) }) };
}

/** Resolve a measured interval only from the actual source revision that
 * owns the child mean. An independent duration estimate has a possible
 * clock extent, but no located eligible readings. */
function intervalMember(policy: MeasurementFamily, item: WeightedMeasurement, reportedWindows?: readonly RecordingWindow[], priorReported?: readonly ExactWindow[]): EventObservationMember {
  const { activity, field, integral, clock, weighting } = item;
  const measured = weighting === 'measurement-integral';
  const { current, bounds, date, coverage, origin } = overlapRecordingPlacement(activity, clock, measured ? undefined : reportedWindows);
  const support = measured || reportedWindows ? coverage : possibleReportedMeasurementSupport(activity, current, coverage);
  const proof = field.generated ? currentGeneratedAggregation(activity, field.source, aggregationEvidenceEntries(calculationEvidence(activity))) : undefined;
  const source = field.source === DataStrokeRateAvg.type ? strokeMeanRecording(activity) ?? DataStrokeRate.type : policy.recording ? policy.recording(activity) : nativeAggregationSource(field.source);
  const stream = source && measurementStream(activity, source), readings: EventMeasurementInterval[] = [];
  const recordings = weighting === 'measurement-integral' ? proof?.recordings ?? (stream ? [{ type: stream.type, revision: stream.getRecordingRevision() }] : undefined) : undefined;
  const revisionKey = recordingRevisionKey(recordings);
  const actual = weighting === 'measurement-integral' && field.generated && stream && recordings?.length === 1 && recordings[0].type === stream.type && recordings[0].revision === stream.getRecordingRevision();
  const reproduced = actual ? policy.read(activity, field.source, clock, undefined, interval => readings.push(interval)) : undefined;
  const known = !!(reproduced?.weighting === 'measurement-integral' && sameIntegral(reproduced.integral, integral) && readings.length);
  const hash = new CapacityFingerprint();
  hash.add('basis', JSON.stringify([field.source, field.value, activity.getID(), activity.type, date?.dateStart ?? +activity.startDate, date?.dateEnd ?? +activity.endDate,
    date?.originFractionMs ?? current.originFractionMs, bounds.start, bounds.end, recordingSupportKey(support), revisionKey, weighting, integral.numerator, integral.denominator, integral.exact]));

  return locatedIntervalMember({ activity, integral, owner: activity.getStat(field.source) || undefined, origin, recording: bounds, support,
    ...(!measured && priorReported && { reportedSupport: priorReported }), ...(known && { intervals: readings, ...measurementIntervalFingerprints(readings, origin) }) }, hash);
}

interface DistanceContribution { activity: ActivityInterface; integral: Integral }

export function positiveDistanceContribution(value: unknown): value is number {
  return Number.isFinite(value) && Number(value) > 0;
}

function distanceContribution(activity: ActivityInterface): DistanceContribution | undefined {
  const value = activity.getDistance()?.getValue();

  return positiveDistanceContribution(value) ? { activity, integral: { numerator: value, denominator: 1 } } : undefined;
}

/** A generated distance may own original whole counter increments. Scalar
 * reports and derived geographic paths cannot establish matching increments. */
function distanceMember(item: DistanceContribution, clock?: MeanRecordingClock, reportedWindows?: readonly RecordingWindow[], priorReported?: readonly ExactWindow[]): EventObservationMember {
  const { activity, integral } = item, generated = isGeneratedStat(activity, DataDistance.type) && !generatedStatOwnership(activity)?.get(DataDistance.type)?.method;
  const { current, bounds, date, coverage, origin } = overlapRecordingPlacement(activity, clock);
  const source = generated ? nativeMovementStream(activity, DataDistance.type) : undefined;
  const assessment = counterMovementSource(activity), geographic = ownsGeographicOutput(activity, DataDistance.type) || assessment === 'geographic';
  const counterOwned = generated && !geographic && assessment !== undefined;
  const readings: EventMeasurementInterval[] = [];
  let eligible = true;

  const recording = source && !geographic ? nativeDistanceRecording(activity, clock?.active, undefined, { bounds, visitStep: (left, right) => {
    if (left.sample.value === null || right.sample.value === null || right.sample.value === left.sample.value) return;

    if (left.sample.evidence?.cropBoundary || right.sample.evidence?.cropBoundary || left.sample.origin === 'calculated' || right.sample.origin === 'calculated') {
      eligible = false;

      return;
    }

    // A surviving original endpoint cannot be subtracted from an edited
    // relative reading. Use the original frame only when both values retain it.
    const originalLeft = left.sample.evidence?.sourceValue, originalRight = right.sample.evidence?.sourceValue;
    const increment = originalLeft !== undefined && originalRight !== undefined ? exactRecordingDifference(originalLeft, originalRight) : exactRecordingDifference(left.sample.value, right.sample.value);
    const value = right.sample.value - left.sample.value;

    if (increment.coefficient <= BigInt(0) || !(value > 0) || !Number.isFinite(value) || left.time < bounds.start || right.time > bounds.end) eligible = false;
    else readings.push({ start: left.time, end: right.time, value, increment });
  } }) : undefined;

  const known = eligible && readings.length > 0 && recording?.sourceInterval && nativeDistanceWithin(recording) === integral.numerator;
  const support = counterOwned ? coverage : reportedWindows ?? possibleReportedMeasurementSupport(activity, current, coverage);
  const hash = new CapacityFingerprint();
  hash.add('basis', JSON.stringify([DataDistance.type, integral.numerator, generated, geographic, counterOwned, activity.getID(), activity.type,
    date?.dateStart ?? +activity.startDate, date?.dateEnd ?? +activity.endDate, date?.originFractionMs ?? current.originFractionMs,
    bounds.start, bounds.end, recordingSupportKey(support), !!source && !known]));

  return locatedIntervalMember({ activity, integral, owner: activity.getDistance(), origin, recording: bounds, support,
    ...(!counterOwned && priorReported && { reportedSupport: priorReported }), ...(known && { intervals: readings }) }, hash, known ? source?.getRecordingRevision() : undefined);
}

/** Only an intersecting positive contribution needs original distance
 * preparation. The ordinary disjoint sum remains unchanged. */
export function reconcileEventDistance(activities: readonly ActivityInterface[], event: EventInterface | undefined, placement: MeasurementOverlapPlacement): number | undefined {
  const items = activities.flatMap(activity => {
    const item = distanceContribution(activity);

    return item ? [item] : [];
  });

  if (items.length === 1 && placement.unplaced?.has(items[0].activity)) return;
  const prior = placement.priorReported;

  const terms = reconcilePlaceableContributions(items, () => true, placement,
    (available, placed) => reconcileObservationContributions(available, DataDistance.type, item => distanceMember(item, undefined, placement.reportedWindows?.get(item.activity), prior?.windows.get(item.activity)), event, 'increment-total', placed));

  if (terms) {
    const total = decimalNumber(terms.reduce((sum, term) => addExact(sum, exactTerms(term).numerator), exactDecimal(0)));

    if (Number.isFinite(total)) return total;
  }
}

function overlapFamilies(): MeasurementFamily[] {
  const speeds = SPEED_SUMMARY_POLICIES.map(speedFamily), horizontal = speeds.find(policy => policy.mean === horizontalOverlapFamilies[0])!;

  return [...EVENT_OBSERVATION_SUMMARY_POLICIES.map(observationFamily), altitudeFamily(), heartRateFamily(), ...ENVIRONMENTAL_SUMMARY_POLICIES.map(environmentalFamily), ...RATE_SUMMARY_POLICIES.map(rateFamily), ...speeds, gradeFamily(),
    { ...horizontal, overlapFamily: horizontalOverlapFamilies[1], group: activity => eventPaceGroup(activity.type, 'ground') },
    { ...horizontal, overlapFamily: horizontalOverlapFamilies[2], group: activity => eventPaceGroup(activity.type, 'swimming') }];
}

/** Candidate admission groups the two recorded cadence and stroke summary aliases. */
export function eventOverlapCandidateFamily(type: string): string {
  return type === DataStrokeRateAvg.type ? DataCadenceAvg.type : type;
}

/** Canonical summary families that can need native overlap evidence. */
export function eventOverlapSummaryFamilies(): ReadonlyMap<string, boolean> {
  const families = new Map<string, boolean>([[DataDistance.type, false], ...powerOverlapFamilies.map(family => [family, false] as const)]);

  for (const policy of overlapFamilies()) families.set(policy.mean, !policy.intervalSupport || !!policy.pairedSupport);

  return families;
}

function eligibleOverlapFamily(activity: ActivityInterface, policy: MeasurementFamily): boolean {
  return !(policy.group && policy.group(activity) === undefined ||
    (policy.mean === DataAltitudeAvg.type || policy.mean === GRADE_SUMMARY_POLICY.avg!.target.type) && ActivityTypesHelper.shouldExcludeTerrainSummaryMetrics(activity.type));
}

/** The diagnostic reader uses the actual eligible contribution, including
 * generated ownership and current estimate, without changing summaries. */
export function diagnosticMeasurementContributions(activity: ActivityInterface, proofs: readonly NativeAggregationEvidence[], pending: ReturnType<typeof pendingAggregationSupport>): ReadonlyMap<string, MeasurementContribution> {
  const summaries = new Map([[activity, activitySummaryStats(activity, activity.type)]]);
  const contributions = new Map<string, MeasurementContribution>();

  for (const policy of overlapFamilies()) {
    if (!eligibleOverlapFamily(activity, policy)) continue;
    const field = measurementField(activity, policy.mean, summaries);

    if (!field || contributions.has(field.source)) continue;
    const item = contribution(activity, policy, field, pending[policy.pendingSupport], undefined, proofs);

    if (item && item.integral.denominator > 0) contributions.set(field.source, item);
  }

  return contributions;
}

function overlapMeasurement(activity: ActivityInterface, policy: MeasurementFamily, summaries: ChildSummaryViews, pending: ReturnType<typeof pendingAggregationSupport>, clock?: MeanRecordingClock): WeightedMeasurement | undefined {
  if (!eligibleOverlapFamily(activity, policy)) return;
  const field = measurementField(activity, policy.mean, summaries);
  // Persistence retains a still-owned prior integral while a held clock edit
  // prevents the current event from publishing it. Actual source edits retire
  // the existing evidence through the normal activity calculation lifecycle.
  const item = field && contribution(activity, policy, field, pending[policy.pendingSupport], clock);

  return field && item && (policy.pairedSupport || (policy.intervalSupport ? item.weighting !== 'sample-count' : item.weighting === 'sample-count')) && item.integral.denominator > 0 ? { activity, field, integral: item.integral, weighting: item.weighting, clock, priorTimer: clock ? pending.priorTimer : undefined } : undefined;
}

/** Read candidate source evidence before native selection removes it. No
 * per-observation information is persisted on the activity or event. */
export function captureEventObservationMembers(activity: ActivityInterface, families: ReadonlySet<string>, existingAssociations = false): ReadonlyMap<string, EventObservationMember> {
  const summaries = new Map([[activity, activitySummaryStats(activity, activity.type)]]), pending = pendingAggregationSupport(activity);
  const clock = historicalMeanClock(activity, pending);
  const members = new Map<string, EventObservationMember>(capturePowerOverlapMembers(activity, families));
  // Earlier associations can still require original evidence after membership
  // changes. The coarse peer filter is sufficient when establishing new proofs.
  const distance = existingAssociations || families.has(DataDistance.type) ? distanceContribution(activity) : undefined;

  if (distance) members.set(DataDistance.type, distanceMember(distance, clock));

  for (const policy of overlapFamilies()) {
    if (!existingAssociations && !families.has(eventOverlapCandidateFamily(policy.mean))) continue;
    const counted = overlapMeasurement(activity, policy, summaries, pending, clock);

    if (counted?.weighting === 'measurement-integral' || counted?.weighting === 'sample-count')
      members.set(policy.overlapFamily ?? policy.mean, members.get(policy.mean) ?? (counted.weighting === 'measurement-integral' ? intervalMember(policy, counted) : observationMember(policy, counted)));
  }

  return members;
}

function eventObservationComponents(activities: readonly ActivityInterface[], retained: ReadonlySet<ActivityInterface>): EventObservationComponent[] {
  const placement = { groups: overlappingEventLegs(activities, true, true) };
  const pendingDates = new Set(activities.filter(activity => pendingEventRecordingWindow(activity) !== undefined));
  const pendingGroups = pendingDates.size ? pendingEventLegGroups(activities) : [];
  const overlapping = [...placement.groups, ...pendingGroups].flatMap(group => group.map(leg => leg.activity));
  const candidates = [...new Set([...overlapping, ...activities.filter(activity => retained.has(activity))])];
  const summaries = new Map(candidates.map(activity => [activity, activitySummaryStats(activity, activity.type)]));
  const pending = new Map(candidates.map(activity => [activity, pendingAggregationSupport(activity)]));
  const clocks = new Map(candidates.map(activity => [activity, historicalMeanClock(activity, pending.get(activity)!)]));
  const horizontal = new Map<ActivityInterface, EventObservationMember>();

  const reportedPeers = (reported: ReadonlySet<ActivityInterface> | undefined, eligible: readonly { activity: ActivityInterface }[]) => {
    const peers = new Set<ActivityInterface>();

    if (!reported?.size) return peers;
    const contributors = new Set([...eligible.map(item => item.activity), ...reported]);

    for (const group of pendingGroups) for (const related of groupOverlappingLegs(group.filter(leg => contributors.has(leg.activity)), true)) {
      if (related.some(({ activity }) => reported.has(activity))) for (const { activity } of related) peers.add(activity);
    }

    return peers;
  };

  const retainPeers = (components: EventObservationComponent[], reported: ReadonlySet<ActivityInterface> | undefined, eligible: readonly { activity: ActivityInterface }[]) => {
    const peers = reportedPeers(reported, eligible);

    for (const component of components) if (component.weighting && component.members.length === 1 && peers.has(component.members[0].activity))
      component.retainSingleton = true;
  };

  const readMember = (policy: MeasurementFamily, item: WeightedMeasurement) => {
    if (item.weighting === 'sample-count') return observationMember(policy, item);

    if (policy.mean !== horizontalOverlapFamilies[0]) return intervalMember(policy, item);
    let member = horizontal.get(item.activity);

    if (!member) {
      member = intervalMember(policy, item);
      horizontal.set(item.activity, member);
    }

    return member;
  };

  const distances = candidates.flatMap(activity => {
    const item = distanceContribution(activity);

    return item ? [item] : [];
  });

  const distanceComponents = observationComponents(distances, DataDistance.type, item => distanceMember(item, clocks.get(item.activity)), true, undefined, true, 'increment-total', placement);

  if (pendingGroups.length) retainPeers(distanceComponents, new Set(distances.flatMap(({ activity }) => pendingDates.has(activity) && !isGeneratedStat(activity, DataDistance.type) ? [activity] : [])), distances);

  return distanceComponents.concat(powerOverlapComponents(candidates, placement, pendingDates, retained, reportedPeers), overlapFamilies().flatMap(policy => {
    const groups = new Map<string, WeightedMeasurement[]>();
    const pendingReported = new Map<string | undefined, Set<ActivityInterface>>();

    for (const activity of candidates) {
      const counted = overlapMeasurement(activity, policy, summaries, pending.get(activity)!, clocks.get(activity));

      if (pendingDates.has(activity) && policy.intervalSupport) {
        const reported = overlapMeasurement(activity, policy, summaries, pending.get(activity)!);

        if (reported && reported.weighting !== 'measurement-integral' && reported.weighting !== 'sample-count') {
          const scope = policy.group?.(activity), peers = pendingReported.get(scope) ?? new Set();

          peers.add(activity);
          pendingReported.set(scope, peers);
        }
      }

      if (!counted) continue;
      const group = JSON.stringify([policy.group?.(activity), counted.weighting === 'sample-count']), items = groups.get(group) ?? [];

      items.push(counted);
      groups.set(group, items);
    }

    return [...groups.values()].flatMap(items => {
      const components = observationComponents(items, policy.overlapFamily ?? policy.mean, item => readMember(policy, item), true, undefined, true,
        items[0].weighting !== 'sample-count' ? 'measurement-integral' : undefined, placement);

      retainPeers(components, pendingReported.get(policy.group?.(items[0].activity)), items);

      return components;
    });
  }));
}

export function restoreEventObservationEvidence(event: EventInterface, activities: readonly ActivityInterface[], captured: ReadonlyMap<ActivityInterface, ReadonlyMap<string, EventObservationMember>>, input?: readonly EventObservationOverlapJSON[]): void {
  if (input === undefined && !captured.size) return;
  // Only valid indices can identify additional candidates; admission below validates
  // the complete wire association before it can establish any evidence.
  const referenced = new Set<ActivityInterface>();

  if (input !== undefined) {
    requireJSONArray(input, activities.length * (overlapFamilies().length + powerOverlapFamilies.length + 1));

    for (const proof of input) {
      if (!Array.isArray(proof?.members) || proof.members.length !== 1) continue;
      const member = proof.members[0];

      if (Number.isSafeInteger(member?.activity) && activities[member.activity]) referenced.add(activities[member.activity]);
    }
  }

  restoreObservationOverlaps(event, activities, eventObservationComponents(activities, referenced), captured, input);
}

export function eventObservationEvidenceToJSON(event: EventInterface): EventObservationOverlapJSON[] | undefined {
  if (!hasRetainedObservationOverlaps(event)) return;
  const activities = event.getActivities();

  return serializeObservationOverlaps(event, activities, eventObservationComponents(activities, retainedObservationActivities(event)));
}

export function aggregateEventAltitude(activities: readonly ActivityInterface[], summaries: ChildSummaryViews, event?: EventInterface, placement?: MeasurementOverlapPlacement): number | null {
  return aggregateEventMeasurement(activities, altitudeFamily(), summaries, undefined, event, placement).mean;
}

/** Admit a historical generated mean only while its actual source and applied
 * clock are available. An unresolved comparison is itself retained evidence,
 * so selection cannot change a previously unprovable mean into an estimate. */
export function retainHistoricalMeanEvidence(activity: ActivityInterface, retained: ReadonlySet<string>, prepared?: Map<string, NativeMeasurementTiming>): () => void {
  const existing = aggregationEvidenceEntries(calculationEvidence(activity)), changed = pendingRecordingChanges(activity);
  let clock: MeanRecordingClock | null | undefined;
  const recoverable: (() => void)[] = [];

  const families = [heartRateFamily(), ...NATIVE_MEAN_SUMMARY_POLICIES.filter(policy => policy !== ALTITUDE_SUMMARY_POLICY).map(policy => ENVIRONMENTAL_SUMMARY_POLICIES.includes(policy) ? environmentalFamily(policy) :
    SPEED_SUMMARY_POLICIES.includes(policy) ? speedFamily(policy) : policy.eventObservation ? observationFamily(policy) : policy === GRADE_SUMMARY_POLICY ? gradeFamily() : rateFamily(policy))];

  const historicalClock = () => {
    if (clock === undefined) clock = historicalMeanClock(activity) ?? null;

    return clock ?? undefined;
  };

  for (const policy of families) {
    const family = policy.mean;

    if (!isGeneratedStat(activity, family) || generatedStatOwnership(activity)?.get(family)?.method || existing?.some(item => item.family === family && item.provenance === 'calculated')) continue;
    const source = family === DataStrokeRateAvg.type ? strokeMeanRecording(activity) ?? DataStrokeRate.type : policy.recording ? policy.recording(activity) : nativeAggregationSource(family);

    if (!source || retained.has(source) && !policy.recording) continue;
    const stream = measurementStream(activity, source, policy.preferCounts === true);
    const value = activity.getStat<number>(family)?.getValue();

    if (!stream || value === undefined || !Number.isFinite(value)) continue;

    const retainProof = () => {
      const applied = historicalClock(), recordings = [{ type: source, revision: stream.getRecordingRevision() }];
      const integral = changed.has(source) ? null : policy.read(activity, family, applied, applied ? undefined : prepared);

      retainMeanEvidence(activity, family, value, recordings, integral, policy.rounding === 'nearest', policy.preferCounts ? 'sample-count' : 'measurement-integral', applied?.bounds);
    };

    if (retained.has(source)) recoverable.push(retainProof);
    else {
      reserveSelectionEvidence(activity, retained);
      retainProof();
    }
  }

  // First reserve the required contributions of all omitted recordings.
  return () => {
    for (const retainProof of recoverable) if (hasAggregationEvidenceCapacity(activity)) retainProof();
  };
}

function historicalMeanClock(activity: ActivityInterface, pending = pendingAggregationSupport(activity)): MeanRecordingClock | undefined {
  const prior = pending.priorTimer !== undefined && pending.priorBounds ? readAppliedTimerSupport(pending.priorTimer) : undefined;

  return prior && pending.priorBounds ? { active: prior.active, endpoints: new Set(prior.endpoints), bounds: pending.priorBounds } : undefined;
}

function retainMeanEvidence(activity: ActivityInterface, family: string, value: number, recordings: readonly EvidenceRecordingRevision[],
  integral: NativeMeanIntegral | null | undefined, rounded: boolean, fallbackWeighting: NativeMeanIntegral['weighting'], bounds?: RecordingWindow): void {
  const stored = integral && matchesIntegralMean(integral.integral, value, rounded) ? recordMeanEvidence(activity, family, recordings, integral, bounds) :
    storeGeneratedAggregation(activity, family, { family, evidenceVersion: 1, calculationVersion: 1, provenance: 'calculated', validity: 'unavailable',
      weighting: integral?.weighting ?? fallbackWeighting, numerator: null, denominator: null, recordings }, bounds);

  if (!stored) throw new RangeError('Native aggregation evidence limit prevents preserving selected measurement support');
}

/** Resolve eligible single-leg pace and units from current parents while
 * preserving independent and genuinely detached summaries. */
export function singleEventSummaryStat(activity: ActivityInterface, stat: DataInterface): DataInterface | undefined {
  const type = stat.getType();

  if (!eligibleEventPowerValue(activity, type) || isHorizontalSpeedSummary(type) && !validHorizontalSpeed(activity.getStat<number>(type)?.getValue())) return;

  if (!isGeneratedStat(activity, type)) return stat;
  const conversion = summaryUnitConversion(type), parent = conversion?.source ?? type;

  const effort = effortPaceSummaryUnitTypes.includes(type);

  if (conversion && (effort || parent === DataDistance.type || parent === DataGNSSDistance.type)) {
    const source = activity.getStat<number>(parent)?.getValue();

    if (source === undefined) return effort ? undefined : stat;

    if (!validSummaryUnitSource(parent, source)) return;
    const value = conversion.convert(source);

    return Object.is(value, stat.getValue()) ? stat : DynamicDataLoader.getDataInstanceFromDataType(type, value);
  }

  const scope = eventPaceScope(parent), speed = isHorizontalSpeedSummary(parent);

  if (scope === undefined && !speed) return stat;

  if (scope !== undefined && !eventPaceScopeMatches([activity.type], scope)) return;

  const generatedParent = !conversion || !activity.getStat(parent) || isGeneratedStat(activity, parent);

  if (scope !== undefined && generatedParent && hasInvalidSpeedDerivedSource(activity, parent)) return;
  const pace = scope !== undefined && generatedParent ? createActivitySpeedDerivedStat(activity, parent) : undefined;
  let value = activity.getStat<number>(type)?.getValue();

  if (conversion) {
    const source = pace ?? activity.getStat<number>(parent);

    if (source) {
      const current = source.getValue();

      if (speed ? !validHorizontalSpeed(current) : !(current >= 0)) return;
      value = conversion.convert(current);
    }
  } else if (pace) value = pace.getValue();

  if (value === undefined || (speed ? !validHorizontalSpeed(value) : !(value >= 0))) return;

  if (Object.is(value, stat.getValue())) return stat;

  return !conversion && pace ? pace : DynamicDataLoader.getDataInstanceFromDataType(type, value);
}

function reportedPaceGroup(activity: ActivityInterface, scope: EventPaceScope): string | undefined {
  if (activity.type === ActivityTypes.Transition) return;
  const group = eventPaceGroup(activity.type, scope);

  if (group !== undefined) return group;

  if (scope === 'ground') return compatibleActivityMeasurementGroup(activity.type);

  if (scope === 'swimming' && activity.type === ActivityTypes.unknown) return ActivityTypeGroups.SwimmingGroup;
}

/** A supplied pace extremum is evidence in its own unit, even without speed.
 * Where speed is the only evidence, use its corresponding extremum. */
function reportedPaceExtremum(activities: readonly ActivityInterface[], summaries: ChildSummaryViews, scope: EventPaceScope,
  paceType: string, speedType: string, convert: (speed: number) => number, minimum: boolean): number | null | undefined {
  const reported = (activity: ActivityInterface) => {
    const pace = measurementField(activity, paceType, summaries);

    if (!pace || pace.generated || pace.value < 0) return;
    const group = reportedPaceGroup(activity, scope);

    if (group !== undefined) return { value: pace.value, group };
  };

  if (!activities.some(activity => reported(activity))) return undefined;
  let result = minimum ? Infinity : -Infinity;
  const groups = new Set<string>();

  for (const activity of activities) {
    const pace = reported(activity);
    const group = pace?.group ?? eventPaceGroup(activity.type, scope);

    if (group === undefined) continue;
    let value = pace?.value;

    if (value === undefined) {
      const speed = measurementField(activity, speedType, summaries);

      if (!speed || speed.value < 0) continue;

      if (speed.generated && pendingAggregationSupport(activity).mean) return null;
      value = convert(speed.value);
    }

    groups.add(group);
    result = minimum ? Math.min(result, value) : Math.max(result, value);
  }

  return groups.size === 1 ? result : null;
}

function paceStats(policy: SummaryPolicy, scope: EventPaceScope, summary: MeasurementSummary, activities: readonly ActivityInterface[], summaries: ChildSummaryViews): DataInterface[] {
  return eventPaceStats(scope, rule => {
    let speed = summary.mean;

    if (rule.sourceType !== policy.avg?.target.type) {
      const minimum = rule.sourceType === policy.max?.target.type;
      const retained = reportedPaceExtremum(activities, summaries, scope, rule.target.type, rule.sourceType, rule.convert, minimum);

      if (retained !== undefined) return retained;
      speed = minimum ? summary.maximum : summary.minimum;
    }

    return validHorizontalSpeed(speed) ? rule.convert(speed) : null;
  });
}

export function aggregateEventSpeed(activities: readonly ActivityInterface[], summaries: ChildSummaryViews, event?: EventInterface, placement?: MeasurementOverlapPlacement): DataInterface[] {
  const horizontal = SPEED_SUMMARY_POLICIES.find(policy => policy.sourceTypes.includes(DataSpeed.type))!;
  const adjusted = SPEED_SUMMARY_POLICIES.find(policy => policy.sourceTypes.includes(DataGradeAdjustedSpeed.type))!;
  const [speed, ground, swimming] = aggregateEventMeasurements(activities, speedFamily(horizontal), [undefined, activity => eventPaceGroup(activity.type, 'ground'), activity => eventPaceGroup(activity.type, 'swimming')], summaries, undefined, event, placement, horizontalOverlapFamilies);
  const [grade] = aggregateEventMeasurements(activities, speedFamily(adjusted), [activity => eventPaceGroup(activity.type, 'grade')], summaries, undefined, event, placement);

  return [...materializeMeasurementStats(horizontal, speed), ...materializeMeasurementStats(adjusted, grade),
    ...paceStats(horizontal, 'ground', ground, activities, summaries),
    ...paceStats(horizontal, 'swimming', swimming, activities, summaries),
    ...paceStats(adjusted, 'grade', grade, activities, summaries)];
}
