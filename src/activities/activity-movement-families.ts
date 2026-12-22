import { DataDistance } from '../data/data.distance';
import { DataGNSSDistance } from '../data/data.gnss-distance';
import { DataSpeed } from '../data/data.speed';
import { DataGradeAdjustedSpeed } from '../data/data.grade-adjusted-speed';
import { DataMovingTime } from '../data/data.moving-time';
import { DynamicDataLoader } from '../data/data.store';

export const movementFamilies = [DataDistance.type, DataGNSSDistance.type, DataSpeed.type];
const movementStreamFamily = new Map<string, string>();
const summaryFieldsByFamily = new Map<string, readonly string[]>();
const movementSummaryFamily = new Map<string, string>();
const summaryConversions = new Map<string, { source: string; convert: (value: number) => number }>();
const summaryMappings = [DynamicDataLoader.dataTypeAvgDataType, DynamicDataLoader.dataTypeMinDataType, DynamicDataLoader.dataTypeMaxDataType];

// Derive related units and summary types from the same registered bases. A
// retained unit output belongs to its family without becoming an original input.
for (const family of movementFamilies) {
  const bases = family === DataSpeed.type ? [family, DataGradeAdjustedSpeed.type, ...DynamicDataLoader.speedDerivedDataTypes] : [family];
  const streams = bases.flatMap(type => [type, ...Object.keys(DynamicDataLoader.dataTypeUnitGroups[type] ?? {})]);

  for (const type of streams) movementStreamFamily.set(type, family);
  const summaries = family === DataSpeed.type ? [DataMovingTime.type, ...streams.flatMap(type => summaryMappings.flatMap(mapping => mapping[type] ? [mapping[type]] : []))] : streams;

  summaryFieldsByFamily.set(family, [...new Set(summaries)]);

  for (const type of summaries) movementSummaryFamily.set(type, family);

  for (const base of bases) for (const [unit, convert] of Object.entries(DynamicDataLoader.dataTypeUnitGroups[base] ?? {})) {
    if (family !== DataSpeed.type) summaryConversions.set(unit, { source: base, convert });
    else for (const mapping of summaryMappings) {
      if (mapping[base] && mapping[unit]) summaryConversions.set(mapping[unit], { source: mapping[base], convert });
    }
  }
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
