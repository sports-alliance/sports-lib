import type { ActivityInterface } from '../../activities/activity.interface';
import type { NativeAggregationEvidence } from '../../activities/activity-calculation-evidence';
import type { Integral } from './aggregation-integrals';
import type { MeasurementAccumulator, MeasurementFamily, MeasurementSummary } from './measurement-aggregation';
import type { LegPower, PowerOverlapItem, PowerOverlapPolicy } from './power-aggregation';
import type { EventObservationComponent } from './event-measurement-overlap-support';

export type EventAggregationWeighting = NativeAggregationEvidence['weighting'] | 'reported-leg-mean' | 'increment-total' | 'sum' | 'clock-total' | 'single-activity-summary' | 'extremum' | 'unknown';

export type EventAggregationReason = 'missing-support' | 'unresolved-input' | 'pending-support' | 'incompatible-sport' | 'unplaced-support' | 'overlap-conflict' | 'unresolved-overlap' | 'detached-evidence' | 'normalized-field' | 'excluded-terrain';

/** Request-local observer. Ordinary event aggregation supplies no observer. */
export interface EventAggregationInspection {
  field(field: string, value: number | null, weightings: readonly EventAggregationWeighting[], terms: readonly Integral[] | null,
    eligible: number | null, unresolved: number | null, reasons?: readonly EventAggregationReason[], exact?: boolean, sources?: readonly { activity: ActivityInterface; family: string }[]): void;
  measurement(input: { family: string; policy: MeasurementFamily; result: MeasurementAccumulator; value: MeasurementSummary; useCounts: boolean; terms: readonly Integral[] | null; unplaced: boolean }): void;
  power(input: { policy: PowerOverlapPolicy; items: readonly PowerOverlapItem[] | null; value: number | null; integrals: readonly Integral[] | null;
    legs: readonly LegPower[]; read: (leg: LegPower) => PowerOverlapItem | null | undefined; unplaced: boolean }): void;
  overlap(component: EventObservationComponent, outcome: 'resolved' | 'conflict' | 'unresolved', terms: readonly Integral[] | null, repeated?: boolean): void;
  reuseOverlap(source: string, target: string): void;
}
