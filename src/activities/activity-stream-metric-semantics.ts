import type { StreamInterface } from '../streams/stream.interface';
import type { ActivityInterface } from './activity.interface';
import { ActivityTypesHelper } from './activity.types';
import { strokeMeanRecording, normalizeStrokeRateSummaries } from './activity-calculation-evidence';
import { DataCadence } from '../data/data.cadence';
import { DataStrokeRate } from '../data/data.stroke-rate';
import { replaceStreamAttachment } from '../streams/recording-edits';
import { cloneRecording, hasNativeRecording } from '../streams/stream-views';
import { generatedStrokeExtremumSource, strokeExtremumFields } from '../stats/generated-stat-ownership';
import { competingStrokeRateInputs, normalizeStrokeRateStats, removeExcludedTerrainSummaryMetricsForStats } from './activity.metric-semantics';

/** Native observations can coexist with a separately edited compatibility grid. */
export function competingRateRecordings(streams: readonly StreamInterface[]): boolean {
  const rates = streams.filter(stream => competingStrokeRateInputs.includes(stream.type));

  return rates.length === competingStrokeRateInputs.length && rates.some(hasNativeRecording);
}

interface RateNormalizationOptions {
  competingNativeRates?: boolean;
  deferLapCadenceMean?: boolean;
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
export function normalizeStrokeRateSemanticsForActivity(activity: ActivityInterface, { competingNativeRates = false, deferLapCadenceMean = false }: RateNormalizationOptions = {}): void {
  if (!ActivityTypesHelper.usesStrokeRate(activity.type)) {
    return;
  }

  const cadenceStream = activity.getAllStreams().find(stream => stream.type === DataCadence.type);
  const strokeRateStream = activity.getAllStreams().find(stream => stream.type === DataStrokeRate.type);
  const selectedCadence = cadenceStream && hasNativeRecording(cadenceStream) && activity.parseOptions.streams.includeTypes?.includes(DataCadence.type);
  const competition = competingNativeRates || competingRateRecordings(activity.getAllStreams());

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
    .forEach(lap => normalizeStrokeRateStats(lap, { retainCadenceRecording: !!preserve, competingNativeRates: competition, deferGeneratedCadenceMean: !!strokeRateStream && deferLapCadenceMean }));

}
