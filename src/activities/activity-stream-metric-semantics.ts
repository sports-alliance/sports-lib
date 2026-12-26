import type { ActivityInterface } from './activity.interface';
import { ActivityTypesHelper } from './activity.types';
import { calculationEvidence, normalizedRateAggregationEvidence, storeCalculationEvidence } from './activity-calculation-evidence';
import { DataCadence } from '../data/data.cadence';
import { DataStrokeRate } from '../data/data.stroke-rate';
import { replaceStreamAttachment } from '../streams/recording-edits';
import { cloneRecording } from '../streams/stream-views';
import { normalizeActivityMetricSemanticsForStats, removeExcludedTerrainSummaryMetricsForStats } from './activity.metric-semantics';

/**
 * Applies activity-aware stream and summary semantics to an activity and its laps. Source
 * importers can remain protocol-focused and emit cadence-shaped fields; adding another supported
 * stroke-rate sport only requires extending ActivityTypesHelper.usesStrokeRate().
 */
export function normalizeActivityMetricSemanticsForActivity(activity: ActivityInterface): void {
  normalizeStrokeRateSemanticsForActivity(activity);
  removeExcludedTerrainSummaryMetricsForStats(activity, [activity.type]);
  activity
    .getLaps()
    .filter(lap => +lap.startDate >= +activity.startDate)
    .forEach(lap => removeExcludedTerrainSummaryMetricsForStats(lap, [activity.type]));
}

/**
 * Applies activity-aware cadence semantics to streams, activity stats, and lap stats.
 * Source importers can remain protocol-focused and emit cadence-shaped fields; adding another
 * supported sport only requires extending ActivityTypesHelper.usesStrokeRate().
 */
export function normalizeStrokeRateSemanticsForActivity(activity: ActivityInterface): void {
  if (!ActivityTypesHelper.usesStrokeRate(activity.type)) {
    return;
  }

  const evidence = calculationEvidence(activity), normalizedEvidence = normalizedRateAggregationEvidence(activity, evidence);
  const cadenceStream = activity.getAllStreams().find(stream => stream.type === DataCadence.type);
  const strokeRateStream = activity.getAllStreams().find(stream => stream.type === DataStrokeRate.type);

  if (cadenceStream) {
    if (strokeRateStream) activity.removeStream(cadenceStream);
    else {
      const replacement = cloneRecording(cadenceStream, DataStrokeRate.type);

      if (replaceStreamAttachment in activity && activity[replaceStreamAttachment] instanceof Function) {
        activity[replaceStreamAttachment](cadenceStream, replacement);
      } else {
        activity.removeStream(cadenceStream);
        activity.addStream(replacement);
      }
    }
  }

  normalizeActivityMetricSemanticsForStats(activity, [activity.type]);
  activity
    .getLaps()
    .filter(lap => +lap.startDate >= +activity.startDate)
    .forEach(lap => normalizeActivityMetricSemanticsForStats(lap, [activity.type]));

  if (normalizedEvidence !== evidence) storeCalculationEvidence(activity, normalizedEvidence);
}
