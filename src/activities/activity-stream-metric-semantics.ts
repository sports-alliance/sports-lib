import type { StreamInterface } from '../streams/stream.interface';
import type { ActivityInterface } from './activity.interface';
import { ActivityTypesHelper } from './activity.types';
import { hasCompetingStrokeRateInputs, recordStrokeRateCompetition } from './activity-editing';
import { strokeMeanRecording, normalizeStrokeRateSummaries } from './activity-calculation-evidence';
import { DataCadence } from '../data/data.cadence';
import { DataStrokeRate } from '../data/data.stroke-rate';
import { replaceStreamAttachment } from '../streams/recording-edits';
import { cloneRecording, hasNativeRecording } from '../streams/stream-views';
import { generatedStrokeRateSource, strokeRateFields } from '../stats/generated-stat-ownership';
import { competingRateRecordings, normalizeStrokeRateStats, removeExcludedTerrainSummaryMetricsForStats } from './activity.metric-semantics';

interface RateNormalizationOptions {
  competingNativeRates?: boolean;
}

/** Transfer keeps the donor's documentary selection only after the receiving
 * stream roles have been resolved. A cadence recording actually normalized to
 * stroke rate now belongs to that selection under its committed name. */
export function transferredRecordingSelection(activity: ActivityInterface, incoming: readonly StreamInterface[], scope?: readonly string[]): string[] | undefined {
  const requestedCadence = activity.parseOptions.streams.includeTypes?.includes(DataCadence.type);

  if (!ActivityTypesHelper.usesStrokeRate(activity.type) || !requestedCadence && !scope?.includes(DataCadence.type)) return scope?.slice();
  const committed = activity.getAllStreams();
  const retainsCadence = committed.some(stream => stream.type === DataCadence.type);

  // Keep the receiver's explicit cadence role when it actually survived.
  if (requestedCadence && retainsCadence) return scope?.length ? [...new Set([...scope, DataCadence.type])] : committed.map(stream => stream.type);

  const cadenceRenamed = incoming.some(stream => stream.type === DataCadence.type) && !retainsCadence && committed.some(stream => stream.type === DataStrokeRate.type);

  return cadenceRenamed && scope ? [...new Set(scope.map(type => type === DataCadence.type ? DataStrokeRate.type : type))] : scope?.slice();
}

/**
 * Applies activity-aware stream and summary semantics to an activity and its laps. Source
 * importers can remain protocol-focused and emit cadence-shaped fields; adding another supported
 * stroke-rate sport only requires extending ActivityTypesHelper.usesStrokeRate().
 */
export function normalizeActivityMetricSemanticsForActivity(activity: ActivityInterface, options: RateNormalizationOptions = {}): void {
  normalizeStrokeRateSemanticsForActivity(activity, options);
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
export function normalizeStrokeRateSemanticsForActivity(activity: ActivityInterface, { competingNativeRates = false }: RateNormalizationOptions = {}): void {
  recordStrokeRateCompetition(activity);

  if (!ActivityTypesHelper.usesStrokeRate(activity.type)) {
    return;
  }

  const cadenceStream = activity.getAllStreams().find(stream => stream.type === DataCadence.type);
  const strokeRateStream = activity.getAllStreams().find(stream => stream.type === DataStrokeRate.type);
  const selectedCadence = cadenceStream && hasNativeRecording(cadenceStream) && activity.parseOptions.streams.includeTypes?.includes(DataCadence.type);
  const competition = competingNativeRates || hasCompetingStrokeRateInputs(activity) || competingRateRecordings(activity);

  const preserve = competition || selectedCadence || strokeMeanRecording(activity) !== undefined || !!cadenceStream &&
    [activity, ...activity.getLaps()].some(target => strokeRateFields.some(field => generatedStrokeRateSource(target, field) !== undefined));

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
    .forEach(lap => normalizeStrokeRateStats(lap, { retainCadenceRecording: !!preserve, competingNativeRates: competition }));

}
