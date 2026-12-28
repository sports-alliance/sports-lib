import type { ActivityInterface } from '../../activities/activity.interface';
import { aggregationEvidenceEntries, calculationEvidence, currentGeneratedAggregation, reserveSelectionEvidence, storeGeneratedAggregation, type NativeAggregationEvidence } from '../../activities/activity-calculation-evidence';
import { pendingAggregationSupport } from '../../activities/activity-calculation-timing';
import { hasPendingRecordingChange } from '../../activities/activity-calculation-state';
import { DataPower } from '../../data/data.power';
import { DataPowerAvg } from '../../data/data.power-avg';
import { DataPowerMin } from '../../data/data.power-min';
import { DataPowerMax } from '../../data/data.power-max';
import { DataPowerCurve, type DataPowerCurvePoint } from '../../data/data.power-curve';
import { DataPowerNormalized } from '../../data/data.power-normalized';
import { DataPowerWattsPerKg } from '../../data/data.power-watts-per-kg';
import { DataPowerZoneOneDuration } from '../../data/data.power-zone-one-duration';
import { DataPowerZoneTwoDuration } from '../../data/data.power-zone-two-duration';
import { DataPowerZoneThreeDuration } from '../../data/data.power-zone-three-duration';
import { DataPowerZoneFourDuration } from '../../data/data.power-zone-four-duration';
import { DataPowerZoneFiveDuration } from '../../data/data.power-zone-five-duration';
import { DataPowerZoneSixDuration } from '../../data/data.power-zone-six-duration';
import { DataPowerZoneSevenDuration } from '../../data/data.power-zone-seven-duration';
import { DataPowerWork } from '../../data/data.power-work';
import { DataPowerIntensityFactor } from '../../data/data.power-intensity-factor';
import { DataFTP } from '../../data/data.ftp';
import { DataCriticalPower } from '../../data/data.critical-power';
import { DataWPrime } from '../../data/data.w-prime';
import { DataPowerPedalSmoothnessLeft } from '../../data/data.power-pedal-smoothness-left';
import { DataPowerPedalSmoothnessRight } from '../../data/data.power-pedal-smoothness-right';
import { DataPowerTorqueEffectivenessLeft } from '../../data/data.power-torque-effectiveness-left';
import { DataPowerTorqueEffectivenessRight } from '../../data/data.power-torque-effectiveness-right';
import { powerBalanceSides } from '../../streams/stream.derivation.registry';
import { DataWeight } from '../../data/data.weight';
import { isGeneratedStat, removeGeneratedStat } from '../../stats/generated-stat-ownership';
import { addExact, exactDecimal } from '../../streams/recording-clock';
import type { RecordingWindow } from '../../streams/recording-transform';
import { combineIntegrals, durationEstimate, sameIntegral, sumEventScalars, type Integral } from './aggregation-integrals';
import { normalizeIntervals, type RollingNormalization, type RollingWindow } from './normalized-intervals';
import { powerIntervals, type PowerIntervals } from './power-intervals';
import { hasNativeRecording } from '../../streams/stream-views';
import { compatibleActivityMeasurementGroup } from '../../activities/activity.metric-semantics';
import { readAppliedTimerSupport, recordingSupportKey } from '../../activities/active-recording-timeline';
import { eventAggregationDuration, eventAggregationEstimate } from './tss/scoring-duration';
import { hasUncertainTotal, possibleReportedMeasurementSupport, type EventTotalSupport } from './event-recording-timing';
import type { EventInterface } from '../event.interface';
import { CapacityFingerprint } from './capacity-fingerprint';
import { exactPositionKey, overlapRecordingPlacement, type EventMeasurementInterval, type EventObservationComponent, type EventObservationMember } from './event-measurement-overlap-support';
import { completeIntervalProjection, intervalFingerprint, locatedIntervalMember } from './event-interval-reconciliation';
import type { MeasurementContribution } from './measurement-aggregation';
import type { EventAggregationInspection, EventAggregationReason } from './event-aggregation-inspection';
import { reconcilePlaceableContributions, observationComponents, pendingReportedOverlapPeers, retainPendingOverlapSingletons, reconcileObservationComponent, reconcileObservationContributions, type MeasurementOverlapPlacement } from './event-observation-overlap';

export const powerZoneDurationTypes = [DataPowerZoneOneDuration.type, DataPowerZoneTwoDuration.type, DataPowerZoneThreeDuration.type,
  DataPowerZoneFourDuration.type, DataPowerZoneFiveDuration.type, DataPowerZoneSixDuration.type, DataPowerZoneSevenDuration.type];

const powerNumericSummaries = [DataPowerAvg.type, DataPowerMin.type, DataPowerMax.type, DataPowerNormalized.type, DataPowerWattsPerKg.type];

// Power performance metrics and the paired device summaries are sport-scoped.
// General training load and energy retain their established rules.
const powerPerformanceSummaries = new Set([DataPower.type, ...powerNumericSummaries, ...powerZoneDurationTypes, DataPowerCurve.type, DataPowerWork.type,
  DataPowerIntensityFactor.type, DataFTP.type, DataCriticalPower.type, DataWPrime.type,
  ...powerBalanceSides.flatMap(side => [side.powerType, side.balanceType]), DataPowerPedalSmoothnessLeft.type,
  DataPowerPedalSmoothnessRight.type, DataPowerTorqueEffectivenessLeft.type, DataPowerTorqueEffectivenessRight.type]);

export function isEventPowerSummary(type: string): boolean {
  return powerPerformanceSummaries.has(type);
}

export function eligibleEventPowerValue(activity: ActivityInterface, type: string): boolean {
  return !(powerNumericSummaries.includes(type) || powerZoneDurationTypes.includes(type)) || nonnegativeStat(activity, type) !== undefined;
}

function nonnegativeStat(activity: ActivityInterface, type: string): number | undefined {
  const value = activity.getStat<number>(type)?.getValue();

  return value !== undefined && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function nativeEvidence(family: string, weighting: NativeAggregationEvidence['weighting'], integral: Integral,
  support: readonly RecordingWindow[], power: PowerIntervals): NativeAggregationEvidence | undefined {
  if (power.recordingRevision === undefined || integral.denominator <= 0 || !Number.isFinite(integral.numerator)) return;

  return { family, evidenceVersion: 1, calculationVersion: 1, provenance: 'calculated', validity: 'valid', weighting,
    ...integral, support, recordings: [{ type: DataPower.type, revision: power.recordingRevision }] };
}

/** Retain the actual integral used by the activity mean, not its timer duration. */
export function recordPowerMeanEvidence(activity: ActivityInterface, power: PowerIntervals | null): void {
  const family = DataPowerAvg.type;

  if (!isGeneratedStat(activity, family)) {
    storeGeneratedAggregation(activity, family);

    return;
  }

  if (!power) return;

  const evidence = nonnegativeStat(activity, family) === power.coverage.observedAveragePowerWatts ? nativeEvidence(family, 'measurement-integral',
    { numerator: power.integral, denominator: power.coveredDurationMs }, power.support, power) : undefined;

  storeGeneratedAggregation(activity, family, evidence);
}

/** Use the rolling result already produced by the activity calculation. */
export function recordNormalizedPowerEvidence(activity: ActivityInterface, power: PowerIntervals, normalization: RollingNormalization): void {
  const family = DataPowerNormalized.type;

  const evidence = nativeEvidence(family, 'rolling-window-fourth-power',
    { numerator: normalization.fourthSum, denominator: normalization.windowCount }, normalization.representedSupport, power);

  storeGeneratedAggregation(activity, family, evidence);
}

/** Capture a complete earlier native power recording before narrowing it.
 * Mean and rolling evidence share one interval preparation. */
export function retainHistoricalPowerEvidence(activity: ActivityInterface, retained: ReadonlySet<string>, prepared?: PowerIntervals): void {
  if (retained.has(DataPower.type)) return;
  const existing = aggregationEvidenceEntries(calculationEvidence(activity));
  const families = [DataPowerAvg.type, DataPowerNormalized.type].filter(type => isGeneratedStat(activity, type) && !existing?.some(item => item.family === type && item.provenance === 'calculated'));

  if (!families.length) return;
  const stream = activity.getAllStreams().find(item => item.type === DataPower.type && hasNativeRecording(item));

  if (!stream) return;
  const pending = pendingAggregationSupport(activity);
  const prior = pending.priorTimer !== undefined && pending.priorBounds ? { ...readAppliedTimerSupport(pending.priorTimer), bounds: pending.priorBounds } : undefined;
  const power = prepared ?? powerIntervals(activity, stream, prior);

  if (power.recordingRevision === undefined) return;

  for (const family of families) {
    const normalized = family === DataPowerNormalized.type, weighting = normalized ? 'rolling-window-fourth-power' : 'measurement-integral';
    const rolling = normalized && !hasPendingRecordingChange(activity, DataPower.type) ? normalizeIntervals(power.timing.intervals, power.timerStops) : undefined;
    const value = nonnegativeStat(activity, family);
    const actual = normalized ? rolling?.value : power.coverage.observedAveragePowerWatts;

    const evidence = value !== undefined && value === actual && !hasPendingRecordingChange(activity, DataPower.type) ? nativeEvidence(family, weighting,
      { numerator: rolling?.fourthSum ?? power.integral, denominator: rolling?.windowCount ?? power.coveredDurationMs }, rolling?.representedSupport ?? power.support, power) : undefined;

    reserveSelectionEvidence(activity, retained);

    const stored = storeGeneratedAggregation(activity, family, evidence ?? { family, evidenceVersion: 1, calculationVersion: 1, provenance: 'calculated', validity: 'unavailable',
      weighting, numerator: null, denominator: null, recordings: [{ type: DataPower.type, revision: power.recordingRevision }] }, prior?.bounds);

    if (!stored) throw new RangeError('Native aggregation evidence limit prevents preserving selected measurement support');
  }
}

/** Only an independently current generated summary can use calculated evidence. */
function currentIntegral(activity: ActivityInterface, family: string, value: number, proofs: readonly NativeAggregationEvidence[] | undefined): Integral | null | undefined {
  const evidence = currentGeneratedAggregation(activity, family, proofs);

  if (!evidence) return evidence;
  const normalized = family === DataPowerNormalized.type;
  const { numerator, denominator } = evidence;

  if (evidence.weighting !== (normalized ? 'rolling-window-fourth-power' : 'measurement-integral') || numerator === null || denominator === null ||
    (normalized ? Math.pow(numerator / denominator, 0.25) : numerator / denominator) !== value) return null;

  return { numerator, denominator };
}

interface PowerMean extends Integral { measured?: true }

interface NormalizedContribution {
  value: number;
  windows?: Integral;
}

type ReadNativePower = () => PowerIntervals | null;

/** Complete historical recordings can establish their actual contribution
 * without mutating the old activity or fabricating evidence for an omitted source. */
function historicalIntegral(read: ReadNativePower, value: number, normalized = false): Integral | null | undefined {
  const power = read();

  if (!power) return;

  if (!normalized) return power.coverage.observedAveragePowerWatts === value ? { numerator: power.integral, denominator: power.coveredDurationMs } : null;
  const rolling = normalizeIntervals(power.timing.intervals, power.timerStops);

  return rolling.value === value ? { numerator: rolling.fourthSum, denominator: rolling.windowCount } : null;
}

function meanContribution(activity: ActivityInterface, duration: number | null | undefined, pending: boolean, read: ReadNativePower, proofs: readonly NativeAggregationEvidence[] | undefined): PowerMean | null | undefined {
  const value = nonnegativeStat(activity, DataPowerAvg.type);

  if (value === undefined) return;

  if (duration === null || pending && isGeneratedStat(activity, DataPowerAvg.type)) return null;
  let actual = currentIntegral(activity, DataPowerAvg.type, value, proofs);

  if (actual === undefined && isGeneratedStat(activity, DataPowerAvg.type)) actual = historicalIntegral(read, value);

  return actual === undefined ? durationEstimate(value, duration) : actual && { ...actual, measured: true };
}

function bodyMass(activity: ActivityInterface): number | undefined {
  const weight = nonnegativeStat(activity, DataWeight.type);

  return weight !== undefined && weight > 0 ? weight : undefined;
}

/** Current generated ratio in the established activity-summary precision. */
export function derivedPowerWattsPerKg(activity: ActivityInterface): number | undefined {
  const watts = nonnegativeStat(activity, DataPowerAvg.type), weight = bodyMass(activity);

  if (watts === undefined || weight === undefined) return;
  const value = Math.round(watts / weight * 100) / 100;

  return Number.isFinite(value) ? value : undefined;
}

/** A generated ratio never becomes independent merely because its parent was withdrawn. */
export function refreshRelativePowerSummary(activity: ActivityInterface): void {
  const existing = activity.getStat(DataPowerWattsPerKg.type);

  if (existing && !isGeneratedStat(activity, DataPowerWattsPerKg.type)) return;
  const value = derivedPowerWattsPerKg(activity);

  if (value === undefined) removeGeneratedStat(activity, DataPowerWattsPerKg.type);
  else if (existing?.getValue() !== value) activity.addStat(new DataPowerWattsPerKg(value));
}

function relativeContribution(activity: ActivityInterface, mean: PowerMean | null | undefined, duration: number | null | undefined): PowerMean | null | undefined {
  const ratio = nonnegativeStat(activity, DataPowerWattsPerKg.type);
  const generated = isGeneratedStat(activity, DataPowerWattsPerKg.type);

  if (ratio !== undefined && !generated) return durationEstimate(ratio, duration);
  const weight = bodyMass(activity);

  if (weight === undefined || mean === undefined) return;

  return mean && { numerator: mean.numerator / weight, denominator: mean.denominator, measured: mean.measured };
}

function normalizedContribution(activity: ActivityInterface, pending: boolean, read: ReadNativePower, proofs: readonly NativeAggregationEvidence[] | undefined): NormalizedContribution | null | undefined {
  const value = nonnegativeStat(activity, DataPowerNormalized.type);

  if (value === undefined) return;

  if (pending && isGeneratedStat(activity, DataPowerNormalized.type)) return null;
  let windows = currentIntegral(activity, DataPowerNormalized.type, value, proofs);

  if (windows === undefined && isGeneratedStat(activity, DataPowerNormalized.type)) windows = historicalIntegral(read, value, true);

  return windows === null ? null : { value, windows };
}

interface GroupedPowerLeg { group: string; activity: ActivityInterface }

function groupedPowerLegs(activities: readonly ActivityInterface[]): GroupedPowerLeg[] {
  return activities.flatMap(activity => {
    const group = compatibleActivityMeasurementGroup(activity.type);

    return group === undefined ? [] : [{ activity, group }];
  });
}

export interface LegPower extends GroupedPowerLeg {
  read: ReadNativePower;
  applied?: { active: readonly RecordingWindow[]; stops: readonly number[]; bounds: RecordingWindow };
  proofs?: readonly NativeAggregationEvidence[];
  minimum?: number | null;
  maximum?: number | null;
  mean?: PowerMean | null;
  relative?: PowerMean | null;
  normalized?: NormalizedContribution | null;
}

interface PreparedPowerAggregation {
  proofs?: readonly NativeAggregationEvidence[];
  pending: ReturnType<typeof pendingAggregationSupport>;
}

function preparePowerLeg({ activity, group }: GroupedPowerLeg, historical = false, prepared?: PreparedPowerAggregation, readPending = pendingAggregationSupport): LegPower {
  const generated = powerNumericSummaries.some(type => isGeneratedStat(activity, type));
  const pending = generated ? prepared?.pending ?? readPending(activity) : undefined;
  const proofs = generated ? prepared?.proofs ?? aggregationEvidenceEntries(calculationEvidence(activity)) : undefined;

  const applied = historical && pending?.priorTimer !== undefined && pending.priorBounds ?
    { ...readAppliedTimerSupport(pending.priorTimer), bounds: pending.priorBounds } : undefined;

  let history: PowerIntervals | null | undefined;

  const read = (): PowerIntervals | null => {
    if (history !== undefined) return history;
    const power = activity.getAllStreams().find(stream => stream.type === DataPower.type);

    history = power && hasNativeRecording(power) ? powerIntervals(activity, power, applied) : null;

    return history;
  };

  const duration = activity.getStat(DataPowerAvg.type) || activity.getStat(DataPowerWattsPerKg.type) ? eventAggregationDuration(activity) : undefined;
  const pendingMean = !!pending?.mean && !applied;
  const mean = meanContribution(activity, applied && isGeneratedStat(activity, DataPowerAvg.type) ? undefined : duration, pendingMean, read, proofs);

  return { activity, group, read, applied, proofs, mean, relative: relativeContribution(activity, mean, duration),
    normalized: normalizedContribution(activity, !!pending?.normalized && !applied, read, proofs),
    minimum: extremumContribution(activity, DataPowerMin.type, pendingMean), maximum: extremumContribution(activity, DataPowerMax.type, pendingMean) };
}

/** Read the same current eligible native or estimated terms as event power. */
export function diagnosticPowerContributions(activity: ActivityInterface, proofs: readonly NativeAggregationEvidence[], pending: ReturnType<typeof pendingAggregationSupport>): ReadonlyMap<string, MeasurementContribution> {
  const group = compatibleActivityMeasurementGroup(activity.type), result = new Map<string, MeasurementContribution>();

  if (group === undefined) return result;
  const leg = preparePowerLeg({ activity, group }, false, { proofs, pending }), estimate = eventAggregationEstimate(activity);

  for (const [family, mean] of [[DataPowerAvg.type, leg.mean], [DataPowerWattsPerKg.type, leg.relative]] as const) {
    const weighting = mean?.measured ? 'measurement-integral' : estimate?.weighting;

    if (mean && mean.denominator > 0 && weighting) result.set(family, { integral: mean, weighting });
  }

  if (leg.normalized?.windows) result.set(DataPowerNormalized.type, { integral: leg.normalized.windows, weighting: 'rolling-window-fourth-power' });

  return result;
}

const powerOverlapPolicies = [
  { key: 'mean', family: DataPowerAvg.type, weighting: 'measurement-integral' },
  { key: 'relative', family: DataPowerWattsPerKg.type, weighting: 'measurement-integral' },
  { key: 'normalized', family: DataPowerNormalized.type, weighting: 'rolling-window-fourth-power' }
] as const;

export const powerOverlapFamilies = powerOverlapPolicies.map(policy => policy.family);

export type PowerOverlapPolicy = typeof powerOverlapPolicies[number];

export interface PowerOverlapItem {
  activity: ActivityInterface;
  leg: LegPower;
  policy: PowerOverlapPolicy;
  integral: Integral;
  measured: boolean;
}

function powerOverlapItem(leg: LegPower, policy: PowerOverlapPolicy): PowerOverlapItem | null | undefined {
  const { activity } = leg;

  if (policy.key === 'normalized') {
    const contribution = leg.normalized;

    return contribution && { activity, leg, policy, integral: contribution.windows ?? { numerator: contribution.value, denominator: 1 }, measured: contribution.windows !== undefined };
  }

  const mean = leg[policy.key];

  if (!mean || mean.denominator === 0) return mean === null ? null : undefined;

  if (!Number.isFinite(mean.numerator) || !Number.isFinite(mean.denominator)) return null;
  const { measured, ...integral } = mean;

  return { activity, leg, policy, integral, measured: !!measured };
}

/** Clip original power only to the support of the actual rolling windows.
 * Ordinary means retain their original eligible intervals. */
function powerOverlapReadings(power: PowerIntervals, support: readonly RecordingWindow[], mass?: number): EventMeasurementInterval[] | undefined {
  const readings: EventMeasurementInterval[] = [], intervals = power.timing.intervals;
  let index = 0;

  for (const window of support) {
    while (intervals[index] && intervals[index].end <= window.start) index++;
    let previousRun: number | undefined;

    for (let current = index; current < intervals.length && intervals[current].start < window.end; current++) {
      const interval = intervals[current], sourceValue = interval.sample.value!, value = mass === undefined ? sourceValue : sourceValue / mass;

      if (!Number.isFinite(value)) return;
      const start = Math.max(window.start, interval.start), end = Math.min(window.end, interval.end);
      const source = mass !== undefined ? sourceValue : undefined, previous = readings[readings.length - 1];

      // Consecutive equal readings describe one positioned effort. Real
      // breaks and original rolling support boundaries remain separate.
      if (previous && previousRun === interval.run && previous.end === start && previous.value === value && previous.sourceValue === source) previous.end = end;
      else readings.push({ start, end, value, ...(source !== undefined && { sourceValue: source }) });
      previousRun = interval.run;
    }
  }

  return readings;
}

/** Mean, relative and rolling power share the same applied clock and original
 * source revision. Rolling windows are visited only for an overlap member. */
function powerOverlapMember(item: PowerOverlapItem, placement?: MeasurementOverlapPlacement): EventObservationMember {
  const { activity, leg, policy, integral, measured } = item, normalized = policy.key === 'normalized';
  const reported = measured ? undefined : placement?.reportedWindows?.get(activity), prior = measured ? undefined : placement?.priorReported?.windows.get(activity);
  const { current, bounds, date, coverage, origin } = overlapRecordingPlacement(activity, leg.applied, reported);
  const proof = measured ? currentGeneratedAggregation(activity, normalized ? DataPowerNormalized.type : DataPowerAvg.type, leg.proofs) : undefined;
  const power = measured ? leg.read() : null, revision = proof?.recordings?.find(recording => recording.type === DataPower.type)?.revision ?? power?.recordingRevision;
  const mass = measured && policy.key === 'relative' ? bodyMass(activity) : undefined;
  const windows: RollingWindow[] = [];
  const rolling = normalized && power ? normalizeIntervals(power.timing.intervals, power.timerStops, (start, end, fourthPower) => windows.push({ start, end, fourthPower })) : undefined;
  const support = measured ? proof?.support ?? (normalized ? rolling?.representedSupport : power?.support) ?? coverage : reported ?? possibleReportedMeasurementSupport(activity, current, coverage);

  const known = power && revision !== undefined && power.recordingRevision === revision && (normalized ?
    rolling?.fourthSum === integral.numerator && rolling.windowCount === integral.denominator : !!leg.mean?.measured && sameIntegral(leg.mean, { numerator: power.integral, denominator: power.coveredDurationMs }));

  const intervals = known ? powerOverlapReadings(power, support, mass) : undefined;
  const hash = new CapacityFingerprint();
  hash.add('basis', JSON.stringify([policy.family, activity.getID(), activity.type, nonnegativeStat(activity, policy.family), integral.numerator, integral.denominator,
    measured, mass, revision, date?.dateStart ?? +activity.startDate, date?.dateEnd ?? +activity.endDate, date?.originFractionMs ?? current.originFractionMs,
    bounds.start, bounds.end, recordingSupportKey(support)]));
  let fingerprint: string | undefined;

  if (normalized && intervals) {
    const evidence = new CapacityFingerprint();
    evidence.add('power', intervalFingerprint(intervals, origin));

    // The waveform and positioned windows establish equality independently
    // of their binary64 fourth-power summation.
    for (const window of windows) evidence.add('window', JSON.stringify([exactPositionKey(addExact(origin, exactDecimal(window.start))), exactPositionKey(addExact(origin, exactDecimal(window.end)))]));
    fingerprint = evidence.digest('intervals-v1');
  }

  return locatedIntervalMember({ activity, integral, owner: activity.getStat(policy.family) || undefined, origin, recording: bounds, support,
    ...(prior && { reportedSupport: prior }), ...(intervals?.length && { intervals, ...(normalized && { rolling: windows, fingerprint }) }) }, hash);
}

export function capturePowerOverlapMembers(activity: ActivityInterface, families: ReadonlySet<string>, pending: ReturnType<typeof pendingAggregationSupport>): [string, EventObservationMember][] {
  if (!powerOverlapFamilies.some(family => families.has(family))) return [];
  const grouped = groupedPowerLegs([activity]);

  if (!grouped.length) return [];
  const leg = preparePowerLeg(grouped[0], true, { pending });

  return powerOverlapPolicies.flatMap(policy => {
    const item = families.has(policy.family) ? powerOverlapItem(leg, policy) : undefined;

    return item?.measured ? [[policy.family, powerOverlapMember(item)]] : [];
  });
}

export function powerOverlapComponents(activities: readonly ActivityInterface[], placement: MeasurementOverlapPlacement, pendingDates: ReadonlySet<ActivityInterface>,
  retained: ReadonlySet<ActivityInterface>, pending: ReadonlyMap<ActivityInterface, ReturnType<typeof pendingAggregationSupport>>,
  pendingGroups: MeasurementOverlapPlacement['groups']): EventObservationComponent[] {
  const legs = groupedPowerLegs(activities).map(leg => preparePowerLeg(leg, true, { pending: pending.get(leg.activity)! }));

  return powerOverlapPolicies.flatMap(policy => {
    const groups = new Map<string, PowerOverlapItem[]>();

    for (const leg of legs) {
      const item = powerOverlapItem(leg, policy);

      if (!item) continue;
      const items = groups.get(leg.group) ?? [];
      items.push(item);
      groups.set(leg.group, items);
    }

    return [...groups.values()].flatMap(items => {
      const peers = pendingGroups.length ? pendingReportedOverlapPeers(pendingGroups,
        new Set(items.flatMap(item => !item.measured && pendingDates.has(item.activity) ? [item.activity] : [])), items) : undefined;

      const components = observationComponents(items, policy.family, item => powerOverlapMember(item), true, undefined, true, policy.weighting, placement,
        activity => retained.has(activity) || !!peers?.has(activity));

      retainPendingOverlapSingletons(components, peers);

      return components;
    });
  });
}

/** Keep absent measurements distinct from unresolved evidence or incompatible contributors. */
function compatibleContributions<Leg extends { group: string }, T>(legs: readonly Leg[], read: (leg: Leg) => T | null | undefined): T[] | null {
  const groups = new Set<string>(), contributions: T[] = [];

  for (const leg of legs) {
    const value = read(leg);

    if (value === null) return null;

    if (value === undefined) continue;
    groups.add(leg.group);
    contributions.push(value);
  }

  return groups.size > 1 ? null : contributions;
}

/** Each power zone is a separate sport-specific duration contribution. */
function aggregatePowerZoneDurations(legs: readonly GroupedPowerLeg[], totalSupport: EventTotalSupport | undefined, inspection?: EventAggregationInspection): ReadonlyMap<string, number | undefined> {
  const eligible = new Set(legs.map(leg => leg.activity));

  return new Map(powerZoneDurationTypes.map(type => {
    const contributions = compatibleContributions(legs, ({ activity }) => nonnegativeStat(activity, type));
    let value: number | undefined, reason: EventAggregationReason | undefined;

    if (!contributions) reason = 'incompatible-sport';
    else if (!contributions.length) reason = 'missing-support';
    else if (hasUncertainTotal(totalSupport, activity => eligible.has(activity) ? nonnegativeStat(activity, type) : undefined)) reason = 'unresolved-overlap';
    else {
      const seconds = sumEventScalars(contributions, duration => duration);

      if (seconds !== undefined && Number.isFinite(seconds)) value = seconds;
    }

    inspection?.field(type, value ?? null, ['sum'], null, contributions?.length ?? null, null, reason ? [reason] : undefined);

    return [type, value];
  }));
}

/** A reported power summary establishes the leg's power family even when no
 * curve can be recovered. An absent power family contributes neither. */
export function compatibleEventPowerCurves(activities: readonly ActivityInterface[]): DataPowerCurvePoint[][] | null {
  return compatibleContributions(groupedPowerLegs(activities), ({ activity }) => {
    const points = activity.getStat<DataPowerCurvePoint[]>(DataPowerCurve.type)?.getValue();

    return points?.length || powerNumericSummaries.some(type => nonnegativeStat(activity, type) !== undefined) ? points ?? [] : undefined;
  });
}

function extremumContribution(activity: ActivityInterface, type: string, pending: boolean): number | null | undefined {
  const value = nonnegativeStat(activity, type);

  return value !== undefined && pending && isGeneratedStat(activity, type) ? null : value;
}

function aggregateExtremum(legs: readonly LegPower[], key: 'minimum' | 'maximum', field: string, select: (left: number, right: number) => number,
  inspection?: EventAggregationInspection): number | null {
  const values = compatibleContributions(legs, leg => leg[key]);
  const result = values?.length ? values.reduce((left, right) => select(left, right)) : null;

  if (inspection) {
    const pending = legs.filter(leg => leg[key] === null).length;
    const reason: EventAggregationReason | undefined = values === null ? pending ? 'pending-support' : 'incompatible-sport' : !values.length ? 'missing-support' : undefined;
    inspection.field(field, result, ['extremum'], null, values?.length ?? null, pending, reason ? [reason] : undefined);
  }

  return result;
}

function aggregateMean(contributions: Integral[] | null): number | null {
  const combined = contributions && combineIntegrals(contributions);

  return combined ? combined.numerator / combined.denominator : null;
}

interface NormalizedAggregate extends Integral {
  value: number;
  method: 'native' | 'reported-only' | 'mixed';
}

/** Never construct a window across legs or invent window counts for reported NP. */
function aggregateNormalized(items: PowerOverlapItem[] | null, resolved: Integral[] | null, repeated?: ReadonlySet<ActivityInterface>): NormalizedAggregate | null {
  if (!items?.length || !resolved) return null;
  const native = items.filter(item => item.measured).length;
  const method = native === items.length ? 'native' : native ? 'mixed' : 'reported-only';

  const combined = combineIntegrals(method === 'native' ? resolved :
    items.flatMap(item => repeated?.has(item.activity) ? [] : [{ numerator: item.leg.normalized!.value, denominator: 1 }]));

  if (!combined) return null;
  const quotient = combined.numerator / combined.denominator;

  return { ...combined, value: method === 'native' ? Math.pow(quotient, 0.25) : quotient, method };
}

/** Complete positioned efforts are counted once in a mixed per-leg estimate,
 * even when the established component was restored from omitted originals. */
function repeatedPowerEfforts(component: EventObservationComponent, repeated: Set<ActivityInterface>): void {
  const saved = component.proof && new Map(component.proof.members.map(member => [member.activity, member]));
  const complete = new Map<string, EventObservationMember>();

  for (const member of component.members) {
    const fingerprint = member.fingerprint ?? saved?.get(member.activity)?.fingerprint;

    if (!fingerprint) continue;
    const previous = complete.get(fingerprint);

    const projection = previous && completeIntervalProjection(component.weighting, [previous.integral, member.integral]);

    if (projection === previous?.integral && previous) repeated.add(member.activity);
    else {
      if (projection && previous) repeated.add(previous.activity);
      complete.set(fingerprint, member);
    }
  }
}

interface WattComponent {
  activities: ReadonlySet<ActivityInterface>;
  terms: Integral[] | null;
}

/** A relative mean with one current mass shares the actual watt reconciliation.
 * A missing relative summary or changed body mass cannot invalidate watts. */
function relativePowerFromWatts(component: EventObservationComponent, items: ReadonlyMap<ActivityInterface, PowerOverlapItem>,
  wattComponents?: ReadonlyMap<ActivityInterface, WattComponent>, event?: EventInterface, placement?: MeasurementOverlapPlacement): Integral[] | undefined {
  const members = component.members.map(member => items.get(member.activity)!);
  const mass = bodyMass(members[0].activity);

  if (mass === undefined || members.some(item => !item.measured || bodyMass(item.activity) !== mass)) return;
  const previous = wattComponents?.get(members[0].activity);

  // The usual case has the same eligible contributors for watts and W/kg.
  // A narrower relative-mean selection must resolve its own watt subset.
  if (previous?.activities.size === members.length && members.every(item => previous.activities.has(item.activity)))
    return previous.terms?.map(({ numerator, denominator }) => ({ numerator: numerator / mass, denominator }));

  const watts = members.map(item => powerOverlapItem(item.leg, powerOverlapPolicies[0]));

  if (watts.some(item => !item)) return;

  const wattPlacement = placement?.inspection ? { ...placement, inspection: undefined } : placement;

  const terms = reconcileObservationContributions(watts.filter(item => !!item), DataPowerAvg.type,
    item => powerOverlapMember(item, wattPlacement), event, 'measurement-integral', wattPlacement);

  return terms?.map(({ numerator, denominator }) => ({ numerator: numerator / mass, denominator }));
}

/** Combine compatible activity summaries without recalculating or editing the children. */
export function aggregateEventPower(activities: readonly ActivityInterface[], totalSupport?: EventTotalSupport, event?: EventInterface, placement?: MeasurementOverlapPlacement) {
  const grouped = groupedPowerLegs(activities), legs = grouped.map(leg => preparePowerLeg(leg, false, undefined, placement?.readPending));
  const inspect = placement?.inspection, unplaced = inspect ? new Set<string>() : undefined;

  const terms = (policy: PowerOverlapPolicy, items = compatibleContributions(legs, leg => powerOverlapItem(leg, policy)),
    resolve?: (component: EventObservationComponent, items: readonly PowerOverlapItem[], placed?: MeasurementOverlapPlacement) => Integral[] | null | undefined): Integral[] | null => {
    const available = items ?? (inspect ? compatibleContributions(legs, leg => powerOverlapItem(leg, policy) ?? undefined) : null);

    if (!available) return null;

    const resolved = reconcilePlaceableContributions(available, item => !item.measured, placement,
      (placeable, placed) => reconcileObservationContributions(placeable, policy.family, item => powerOverlapMember(item, placed), event, policy.weighting, placed,
        resolve ? component => resolve(component, placeable, placed) : undefined), unplaced && (() => { unplaced.add(policy.family); }));

    return items ? resolved : null;
  };

  const normalizedItems = compatibleContributions(legs, leg => powerOverlapItem(leg, powerOverlapPolicies[2]));
  const mixed = normalizedItems?.some(item => item.measured) && normalizedItems.some(item => !item.measured);
  const repeated = mixed ? new Set<ActivityInterface>() : undefined;
  let relativeItems: ReadonlyMap<ActivityInterface, PowerOverlapItem> | undefined, wattComponents: Map<ActivityInterface, WattComponent> | undefined;

  const meanItems = compatibleContributions(legs, leg => powerOverlapItem(leg, powerOverlapPolicies[0]));

  const meanTerms = terms(powerOverlapPolicies[0], meanItems, component => {
    const resolved = reconcileObservationComponent(component, inspect?.overlap);
    const group = { activities: new Set(component.members.map(member => member.activity)), terms: resolved };

    wattComponents ??= new Map();

    for (const activity of group.activities) wattComponents.set(activity, group);

    return resolved;
  });

  const mean = aggregateMean(meanTerms);

  const relativeContributors = compatibleContributions(legs, leg => powerOverlapItem(leg, powerOverlapPolicies[1]));

  const relativeTerms = terms(powerOverlapPolicies[1], relativeContributors, (component, items, placed) => {
    relativeItems ??= new Map(items.map(item => [item.activity, item]));
    const resolved = relativePowerFromWatts(component, relativeItems, wattComponents, event, placed);

    if (resolved) inspect?.overlap(component, 'resolved', resolved);

    return resolved;
  });

  const relative = aggregateMean(relativeTerms);

  const normalized = aggregateNormalized(normalizedItems, terms(powerOverlapPolicies[2], normalizedItems, repeated ? component => {
    const resolved = reconcileObservationComponent(component, inspect?.overlap);

    if (resolved) repeatedPowerEfforts(component, repeated);

    return resolved;
  } : undefined), repeated);

  if (inspect) {
    const report = (policy: PowerOverlapPolicy, items: PowerOverlapItem[] | null, value: number | null, integrals: Integral[] | null) =>
      inspect.power({ policy, items, value, integrals, legs, read: leg => powerOverlapItem(leg, policy), unplaced: unplaced?.has(policy.family) === true });

    report(powerOverlapPolicies[0], meanItems, mean, meanTerms);
    report(powerOverlapPolicies[1], relativeContributors, relative, relativeTerms);
    report(powerOverlapPolicies[2], normalizedItems, normalized?.value ?? null, normalized ? [normalized] : null);
  }

  return { mean, relative, normalized,
    minimum: aggregateExtremum(legs, 'minimum', DataPowerMin.type, Math.min, inspect),
    maximum: aggregateExtremum(legs, 'maximum', DataPowerMax.type, Math.max, inspect), zones: aggregatePowerZoneDurations(grouped, totalSupport, inspect) };
}
