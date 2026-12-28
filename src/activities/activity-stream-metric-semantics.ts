import type { StreamInterface } from '../streams/stream.interface';
import type { ActivityInterface } from './activity.interface';
import { ActivityTypesHelper } from './activity.types';
import { readActivityState, ensureActivityState, type OmittedBalanceInput } from './activity-calculation-state';
import { pendingAggregationSupport } from './activity-calculation-timing';
import { activeRecordingSegments, retainedTimerEndpoints } from './active-recording-timeline';
import { Stream, type StreamJSONInterface } from '../streams/stream';
import type { RecordingWindow } from '../streams/recording-transform';
import { powerBalanceSummaryTypes } from '../streams/stream.derivation.registry';
import type { NativeMeasurementTiming } from '../events/utilities/native-measurement-timing';
import { recordSelectedStrokeRateFields } from '../events/utilities/stream-summary-policies';
import { generatedPowerBalanceSummaryTypes, hasIndependentPowerBalanceSummary, potentialBalanceBounds, powerBalanceAverage } from '../events/utilities/native-power-balance';
import { DataTimerTime } from '../data/data.timer-time';
import { strokeMeanRecording, normalizeStrokeRateSummaries } from './activity-calculation-evidence';
import { DataCadence } from '../data/data.cadence';
import { DataStrokeRate } from '../data/data.stroke-rate';
import { replaceStreamAttachment } from '../streams/recording-edits';
import { cloneRecording, hasNativeRecording } from '../streams/stream-views';
import { generatedStrokeRateSource, strokeRateFields, omittedStrokeRateSupport, storeOmittedStrokeRateSupport, isGeneratingStats } from '../stats/generated-stat-ownership';
import { competingRateRecordings, competingStrokeRateInputs, normalizeStrokeRateStats, removeExcludedTerrainSummaryMetricsForStats } from './activity.metric-semantics';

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

/** Selection records omitted competitors, not copies of their measurements. */
export function omittedStrokeRateInputs(activity: ActivityInterface): readonly string[] {
  return readActivityState(activity)?.strokeRateOmittedInputs ?? [];
}

export function hasCompetingStrokeRateInputs(activity: ActivityInterface): boolean {
  return readActivityState(activity)?.strokeRateOmittedInputs !== undefined;
}

export function rememberStrokeRateOmissions(activity: ActivityInterface, types: readonly string[] | undefined, unresolved?: readonly string[]): void {
  const owner = ensureActivityState(activity);
  owner.strokeRateOmittedInputs = types === undefined ? undefined : Object.freeze(competingStrokeRateInputs.filter(type => types.includes(type)));
  const pending = owner.strokeRateOmittedInputs?.filter(type => (unresolved ?? owner.strokeRateUnresolvedInputs)?.includes(type));

  owner.strokeRateUnresolvedInputs = pending?.length ? Object.freeze(pending) : undefined;

  for (const target of [activity, ...activity.getLaps()]) {
    const support = omittedStrokeRateSupport(target);

    if (support?.length) {
      const retained = support.filter(item => types?.includes(item.source));

      if (retained.length !== support.length) storeOmittedStrokeRateSupport(target, retained);
    }
  }
}

function recordStrokeRateCompetition(activity: ActivityInterface): void {
  if (!hasCompetingStrokeRateInputs(activity) && competingRateRecordings(activity)) rememberStrokeRateOmissions(activity, []);
}

export function recordStrokeRateSelectionOmissions(activity: ActivityInterface, retained: ReadonlySet<string>, original?: readonly StreamJSONInterface[], prepared?: ReadonlyMap<string, NativeMeasurementTiming>): void {
  const previous = omittedStrokeRateInputs(activity);

  const present = original ? original.filter(stream => stream.role === undefined && competingStrokeRateInputs.includes(stream.type)) :
    activity.getAllStreams().filter(stream => competingStrokeRateInputs.includes(stream.type));

  if (!hasCompetingStrokeRateInputs(activity) && !competingRateRecordings(activity, original)) return;

  const owner = ensureActivityState(activity), removed = present.filter(stream => !retained.has(stream.type)).map(stream => stream.type);

  if (removed.length) {
    const recordings = activity.getAllStreams().filter(stream => competingStrokeRateInputs.includes(stream.type));

    for (const wire of original ?? []) if (wire.role === undefined && competingStrokeRateInputs.includes(wire.type) && !recordings.some(stream => stream.type === wire.type))
      recordings.push(Stream.fromNativeJSON(wire));
    const timing = pendingAggregationSupport(activity);
    const changed = timing.mean || timing.observations ? new Set([...owner.changed, DataTimerTime.type]) : owner.changed;

    recordSelectedStrokeRateFields(activity, recordings, removed, changed, strokeMeanRecording(activity), timing.mean || timing.observations ? undefined : prepared);

    // The affected fields now own the missing input. An omitted source no
    // longer needs a blanket pending recording change for every summary.
    for (const type of removed) owner.changed.delete(type);
  }

  rememberStrokeRateOmissions(activity, [...previous, ...removed]);
}

/** Keep the actual source of a generated complementary percentage pair. */
export function currentPowerBalanceSource(activity: ActivityInterface): string | undefined {
  const owner = readActivityState(activity);

  if (!owner?.powerBalanceSource || hasIndependentPowerBalanceSummary(activity)) return undefined;

  return generatedPowerBalanceSummaryTypes(activity).length || owner.stale && powerBalanceSummaryTypes.some(type => owner.changed.has(type)) ?
    owner.powerBalanceSource : undefined;
}

export function omittedPowerBalanceInput(activity: ActivityInterface): OmittedBalanceInput | undefined {
  const omitted = readActivityState(activity)?.powerBalanceOmittedInput;

  return omitted && !activity.getAllStreams().some(stream => stream.type === omitted.type) ? omitted : undefined;
}

export function recordPowerBalanceSource(activity: ActivityInterface, source?: string): void {
  const owner = ensureActivityState(activity);
  const omitted = omittedPowerBalanceInput(activity);
  owner.powerBalanceSource = source;
  owner.powerBalanceOmittedInput = source && omitted?.type !== source ? omitted : undefined;
}

/** Selection retains an omitted competing recording only while a generated
 * pair has a known source and the alternative could furnish an observation. */
export function recordPowerBalanceSelectionOmission(activity: ActivityInterface, retained: ReadonlySet<string>, original?: readonly StreamJSONInterface[]): void {
  const source = currentPowerBalanceSource(activity);

  if (!source) return;
  const other = powerBalanceSummaryTypes.find(type => type !== source)!;

  if (retained.has(other)) return;
  const attached = activity.getAllStreams().find(stream => stream.type === other);
  const wire = original?.find(stream => stream.type === other && stream.role === undefined);
  const recording = attached ?? (wire?.data.some(Number.isFinite) ? Stream.fromNativeJSON(wire) : undefined);

  const bounds = recording && potentialBalanceBounds(activity, recording);

  if (bounds) ensureActivityState(activity).powerBalanceOmittedInput = { type: other, ...bounds };
}

/** Explicit withdrawal of the last owned percentage discards its recording
 * association. Internal invalidation keeps it until the pending generation. */
export function retirePowerBalanceSource(activity: ActivityInterface, type?: string): void {
  const owner = readActivityState(activity);

  if (!owner?.powerBalanceSource || isGeneratingStats(activity)) return;

  if (type === undefined || powerBalanceSummaryTypes.includes(type) && !generatedPowerBalanceSummaryTypes(activity).length)
    recordPowerBalanceSource(activity);
}

/** Reconsider precedence when eligible support or the preferred input changes.
 * An omitted alternative is required only if it could determine the result. */
export function reconsiderPowerBalanceSource(activity: ActivityInterface, source: string, omitted?: OmittedBalanceInput, omittedMayChange = true): string {
  const preferred = powerBalanceSummaryTypes[0];
  const stream = activity.getAllStreams().find(item => item.type === preferred);

  if (omitted?.type === preferred && omittedMayChange && balanceOmissionMayContribute(activity, omitted) ||
    omitted && source === preferred && (!stream || powerBalanceAverage(activity, stream) === undefined))
    throw new RangeError(`Changing power balance support requires the original ${omitted.type} recording`);

  if (source !== preferred && stream && powerBalanceAverage(activity, stream) !== undefined) return preferred;

  return source;
}

function balanceOmissionMayContribute(activity: ActivityInterface, omitted: RecordingWindow): boolean {
  const overlaps = (window: RecordingWindow) => window.start <= omitted.end && window.end >= omitted.start;

  return activeRecordingSegments(activity).some(overlaps) || [...retainedTimerEndpoints(activity)].some(time => time >= omitted.start && time <= omitted.end);
}

/** A pending percentage pair needs its actual source and any competing input
 * that could now supply the result. Check before generating other outputs. */
export function requirePendingPowerBalanceInputs(activity: ActivityInterface): void {
  const source = currentPowerBalanceSource(activity);

  if (!source || generatedPowerBalanceSummaryTypes(activity).length) return;

  if (!activity.hasStreamData(source)) throw new RangeError(`Recalculating balance requires the original ${source} recording`);
  const omitted = omittedPowerBalanceInput(activity);

  // Effective timer changes have already reconsidered the preferred source.
  // Selection during a pending edit can still hide a needed fallback.
  if (omitted) reconsiderPowerBalanceSource(activity, source, omitted, false);
}
