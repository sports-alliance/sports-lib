import { competingRateRecordings, competingStrokeRateInputs } from '../../../../activities/activity.metric-semantics';
import type { NativeMeasurementTiming } from '../../../utilities/native-measurement-timing';
import { restoreGeographicCounterPauses, verifyOriginalCounterAssessment } from '../../../utilities/native-movement';
import { restoreElapsedDateTiming, restoreTimingReconstruction } from '../../../utilities/tss/scoring-duration';
import { firstBalanceReading, generatedPowerBalanceSummaryTypes, powerBalanceAverage } from '../../../utilities/native-power-balance';
import { powerBalanceSummaryTypes } from '../../../../streams/stream.derivation.registry';
import { restoreNativeNonFiniteStats, nativeNonFiniteStatEntries, nativeOmittedStrokeRateFields, nativeOmittedStrokeRateSupport, nativeStrokeRateSources, restoreNativeStrokeRateSources } from '../../../../stats/native-stat-metadata';
import { aggregationEvidenceEntries, appliedAggregationBounds, externalAggregationEvidence, generatedAggregationRecordings, nativeAggregationSources, storeCalculationEvidence, restoreConfirmedPaceExclusions, validateDeclaredEvidenceRevisions } from '../../../../activities/activity-calculation-evidence';
import { restorePowerCapacityCurve } from '../../../../activities/activity-power-capacity-evidence';
import { activityEventFromJSON, creatorFromJSON, deviceFromJSON, intensityZonesFromJSON, copySerializableMetadata } from '../../../../activities/activity-metadata';
import { registerSuuntoHeartRateRefresh, restoreEventStaleState, withCalculationPreparation } from '../../../../activities/activity-editing';
import { restoreActivityCalculationState, restoreGeneratedActivityStreamOwnership } from '../../../../activities/activity-calculation-state-json';
import { hasGeneratedLapSupport } from '../../../../activities/activity-calculation-timing';
import { isGeneratedActivityStream } from '../../../../activities/activity-calculation-state';
import { setRecordingTimeline, restoreRowRecordingBounds, recordAppliedRowBounds, restorePendingRowRecordingBounds, restoreAppliedDateWindow } from '../../../../activities/activity-recording-timeline';
import { appliedRecordingWindow } from '../../../../activities/active-recording-timeline';
import { ActivityParsingOptions } from '../../../../activities/activity-parsing-options';
import { markGeneratedTrainingStressStatus, restoreGeneratedStatTypes, withGeneratedStats } from '../../../../stats/generated-stat-ownership';
import { STRICT_GNSS_COUNTER_EVIDENCE } from '../../../../activities/geographic-policy';
import { DataGNSSDistance } from '../../../../data/data.gnss-distance';
import { restoreImportedSourceEvidence, retainImportedNativeSamples } from '../../../utilities/imported-source-evidence';
import { nativeReconstructionOrder, restoreHistoricalHorizontalUnits, restoreRebuildableStreams, restoreUnitConversionParents, retainUnitConversionParents, settleRebuiltUnitChanges } from '../../../../activities/activity-json-derived';
import { restoreImportedFillTimes, withRestoredSensorFillTimes } from '../../../utilities/imported-sensor-fill-times';
import { recordedPoolHeartRate } from '../../../../streams/recorded-pool-heart-rate';
import { fileActiveDuration } from '../../../utilities/tss/tss-evaluation';
import { ActivityUtilities } from '../../../utilities/activity.utilities';
import { getStreamSelectionFromOptions, getStreamSelectionOutputTypes, pruneActivityStreamsBySelection, type StreamSelection } from '../../../../streams/stream.selection';
import { requireJSONArray, requireJSONRecord, validateRecordingJSON } from '../../../../streams/recording-json';
import { nativeJSONVersion, nativeParsingOptions, validateNativeActivityJSON, validateNativeDates, validateNativeEventJSON, validateNativeHeartRateSelection, validateNativeTypeList, validateNativeSourceRow } from './native-json-validation';
import { DataDuration } from '../../../../data/data.duration';
import { DataTimerTime } from '../../../../data/data.timer-time';
import { DataElapsedTime } from '../../../../data/data.elapsed-time';
import { DataMovingTime } from '../../../../data/data.moving-time';
import { DataPause } from '../../../../data/data.pause';
import { normalizeTimingValidity } from '../../../../duration/timing-validity';
import { Event } from '../../../event';
import { setGeneratedEventPowerCurve } from '../../../event-power-curve';
import { Activity } from '../../../../activities/activity';
import { Lap } from '../../../../laps/lap';
import { EventInterface } from '../../../event.interface';
import { IntensityZones } from '../../../../intensity-zones/intensity-zones';
import { DynamicDataLoader } from '../../../../data/data.store';
import { ActivityInterface } from '../../../../activities/activity.interface';
import { EventJSONInterface, type EventObservationOverlapJSON } from '../../../event.json.interface';
import { CreatorJSONInterface } from '../../../../creators/creator.json.interface';
import { CreatorInterface } from '../../../../creators/creator.interface';
import { LapJSONInterface } from '../../../../laps/lap.json.interface';
import { LapInterface } from '../../../../laps/lap.interface';
import { LapTypes } from '../../../../laps/lap.types';
import { ActivityJSONInterface } from '../../../../activities/activity.json.interface';
import { deserializeDiveSourceRecords } from '../../../../activities/dive-source-records';
import { ActivityTypes, ActivityTypesHelper } from '../../../../activities/activity.types';
import { getActivityTypeSourceFromManufacturer } from '../../../../activities/activity-types.provider';
import {
  normalizeActivityMetricSemanticsForStats,
  removeExcludedTerrainSummaryMetricsForStats
} from '../../../../activities/activity.metric-semantics';
import { normalizeActivityMetricSemanticsForActivity, recordPowerBalanceSource } from '../../../../activities/activity-stream-metric-semantics';
import { IntensityZonesJSONInterface } from '../../../../intensity-zones/intensity-zones.json.interface';
import { StreamInterface } from '../../../../streams/stream.interface';
import { Stream, StreamJSONInterface } from '../../../../streams/stream';
import { replaceStreamAttachment } from '../../../../streams/recording-edits';
import { canonicalRecordingType } from '../../../../streams/activity-stream-json';
import { DataPower } from '../../../../data/data.power';
import { EVENT_OBSERVATION_SUMMARY_POLICIES, validateStrokeRateSources } from '../../../utilities/stream-summary-policies';
import { DataHeartRate } from '../../../../data/data.heart-rate';
import { hasNativeRecording, isNativeStream, isRawIBI } from '../../../../streams/stream-views';
import { DataIBI } from '../../../../data/data.ibi';
import { DataAltitudeAvg } from '../../../../data/data.altitude-avg';
import { DataAltitudeSmooth } from '../../../../data/data.altitude-smooth';
import { altitudeSummarySourceInputs } from '../../../utilities/native-altitude';
import { DataDistance } from '../../../../data/data.distance';
import { DataLatitudeDegrees } from '../../../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../../../data/data.longitude-degrees';
import { IBIStream } from '../../../../streams/ibi-stream';
import { DeviceJsonInterface } from '../../../../activities/devices/device.json.interface';
import { DeviceInterface } from '../../../../activities/devices/device.interface';
import { DataJSONInterface } from '../../../../data/data.json.interface';
import { DataEvent } from '../../../../data/data.event';
import { DataRiderPositionChangeEvent } from '../../../../data/data.rider-position-change-event';
import { RiderPosition } from '../../../../data/data.cycling-position';
import { DataTime } from '../../../../data/data.time';
import { DataPowerCurve, type DataPowerCurvePoint } from '../../../../data/data.power-curve';
import { DataActivityTypes } from '../../../../data/data.activity-types';
import { SwimLength } from '../../../../swim-lengths/swim-length';
import { StatsClassInterface } from '../../../../stats/stats.class.interface';
import { hydrateMissingSpeedDerivedStats } from '../../../../stats/speed-derived-stats';
import { partitionWindowIndices } from '../../../utilities/native-measurement-support';
import { captureEventObservationMembers, eventOverlapCandidateFamily, eventOverlapSummaryFamilies, positiveDistanceContribution, restoreEventObservationEvidence, retainHistoricalMeanEvidence, restoreHistoricalAltitudeMeanEvidence, validateEventObservationEvidenceCount } from '../../../utilities/measurement-aggregation';
import type { EventObservationMember } from '../../../utilities/event-observation-overlap';
import { relatedOverlapFamilies } from '../../../utilities/event-measurement-overlap-support';
import { retainHistoricalPowerEvidence } from '../../../utilities/power-aggregation';
import type { PowerIntervals } from '../../../utilities/power-intervals';
import { DataCadence } from '../../../../data/data.cadence';
import { DataPowerAvg } from '../../../../data/data.power-avg';
import { DataPowerWattsPerKg } from '../../../../data/data.power-watts-per-kg';
import { DataWeight } from '../../../../data/data.weight';
import { DataStrokeRateAvg } from '../../../../data/data.stroke-rate-avg';

interface NativeStreamHydration { revisions: Map<string, number>; context?: StreamJSONInterface['sourceContext'] }

/** The ordinary date sweep skips disjoint activities before examining any
 * summary family. A held Date edit needs both possible windows. */
function overlappingSelectionDates(activities: readonly ActivityJSONInterface[]): ActivityJSONInterface[] {
  const sorted = activities.slice().sort((a, b) => a.startDate - b.startDate);
  const candidates = new Set<ActivityJSONInterface>();
  let latest: ActivityJSONInterface | undefined;

  for (const activity of sorted) {
    if (latest && activity.startDate <= latest.endDate) {
      candidates.add(latest);
      candidates.add(activity);
    }

    if (!latest || latest.endDate < activity.endDate) latest = activity;
  }

  return [...candidates];
}

/** Exact native placement and eligibility are resolved after hydration.
 * Coarse date components alone cannot establish family participation. */
function observationSelectionCandidates(activities: readonly ActivityJSONInterface[], retained?: readonly EventObservationOverlapJSON[]): ReadonlyMap<ActivityJSONInterface, ReadonlySet<string>> {
  const dates = (activity: ActivityJSONInterface) => activity.recording?.calculationState?.pendingRecordingBounds?.dateAssociation;
  const overlapping = activities.some(activity => dates(activity) !== undefined) ? activities : overlappingSelectionDates(activities);
  const candidates = new Map<ActivityJSONInterface, Set<string>>();

  if (overlapping.length < 2 && !retained?.length) return candidates;
  const families = eventOverlapSummaryFamilies(), byFamily = new Map<string, ActivityJSONInterface[]>();

  const include = (activity: ActivityJSONInterface, family: string) => {
    const selected = candidates.get(activity) ?? new Set<string>();

    selected.add(family);
    candidates.set(activity, selected);
  };

  // Existing associations may survive membership or date changes. Capture
  // only their own original sources; restoration still validates every proof.
  if (retained) for (const proof of retained) {
    if (!Array.isArray(proof?.members) || proof.members.length > activities.length) continue;
    const family = eventOverlapCandidateFamily(relatedOverlapFamilies(proof.family)[0]);

    if (!families.has(family)) continue;

    for (const member of proof.members) {
      const activity = Number.isSafeInteger(member?.activity) ? activities[member.activity] : undefined;

      if (activity) include(activity, family);
    }
  }

  for (const activity of overlapping) {
    const types = new Set(Object.entries(activity.stats ?? {}).flatMap(([type, value]) => {
      const family = eventOverlapCandidateFamily(canonicalRecordingType(type));

      return families.has(family) && (family !== DataDistance.type || positiveDistanceContribution(value)) ? [family] : [];
    }));

    const mass = activity.stats?.[DataWeight.type];

    if (types.has(DataPowerAvg.type) && Number.isFinite(mass) && Number(mass) > 0) types.add(DataPowerWattsPerKg.type);

    for (const family of types) {
      const members = byFamily.get(family) ?? [];

      members.push(activity);
      byFamily.set(family, members);
    }
  }

  for (const [family, members] of byFamily) {
    if (members.length < 2) continue;

    // Integer Dates can exclude touching interval-only families before any
    // recordings are read. Fractional or pending clocks need exact admission.
    const touching = families.get(family) !== false || members.some(activity => {
      const timeline = activity.recording?.timeline;

      return !!dates(activity) || !!timeline && (timeline.originFractionMs !== 0 || timeline.start !== 0 || timeline.end !== activity.endDate - activity.startDate);
    });

    const windows = members.flatMap((activity, leg) => {
      const prior = dates(activity), current = { start: activity.startDate, end: activity.endDate, leg };

      return (prior ? [current, { start: prior.dateStart, end: prior.dateEnd, leg }] : [current]).filter(window => Number.isFinite(window.start) && Number.isFinite(window.end) &&
        (window.end > window.start || touching && window.end === window.start));
    });

    for (const group of partitionWindowIndices(members.length, windows, (a, b) => a - b, touching)) if (group.length > 1) for (const index of group) {
      include(members[index], family);
    }
  }

  return candidates;
}

export class EventImporterJSON {
  /**
   * Restores native event JSON with canonical stat keys, activity-aware summary semantics and tagged
   * nonfinite stats. Native missing pace stays absent until regeneration. Legacy JSON hydration fills
   * eligible missing speed-derived pace on the event, its activities and laps. Stream null gaps survive.
   */
  static getEventFromJSON(json: EventJSONInterface, options?: ActivityParsingOptions): EventInterface {
    const native = nativeJSONVersion(json.schemaVersion);

    if (native) validateNativeEventJSON(json);
    else if (json.observationOverlaps !== undefined || json.activities?.some(activity => activity.schemaVersion !== undefined || activity.recording !== undefined)) throw new RangeError('Mixed native and historical JSON envelopes');

    const summaryOnly = !json.activities?.length;

    const event = new Event(
      json.name,
      new Date(summaryOnly && json.startDate == null ? NaN : json.startDate),
      new Date(summaryOnly && json.endDate == null ? NaN : json.endDate),
      json.srcFileType,
      json.privacy,
      json.description || undefined,
      json.isMerge || false
    );

    this.addStatsFromJSON(event, json.stats || {}, native, false);

    if (native) restoreNativeNonFiniteStats(event, json);
    this.restoreCurve(event, json.powerCurve, native, json.powerCurveShared);

    if (native && json.observationOverlaps !== undefined) validateEventObservationEvidenceCount(json.observationOverlaps, json.activities?.length ?? 0);
    const candidates = native && options && getStreamSelectionFromOptions(options) ? observationSelectionCandidates(json.activities ?? [], json.observationOverlaps) : undefined;
    const captured = new Map<ActivityInterface, ReadonlyMap<string, EventObservationMember>>();

    const hydrated = (json.activities || []).map(activityJSON => {
      const families = candidates?.get(activityJSON), capture = families && this.getActivityFromJSON === EventImporterJSON.getActivityFromJSON;
      const activity = capture ? this.readActivityFromJSON(activityJSON, options, original => captured.set(original, captureEventObservationMembers(original, families))) : this.getActivityFromJSON(activityJSON, options);

      event.addActivity(activity);

      return activity;
    });

    if (native) restoreEventObservationEvidence(event, hydrated, captured, json.observationOverlaps);
    const activities = event.getActivities();
    const activityTypes = activities.map(activity => activity.type);

    if (!native) {
      const stored = event.getStat<unknown>(DataActivityTypes.type)?.getValue();
      const types = activityTypes.length ? activityTypes : Array.isArray(stored) ? stored : [];

      withGeneratedStats([event], () => hydrateMissingSpeedDerivedStats(event, false, types));
    }

    if (native && json.generatedStatTypes) restoreGeneratedStatTypes(event, json.generatedStatTypes.filter(type => !!event.getStat(type)));
    normalizeActivityMetricSemanticsForStats(event, activityTypes);
    if (activityTypes.length === 0) {
      const summaryActivityTypes = event.getStat<unknown>(DataActivityTypes.type)?.getValue();
      if (Array.isArray(summaryActivityTypes)) {
        removeExcludedTerrainSummaryMetricsForStats(event, summaryActivityTypes);
      }
    }

    if (native) {
      if (json.id !== undefined) {
        if (String(json.id) !== json.id) throw new RangeError('Invalid native event identity');
        event.setID(json.id);
      }

      if (json.powerCurveGenerated) {
        if (!event.powerCurve || json.powerCurveShared) throw new RangeError('Invalid native generated event curve');
        setGeneratedEventPowerCurve(event, event.powerCurve);
      }

      restoreEventStaleState(event, json.staleCalculations === true);
    }

    return event;
  }

  private static restoreCurve(target: EventInterface | ActivityInterface, curve: DataJSONInterface | null | undefined, native: boolean, shared?: true): void {
    if (!curve || curve[DataPowerCurve.type] === undefined) {
      if (shared) throw new RangeError('Missing shared native power curve');

      return;
    }

    const property = DynamicDataLoader.getDataInstanceFromDataType(DataPowerCurve.type, curve[DataPowerCurve.type]);

    if (!(property instanceof DataPowerCurve)) throw new TypeError('Invalid power curve');

    if (shared) {
      const stat = target.getStat<DataPowerCurvePoint[]>(DataPowerCurve.type);

      if (!(stat instanceof DataPowerCurve) || JSON.stringify(stat.getValue()) !== JSON.stringify(property.getValue())) throw new RangeError('Conflicting shared native power curve');
      target.powerCurve = stat;
    } else {
      target.powerCurve = property;

      if (!native) target.addStat(property);
    }
  }

  static getCreatorFromJSON(json: CreatorJSONInterface): CreatorInterface {
    return creatorFromJSON(json, device => this.getDeviceFromJSON(device));
  }

  static getDeviceFromJSON(json: DeviceJsonInterface): DeviceInterface {
    return deviceFromJSON(json);
  }

  /**
   * Restores a native JSON lap, retaining a nonnegative safe-integer source ID (including zero).
   * Missing/invalid IDs use the one-based array position. Activity hydration additionally
   * avoids fallback collisions with saved IDs. Legacy JSON hydration fills eligible missing pace summaries.
   */
  static getLapFromJSON(json: LapJSONInterface, lapIndex: number, native = false): LapInterface {
    const lap = new Lap(
      new Date(json.startDate),
      new Date(json.endDate),
      this.isValidLapId(json.lapId) ? json.lapId : lapIndex + 1,
      LapTypes[<keyof typeof LapTypes>json.type]
    );
    lap.timingValidity = normalizeTimingValidity(json.timingValidity);
    this.addStatsFromJSON(lap, json.stats, native);

    if (native) restoreNativeNonFiniteStats(lap, json);
    // An additive validity marker must also protect hydration of stale saved stats.
    if (lap.timingValidity) {
      lap.removeStat(DataPause.type);
      if (lap.timingValidity.elapsedTime !== undefined) lap.removeStat(DataElapsedTime.type);
      if (lap.timingValidity.timerTime !== undefined) {
        [DataDuration.type, DataTimerTime.type, DataMovingTime.type].forEach(type => lap.removeStat(type));
      }
    }
    return lap;
  }

  private static isValidLapId(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
  }

  private static getCanonicalDataType(dataType: string): string {
    return canonicalRecordingType(dataType);
  }

  private static shouldReplaceCanonicalEntry<T>(
    existing: { sourceType: string; value: T } | undefined,
    sourceType: string,
    canonicalType: string
  ): boolean {
    if (!existing) {
      return true;
    }
    return existing.sourceType !== canonicalType && sourceType === canonicalType;
  }

  private static getCanonicalJSONMap<T>(json: { [key: string]: T }): Map<string, { sourceType: string; value: T }> {
    const canonicalMap = new Map<string, { sourceType: string; value: T }>();
    Object.keys(json || {}).forEach(sourceType => {
      const canonicalType = this.getCanonicalDataType(sourceType);
      const existing = canonicalMap.get(canonicalType);
      if (this.shouldReplaceCanonicalEntry(existing, sourceType, canonicalType)) {
        canonicalMap.set(canonicalType, { sourceType, value: json[sourceType] });
      }
    });
    return canonicalMap;
  }

  private static addStatsFromJSON(
    target: StatsClassInterface,
    stats: DataJSONInterface = {},
    native = false,
    deriveSpeed = true
  ): void {
    // Older exports stringify infinite pace as null. Filter before alias canonicalization
    // so an invalid canonical entry cannot hide a valid legacy value.
    const validStats = Object.fromEntries(
      Object.entries(stats || {}).filter(
        ([, value]) => value !== null && value !== undefined && (typeof value !== 'number' || Number.isFinite(value))
      )
    );
    this.getCanonicalJSONMap(validStats).forEach((entry, canonicalType) => {
      target.addStat(DynamicDataLoader.getDataInstanceFromDataType(canonicalType, entry.value));
    });

    if (!native && deriveSpeed) withGeneratedStats([target], () => hydrateMissingSpeedDerivedStats(target));
  }

  static getStreamFromJSON(json: StreamJSONInterface): StreamInterface {
    if (json.role !== undefined || json.sourceContext !== undefined) throw new RangeError('Source context is not an independent stream');
    const streamType = this.getCanonicalDataType(json.type);

    if (json.recording !== undefined) {
      const input = streamType === json.type ? json : { ...json, type: streamType };

      return this.getNativeRecording(input);
    }

    if (streamType === DataIBI.type && json.sampling !== '1Hz') {
      return new IBIStream(json.data, json.sampleTimes);
    }
    return new Stream(streamType, json.data, json.intervalSupport);
  }

  private static getNativeRecording(json: StreamJSONInterface): StreamInterface {
    return json.recording?.kind === 'raw-ibi' ? IBIStream.fromNativeJSON(json) : Stream.fromNativeJSON(json);
  }

  private static getCanonicalStreamsFromJSON(
    streams: StreamJSONInterface[] | { [key: string]: (number | null)[] }
  ): StreamJSONInterface[] {
    const canonicalMap = new Map<string, { sourceType: string; value: StreamJSONInterface }>();
    const addStream = (stream: StreamJSONInterface) => {
      if (stream.recording !== undefined || stream.role !== undefined || stream.sourceContext !== undefined) throw new RangeError('Native stream requires a versioned activity');
      const { type: sourceType, data, intervalSupport, sampleTimes, sampling } = stream;
      const canonicalType = this.getCanonicalDataType(sourceType);
      if (canonicalType === DataTime.type) {
        return;
      }
      const existing = canonicalMap.get(canonicalType);
      if (this.shouldReplaceCanonicalEntry(existing, sourceType, canonicalType)) {
        canonicalMap.set(canonicalType, {
          sourceType,
          value: {
            type: canonicalType,
            data,
            ...(intervalSupport ? { intervalSupport } : {}),
            ...(canonicalType === DataIBI.type && sampling === '1Hz' ? { sampling } : {}),
            ...(canonicalType === DataIBI.type && sampleTimes ? { sampleTimes } : {})
          }
        });
      }
    };

    if (Array.isArray(streams)) {
      streams.forEach(addStream);
    } else {
      Object.keys(streams || {}).forEach(streamKey => {
        addStream({ type: streamKey, data: streams[streamKey] });
      });
    }

    return Array.from(canonicalMap.values()).map(entry => entry.value);
  }

  static getIntensityZonesFromJSON(json: IntensityZonesJSONInterface): IntensityZones {
    return intensityZonesFromJSON(json);
  }

  static getActivityEventFromJSON(json: DataJSONInterface): DataEvent {
    return activityEventFromJSON(json);
  }

  /**
   * Restores activity JSON including its name and activity-aware summary semantics. Native summaries retain
   * recorded values; legacy hydration fills eligible missing pace on the activity and laps. Canonical sport names and aliases are restored;
   * invalid or unrecognized sport names become Unknown Sport.
   */
  static getActivityFromJSON(json: ActivityJSONInterface, options?: ActivityParsingOptions): ActivityInterface {
    return this.readActivityFromJSON(json, options);
  }

  private static readActivityFromJSON(json: ActivityJSONInterface, options?: ActivityParsingOptions, capture?: (activity: ActivityInterface) => void): ActivityInterface {
    const native = nativeJSONVersion(json.schemaVersion);

    if (native) validateNativeActivityJSON(json);
    else if (json.recording !== undefined) throw new RangeError('Native activity recording requires a schema version');
    const recording = native ? json.recording! : undefined;
    const selection = options ? getStreamSelectionFromOptions(options) : null;

    const activity = new Activity(
      new Date(json.startDate),
      new Date(json.endDate),
      ActivityTypesHelper.resolveActivityType(
        json.type,
        getActivityTypeSourceFromManufacturer(json.creator?.manufacturer)
      ) ?? ActivityTypes.unknown,
      EventImporterJSON.getCreatorFromJSON(json.creator),
      recording ? nativeParsingOptions(recording) : options,
      json.name ?? ''
    );

    if (recording) {
      setRecordingTimeline(activity, recording.timeline);

      if (recording.retainedTimeline) restoreAppliedDateWindow(activity, recording.retainedTimeline);

      if (json.id !== undefined) {
        if (String(json.id) !== json.id) throw new RangeError('Invalid native activity identity');
        activity.setID(json.id);
      }

      if (recording.fileActiveDuration !== undefined) fileActiveDuration.set(activity, recording.fileActiveDuration);

      if (recording.recordedPoolHeartRate) recordedPoolHeartRate.add(activity);
    }

    this.addStatsFromJSON(activity, json.stats, native);

    if (recording) restoreNativeNonFiniteStats(activity, recording);
    this.restoreCurve(activity, json.powerCurve, native, recording?.powerCurveShared);
    const rateProofSources = new Set(recording && nativeStrokeRateSources(recording).map(role => role.source));
    const pendingTimer = recording?.calculationState?.pendingTimerSupport;
    const priorRowClock = recording && pendingTimer !== undefined ? appliedRecordingWindow(pendingTimer, recording.timeline, recording.calculationState?.pendingRecordingBounds) : undefined;
    let selectionRateTimings: Map<string, NativeMeasurementTiming> | undefined;
    const reservedLapIds = new Set((json.laps ?? []).map(lap => lap.lapId).filter(id => this.isValidLapId(id)));
    let nextFallbackLapId = 1;
    (json.laps ?? []).forEach((lapJSON: LapJSONInterface, index: number) => {
      const lap = this.getLapFromJSON(lapJSON, index, native);

      if (!this.isValidLapId(lapJSON.lapId)) {
        // Array positions increase, and every ID skipped by an earlier fallback
        // remains occupied. Continue from there without changing the assigned ID.
        lap.lapId = Math.max(lap.lapId, nextFallbackLapId);
        while (reservedLapIds.has(lap.lapId)) lap.lapId++;
        reservedLapIds.add(lap.lapId);
        nextFallbackLapId = lap.lapId + 1;
      }

      if (native) {
        validateNativeDates(lapJSON);

        if (lapJSON.recordingBounds) restoreRowRecordingBounds(activity, lap, lapJSON.recordingBounds);

        if (lapJSON.generatedStatTypes || lapJSON.strokeRateMethod !== undefined) {
          validateNativeTypeList(lapJSON.generatedStatTypes ?? []);
          restoreGeneratedStatTypes(lap, lapJSON.generatedStatTypes ?? [], lapJSON.strokeRateMethod);
        }

        for (const { source } of restoreNativeStrokeRateSources(lap, lapJSON)) rateProofSources.add(source);

        if (lapJSON.pendingRecordingBounds !== undefined) {
          if (!hasGeneratedLapSupport(lap)) throw new RangeError('Native pending row has no generated summary');
          restorePendingRowRecordingBounds(activity, lap, lapJSON.pendingRecordingBounds, priorRowClock);
        } else if (hasGeneratedLapSupport(lap)) recordAppliedRowBounds(activity, lap, priorRowClock);

        if (lapJSON.sourceLap) {
          if (lapJSON.sourceLap.sourceLap) throw new RangeError('Nested native source lap');
          validateNativeSourceRow(lapJSON.sourceLap);
          const nonFinite = nativeNonFiniteStatEntries(lapJSON.sourceLap);
          const originalStats = lapJSON.sourceLap.stats;
          requireJSONRecord(originalStats);

          if (nonFinite.some(entry => entry.type in originalStats)) throw new RangeError('Conflicting native source lap summary');

          if (lapJSON.sourceLap.generatedStatTypes !== undefined) {
            validateNativeTypeList(lapJSON.sourceLap.generatedStatTypes);

            if (lapJSON.sourceLap.generatedStatTypes.some(type => !(type in originalStats) && !nonFinite.some(entry => entry.type === type))) throw new RangeError('Missing generated native source lap summary');
          }

          nativeStrokeRateSources(lapJSON.sourceLap);
          nativeOmittedStrokeRateFields(lapJSON.sourceLap);
          nativeOmittedStrokeRateSupport(lapJSON.sourceLap);

          lap.sourceLap = Object.freeze(copySerializableMetadata(lapJSON.sourceLap));
        }
      }

      activity.addLap(lap);
    });
    if (Array.isArray(json.swimLengths)) {
      json.swimLengths.forEach(swimLengthJSON => {
        const length = SwimLength.fromJSON(swimLengthJSON);

        if (native) {
          validateNativeDates(swimLengthJSON);

          if (swimLengthJSON.recordingBounds) restoreRowRecordingBounds(activity, length, swimLengthJSON.recordingBounds);

          if (swimLengthJSON.sourceLength) {
            if (swimLengthJSON.sourceLength.sourceLength) throw new RangeError('Nested native source length');
            validateNativeSourceRow(swimLengthJSON.sourceLength);
            length.sourceLength = Object.freeze(copySerializableMetadata(swimLengthJSON.sourceLength));
          }
        }

        activity.addSwimLength(length);
      });
    }
    activity.setDiveSourceRecords(deserializeDiveSourceRecords(json.diveSourceRecords));

    let nativeMembers: string[] = [];
    let revisions = new Map<string, number>();
    let sourceContext: StreamJSONInterface['sourceContext'];
    let restoredPower: PowerIntervals | undefined;

    withCalculationPreparation(activity, () => {
      if (native) {
        const restored = this.restoreNativeActivityStreams(activity, json.streams, selection, recording, rateProofSources, capture !== undefined);
        nativeMembers = Array.from(restored.revisions.keys());
        revisions = restored.revisions;
        sourceContext = restored.context;
      }
      else this.getCanonicalStreamsFromJSON(json.streams).forEach(streamJson => {
        activity.addStream(EventImporterJSON.getStreamFromJSON(streamJson));
      });
      (json.intensityZones ?? []).forEach(intensityZonesJSON => {
        activity.intensityZones.push(EventImporterJSON.getIntensityZonesFromJSON(intensityZonesJSON));
      });

      if (json.events) {
        json.events.forEach(activityEvent => {
          const parsed = recording ? activityEventFromJSON(activityEvent, recording.timeline) : this.getActivityEventFromJSON(activityEvent);

          if (native) {
            if (!(parsed instanceof DataEvent) || !Number.isFinite(parsed.timestamp)) throw new RangeError('Invalid native activity event');

            if (parsed instanceof DataRiderPositionChangeEvent && ![RiderPosition.SEATED, RiderPosition.STANDING, RiderPosition.TRANSITION_TO_SEATED, RiderPosition.TRANSITION_TO_STANDING].includes(parsed.positionChange))
              throw new RangeError('Invalid native rider position');
          }

          activity.addEvent(parsed);
        });
      }

      const calculation = recording?.calculationState;

      if (calculation && Array.isArray(json.streams)) {
        for (const { previous, replacement } of restoreGeographicCounterPauses(activity, json.streams, calculation.generatedStreams, calculation.pendingTimerSupport))
          activity[replaceStreamAttachment](previous, replacement);
      }

      if (recording && (recording.generatedStatTypes || recording.strokeRateMethod !== undefined))
        restoreGeneratedStatTypes(activity, (recording.generatedStatTypes ?? []).filter(type => !!activity.getStat(type)), recording.strokeRateMethod);

      if (recording?.trainingStressScoreStatus !== undefined) {
        requireJSONRecord(recording.trainingStressScoreStatus);

        if (!markGeneratedTrainingStressStatus(activity, recording.trainingStressScoreStatus)) throw new RangeError('Invalid native training stress score status');
      }

      if (recording) restoreNativeStrokeRateSources(activity, recording);

      if (recording?.preparedDisplay && activity.getAllStreams().length) {
        if (recording.calculationState?.generatedStreams.length) restoreGeneratedActivityStreamOwnership(activity, recording.calculationState.generatedStreams, true);
        withRestoredSensorFillTimes(activity, () => ActivityUtilities.addMissingDataToStreams(activity));
      }

      if (recording && Array.isArray(json.streams) && json.streams.length) {
        const originalStreams = json.streams;
        const order = nativeReconstructionOrder(nativeMembers, recording.rebuildStreams ?? [], recording.calculationState?.generatedStreams ?? [], recording.unitConversionParents);

        if (recording.calculationState?.generatedStreams.some(type => !order.includes(type))) throw new RangeError('Native generated stream has no corresponding recording');

        for (const item of recording.rebuildStreams ?? []) revisions.set(item.type, 0);

        if (recording.rebuildStreams?.length) withRestoredSensorFillTimes(activity, () => activity.restoreStreamOrder(restoreRebuildableStreams(activity, order, selection?.importAllowSet, recording.unitConversionParents, originalStreams)));

        for (const { previous, replacement } of restoreHistoricalHorizontalUnits(activity, calculation, recording.rebuildStreams, recording.unitConversionParents))
          activity[replaceStreamAttachment](previous, replacement);
      }

      if (recording?.powerCapacityCurve !== undefined) restorePowerCapacityCurve(activity, recording.powerCapacityCurve);

      if (recording?.timingReconstruction !== undefined) restoreTimingReconstruction(activity, recording.timingReconstruction, true);

      const retainedRateProof = selection && sourceContext?.calculationEvidence && [...generatedAggregationRecordings(sourceContext.calculationEvidence)].some(type => competingStrokeRateInputs.includes(type));
      const shareRateTimings = retainedRateProof || rateProofSources.size > 0 && (selection || sourceContext?.calculationEvidence);
      const preparedRateTimings = shareRateTimings ? new Map<string, NativeMeasurementTiming>() : undefined;

      if (sourceContext?.calculationEvidence !== undefined) {
        storeCalculationEvidence(activity, sourceContext.calculationEvidence, { priorTimer: recording?.calculationState?.pendingTimerSupport,
          priorBounds: recording?.calculationState?.pendingRecordingBounds, powerRollingTails: recording?.calculationState?.powerRollingTails, preparedRateTimings,
          generatedAltitudeSmooth: recording?.calculationState?.generatedStreams.includes(DataAltitudeSmooth.type) });
        validateDeclaredEvidenceRevisions(sourceContext.calculationEvidence, revisions);
      }

      if (recording && rateProofSources.size) validateStrokeRateSources(activity, recording.calculationState?.pendingTimerSupport, recording.calculationState?.pendingRecordingBounds, preparedRateTimings);

      const original = json.streams;
      const competingNativeRates = recording?.calculationState?.strokeRateOmittedInputs !== undefined || competingRateRecordings(activity, Array.isArray(original) ? original : undefined);

      if (selection && recording?.calculationState?.pendingTimerSupport === undefined)
        selectionRateTimings = preparedRateTimings ?? (competingNativeRates ? new Map() : undefined);

      withRestoredSensorFillTimes(activity, () => normalizeActivityMetricSemanticsForActivity(activity, { competingNativeRates }));
    });

    if (recording) {
      const original = Array.isArray(json.streams) ? json.streams : undefined;
      const calculation = settleRebuiltUnitChanges(recording.calculationState, recording.rebuildStreams);

      if (recording.unitConversionParents?.length) restoreUnitConversionParents(activity, recording.unitConversionParents, original ?? [], calculation);
      restoredPower = restoreActivityCalculationState(activity, calculation, original, !!selection || !activity.getAllStreams().length);

      if (!selection) restoreHistoricalAltitudeMeanEvidence(activity, calculation?.altitudeSummarySource, undefined, calculation?.altitudeMeanSource);

      if (recording.elapsedDateStatTypes !== undefined) restoreElapsedDateTiming(activity, recording.elapsedDateStatTypes, appliedAggregationBounds(activity));

      if (calculation && !calculation.pendingTimerSupport &&
        !calculation.changed.some(type => powerBalanceSummaryTypes.includes(type))) {
        const source = calculation.powerBalanceSource;

        const complete = !source && generatedPowerBalanceSummaryTypes(activity).length > 0 &&
          powerBalanceSummaryTypes.every(type => original?.some(stream => stream.type === type && stream.role === undefined));

        // The older complete recordings establish precedence before selection.
        // Already detached or pending inputs cannot establish historical ownership.
        if (complete || source === powerBalanceSummaryTypes[1]) {
          const candidates = complete ? powerBalanceSummaryTypes : powerBalanceSummaryTypes.slice(0, 1);

          const reading = firstBalanceReading(candidates, type => {
            const wire = original?.find(stream => stream.type === type && stream.role === undefined);
            const stream = activity.getAllStreams().find(item => item.type === type) ?? (wire && this.getStreamFromJSON(wire));

            return stream && powerBalanceAverage(activity, stream);
          });

          if (source && reading) throw new RangeError('Invalid native power balance source');

          if (complete && reading) recordPowerBalanceSource(activity, reading.type);
        }
      }

      // Earlier complete documents can establish a rejected counter before its
      // corroborating position measurements disappear from the selected view.
      const retainCounterProof = !calculation?.counterMovement && selection?.outputAllowSet.has(DataDistance.type) &&
        ![DataLatitudeDegrees.type, DataLongitudeDegrees.type].every(type => selection.outputAllowSet.has(type)) &&
        original && [DataLatitudeDegrees.type, DataLongitudeDegrees.type].every(type => original.some(stream => stream.type === type && stream.role === undefined && stream.recording?.kind === 'observations'));

      const originalCounterInput = retainCounterProof ? (type: string) => {
        const wire = original.find(stream => stream.type === type && stream.role === undefined);

        return wire && this.getNativeRecording(wire);
      } : undefined;

      verifyOriginalCounterAssessment(activity, calculation?.counterMovement, originalCounterInput);
    }

    if (options) {
      if (recording) withRestoredSensorFillTimes(activity, () => {
        // Semantic normalization can rename an originally selected recording.
        // Preserve the actual surviving source before final selection drops it.
        if (selection) {
          const retainRecoverable = retainHistoricalMeanEvidence(activity, selection.outputAllowSet, selectionRateTimings);

          if (activity.getAllStreams().some(stream => (hasNativeRecording(stream) || EVENT_OBSERVATION_SUMMARY_POLICIES.some(policy => policy.sourceTypes.includes(stream.type))) && !selection.outputAllowSet.has(stream.type)))
            retainHistoricalPowerEvidence(activity, selection.outputAllowSet, restoredPower);

          restoreHistoricalAltitudeMeanEvidence(activity, recording.calculationState?.altitudeSummarySource, selection.outputAllowSet, recording.calculationState?.altitudeMeanSource);
          retainRecoverable();
          retainUnitConversionParents(activity, selection.outputAllowSet);
          capture?.(activity);
        }

        pruneActivityStreamsBySelection(activity, selection, Array.isArray(json.streams) ? json.streams : undefined, selectionRateTimings);
      });
      else pruneActivityStreamsBySelection(activity, selection);

      if (recording && selection) {
        const previous = getStreamSelectionOutputTypes(activity.parseOptions);
        const attached = new Set(activity.getAllStreams().flatMap(stream => !isGeneratedActivityStream(activity, stream.type) ? [stream.type] : []));
        const known = [...selection.outputAllowSet].filter(type => !previous || previous.has(type) || attached.has(type));

        // Asking for an already omitted recording does not recover its
        // original membership. Preserve the earlier known selection scope.
        activity.parseOptions.streams.includeTypes = known.length ? known : [...(previous ?? selection.outputAllowSet)];
      }
    }

    return activity;
  }

  private static restoreNativeActivityStreams(activity: ActivityInterface, input: ActivityJSONInterface['streams'], selection: StreamSelection | null, recording: ActivityJSONInterface['recording'],
    rateProofSources: ReadonlySet<string>, captureOverlap: boolean): NativeStreamHydration {
    if (input === undefined) return { revisions: new Map() };

    if (!Array.isArray(input)) throw new TypeError('Native activity streams must be an array');
    requireJSONArray(input, 1024);
    const types = new Set<string>(), primary: StreamJSONInterface[] = [];
    let context: StreamJSONInterface['sourceContext'];
    let strictGnss: StreamJSONInterface | undefined;

    for (const stream of input) {
      requireJSONRecord(stream);

      if (stream.role === 'source-context') {
        if (context || stream.type !== DataTime.type || stream.data.length || stream.recording !== undefined || stream.sampleTimes !== undefined || stream.intervalSupport !== undefined) throw new RangeError('Invalid native source context');
        requireJSONRecord(stream.sourceContext);
        context = stream.sourceContext;

        if (!context?.fillTimes && !context?.suuntoHeartRate && !context?.confirmedPaceExclusions && !context?.calculationEvidence) throw new RangeError('Empty native source context');
        continue;
      }

      if (stream.sourceContext !== undefined || !stream.recording) throw new RangeError('Invalid native stream entry');

      if (stream.role === 'source-evidence') {
        if (stream.type === STRICT_GNSS_COUNTER_EVIDENCE) {
          if (strictGnss) throw new RangeError('Duplicate detached native strict GNSS recording');
          strictGnss = stream;
        } else restoreImportedSourceEvidence(activity, stream);
        continue;
      }

      if (stream.role !== undefined || stream.type === DataTime.type || types.has(stream.type)) throw new RangeError('Duplicate or invalid native stream type');
      types.add(stream.type);
      validateRecordingJSON(stream.recording);
      primary.push(stream);
    }

    for (const stream of primary) {
      const canonical = this.getCanonicalDataType(stream.type);

      if (canonical !== stream.type && !types.has(canonical)) throw new RangeError('Invalid native stream alias');
    }

    const selectedHR = context?.suuntoHeartRate?.selected && (!selection || selection.outputAllowSet.has(DataHeartRate.type));
    const witness = context?.calculationEvidence?.powerCapacityWitness;
    const proofSources = new Set([...generatedAggregationRecordings(context?.calculationEvidence), ...rateProofSources]);
    const historicalSources = new Set<string>();
    const aggregations = aggregationEvidenceEntries(context?.calculationEvidence);

    if (selection && recording?.generatedStatTypes?.length) {
      const existing = new Set(aggregations?.filter(item => item && !externalAggregationEvidence(item)).map(item => item.family));

      for (const family of recording.generatedStatTypes) {
        if (family === DataDistance.type && captureOverlap && !recording.calculationState?.generatedStreams.includes(DataDistance.type) && recording.calculationState?.counterMovement?.kind !== 'geographic') historicalSources.add(DataDistance.type);

        if (existing.has(family)) continue;

        if (family === DataAltitudeAvg.type) {
          const role = recording.calculationState?.altitudeSummarySource;

          const candidates = role ? altitudeSummarySourceInputs(role) : recording.calculationState?.generatedStreams.includes(DataAltitudeSmooth.type) ?
            [...altitudeSummarySourceInputs('counter'), ...altitudeSummarySourceInputs('coordinates')] : [];

          for (const source of [...nativeAggregationSources(family), ...candidates]) proofSources.add(source);

          for (const source of recording.calculationState?.altitudeMeanSource?.recordings ?? []) proofSources.add(source.type);
          continue;
        }

        for (const source of nativeAggregationSources(family)) if (!selection.outputAllowSet.has(source)) historicalSources.add(source);

        if (family === DataStrokeRateAvg.type && !selection.outputAllowSet.has(DataCadence.type)) historicalSources.add(DataCadence.type);
      }
    }


    for (const stream of primary) {
      const history = historicalSources.has(stream.type) && (stream.recording?.kind === 'observations' || EVENT_OBSERVATION_SUMMARY_POLICIES.some(policy => policy.sourceTypes.includes(stream.type)));

      if (selection && !selection.importAllowSet.has(stream.type) && !proofSources.has(stream.type) && !history && !((witness || recording?.powerCapacityCurve) && stream.type === DataPower.type)) {
        if (selectedHR && stream.type === DataIBI.type && stream.recording?.kind === 'raw-ibi') {
          const beats = this.getStreamFromJSON(stream);

          if (isRawIBI(beats) && isNativeStream(beats)) retainImportedNativeSamples(activity, DataIBI.type, beats.getSamples(), beats.getNativeTimingEvidence());
        }

        continue;
      }

      activity.addStream(this.getNativeRecording(stream));

    }

    const calculation = recording?.calculationState;

    if (strictGnss && calculation?.generatedStreams.includes(DataGNSSDistance.type) && activity.getAllStreams().some(stream => stream.type === DataGNSSDistance.type)) restoreImportedSourceEvidence(activity, strictGnss);

    const prior = recording && calculation?.pendingTimerSupport !== undefined ?
      appliedRecordingWindow(calculation.pendingTimerSupport, recording.timeline, calculation.pendingRecordingBounds) : undefined;

    if (context?.confirmedPaceExclusions !== undefined) restoreConfirmedPaceExclusions(activity, context.confirmedPaceExclusions, context.confirmedPaceExclusionWindow, calculation?.pendingRecordingBounds);
    else if (context?.confirmedPaceExclusionWindow !== undefined) throw new RangeError('Invalid native confirmed pace exclusion window');

    if (context?.fillTimes !== undefined) restoreImportedFillTimes(activity, context.fillTimes, prior);

    if (context?.suuntoHeartRate !== undefined) {
      validateNativeHeartRateSelection(context.suuntoHeartRate, Math.max(0, Math.ceil((+activity.endDate - +activity.startDate) / 1000) + 1));
      registerSuuntoHeartRateRefresh(activity, selectedHR === true, copySerializableMetadata(context.suuntoHeartRate.boundary));
    }

    return { revisions: new Map(primary.map(stream => [stream.type, stream.recording!.revision])), context };
  }
}
