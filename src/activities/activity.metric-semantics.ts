import type { ActivityInterface } from './activity.interface';
import type { StreamJSONInterface } from '../streams/stream';
import { hasNativeRecording } from '../streams/stream-views';
import { DataAltitudeAvg } from '../data/data.altitude-avg';
import { DataAltitudeMax } from '../data/data.altitude-max';
import { DataAltitudeMin } from '../data/data.altitude-min';
import { DataAscent } from '../data/data.ascent';
import { DataCadence } from '../data/data.cadence';
import { DataCadenceAvg } from '../data/data.cadence-avg';
import { DataCadenceMax } from '../data/data.cadence-max';
import { DataCadenceMin } from '../data/data.cadence-min';
import { DataDescent } from '../data/data.descent';
import { DataGradeAvg } from '../data/data.grade-avg';
import { DataGradeMax } from '../data/data.grade-max';
import { DataGradeMin } from '../data/data.grade-min';
import { DataInterface } from '../data/data.interface';
import type { DataJSONValue } from '../data/data.json.interface';
import { DataStrokeRate } from '../data/data.stroke-rate';
import { DataStrokeRateAvg } from '../data/data.stroke-rate-avg';
import { DataStrokeRateMax } from '../data/data.stroke-rate-max';
import { DataStrokeRateMin } from '../data/data.stroke-rate-min';
import { StatsClassInterface } from '../stats/stats.class.interface';
import { forgetGeneratedStat, generatedStatOwnership, isGeneratedStat, markGeneratedStat, generatedStrokeRateSource, markGeneratedStrokeRateSource, strokeRateFields } from '../stats/generated-stat-ownership';
import { ActivityTypes, ActivityTypeGroups, ActivityTypesHelper } from './activity.types';

type NumericDataConstructor = {
  new (value: number): DataInterface<number>;
  type: string;
};

interface MetricSemanticMapping {
  source: NumericDataConstructor;
  target: NumericDataConstructor;
}

const CADENCE_TO_STROKE_RATE_STATS: MetricSemanticMapping[] = [
  { source: DataCadence, target: DataStrokeRate },
  { source: DataCadenceAvg, target: DataStrokeRateAvg },
  { source: DataCadenceMin, target: DataStrokeRateMin },
  { source: DataCadenceMax, target: DataStrokeRateMax }
];

export const competingStrokeRateInputs = [DataCadence.type, DataStrokeRate.type] as const;

/** An actual pair can include an edited grid. Previous field ownership can
 * establish the same pair when neither recording still has native samples. */
export function competingRateRecordings(activity: ActivityInterface, original?: readonly StreamJSONInterface[]): boolean {
  const attached = activity.getAllStreams().filter(stream => competingStrokeRateInputs.includes(stream.type));
  const declared = original?.filter(stream => stream.role === undefined && competingStrokeRateInputs.includes(stream.type));

  if ((declared ?? attached).length !== competingStrokeRateInputs.length) return false;

  return (declared ? declared.some(stream => stream.recording?.kind === 'observations') : attached.some(hasNativeRecording)) ||
    [activity, ...activity.getLaps()].some(target => strokeRateFields.some(field => generatedStrokeRateSource(target, field) !== undefined));
}

const DIVING_TERRAIN_SUMMARY_DATA_TYPES = [
  DataAscent.type,
  DataDescent.type,
  DataAltitudeMin.type,
  DataAltitudeMax.type,
  DataAltitudeAvg.type,
  DataGradeMin.type,
  DataGradeMax.type,
  DataGradeAvg.type
] as const;

/** A supplied cadence value has priority over a generated stroke-rate sibling. */
function preferCadenceRate(hasStrokeRate: boolean, generatedCadence: boolean, generatedStrokeRate: boolean): boolean {
  return !hasStrokeRate || !generatedCadence && generatedStrokeRate;
}

/** Package-internal raw-stat counterpart for summary readers; constructs no metric instances. */
export function normalizeActivityMetricSemanticsForJSONStats(
  stats: Map<string, DataJSONValue>,
  activityTypes: readonly unknown[],
  generated?: ReadonlySet<string>
): void {
  const resolved = resolveActivityTypes(activityTypes);
  if (resolved.length === 0 || resolved.length !== activityTypes.length) return;
  if (resolved.every(type => ActivityTypesHelper.usesStrokeRate(type))) {
    CADENCE_TO_STROKE_RATE_STATS.forEach(({ source, target }) => {
      if (!stats.has(source.type)) return;

      if (preferCadenceRate(stats.has(target.type), generated?.has(source.type) === true, generated?.has(target.type) === true)) stats.set(target.type, stats.get(source.type)!);
      stats.delete(source.type);
    });
  }
  if (resolved.every(type => ActivityTypesHelper.shouldExcludeTerrainSummaryMetrics(type))) {
    DIVING_TERRAIN_SUMMARY_DATA_TYPES.forEach(type => stats.delete(type));
  }
}

function cadenceRateReplacement(target: StatsClassInterface, mapping: MetricSemanticMapping, source: DataInterface<number>): DataInterface<number> | undefined {
  if (preferCadenceRate(!!target.getStat(mapping.target.type), isGeneratedStat(target, mapping.source.type), isGeneratedStat(target, mapping.target.type))) {
    return new mapping.target(source.getValue());
  }
}

/** Resolve a child's rate contribution without changing its stats or ownership. */
export function activitySummaryStats(target: StatsClassInterface, activityType: ActivityTypes): ReadonlyMap<string, DataInterface> {
  return ActivityTypesHelper.usesStrokeRate(activityType) ? strokeRateSummaryStats(target) : target.getStats();
}

/** Resolve the stroke-rate interpretation without altering original stats. */
export function strokeRateSummaryStats(target: StatsClassInterface, sources?: Map<string, string>): ReadonlyMap<string, DataInterface> {
  const stats = target.getStats();
  let projected = stats;

  for (const mapping of CADENCE_TO_STROKE_RATE_STATS) {
    const source = target.getStat<number>(mapping.source.type);

    if (!source) continue;

    if (projected === stats) projected = new Map(stats);

    projected.delete(mapping.source.type);
    const replacement = cadenceRateReplacement(target, mapping, source);

    if (replacement) {
      projected.set(mapping.target.type, replacement);
      sources?.set(mapping.target.type, mapping.source.type);
    }
  }

  return projected;
}

/** Inspect the same event normalization without replacing the saved statistics.
 * A projected stroke-rate field identifies the actual original cadence owner. */
export function eventSummaryMetricView(target: StatsClassInterface, activityTypes: readonly ActivityTypes[]) {
  const resolved = resolveActivityTypes(activityTypes), sources = new Map<string, string>();
  const excludedTerrain = new Set<string>();
  let stats: ReadonlyMap<string, DataInterface> = target.getStats();

  if (resolved.length && resolved.length === activityTypes.length) {
    if (resolved.every(type => ActivityTypesHelper.usesStrokeRate(type))) stats = strokeRateSummaryStats(target, sources);

    if (resolved.every(type => ActivityTypesHelper.shouldExcludeTerrainSummaryMetrics(type))) {
      const projected = new Map(stats);

      for (const type of DIVING_TERRAIN_SUMMARY_DATA_TYPES) {
        excludedTerrain.add(type);
        projected.delete(type);
      }

      stats = projected;
    }
  }

  return { stats, sources, excludedTerrain };
}

/** Sport-specific results share a measurement family only when the sports
 * have compatible mechanics. General display categories are not such families. */
export function compatibleActivityMeasurementGroup(type: ActivityTypes): string | undefined {
  if (type === ActivityTypes.Transition) return;
  const group = ActivityTypesHelper.getActivityGroupForActivityType(type);

  if (group === ActivityTypeGroups.RunningGroup || group === ActivityTypeGroups.TrailRunningGroup) return ActivityTypeGroups.RunningGroup;

  if (group === ActivityTypeGroups.CyclingGroup || group === ActivityTypeGroups.MountainBikingGroup) return ActivityTypeGroups.CyclingGroup;

  if (group === ActivityTypeGroups.WalkingGroup || group === ActivityTypeGroups.SwimmingGroup) return group;

  return type === ActivityTypes.VirtualRowing ? ActivityTypes.IndoorRowing : type;
}

/** Resolve ownership of a projected semantic field from its actual child stat. */
export function activitySummaryStatSource(target: StatsClassInterface, type: string, stat: DataInterface): string {
  if (stat === target.getStat(type)) return type;

  return CADENCE_TO_STROKE_RATE_STATS.find(mapping => mapping.target.type === type)?.source.type ?? type;
}

/**
 * Re-labels cadence-shaped stats as stroke rate while preferring an explicitly supplied
 * stroke-rate value when both semantic families are present.
 */
export function normalizeStrokeRateStats(target: StatsClassInterface, { retainCadenceRecording = false, competingNativeRates = false } = {}): void {
  CADENCE_TO_STROKE_RATE_STATS.forEach(mapping => {
    const sourceStat = target.getStat<number>(mapping.source.type);
    if (!sourceStat) {
      return;
    }

    const generated = isGeneratedStat(target, mapping.source.type);

    const replacement = cadenceRateReplacement(target, mapping, sourceStat);
    const summary = mapping.target.type !== DataStrokeRate.type;

    if (replacement) {
      target.addStat(replacement);

      if (generated) markGeneratedStat(target, mapping.target.type, replacement, undefined, summary && retainCadenceRecording ? 'Cadence' : undefined);
      else forgetGeneratedStat(target, mapping.target.type);
    } else if (summary && competingNativeRates && !generatedStatOwnership(target)?.get(mapping.target.type)?.method && !generatedStrokeRateSource(target, mapping.target.type))
      markGeneratedStrokeRateSource(target, mapping.target.type, 'Stroke Rate');
    target.removeStat(mapping.source.type);
  });
}

/**
 * Canonicalizes summary metric semantics using every activity type represented by the stats.
 *
 * The target is mutated only when the supplied activity types are non-empty and all resolve to
 * canonical Sports Lib activity types. Homogeneous stroke-rate summaries convert cadence-shaped
 * values, while homogeneous Diving-group summaries remove terrain values that misrepresent dive
 * vertical movement. Empty, unknown, and mixed-family inputs are preserved because their
 * semantics are ambiguous. Independently supplied stroke-rate stats take precedence over cadence-shaped
 * compatibility values; independently supplied cadence replaces a generated stroke-rate sibling.
 *
 * Host applications that persist summary-only projections can call this after restoring the
 * projection and determining the activity types that contributed to it.
 *
 * @param target Stats-bearing model whose summary values should be canonicalized.
 * @param activityTypes Activity types represented by the target summary.
 * @category Activities and events
 */
export function normalizeActivityMetricSemanticsForStats(
  target: StatsClassInterface,
  activityTypes: readonly unknown[]
): void {
  const resolvedActivityTypes = resolveActivityTypes(activityTypes);

  if (resolvedActivityTypes.length === 0 || resolvedActivityTypes.length !== activityTypes.length) {
    return;
  }

  if (resolvedActivityTypes.every(activityType => ActivityTypesHelper.usesStrokeRate(activityType))) {
    normalizeStrokeRateStats(target);
  }
  removeExcludedTerrainSummaryMetricsForResolvedActivityTypes(target, resolvedActivityTypes);
}

/**
 * Removes terrain summaries that would misrepresent a homogeneous Diving-group
 * summary. Source streams are deliberately left untouched.
 */
export function removeExcludedTerrainSummaryMetricsForStats(
  target: StatsClassInterface,
  activityTypes: readonly unknown[]
): void {
  const resolvedActivityTypes = resolveActivityTypes(activityTypes);
  if (resolvedActivityTypes.length === 0 || resolvedActivityTypes.length !== activityTypes.length) {
    return;
  }
  removeExcludedTerrainSummaryMetricsForResolvedActivityTypes(target, resolvedActivityTypes);
}

function resolveActivityTypes(activityTypes: readonly unknown[]): ActivityTypes[] {
  return activityTypes
    .map(activityType => ActivityTypesHelper.resolveActivityType(activityType))
    .filter((activityType): activityType is ActivityTypes => activityType !== null);
}

function removeExcludedTerrainSummaryMetricsForResolvedActivityTypes(
  target: StatsClassInterface,
  activityTypes: readonly ActivityTypes[]
): void {
  if (!activityTypes.every(activityType => ActivityTypesHelper.shouldExcludeTerrainSummaryMetrics(activityType))) {
    return;
  }
  DIVING_TERRAIN_SUMMARY_DATA_TYPES.forEach(dataType => target.removeStat(dataType));
}
