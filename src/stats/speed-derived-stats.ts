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
import { StatsUtilities } from './stats.utilities';
import { isGeneratedStat, removeGeneratedStat } from './generated-stat-ownership';

type NumericDataConstructor = {
  readonly type: string;
  new (value: number): DataInterface<number>;
};

type SpeedDerivedStatRule = {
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
    convert: convertSpeedToPace
  },
  {
    sourceType: DataSpeedMax.type,
    target: DataPaceMin,
    convert: convertSpeedToPace
  },
  {
    sourceType: DataSpeedAvg.type,
    target: DataPaceAvg,
    convert: convertSpeedToPace
  },
  {
    sourceType: DataGradeAdjustedSpeedMin.type,
    relatedSourceType: DataSpeedMin.type,
    combineSourceValues: Math.min,
    target: DataGradeAdjustedPaceMax,
    convert: convertSpeedToPace
  },
  {
    sourceType: DataGradeAdjustedSpeedMax.type,
    relatedSourceType: DataSpeedMax.type,
    combineSourceValues: Math.max,
    target: DataGradeAdjustedPaceMin,
    convert: convertSpeedToPace
  },
  {
    sourceType: DataGradeAdjustedSpeedAvg.type,
    relatedSourceType: DataSpeedAvg.type,
    combineSourceValues: Math.max,
    target: DataGradeAdjustedPaceAvg,
    convert: convertSpeedToPace
  },
  {
    sourceType: DataSpeedMin.type,
    target: DataSwimPaceMax,
    convert: convertSpeedToSwimPace
  },
  {
    sourceType: DataSpeedMax.type,
    target: DataSwimPaceMin,
    convert: convertSpeedToSwimPace
  },
  {
    sourceType: DataSpeedAvg.type,
    target: DataSwimPaceAvg,
    convert: convertSpeedToSwimPace
  }
];

/** Package-internal targets available to lazy summary hydration. */
export const SPEED_DERIVED_STAT_TYPES: readonly string[] = SPEED_DERIVED_STAT_RULES.map(rule => rule.target.type);
const speedDerivedRulesByType = new Map(SPEED_DERIVED_STAT_RULES.map(rule => [rule.target.type, rule]));

/** Creates one missing derived summary using the same rules as eager JSON hydration. */
export function createSpeedDerivedStat(
  target: Pick<StatsClassInterface, 'getStat'>,
  dataType: string
): DataInterface<number> | undefined {
  const rule = speedDerivedRulesByType.get(dataType);
  if (!rule) return undefined;
  const value = speedDerivedValue(target, rule);

  return value === undefined ? undefined : new rule.target(value);
}

function speedDerivedValue(target: Pick<StatsClassInterface, 'getStat'>, rule: SpeedDerivedStatRule): number | undefined {
  const sourceValue = StatsUtilities.getFiniteStatValue(target, rule.sourceType);
  if (sourceValue === null) return undefined;
  const relatedValue = rule.relatedSourceType
    ? StatsUtilities.getFiniteStatValue(target, rule.relatedSourceType)
    : null;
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
    StatsUtilities.getFiniteStatValue(target, rule.relatedSourceType) !== null && isGeneratedStat(target, rule.relatedSourceType)) return false;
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
export function hydrateMissingSpeedDerivedStats(target: StatsClassInterface, refreshGenerated = false): void {
  for (const rule of SPEED_DERIVED_STAT_RULES) {
    const current = target.getStat(rule.target.type);

    if (current && (!refreshGenerated || !isGeneratedStat(target, rule.target.type))) continue;
    const value = speedDerivedValue(target, rule);

    if (value !== undefined && !Object.is(current?.getValue(), value)) target.addStat(new rule.target(value));
  }
}
