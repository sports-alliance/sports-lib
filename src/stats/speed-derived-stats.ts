import { ActivityTypes, ActivityTypeGroups, ActivityTypesHelper } from '../activities/activity.types';
import { compatibleActivityMeasurementGroup } from '../activities/activity.metric-semantics';
import { DataGradeAdjustedPaceAvg } from '../data/data.grade-adjusted-pace-avg';
import { DataGradeAdjustedPaceMax } from '../data/data.grade-adjusted-pace-max';
import { DataGradeAdjustedPaceMin } from '../data/data.grade-adjusted-pace-min';
import { DataGradeAdjustedSpeedAvg } from '../data/data.grade-adjusted-speed-avg';
import { DataGradeAdjustedSpeedMax } from '../data/data.grade-adjusted-speed-max';
import { DataGradeAdjustedSpeedMin } from '../data/data.grade-adjusted-speed-min';
import { DataInterface } from '../data/data.interface';
import { DataPaceAvg } from '../data/data.pace-avg';
import { DataPaceMax } from '../data/data.pace-max';
import { DataPaceMin } from '../data/data.pace-min';
import { DataSpeedAvg } from '../data/data.speed-avg';
import { DataSpeedMax } from '../data/data.speed-max';
import { DataSpeedMin } from '../data/data.speed-min';
import { DataSwimPaceAvg } from '../data/data.swim-pace-avg';
import { DataSwimPaceMax } from '../data/data.swim-pace-max';
import { DataSwimPaceMin } from '../data/data.swim-pace-min';
import { convertSpeedToPace, convertSpeedToSwimPace } from '../events/utilities/helpers';
import { StatsClassInterface } from './stats.class.interface';
import { isGeneratedStat, removeGeneratedStat } from './generated-stat-ownership';

type NumericDataConstructor = {
  readonly type: string;
  new (value: number): DataInterface<number>;
};

export type EventPaceScope = 'ground' | 'swimming' | 'grade';

type SpeedDerivedStatRule = {
  readonly eventScope: EventPaceScope;
  readonly sourceType: string;
  readonly target: NumericDataConstructor;
  readonly convert: (speed: number) => number;
  readonly relatedSourceType?: string;
  readonly combineSourceValues?: (source: number, related: number) => number;
};

const SPEED_DERIVED_STAT_RULES: readonly SpeedDerivedStatRule[] = [
  {
    sourceType: DataSpeedMin.type,
    target: DataPaceMax,
    eventScope: 'ground',
    convert: convertSpeedToPace
  },
  {
    sourceType: DataSpeedMax.type,
    target: DataPaceMin,
    eventScope: 'ground',
    convert: convertSpeedToPace
  },
  {
    sourceType: DataSpeedAvg.type,
    target: DataPaceAvg,
    eventScope: 'ground',
    convert: convertSpeedToPace
  },
  {
    sourceType: DataGradeAdjustedSpeedMin.type,
    relatedSourceType: DataSpeedMin.type,
    combineSourceValues: Math.min,
    target: DataGradeAdjustedPaceMax,
    eventScope: 'grade',
    convert: convertSpeedToPace
  },
  {
    sourceType: DataGradeAdjustedSpeedMax.type,
    relatedSourceType: DataSpeedMax.type,
    combineSourceValues: Math.max,
    target: DataGradeAdjustedPaceMin,
    eventScope: 'grade',
    convert: convertSpeedToPace
  },
  {
    sourceType: DataGradeAdjustedSpeedAvg.type,
    relatedSourceType: DataSpeedAvg.type,
    combineSourceValues: Math.max,
    target: DataGradeAdjustedPaceAvg,
    eventScope: 'grade',
    convert: convertSpeedToPace
  },
  {
    sourceType: DataSpeedMin.type,
    target: DataSwimPaceMax,
    eventScope: 'swimming',
    convert: convertSpeedToSwimPace
  },
  {
    sourceType: DataSpeedMax.type,
    target: DataSwimPaceMin,
    eventScope: 'swimming',
    convert: convertSpeedToSwimPace
  },
  {
    sourceType: DataSpeedAvg.type,
    target: DataSwimPaceAvg,
    eventScope: 'swimming',
    convert: convertSpeedToSwimPace
  }
];

/** Package-internal targets available to lazy summary hydration. */
export const SPEED_DERIVED_STAT_TYPES: readonly string[] = SPEED_DERIVED_STAT_RULES.map(rule => rule.target.type);
const speedDerivedRulesByType = new Map(SPEED_DERIVED_STAT_RULES.map(rule => [rule.target.type, rule]));
const horizontalSpeedSummaryTypes = new Set(SPEED_DERIVED_STAT_RULES.map(rule => rule.sourceType));

export function isHorizontalSpeedSummary(type: string): boolean {
  return horizontalSpeedSummaryTypes.has(type);
}

export function validHorizontalSpeed(value: number | null | undefined): value is number {
  return value !== undefined && value !== null && Number.isFinite(value) && value >= 0;
}

/** An invalid attached source is distinct from a legitimately detached pace. */
export function hasInvalidSpeedDerivedSource(target: Pick<StatsClassInterface, 'getStat'>, type: string): boolean {
  const rule = speedDerivedRulesByType.get(type);
  const source = rule && target.getStat<number>(rule.sourceType);

  return !!source && !validHorizontalSpeed(source.getValue());
}

/** A saved generated speed can predate current sample eligibility. Keep its
 * existing generated conversions until the actual parent can be refreshed. */
export function hasRetainedInvalidSpeedSource(target: StatsClassInterface, type: string): boolean {
  const source = speedDerivedRulesByType.get(type)?.sourceType ?? type;

  return isHorizontalSpeedSummary(source) && isGeneratedStat(target, source) && !validHorizontalSpeed(target.getStat<number>(source)?.getValue());
}

/** Event pace uses compatible sporting evidence, excluding transitions. */
export function eventPaceGroup(activityType: ActivityTypes, scope: EventPaceScope): string | undefined {
  const group = compatibleActivityMeasurementGroup(activityType);

  if (group === undefined) return;

  if (scope === 'swimming') return group === ActivityTypeGroups.SwimmingGroup ? group : undefined;

  if (scope === 'ground' && !ActivityTypesHelper.averageSpeedDerivedDataTypesToUseForActivityType(activityType).includes(DataPaceAvg.type)) return;

  return group;
}

export function eventPaceScope(type: string): EventPaceScope | undefined {
  return speedDerivedRulesByType.get(type)?.eventScope;
}

/** A whole-event speed cannot supply a pace from only part of its sport scope. */
export function eventPaceScopeMatches(types: readonly unknown[], scope: EventPaceScope): boolean {
  if (!types.length) return scope !== 'swimming';
  const groups = new Set<string>();

  for (const input of types) {
    const activityType = ActivityTypesHelper.resolveActivityType(input);

    // A single leg retains its ordinary pace even when its recommended display uses another unit.
    if (types.length === 1 && scope === 'ground' && activityType !== null && activityType !== ActivityTypes.Transition) return true;
    const group = activityType === null ? undefined : eventPaceGroup(activityType, scope);

    if (group === undefined) return false;
    groups.add(group);
  }

  return groups.size === 1;
}

/** Materialize each registered pace with its canonical unit and corresponding speed direction. */
export function eventPaceStats(scope: EventPaceScope, valueFor: (rule: SpeedDerivedStatRule) => number | null): DataInterface<number>[] {
  const stats: DataInterface<number>[] = [];

  for (const rule of SPEED_DERIVED_STAT_RULES) {
    if (rule.eventScope !== scope) continue;
    const value = valueFor(rule);

    if (value !== null) stats.push(new rule.target(value));
  }

  return stats;
}

/** A temporary view of the canonical speed values available after summary projection. */
interface ProjectedEventSpeedStats {
  readonly target: Pick<StatsClassInterface, 'getStat'>;
  isGenerated(type: string): boolean;
}

/** Refresh a pace governed by an independent event speed. Generated event
 * inputs already represent the applicable child or compatible speed scope. */
export function independentEventSpeedPaces(target: StatsClassInterface, types: readonly unknown[], refreshed: ReadonlySet<string>, projection?: ProjectedEventSpeedStats): DataInterface<number>[] {
  const stats: DataInterface<number>[] = [];
  const view = projection?.target ?? target;
  const generated = (type: string) => projection ? projection.isGenerated(type) : isGeneratedStat(target, type);
  const isCurrent = (type: string) => refreshed.has(type) || !generated(type);

  for (const rule of SPEED_DERIVED_STAT_RULES) {
    const independentRelated = types.length === 1 && rule.relatedSourceType && view.getStat(rule.relatedSourceType) && !generated(rule.relatedSourceType);

    if (generated(rule.sourceType) && !independentRelated) continue;
    const value = eventSpeedDerivedValue(view, rule, types, isCurrent);

    if (value !== undefined) stats.push(new rule.target(value));
  }

  return stats;
}

/** Resolve an activity pace from its current canonical speed fields. */
export function createActivitySpeedDerivedStat(target: Pick<StatsClassInterface, 'getStat'>, dataType: string): DataInterface<number> | undefined {
  const rule = speedDerivedRulesByType.get(dataType);

  if (!rule) return;
  const value = speedDerivedValue(target, rule);

  return value === undefined ? undefined : new rule.target(value);
}

/** Creates one missing event summary using the same rules as eager JSON hydration. */
export function createEventSpeedDerivedStat(
  target: Pick<StatsClassInterface, 'getStat'>,
  dataType: string,
  types: readonly unknown[]
): DataInterface<number> | undefined {
  const rule = speedDerivedRulesByType.get(dataType);
  if (!rule) return undefined;
  const value = eventSpeedDerivedValue(target, rule, types);

  return value === undefined ? undefined : new rule.target(value);
}

function eventSpeedDerivedValue(target: Pick<StatsClassInterface, 'getStat'>, rule: SpeedDerivedStatRule, types: readonly unknown[], isCurrent?: (type: string) => boolean): number | undefined {
  if (!eventPaceScopeMatches(types, rule.eventScope)) return;

  return speedDerivedValue(target, rule, { combineRelated: types.length <= 1, isCurrent });
}

function speedValue(target: Pick<StatsClassInterface, 'getStat'>, type: string, isCurrent?: (type: string) => boolean): number | null {
  if (isCurrent && !isCurrent(type)) return null;
  const value = target.getStat<number>(type)?.getValue();

  return validHorizontalSpeed(value) ? value : null;
}

function speedDerivedValue(target: Pick<StatsClassInterface, 'getStat'>, rule: SpeedDerivedStatRule, { combineRelated = true, isCurrent }: { combineRelated?: boolean; isCurrent?: (type: string) => boolean } = {}): number | undefined {
  const sourceValue = speedValue(target, rule.sourceType, isCurrent);

  if (sourceValue === null) return undefined;

  const relatedValue = combineRelated && rule.relatedSourceType ? speedValue(target, rule.relatedSourceType, isCurrent) : null;

  const valueToConvert =
    relatedValue !== null && rule.combineSourceValues
      ? rule.combineSourceValues(sourceValue, relatedValue)
      : sourceValue;

  return rule.convert(valueToConvert);
}

/** A conversion of independent supplied summaries needs no recording input. */
export function isIndependentSpeedDerivedStat(target: StatsClassInterface, type: string): boolean {
  const rule = speedDerivedRulesByType.get(type);

  if (!rule || isGeneratedStat(target, rule.sourceType) || rule.relatedSourceType &&
    speedValue(target, rule.relatedSourceType) !== null && isGeneratedStat(target, rule.relatedSourceType)) return false;
  const value = speedDerivedValue(target, rule);

  return value !== undefined && Object.is(target.getStat(type)?.getValue(), value);
}

/** Retire generated pace summaries that used a changed canonical speed. Their
 * units can follow the returned parent types without affecting supplied pace. */
export function retireSpeedDerivedStats(target: StatsClassInterface, sourceType: string): string[] {
  const retired: string[] = [];

  for (const rule of SPEED_DERIVED_STAT_RULES) {
    if (rule.sourceType !== sourceType && (rule.relatedSourceType !== sourceType || !target.getStat(rule.sourceType))) continue;

    if (removeGeneratedStat(target, rule.target.type)) retired.push(rule.target.type);
  }

  return retired;
}

/**
 * Fills missing pace-family summaries, or refreshes their generated results
 * during an explicit calculation, from the current canonical speed stats.
 *
 * This is intentionally package-internal. Importers and model hydration paths use it to keep
 * activities, events, and laps consistent without exposing another public calculation API.
 */
export function hydrateMissingSpeedDerivedStats(target: StatsClassInterface, refreshGenerated = false, eventTypes?: readonly unknown[]): void {
  for (const rule of SPEED_DERIVED_STAT_RULES) {
    const current = target.getStat(rule.target.type);

    if (current && (!refreshGenerated || !isGeneratedStat(target, rule.target.type))) continue;
    const value = eventTypes === undefined ? speedDerivedValue(target, rule) : eventSpeedDerivedValue(target, rule, eventTypes);

    if (value !== undefined && !Object.is(current?.getValue(), value)) target.addStat(new rule.target(value));
    else if (current && value === undefined && hasInvalidSpeedDerivedSource(target, rule.target.type) && !hasRetainedInvalidSpeedSource(target, rule.target.type))
      removeGeneratedStat(target, rule.target.type);
  }
}
