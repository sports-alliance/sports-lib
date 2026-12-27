import { DataDistance } from '../data/data.distance';
import { DataGNSSDistance } from '../data/data.gnss-distance';
import { DataSpeed } from '../data/data.speed';
import { DataGradeAdjustedSpeed } from '../data/data.grade-adjusted-speed';
import { DataGradeAdjustedPace } from '../data/data.grade-adjusted-pace';
import { DataMovingTime } from '../data/data.moving-time';
import { DataSpeedAvg } from '../data/data.speed-avg';
import { DataStrokeRateAvg } from '../data/data.stroke-rate-avg';
import { DataCadenceAvg } from '../data/data.cadence-avg';
import { DataStrokeRate } from '../data/data.stroke-rate';
import { DataCadence } from '../data/data.cadence';
import { DataSWOLF25m } from '../data/data.swolf-25m';
import { DataSWOLF50m } from '../data/data.swolf-50m';
import { DataEffortPaceAvg } from '../data/data.effort-pace-avg';
import { DataEffortPaceMin } from '../data/data.effort-pace-min';
import { DataEffortPaceMax } from '../data/data.effort-pace-max';
import { DataPowerAvg } from '../data/data.power-avg';
import { DataPowerWattsPerKg } from '../data/data.power-watts-per-kg';
import { DataWeight } from '../data/data.weight';
import { DynamicDataLoader } from '../data/data.store';
import { powerBalanceSummaryTypes } from '../streams/stream.derivation.registry';
import type { StatsClassInterface } from '../stats/stats.class.interface';
import { hasInvalidSpeedDerivedSource, hasRetainedInvalidSpeedSource, isHorizontalSpeedSummary, retireSpeedDerivedStats, validHorizontalSpeed } from '../stats/speed-derived-stats';
import { generatedStatOwnership, isGeneratedStat, isGeneratingStats, removeGeneratedStat } from '../stats/generated-stat-ownership';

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

// Effort pace has summary units but no horizontal-speed source dependency.
const effortPaceSummaryBases = [DataEffortPaceAvg.type, DataEffortPaceMin.type, DataEffortPaceMax.type];

export const effortPaceSummaryUnitTypes = effortPaceSummaryBases.flatMap(source => {
  const units = Object.entries(DynamicDataLoader.dataTypeUnitGroups[source]);

  for (const [type, convert] of units) summaryConversions.set(type, { source, convert });

  return units.map(([type]) => type);
});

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

export function summaryUnitConversion(type: string) {
  return summaryConversions.get(type);
}

/** Validate conversion inputs without changing the existing behavior of
 * other registered summary units. Effort pace admits stationary infinity. */
export function validSummaryUnitSource(type: string, value: number): boolean {
  if (effortPaceSummaryBases.includes(type)) return Number.isFinite(value) || value === Infinity;

  return !isHorizontalSpeedSummary(type) || validHorizontalSpeed(value);
}

/** Refresh unit summaries from their actual current parent. Laps retain their
 * existing set of units; activity generation also fills missing conversions. */
export function hydrateSummaryUnits(target: StatsClassInterface, requested?: readonly string[]): void {
  for (const type of requested ?? generatedStatOwnership(target)?.keys() ?? []) {
    const rule = summaryUnitConversion(type), effort = effortPaceSummaryUnitTypes.includes(type);

    if (!rule || !requested && movementSummaryFamily.get(type) !== DataSpeed.type && !effort) continue;
    const current = target.getStat(type);

    if (current ? !isGeneratedStat(target, type) : !requested) continue;

    if (isGeneratedStat(target, rule.source) && hasRetainedInvalidSpeedSource(target, rule.source)) continue;
    const source = target.getStat<number>(rule.source);

    if (!source) {
      if (effort || hasInvalidSpeedDerivedSource(target, rule.source)) removeGeneratedStat(target, type);

      continue;
    }

    if (!validSummaryUnitSource(rule.source, source.getValue())) {
      removeGeneratedStat(target, type);

      continue;
    }

    const value = rule.convert(source.getValue());

    if (!Object.is(current?.getValue(), value)) target.addStat(DynamicDataLoader.getDataInstanceFromDataType(type, value));
  }
}

/** Older lap summaries can supply stroke rate in the established fallback order. */
export function lapStrokeRateFallback(target: StatsClassInterface) {
  return target.getStat<number>(DataCadenceAvg.type) ?? target.getStat<number>(DataStrokeRate.type) ?? target.getStat<number>(DataCadence.type);
}

/** Remove generated descendants of a withdrawn summary parent. Independent
 * children keep their own authority, including values equal to the conversion. */
export function retireGeneratedSummaryDependents(target: StatsClassInterface, sourceType: string, swolfRateType = DataStrokeRateAvg.type): void {
  const speed = movementSummaryFamily.get(sourceType) === DataSpeed.type;

  if (speed || effortPaceSummaryBases.includes(sourceType)) {
    const changed = new Set([sourceType, ...(speed ? retireSpeedDerivedStats(target, sourceType) : [])]);

    for (const type of generatedStatOwnership(target)?.keys() ?? []) {
      const unit = summaryUnitConversion(type);

      if (unit && changed.has(unit.source)) removeGeneratedStat(target, type);
    }
  }

  if (sourceType === DataSpeedAvg.type || sourceType === swolfRateType) {
    removeGeneratedStat(target, DataSWOLF25m.type);
    removeGeneratedStat(target, DataSWOLF50m.type);
  }
}

/** A consumer can withdraw an attached parent before a later calculation or
 * save. An already missing parent or internal generated cleanup supplies no
 * such evidence. */
export function retireWithdrawnSummaryDependents(target: StatsClassInterface, type: string, scope: 'activity' | 'lap' | 'event' = 'activity'): void {
  if (scope === 'event' && !effortPaceSummaryBases.includes(type)) return;

  if (!target.getStat(type) || isGeneratedStat(target, type) && isGeneratingStats(target)) return;

  if (scope === 'event') {
    retireGeneratedSummaryDependents(target, type);

    return;
  }

  const lap = scope === 'lap';

  if (!lap && !isGeneratedStat(target, type) && powerBalanceSummaryTypes.includes(type)) {
    for (const opposite of powerBalanceSummaryTypes) if (opposite !== type) removeGeneratedStat(target, opposite);
  }

  if (!lap && (type === DataPowerAvg.type || type === DataWeight.type)) removeGeneratedStat(target, DataPowerWattsPerKg.type);

  const rateType = lap ? (target.getStat(DataStrokeRateAvg.type) ?? lapStrokeRateFallback(target))?.getType() : DataStrokeRateAvg.type;

  retireGeneratedSummaryDependents(target, type, rateType);
}

export function gradeAdjustedOutputTypes(): ReadonlySet<string> {
  return adjustedOutputs;
}

/** Adjusted values share speed-source ownership but have their own terrain input. */
export function isGradeAdjustedOutput(type: string): boolean {
  return adjustedOutputs.has(type);
}
