import { DataDistance } from '../data/data.distance';
import { DataGNSSDistance } from '../data/data.gnss-distance';
import { DataSpeed } from '../data/data.speed';
import { DataGradeAdjustedSpeed } from '../data/data.grade-adjusted-speed';
import { DataGradeAdjustedPace } from '../data/data.grade-adjusted-pace';
import { DataMovingTime } from '../data/data.moving-time';
import { DynamicDataLoader } from '../data/data.store';
import type { StatsClassInterface } from '../stats/stats.class.interface';
import { generatedStatOwnership, isGeneratedStat } from '../stats/generated-stat-ownership';

export const movementFamilies = [DataDistance.type, DataGNSSDistance.type, DataSpeed.type];
const movementStreamFamily = new Map<string, string>();
const summaryFieldsByFamily = new Map<string, readonly string[]>();
const movementSummaryFamily = new Map<string, string>();
const summaryConversions = new Map<string, { source: string; convert: (value: number) => number }>();
const adjustedOutputs = new Set<string>();
const summaryMappings = [DynamicDataLoader.dataTypeAvgDataType, DynamicDataLoader.dataTypeMinDataType, DynamicDataLoader.dataTypeMaxDataType];

// Derive related units and summary types from the same registered bases. A
// retained unit output belongs to its family without becoming an original input.
for (const family of movementFamilies) {
  const bases = family === DataSpeed.type ? [family, DataGradeAdjustedSpeed.type, ...DynamicDataLoader.speedDerivedDataTypes] : [family];
  const speed = family === DataSpeed.type;
  const summaries = new Set<string>(speed ? [DataMovingTime.type] : []);

  for (const base of bases) {
    const adjusted = base === DataGradeAdjustedSpeed.type || base === DataGradeAdjustedPace.type;
    const units = Object.entries(DynamicDataLoader.dataTypeUnitGroups[base] ?? {});

    for (const stream of [base, ...units.map(([type]) => type)]) {
      movementStreamFamily.set(stream, family);

      if (adjusted) adjustedOutputs.add(stream);

      if (!speed) summaries.add(stream);
      else for (const mapping of summaryMappings) {
        const summary = mapping[stream];

        if (!summary) continue;
        summaries.add(summary);

        if (adjusted) adjustedOutputs.add(summary);
      }
    }

    for (const [unit, convert] of units) {
      if (!speed) summaryConversions.set(unit, { source: base, convert });
      else for (const mapping of summaryMappings) {
        if (mapping[base] && mapping[unit]) summaryConversions.set(mapping[unit], { source: mapping[base], convert });
      }
    }
  }

  summaryFieldsByFamily.set(family, [...summaries]);

  for (const type of summaries) movementSummaryFamily.set(type, family);
}

export function movementSummaryFields(family: string): readonly string[] {
  return family === DataMovingTime.type ? [DataMovingTime.type] : summaryFieldsByFamily.get(family) ?? [];
}

export function dependentMovementStream(family: string, type: string): boolean {
  return movementStreamFamily.get(type) === family;
}

export function movementFamilyOfStream(type: string): string | undefined {
  return movementStreamFamily.get(type);
}

export function movementFamilyOfSummary(type: string): string | undefined {
  return movementSummaryFamily.get(type);
}

export function movementSummaryConversion(type: string) {
  return summaryConversions.get(type);
}

/** Refresh unit summaries from their actual current parent. Laps retain their
 * existing set of units; activity generation also fills missing conversions. */
export function hydrateMovementSummaryUnits(target: StatsClassInterface, requested?: readonly string[]): void {
  for (const type of requested ?? generatedStatOwnership(target)?.keys() ?? []) {
    const rule = movementSummaryConversion(type);

    if (!rule || movementSummaryFamily.get(type) !== DataSpeed.type) continue;
    const current = target.getStat(type);

    if (current ? !isGeneratedStat(target, type) : !requested) continue;
    const source = target.getStat<number>(rule.source);

    if (!source) continue;
    const value = rule.convert(source.getValue());

    if (!Object.is(current?.getValue(), value)) target.addStat(DynamicDataLoader.getDataInstanceFromDataType(type, value));
  }
}

export function gradeAdjustedOutputTypes(): ReadonlySet<string> {
  return adjustedOutputs;
}

/** Adjusted values share speed-source ownership but have their own terrain input. */
export function isGradeAdjustedOutput(type: string): boolean {
  return adjustedOutputs.has(type);
}
