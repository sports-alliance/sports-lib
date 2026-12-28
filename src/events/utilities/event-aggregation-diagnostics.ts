import { aggregationEvidenceEntries, calculationEvidence, currentGeneratedAggregation } from '../../activities/activity-calculation-evidence';
import { eventSummaryMetricView } from '../../activities/activity.metric-semantics';
import { hasStaleEventCalculations } from '../../activities/activity-editing';
import type { DataInterface, DefaultDataValue } from '../../data/data.interface';
import { DataCadenceMin } from '../../data/data.cadence-min';
import { DataCadenceMax } from '../../data/data.cadence-max';
import { DataStrokeRateMin } from '../../data/data.stroke-rate-min';
import { DataStrokeRateMax } from '../../data/data.stroke-rate-max';
import { DataAscent } from '../../data/data.ascent';
import { DataDescent } from '../../data/data.descent';
import { DataDistance } from '../../data/data.distance';
import { DataDuration } from '../../data/data.duration';
import { DataElapsedTime } from '../../data/data.elapsed-time';
import { DataEnergy } from '../../data/data.energy';
import { DataFeeling } from '../../data/data.feeling';
import { DataGradeAdjustedPaceAvg } from '../../data/data.grade-adjusted-pace-avg';
import { DataGradeAdjustedSpeedAvg } from '../../data/data.grade-adjusted-speed-avg';
import { DataHeartRateMin } from '../../data/data.heart-rate-min';
import { DataHeartRateMax } from '../../data/data.heart-rate-max';
import { DataMovingTime } from '../../data/data.moving-time';
import { DataPaceAvg } from '../../data/data.pace-avg';
import { DataPause } from '../../data/data.pause';
import { DataPowerAvg } from '../../data/data.power-avg';
import { DataPowerMin } from '../../data/data.power-min';
import { DataPowerMax } from '../../data/data.power-max';
import { DataRPE } from '../../data/data.rpe';
import { DataSpeedAvg } from '../../data/data.speed-avg';
import { DataSwimPaceAvg } from '../../data/data.swim-pace-avg';
import { DataTimerTime } from '../../data/data.timer-time';
import { compareExactDecimals } from '../../streams/recording-clock';
import { isGeneratedStat } from '../../stats/generated-stat-ownership';
import { independentEventSpeedPaces } from '../../stats/speed-derived-stats';
import type { ActivityInterface } from '../../activities/activity.interface';
import { eventActivitySnapshot } from '../event';
import type { EventInterface } from '../event.interface';
import { inspectEventSummary } from './activity.utilities';
import { combineExactTerms, combineIntegrals, exactTerms, integralFromTerms, type Integral } from './aggregation-integrals';
import type { EventAggregationInspection, EventAggregationReason, EventAggregationWeighting } from './event-aggregation-inspection';
import { hasOriginalSupport } from './event-measurement-overlap-support';
import { eventOverlapSummaryFamilies } from './measurement-aggregation';
import { eventAggregationEstimate } from './tss/scoring-duration';
import { powerZoneDurationTypes } from './power-aggregation';

export type { EventAggregationWeighting, EventAggregationReason } from './event-aggregation-inspection';

export type EventAggregationMethod = EventAggregationWeighting | 'mixed-duration-weighted' | 'mixed-leg-mean' | 'independent-event-pace' | 'unavailable';

export type EventAggregationAuthority = 'reported' | 'generated' | 'absent';

/** Counts refer to actual eligible components, not all intersecting Dates. */
export interface EventAggregationOverlapDiagnostics {
  readonly components: number;
  readonly repeatedComponents: number;
  readonly conflictingComponents: number;
  readonly unresolvedComponents: number;
  readonly retainedComponents: number;
}

/** A field's saved authority and independently resolvable present aggregation. */
export interface EventAggregationFieldDiagnostics {
  readonly field: string;
  /** Authority of the raw saved field, before event sport normalization. */
  readonly authority: EventAggregationAuthority;
  /** Authority of the field that would be published with the current inputs. */
  readonly effectiveAuthority: EventAggregationAuthority;
  /** Canonical name of the original reported event field, when one governs the result. */
  readonly authoritySource: string | null;
  readonly savedValue: number | null;
  readonly calculatedValue: number | null;
  readonly value: number | null;
  /** Whether a separately supplied value differs from an established calculation. */
  readonly disagreement: boolean | null;
  readonly method: EventAggregationMethod;
  readonly weightings: readonly EventAggregationWeighting[];
  readonly weightingCounts: readonly { readonly weighting: EventAggregationWeighting; readonly contributors: number }[];
  readonly numerator: number | null;
  readonly denominator: number | null;
  readonly denominatorUnit: 'milliseconds' | 'observations' | 'windows' | 'contributors' | null;
  /** Pace terms describe the underlying speed field, in its canonical units. */
  readonly supportField: string;
  readonly eligibleContributors: number | null;
  readonly unresolvedContributors: number | null;
  readonly overlap: EventAggregationOverlapDiagnostics;
  readonly reasons: readonly EventAggregationReason[];
}

export interface EventAggregationDiagnostics {
  readonly availability: 'available' | 'unavailable';
  readonly activityCount: number | null;
  readonly stale: boolean | null;
  readonly fields: readonly EventAggregationFieldDiagnostics[];
}

interface FieldEvidence {
  result: number | null;
  weightings: readonly EventAggregationWeighting[];
  weightingCounts: readonly { weighting: EventAggregationWeighting; contributors: number }[];
  terms: Integral | null;
  eligible: number | null;
  unresolved: number | null;
  reasons: readonly EventAggregationReason[];
}

function emptyOverlap() {
  return { components: 0, repeatedComponents: 0, conflictingComponents: 0, unresolvedComponents: 0, retainedComponents: 0 };
}

function numeric(value: DefaultDataValue | undefined): number | null {
  return Number.isFinite(value) || value === Infinity || value === -Infinity ? Number(value) : null;
}

function combinedTerms(terms: readonly Integral[] | null, exact?: boolean): Integral | null {
  if (!terms?.length) return null;

  return exact || terms.some(term => term.exact?.divisor !== undefined) ? integralFromTerms(combineExactTerms(terms.map(exactTerms))) : combineIntegrals([...terms]);
}

function methodFor(weightings: readonly EventAggregationWeighting[], calculated: number | null): EventAggregationMethod {
  if (calculated === null || !weightings.length) return 'unavailable';

  if (weightings.length === 1) return weightings[0];

  return weightings.includes('reported-leg-mean') ? 'mixed-leg-mean' : 'mixed-duration-weighted';
}

function denominatorUnit(method: EventAggregationMethod): EventAggregationFieldDiagnostics['denominatorUnit'] {
  switch (method) {
    case 'sample-count': return 'observations';
    case 'rolling-window-fourth-power': return 'windows';
    case 'mixed-leg-mean': case 'reported-leg-mean': return 'contributors';
    case 'measurement-integral': case 'active-timer-estimate': case 'elapsed-duration-estimate': case 'mixed-duration-weighted': return 'milliseconds';
    default: return null;
  }
}

/** Only built-in events expose a guaranteed non-mutating membership snapshot. */
function activitySnapshot(event: EventInterface): ActivityInterface[] | undefined {
  if (eventActivitySnapshot in event && event[eventActivitySnapshot] instanceof Function) return event[eventActivitySnapshot]();
}

export function eventAggregationDiagnostics(event: EventInterface): EventAggregationDiagnostics {
  const activities = activitySnapshot(event);

  if (!activities) return { availability: 'unavailable', activityCount: null, stale: null, fields: [] };
  const evidence = new Map<string, FieldEvidence>(), overlaps = new Map<string, ReturnType<typeof emptyOverlap>>();

  const inspection: EventAggregationInspection = {
    field(field, value, weightings, terms, eligible, unresolved, reasons = [], exact, sources) {
      const counts = new Map<EventAggregationWeighting, number>();

      for (const weighting of weightings) counts.set(weighting, (counts.get(weighting) ?? 0) + 1);
      const weighted = weightings.filter(weighting => denominatorUnit(weighting) !== null);

      const detached = sources?.some(({ activity, family }) => {
        const proof = currentGeneratedAggregation(activity, family, aggregationEvidenceEntries(calculationEvidence(activity)));

        return proof?.validity === 'valid' && proof.recordings.some(recording => !activity.getAllStreams().some(stream => stream.type === recording.type));
      });

      evidence.set(field, { result: value, weightings: [...counts.keys()], weightingCounts: weighted.length ? [...counts].map(([weighting, contributors]) => ({ weighting, contributors })) : [],
        terms: combinedTerms(terms, exact), eligible, unresolved, reasons: detached ? [...reasons, 'detached-evidence'] : reasons });
    },
    measurement({ family, policy, result, value, useCounts, terms, unplaced }) {
      const reasons: EventAggregationReason[] = [];

      if (result.unresolved) reasons.push(result.pendingCount ? 'pending-support' : 'unresolved-input');

      if (result.meanGroups.size > 1) reasons.push('incompatible-sport');

      if (unplaced) reasons.push('unplaced-support');
      const inputs = useCounts ? result.counted : result.measured;
      const weightings = useCounts ? result.counted.map(() => 'sample-count' as const) : result.measured.map(item => item.weighting);

      if (!weightings.length && !reasons.length) reasons.push('missing-support');
      const sources = inputs.filter(item => item.field.generated).map(item => ({ activity: item.activity, family: item.field.source }));
      inspection.field(family, value.mean, weightings, terms, weightings.length, result.unresolvedCount ?? 0, reasons, !!policy.rounding, sources);

      if (family === policy.mean) {
        if (policy.minimum) inspection.field(policy.minimum, value.minimum, ['extremum'], null, null, null, result.unresolvedMinimum ? ['pending-support'] : result.minimumGroups.size > 1 ? ['incompatible-sport'] : undefined);

        if (policy.maximum) inspection.field(policy.maximum, value.maximum, ['extremum'], null, null, null, result.unresolvedMaximum ? ['pending-support'] : result.maximumGroups.size > 1 ? ['incompatible-sport'] : undefined);
      }
    },
    power({ policy, items, value, integrals, legs, read, unplaced }) {
      const reasons: EventAggregationReason[] = [];
      const unresolvedItems = items === null ? legs.map(read) : [];
      const available = items ?? unresolvedItems.filter(item => !!item);
      const unresolved = unresolvedItems.filter(item => item === null).length;

      if (items === null) reasons.push(unresolved ? 'unresolved-input' : 'incompatible-sport');

      if (unplaced) reasons.push('unplaced-support');

      if (!available.length && !reasons.length) reasons.push('missing-support');

      const weightings: EventAggregationWeighting[] = available.map(item => {
        if (policy.key === 'normalized') return item.measured ? 'rolling-window-fourth-power' : 'reported-leg-mean';

        return item.measured ? 'measurement-integral' : eventAggregationEstimate(item.activity)?.weighting ?? 'unknown';
      });

      const sources = available.filter(item => item.measured).map(item => ({ activity: item.activity, family: policy.key === 'relative' ? DataPowerAvg.type : policy.family }));
      inspection.field(policy.family, value, weightings, integrals, available.length, unresolved, reasons, false, sources);
    },
    overlap(component, outcome, terms, repeated) {
      const field = component.family, overlap = overlaps.get(field) ?? emptyOverlap();
      overlap.components++;

      if (outcome === 'conflict') overlap.conflictingComponents++;

      if (outcome === 'unresolved') overlap.unresolvedComponents++;

      if (component.proof && component.members.some(member => !hasOriginalSupport(member))) overlap.retainedComponents++;

      if (!repeated && terms && (repeated === undefined || component.proof)) {
        const original = combineExactTerms(component.members.map(member => exactTerms(member.integral))), combined = combineExactTerms(terms.map(exactTerms));
        const quantity = component.weighting === 'increment-total' ? 'numerator' : 'denominator';
        const left = { ...combined[quantity], coefficient: combined[quantity].coefficient * (original.divisor ?? BigInt(1)) };
        const right = { ...original[quantity], coefficient: original[quantity].coefficient * (combined.divisor ?? BigInt(1)) };
        repeated = compareExactDecimals(left, right) < 0;
      }

      if (repeated) overlap.repeatedComponents++;
      overlaps.set(field, overlap);
    },
    reuseOverlap(source, target) {
      const overlap = overlaps.get(source);

      if (overlap) overlaps.set(target, { ...overlap });
    }
  };

  const calculated = new Map<string, DataInterface>();
  const types = activities.map(activity => activity.type), normalized = eventSummaryMetricView(event, types);

  if (activities.length) for (const stat of inspectEventSummary(event, activities, inspection)) calculated.set(stat.getType(), stat);
  const projected = new Map(normalized.stats), normalizedGenerated = (type: string) => isGeneratedStat(event, normalized.sources.get(type) ?? type);
  const generated = new Set<string>();

  for (const [type, stat] of calculated) {
    if (!projected.has(type) || normalizedGenerated(type)) {
      projected.set(type, stat);
      generated.add(type);
    }
  }

  const projection = {
    target: {
      getStat<T = DefaultDataValue>(type: string): DataInterface<T> | undefined {
        // SAFETY: the registered speed-derived rule requests the value type of its canonical statistic.
        return projected.get(type) as DataInterface<T> | undefined;
      }
    },
    isGenerated: (type: string) => generated.has(type) || normalizedGenerated(type)
  };

  const independentPaces = new Map(independentEventSpeedPaces(event, types, new Set(calculated.keys()), projection).filter(stat =>
    activities.length !== 1 || !activities[0].getStat(stat.getType()) || isGeneratedStat(activities[0], stat.getType())).map(stat => [stat.getType(), stat.getValue()]));

  const paceSources = new Map([[DataPaceAvg.type, DataSpeedAvg.type], [DataSwimPaceAvg.type, DataSpeedAvg.type], [DataGradeAdjustedPaceAvg.type, DataGradeAdjustedSpeedAvg.type]]);

  const fields = new Set([...eventOverlapSummaryFamilies().keys(), ...paceSources.keys(), ...powerZoneDurationTypes,
    DataDuration.type, DataTimerTime.type, DataElapsedTime.type, DataPause.type, DataMovingTime.type, DataDistance.type, DataEnergy.type, DataAscent.type, DataDescent.type,
    DataFeeling.type, DataRPE.type, DataHeartRateMin.type, DataHeartRateMax.type, DataPowerMin.type, DataPowerMax.type, DataCadenceMin.type, DataCadenceMax.type,
    DataStrokeRateMin.type, DataStrokeRateMax.type, ...normalized.excludedTerrain, ...evidence.keys()]);

  return { availability: 'available', activityCount: activities.length, stale: hasStaleEventCalculations(event, activities), fields: [...fields].sort().map(field => {
    const source = paceSources.get(field) ?? field, data = evidence.get(field) ?? (field === DataGradeAdjustedPaceAvg.type ? evidence.get(source) : undefined);
    const overlap = overlaps.get(field) ?? (field === DataGradeAdjustedPaceAvg.type ? overlaps.get(source) : undefined) ?? emptyOverlap();
    const savedValue = numeric(event.getStat(field)?.getValue()), childValue = normalized.excludedTerrain.has(field) ? null : numeric(calculated.get(field)?.getValue()) ?? (source === field ? data?.result : null) ?? null;
    const authority: EventAggregationAuthority = savedValue === null ? 'absent' : isGeneratedStat(event, field) ? 'generated' : 'reported';
    const reported = normalizedGenerated(field) ? null : numeric(normalized.stats.get(field)?.getValue());
    const independentPace = independentPaces.get(field), calculatedValue = independentPace ?? childValue;
    const effectiveAuthority: EventAggregationAuthority = reported !== null ? 'reported' : calculatedValue !== null ? 'generated' : 'absent';
    const useChild = independentPace === undefined;
    const weightings: readonly EventAggregationWeighting[] = useChild ? data?.weightings ?? (activities.length === 1 && calculatedValue !== null ? ['single-activity-summary'] : []) : [];
    const method = useChild ? methodFor(weightings, calculatedValue) : 'independent-event-pace';
    const reasons = new Set(useChild ? data?.reasons ?? [] : []);

    if (useChild && overlap.conflictingComponents) reasons.add('overlap-conflict');

    if (useChild && overlap.unresolvedComponents) reasons.add('unresolved-overlap');

    if (useChild && overlap.retainedComponents) reasons.add('detached-evidence');

    if (normalized.excludedTerrain.has(field)) reasons.add('excluded-terrain');
    else if (savedValue !== null && !normalized.stats.has(field)) reasons.add('normalized-field');

    if (calculatedValue === null && !reasons.size) reasons.add('missing-support');
    const terms = useChild ? data?.terms : null;

    return { field, authority, effectiveAuthority, authoritySource: effectiveAuthority === 'reported' ? normalized.sources.get(field) ?? field : null,
      savedValue, calculatedValue, value: reported ?? calculatedValue, disagreement: reported !== null && calculatedValue !== null ? reported !== calculatedValue : null, method, weightings,
      weightingCounts: useChild ? data?.weightingCounts ?? [] : [], numerator: terms?.numerator ?? null, denominator: terms?.denominator ?? null,
      denominatorUnit: terms ? denominatorUnit(method) : null, supportField: source,
      eligibleContributors: useChild ? data?.eligible ?? (activities.length === 1 && calculatedValue !== null ? 1 : null) : null,
      unresolvedContributors: useChild ? data?.unresolved ?? null : null, overlap: useChild ? overlap : emptyOverlap(), reasons: [...reasons] };
  }) };
}
