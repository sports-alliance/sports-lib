import type { ActivityInterface } from './activity.interface';
import { ActivityTypesHelper } from './activity.types';
import { strokeMeanRecording, normalizeStrokeRateSummaries } from './activity-calculation-evidence';
import { DataCadence } from '../data/data.cadence';
import { DataStrokeRate } from '../data/data.stroke-rate';
import { replaceStreamAttachment } from '../streams/recording-edits';
import { cloneRecording, hasNativeRecording } from '../streams/stream-views';
import { generatedStrokeExtremumSource, strokeExtremumFields } from '../stats/generated-stat-ownership';
import { normalizeStrokeRateStats, removeExcludedTerrainSummaryMetricsForStats } from './activity.metric-semantics';

/**
 * Applies activity-aware stream and summary semantics to an activity and its laps. Source
 * importers can remain protocol-focused and emit cadence-shaped fields; adding another supported
 * stroke-rate sport only requires extending ActivityTypesHelper.usesStrokeRate().
 */
export function normalizeActivityMetricSemanticsForActivity(activity: ActivityInterface, competingNativeRates = false): void {
  normalizeStrokeRateSemanticsForActivity(activity, competingNativeRates);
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
export function normalizeStrokeRateSemanticsForActivity(activity: ActivityInterface, competingNativeRates = false): void {
  if (!ActivityTypesHelper.usesStrokeRate(activity.type)) {
    return;
  }

  const cadenceStream = activity.getAllStreams().find(stream => stream.type === DataCadence.type);
  const strokeRateStream = activity.getAllStreams().find(stream => stream.type === DataStrokeRate.type);
  const selectedCadence = cadenceStream && hasNativeRecording(cadenceStream) && activity.parseOptions.streams.includeTypes?.includes(DataCadence.type);
  const competition = competingNativeRates || !!(cadenceStream && strokeRateStream && hasNativeRecording(cadenceStream));

  const preserve = competition || selectedCadence || strokeMeanRecording(activity) !== undefined || !!cadenceStream &&
    [activity, ...activity.getLaps()].some(target => strokeExtremumFields.some(field => generatedStrokeExtremumSource(target, field) !== undefined));

  normalizeStrokeRateSummaries(activity, !preserve && !strokeRateStream, competition);

  if (cadenceStream && !preserve) {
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

  activity
    .getLaps()
    .filter(lap => +lap.startDate >= +activity.startDate)
    .forEach(lap => normalizeStrokeRateStats(lap, !!preserve, competition));

}
