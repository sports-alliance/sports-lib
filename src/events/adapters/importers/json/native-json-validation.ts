import { competingStrokeRateInputs } from '../../../../activities/activity.metric-semantics';
import { powerBalanceSummaryTypes } from '../../../../streams/stream.derivation.registry';
import { GEOGRAPHIC_OUTPUT_TYPES, validGeographicSmoothing } from '../../../../activities/geographic-policy';
import { isSourceDateOffset, validateAppliedDateWindow, validateRecordingDateAssociations } from '../../../../activities/activity-recording-timeline';
import { appliedRecordingWindow, validateAppliedRecordingWindow, validateTimerSupportKey } from '../../../../activities/active-recording-timeline';
import type { ActivityJSONInterface, ActivityRecordingJSON } from '../../../../activities/activity.json.interface';
import type { EventJSONInterface } from '../../../event.json.interface';
import type { StreamJSONInterface } from '../../../../streams/stream';
import type { SuuntoHeartRateSelectionJSON } from '../../../../activities/activity-calculation-state-json';
import { ActivityParsingOptions } from '../../../../activities/activity-parsing-options';
import { validRollingTailWindow } from '../../../utilities/normalized-intervals';
import { runningPaceInputTypes } from '../../../utilities/native-running-pace';
import { validUnitConversionParent } from '../../../utilities/activity-unit-streams';
import { TrainingStressScoreMethod } from '../../../../data/data.training-stress-score-method';
import { DataAltitudeSmooth } from '../../../../data/data.altitude-smooth';
import { DataGrade } from '../../../../data/data.grade';
import { DataGradeSmooth } from '../../../../data/data.grade-smooth';
import { DataGradeAdjustedSpeed } from '../../../../data/data.grade-adjusted-speed';
import { secondsFromMilliseconds } from '../../../../streams/recording-clock';
import { nativeProjectionLength } from '../../../../streams/stream-internal';
import { MAX_JSON_STREAM_VALUES, MAX_NATIVE_AGGREGATIONS, NATIVE_JSON_VERSION, requireJSONArray, requireJSONIndex, requireJSONRecord, validateClosingDisplayJSON } from '../../../../streams/recording-json';

function validPendingScoringTime(duration: { seconds: number; nativeMs?: number }): boolean {
  const { seconds, nativeMs } = duration;

  return Number.isFinite(seconds) && seconds > 0 && (nativeMs === undefined || Number.isFinite(nativeMs) && nativeMs > 0 && secondsFromMilliseconds(nativeMs) === seconds);
}

const MAX_EVENT_RECORDING_VALUES = 30_000_000;

/** A version marker selects the strict native schema. Unversioned data remains historical JSON. */
export function nativeJSONVersion(version: number | undefined): boolean {
  if (version === undefined) return false;

  if (version !== NATIVE_JSON_VERSION) throw new RangeError('Unsupported native JSON schema version');

  return true;
}

export function validateNativeDates(json: Pick<ActivityJSONInterface, 'startDate' | 'endDate'>, summaryOnly = false): void {
  // Historical summary-only records may omit either Date. NaN is the direct
  // event representation and JSON encodes it as null. No recording clock can
  // be inferred from that missing evidence.
  const validDate = (value: number | null | undefined) => summaryOnly && (value == null || Number.isNaN(value)) ||
    value != null && Number.isFinite(value) && +new Date(value) === value;

  if (!validDate(json.startDate) || !validDate(json.endDate) || Number.isFinite(json.startDate) && Number.isFinite(json.endDate) && json.endDate < json.startDate)
    throw new RangeError('Invalid native JSON dates');
}

export function validateNativeSourceRow(row: { startDate: number; endDate: number; sourceDateOffsets?: { start: number; end: number } }): void {
  validateNativeDates(row);
  const offsets = row.sourceDateOffsets;

  if (offsets !== undefined) {
    requireJSONRecord(offsets);

    if (!isSourceDateOffset(offsets.start) || !isSourceDateOffset(offsets.end) ||
      row.endDate - row.startDate + offsets.end < offsets.start) throw new RangeError('Invalid native source row clock');
  }
}

export function validateNativeTypeList(types: readonly string[], maximum = 10000): void {
  requireJSONArray(types, maximum);

  if (types.some(type => String(type) !== type || !type.length) || new Set(types).size !== types.length) throw new RangeError('Invalid native JSON type list');
}

function checkOptionalBoolean(value: boolean | undefined): void {
  if (value !== undefined && value !== true && value !== false) throw new RangeError('Invalid native JSON option');
}

/** Only explicitly public, non-physiological calculation configuration is restored. */
export function nativeParsingOptions(recording: ActivityRecordingJSON): ActivityParsingOptions {
  const options = recording.options;
  requireJSONRecord(options);

  if (options.streams !== undefined) requireJSONRecord(options.streams);
  const smooth = options.streams?.smooth, fixAbnormal = options.streams?.fixAbnormal;

  if (smooth !== undefined) requireJSONRecord(smooth);

  if (fixAbnormal !== undefined) requireJSONRecord(fixAbnormal);

  if (options.tss !== undefined) requireJSONRecord(options.tss);
  [smooth?.altitudeSmooth, smooth?.grade, smooth?.gradeSmooth, fixAbnormal?.speed, options.generateUnitStreams, options.tss?.enableHeuristicFallbacks].forEach(checkOptionalBoolean);

  if (options.streams?.includeTypes !== undefined) validateNativeTypeList(options.streams.includeTypes);

  if (options.maxActivityDurationDays !== undefined && (!Number.isFinite(options.maxActivityDurationDays) || options.maxActivityDurationDays <= 0 || options.maxActivityDurationDays > MAX_JSON_STREAM_VALUES / 86400))
    throw new RangeError('Invalid native activity duration limit');

  if (options.deviceInfoMode !== undefined && options.deviceInfoMode !== 'raw' && options.deviceInfoMode !== 'changes') throw new RangeError('Invalid native device mode');

  return new ActivityParsingOptions({ streams: { smooth: { altitudeSmooth: smooth?.altitudeSmooth, grade: smooth?.grade, gradeSmooth: smooth?.gradeSmooth, geographicSmoothing: smooth?.geographicSmoothing },
    fixAbnormal: { speed: fixAbnormal?.speed }, includeTypes: options.streams?.includeTypes }, generateUnitStreams: options.generateUnitStreams,
    maxActivityDurationDays: options.maxActivityDurationDays, deviceInfoMode: options.deviceInfoMode,
    tss: { enableHeuristicFallbacks: options.tss?.enableHeuristicFallbacks } });
}

function nativeStreamValueCount(stream: StreamJSONInterface): number {
  requireJSONRecord(stream);
  requireJSONArray(stream.data);
  let count = stream.data.length;

  for (const array of [stream.sampleTimes, stream.recording?.observations?.timestamps, stream.recording?.observations?.overrides,
    stream.recording?.reservedIds, stream.recording?.calculatedGridEdits, stream.recording?.holes, stream.recording?.nonFinite, stream.recording?.projection?.source?.data,
    stream.recording?.projection?.transform?.data, stream.recording?.projection?.source?.holes, stream.recording?.projection?.transform?.holes,
    stream.recording?.projection?.source?.nonFinite, stream.recording?.projection?.transform?.nonFinite, stream.intervalSupport?.durations,
    stream.recording?.timing?.counterObservations, stream.recording?.timing?.fractionalCadence, stream.recording?.timing?.compressedPowerCounters,
    stream.recording?.timing?.coordinateAccuracy, stream.recording?.timing?.recordingSegments, stream.recording?.timing?.discontinuities, stream.recording?.timing?.inheritedTimerStopsMs,
    stream.sourceContext?.fillTimes?.indices, stream.sourceContext?.fillTimes?.independentHeartRateIndices, stream.sourceContext?.confirmedPaceExclusions,
    stream.sourceContext?.calculationEvidence?.aggregations, stream.sourceContext?.calculationEvidence?.generatedAggregations, stream.sourceContext?.calculationEvidence?.powerCapacityWitness?.contributions,
    stream.sourceContext?.calculationEvidence?.powerCapacityWitness?.exactSupport?.boundaries]) {
    if (array === undefined) continue;
    requireJSONArray(array);
    count += array.length;
  }

  const projection = stream.recording?.projection;

  if (projection?.closingPoints !== undefined) {
    requireJSONRecord(projection);

    if (projection.length !== undefined) requireJSONIndex(projection.length, MAX_JSON_STREAM_VALUES + 1);

    if (projection.end !== undefined && projection.length === undefined) throw new RangeError('Invalid native projection end');
    const recording = stream.recording!;
    let length = stream.data.length;

    if (recording.kind === 'observations') {
      const observations = recording.observations;
      const sampling = observations?.sampling, lastIndex = stream.data.length - 1;
      let lastTime: number | undefined;

      if (lastIndex >= 0) {
        lastTime = sampling?.kind === 'regular' ? sampling.start + lastIndex * sampling.interval : observations?.timestamps?.[lastIndex];

        if (!Number.isFinite(lastTime)) throw new RangeError('Invalid native closing display point');
      }

      length = nativeProjectionLength(lastTime, projection.length, projection.end);
    }

    validateClosingDisplayJSON(projection.closingPoints, { length, end: projection.end });
    count += projection.closingPoints.length;
  }

  const evidence = stream.sourceContext?.calculationEvidence;
  const aggregations = evidence?.aggregations ?? [], companions = evidence?.generatedAggregations ?? [];

  if (aggregations.length + companions.length > MAX_NATIVE_AGGREGATIONS) throw new RangeError('Native aggregation evidence limit');

  for (const entries of [aggregations, companions]) for (const aggregation of entries) {
    requireJSONRecord(aggregation);
    requireJSONArray(aggregation.recordings, 1024);
    count += aggregation.recordings.length;

    if (aggregation.support !== undefined) {
      requireJSONArray(aggregation.support);
      count += aggregation.support.length;
    }
  }

  return count;
}

/** Validate envelope and resource limits before activity or stream allocations. A stripped streams property is a summary-only record. */
export function validateNativeActivityJSON(json: ActivityJSONInterface): number {
  validateNativeDates(json);
  const recording = json.recording!;
  requireJSONRecord(recording);
  requireJSONRecord(recording.timeline);

  if (recording.calculationVersion !== 1) throw new RangeError('Unsupported native calculation configuration');

  if (recording.fileActiveDuration !== undefined && recording.fileActiveDuration !== null && (!Number.isFinite(recording.fileActiveDuration) || recording.fileActiveDuration < 0))
    throw new RangeError('Invalid native file timer evidence');

  if (recording.timingReconstruction !== undefined && recording.timingReconstruction !== 'current') requireJSONArray(recording.timingReconstruction, 5);

  if (recording.preparedDisplay !== undefined && recording.preparedDisplay !== true || recording.recordedPoolHeartRate !== undefined && recording.recordedPoolHeartRate !== true || recording.powerCurveShared !== undefined && recording.powerCurveShared !== true)
    throw new RangeError('Invalid native activity marker');

  if (recording.generatedStatTypes !== undefined) validateNativeTypeList(recording.generatedStatTypes);

  if (recording.powerCapacityCurve !== undefined) {
    requireJSONRecord(recording.powerCapacityCurve);
    requireJSONRecord(recording.powerCapacityCurve.shortAnchors);
    requireJSONArray(recording.powerCapacityCurve.shortAnchors.energies, 3);
  }

  if (recording.rebuildStreams !== undefined) requireJSONArray(recording.rebuildStreams, 1024);

  if (recording.calculationState !== undefined) {
    requireJSONRecord(recording.calculationState);
    const { initialized, stale, changed, generatedStreams, geographic, counterMovement, pendingTimerSupport, summaryOnlySpeed, gradeAdjustmentSource, altitudeSummarySource, powerBalanceSource, appliedPaceFallbacks } = recording.calculationState;

    if (initialized !== true && initialized !== false || stale !== true && stale !== false || summaryOnlySpeed !== undefined && summaryOnlySpeed !== true ||
      pendingTimerSupport !== undefined && (String(pendingTimerSupport) !== pendingTimerSupport || !stale)) throw new RangeError('Invalid native calculation state');

    if (pendingTimerSupport !== undefined) validateTimerSupportKey(pendingTimerSupport);
    const pendingBounds = recording.calculationState.pendingRecordingBounds;

    if (pendingBounds !== undefined) {
      requireJSONRecord(pendingBounds);

      if (pendingTimerSupport === undefined || pendingBounds.independentlyStale !== undefined && pendingBounds.independentlyStale !== true) throw new RangeError('Invalid native applied recording window');
      validateAppliedRecordingWindow(pendingTimerSupport, pendingBounds);

      if (pendingBounds.dateAssociation !== undefined) {
        requireJSONRecord(pendingBounds.dateAssociation);

        validateAppliedDateWindow(pendingBounds);
      }
    }

    const scoreDuration = recording.calculationState.pendingScoringDuration, attachment = recording.calculationState.pendingScoreAttachment;

    if (scoreDuration !== undefined) {
      requireJSONRecord(scoreDuration);

      if (!validPendingScoringTime(scoreDuration) ||
        scoreDuration.independentlyStale !== undefined && scoreDuration.independentlyStale !== true) throw new RangeError('Invalid native pending scoring duration');
    }

    if (attachment !== undefined) {
      requireJSONRecord(attachment);

      if (attachment.field !== 'score' && attachment.field !== 'method' || !Number.isFinite(attachment.score) || attachment.score < 0 ||
        !Object.values(TrainingStressScoreMethod).includes(attachment.method) || attachment.method === TrainingStressScoreMethod.IMPORTED ||
        !validPendingScoringTime(attachment)) throw new RangeError('Invalid native pending score attachment');
    }

    validateNativeTypeList(changed);
    validateNativeTypeList(generatedStreams);

    if (gradeAdjustmentSource !== undefined && gradeAdjustmentSource !== 'terrain' && gradeAdjustmentSource !== 'supplied') throw new RangeError('Invalid native grade adjustment source');

    const gradeSummarySource = recording.calculationState.gradeSummarySource;

    if (gradeSummarySource !== undefined && gradeSummarySource !== null && gradeSummarySource !== DataGrade.type && gradeSummarySource !== DataGradeSmooth.type)
      throw new RangeError('Invalid native grade summary source');

    if (altitudeSummarySource !== undefined && altitudeSummarySource !== 'counter' && altitudeSummarySource !== 'coordinates' && altitudeSummarySource !== 'supplied-smooth' && altitudeSummarySource !== 'generated-smooth') throw new RangeError('Invalid native altitude summary source');
    const altitudeMeanSource = recording.calculationState.altitudeMeanSource;

    if (altitudeMeanSource !== undefined) {
      requireJSONRecord(altitudeMeanSource);
      requireJSONArray(altitudeMeanSource.recordings, 3);

      for (const source of altitudeMeanSource.recordings) requireJSONRecord(source);
    }

    if (powerBalanceSource !== undefined && !powerBalanceSummaryTypes.includes(powerBalanceSource)) throw new RangeError('Invalid native power balance source');

    const balanceOmission = recording.calculationState.powerBalanceOmittedInput;

    if (balanceOmission !== undefined) {
      requireJSONRecord(balanceOmission);

      if (!powerBalanceSource || balanceOmission.type === powerBalanceSource || !powerBalanceSummaryTypes.includes(balanceOmission.type) ||
        !Number.isFinite(balanceOmission.start) || !Number.isFinite(balanceOmission.end) || balanceOmission.end < balanceOmission.start)
        throw new RangeError('Invalid native omitted power balance input');
    }

    if (appliedPaceFallbacks !== undefined && appliedPaceFallbacks !== true && appliedPaceFallbacks !== false) throw new RangeError('Invalid native applied pace fallback policy');

    const omitted = recording.calculationState.paceOmittedInputs;

    if (omitted !== undefined) {
      validateNativeTypeList(omitted, runningPaceInputTypes.length);

      if (omitted.some(type => !runningPaceInputTypes.includes(type))) throw new RangeError('Invalid native omitted pace input');
    }

    const rateOmissions = recording.calculationState.strokeRateOmittedInputs;

    if (rateOmissions !== undefined) {
      validateNativeTypeList(rateOmissions, competingStrokeRateInputs.length);

      if (rateOmissions.some(type => !competingStrokeRateInputs.includes(type))) throw new RangeError('Invalid native omitted stroke-rate input');
    }

    const unresolvedRates = recording.calculationState.strokeRateUnresolvedInputs;

    if (unresolvedRates !== undefined) {
      validateNativeTypeList(unresolvedRates, competingStrokeRateInputs.length);

      if (!unresolvedRates.length || unresolvedRates.some(type => !rateOmissions?.includes(type)))
        throw new RangeError('Invalid native unresolved stroke-rate input');
    }

    const rollingBounds = pendingTimerSupport === undefined ? recording.timeline : appliedRecordingWindow(pendingTimerSupport, recording.timeline, pendingBounds);

    for (const [metric, tails] of [['power', recording.calculationState.powerRollingTails], ['pace', recording.calculationState.paceRollingTails]] as const) if (tails !== undefined) {
      requireJSONArray(tails);

      let previousEnd = -Infinity;

      for (const tail of tails) {
        requireJSONRecord(tail);

        if (!validRollingTailWindow(tail, rollingBounds) || tail.start < previousEnd) throw new RangeError(`Invalid native rolling ${metric} evidence`);
        previousEnd = tail.end;
      }
    }

    if (recording.calculationState.movementSources !== undefined) validateNativeTypeList(recording.calculationState.movementSources);

    if (counterMovement !== undefined) {
      requireJSONRecord(counterMovement);
      requireJSONArray(counterMovement.inputs, 5);

      for (const source of counterMovement.inputs) requireJSONRecord(source);
    }

    if (geographic !== undefined) {
      requireJSONRecord(geographic);
      validateNativeTypeList(geographic.outputs);

      if (!validGeographicSmoothing(geographic.policy) || !geographic.outputs.length || geographic.outputs.some(type => !GEOGRAPHIC_OUTPUT_TYPES.includes(type)))
        throw new RangeError('Invalid native geographic calculation association');
    }
  }

  if (recording.retainedTimeline !== undefined) {
    requireJSONRecord(recording.retainedTimeline);
    requireJSONRecord(recording.retainedTimeline.dateAssociation);
  }

  const pendingBounds = recording.calculationState?.pendingRecordingBounds;

  if (recording.retainedTimeline || pendingBounds?.dateAssociation) {
    const { start, end, originFractionMs } = recording.timeline;
    validateRecordingDateAssociations({ start, end, dateAssociation: { dateStart: json.startDate, dateEnd: json.endDate, originFractionMs } },
      pendingBounds, recording.retainedTimeline);
  }

  if (recording.unitConversionParents !== undefined) {
    requireJSONArray(recording.unitConversionParents, 1024);
    const generated = new Set(recording.calculationState?.generatedStreams), seen = new Set<string>();

    for (const association of recording.unitConversionParents) {
      requireJSONRecord(association);

      if (!validUnitConversionParent(association.type, association.parent) || !generated.has(association.type) || seen.has(association.type))
        throw new RangeError('Invalid native unit conversion parent');
      seen.add(association.type);
    }
  }

  const streams = json.streams ?? [];

  if (!Array.isArray(streams)) throw new TypeError('Native activity streams must be an array');
  requireJSONArray(streams, 1024);

  for (const rows of [json.laps, json.swimLengths, json.events, json.intensityZones]) {
    if (rows !== undefined) requireJSONArray(rows, 1_000_000);
  }

  let count = 0;
  const calculation = recording.calculationState;

  for (const stream of streams) {
    count += nativeStreamValueCount(stream);

    // A supplied adjustment cannot have a generated grade source. A supplied
    // smooth grade likewise contradicts a terrain-derived adjustment, while
    // generated smooth grade may coexist with a detached supplied source.
    if (calculation?.gradeAdjustmentSource && stream.role === undefined && (stream.type === DataGradeAdjustedSpeed.type ||
      calculation.gradeAdjustmentSource === 'terrain' && stream.type === DataGradeSmooth.type) && !calculation.generatedStreams.includes(stream.type))
      throw new RangeError('Invalid native grade adjustment source');

    if (calculation?.altitudeSummarySource && stream.role === undefined && stream.type === DataAltitudeSmooth.type &&
      (calculation.altitudeSummarySource === 'supplied-smooth') === calculation.generatedStreams.includes(stream.type))
      throw new RangeError('Invalid native altitude summary source');
    const edits = stream.recording?.calculatedGridEdits;

    if (edits?.length) {
      if (calculation?.generatedStreams.includes(stream.type)) throw new RangeError('Edited native calculated grid cannot be a generated stream');

      const nonFinite = new Set(stream.recording?.nonFinite?.map(tag => tag.index));

      for (const index of edits) {
        requireJSONIndex(index, stream.data.length);

        if (stream.data[index] == null && !nonFinite.has(index)) throw new RangeError('Invalid native calculated grid edit');
      }
    }

    if (count > MAX_EVENT_RECORDING_VALUES) throw new RangeError('Oversized native activity recording');
  }

  return count;
}

export function validateNativeEventJSON(json: EventJSONInterface): void {
  const activities = json.activities ?? [];
  requireJSONArray(activities, 10000);

  const summaryOnly = activities.length === 0;
  validateNativeDates(json, summaryOnly);

  if (json.generatedStatTypes !== undefined) validateNativeTypeList(json.generatedStatTypes);

  if (json.strokeRateExtremaSources !== undefined || json.strokeRateMeanSource !== undefined || json.strokeRateOmittedFields !== undefined || json.strokeRateOmittedSupport !== undefined) throw new RangeError('Invalid native event stroke-rate extremum source');

  if (json.staleCalculations !== undefined && json.staleCalculations !== true || json.powerCurveShared !== undefined && json.powerCurveShared !== true)
    throw new RangeError('Invalid native event marker');

  if (json.powerCurveGenerated !== undefined && (json.powerCurveGenerated !== true || json.powerCurveShared || !json.powerCurve))
    throw new RangeError('Invalid native generated event curve');
  let count = 0;

  for (const activity of activities) {
    if (!nativeJSONVersion(activity.schemaVersion)) throw new RangeError('Mixed native and historical JSON envelopes');
    count += validateNativeActivityJSON(activity);

    if (count > MAX_EVENT_RECORDING_VALUES) throw new RangeError('Oversized native event recording');
  }
}

export function validateNativeHeartRateSelection(json: SuuntoHeartRateSelectionJSON, length: number): void {
  requireJSONRecord(json);
  const { selected, boundary } = json;
  requireJSONRecord(boundary);

  if (selected !== true && selected !== false || boundary.independentEligible !== true && boundary.independentEligible !== false || boundary.time !== undefined && !Number.isFinite(boundary.time))
    throw new RangeError('Invalid native HR selection intent');

  if (boundary.index !== -1) requireJSONIndex(boundary.index, length);

  if (boundary.closing !== undefined) {
    requireJSONRecord(boundary.closing);
    const { value, validity } = boundary.closing;

    if (!['valid', 'invalid', 'missing'].includes(validity) || value !== null && !Number.isFinite(value) || validity === 'valid' && value === null || validity === 'missing' && value !== null)
      throw new RangeError('Invalid native terminal HR evidence');
  }
}
