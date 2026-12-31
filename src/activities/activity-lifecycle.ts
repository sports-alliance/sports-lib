import { secondsFromMilliseconds, shiftRecordingTime } from '../streams/recording-clock';
import { nativeStatMetadata } from '../stats/native-stat-metadata';
import { revalidateCalculationEvidence } from './activity-calculation-evidence';
import { Activity } from './activity';
import type { ActivityInterface } from './activity.interface';
import type { DataInterface } from '../data/data.interface';
import { ActivityParsingOptions } from './activity-parsing-options';
import { atomicActivityEdit, prepareLifecycleCalculationState, requalifyCroppedHeartRate, withCalculationPreparation, invalidateCroppedParentSummaries, invalidateTransferredParentTiming, requireWholeMovementCropSources, recordTransferredMovementSupport, invalidateCroppedMovementSummaries, pendingUnitConversions, retirePausedAdjustmentDisplay } from './activity-editing';
import { pendingLapRecordingBounds, pendingAggregationSupport } from './activity-calculation-timing';
import { isGeneratedActivityStream } from './activity-calculation-state';
import { recordCounterAssessment, croppedMovementOutputs, ownsGeographicOutput } from './activity-movement-ownership';
import { recordingTimeline, setRecordingTimeline, recordingRowBounds, setRowBoundsOnClock, copyAppliedRowBounds, recordingDateOffset, retainedPreciseDateWindow, restoreAppliedDateWindow, type ActivityRecordingTimeline } from './activity-recording-timeline';
import { measurementGrid } from './activity-stream-data';
import { copySerializableMetadata, activityEventFromJSON, creatorFromJSON, intensityZonesFromJSON } from './activity-metadata';
import { prepareImportedFillTimes } from '../events/utilities/imported-sensor-fill-times';
import { prepareSourceEvidence } from '../events/utilities/imported-source-evidence';
import { currentFileActiveDuration, elapsedDateSeconds, independentCropDuration, timingReconstructionToJSON, restoreTimingReconstruction, setReconstructedTiming, refreshReconstructedTiming, TIMING_STAT_TYPES } from '../events/utilities/tss/scoring-duration';
import { fileActiveDuration, fileFunctionalThresholdPower, fileHeartRateCalibration, trainingStressScoreEvaluations } from '../events/utilities/tss/tss-evaluation';
import { activeRecordingDurationMs, activeRecordingSegments, explicitSourcePauses, locatedTimerStops, recordingSupportKey } from './active-recording-timeline';
import { assessCounterBeforeCrop, nativeMovementCropBoundaries } from '../events/utilities/native-movement';
import { geographicCounterInput } from '../events/utilities/native-movement-source';
import { requireGnssEditSource } from '../events/utilities/native-gnss-distance';
import { requireMovingTimeTransferSource } from '../events/utilities/native-speed';
import { STRICT_GNSS_COUNTER_EVIDENCE } from './geographic-policy';
import { terrainRegenerationPlan } from '../events/utilities/native-terrain';
import { competingUnitParents, isUnitConversion, matchingOriginalUnitConversions, replayUnitConversions, replayUnitFromParent, sameUnitProjection, unitConversionParent } from '../events/utilities/activity-unit-streams';
import { getStreamSelectionOutputTypes } from '../streams/stream.selection';
import { transferredRecordingSelection } from './activity-stream-metric-semantics';
import { clipMeasurementWindow } from '../events/utilities/native-measurement-support';
import { lapMovingSummary, movingTimeLimit } from '../events/utilities/lap-moving-time';
import { eventMovementTiming } from '../events/utilities/event-recording-timing';
import type { MovingTimeSource } from './activity-movement-ownership';
import { hasSupportedCounterMovement } from '../events/utilities/native-movement-intervals';
import { isTimerEventType, preciseTimerTime, retainTimerTime, timerEventTime, retainedTimerBoundary } from './timer-event-clock';
import { streamUnitConversionParent, currentEdit, journalWeakMap, membershipSnapshot } from '../streams/recording-edits';
import { recordedPoolHeartRate } from '../streams/recorded-pool-heart-rate';
import { transformRecording, type MovementCrop, type RecordingTransform, type RecordingWindow } from '../streams/recording-transform';
import { isInternalStream, isRawIBI } from '../streams/stream-views';
import type { StreamInterface } from '../streams/stream.interface';
import { DynamicDataLoader } from '../data/data.store';
import { DataPowerCurve, type DataPowerCurvePoint } from '../data/data.power-curve';
import { DataStartEvent } from '../data/data.start-event';
import { DataRiderPositionChangeEvent } from '../data/data.rider-position-change-event';
import { RiderPosition } from '../data/data.cycling-position';
import type { DataEvent } from '../data/data.event';
import { DataDuration } from '../data/data.duration';
import { DataDistance } from '../data/data.distance';
import { DataGNSSDistance } from '../data/data.gnss-distance';
import { DataElapsedTime } from '../data/data.elapsed-time';
import { DataTimerTime } from '../data/data.timer-time';
import { DataMovingTime } from '../data/data.moving-time';
import { DataPause } from '../data/data.pause';
import { DataFTP } from '../data/data.ftp';
import { DataMaxHRSetting } from '../data/data.max-hr-setting';
import { DataPoolLength } from '../data/data.pool-length';
import { DataSportProfileName } from '../data/data.sport-profile-name';
import { DataDescription } from '../data/data.description';
import { DataWeight } from '../data/data.weight';
import { DataAge } from '../data/data.age';
import { DataGender } from '../data/data.gender';
import { Lap } from '../laps/lap';
import type { LapInterface } from '../laps/lap.interface';
import { SwimLength } from '../swim-lengths/swim-length';
import type { SwimLengthInterface } from '../swim-lengths/swim-length.interface';
import type { StatsClassInterface } from '../stats/stats.class.interface';
import { addGeneratedStat, generatedStatOwnership, generatedTrainingStressStatus, isGeneratedStat, markGeneratedStat, markGeneratedTrainingStressStatus, removeGeneratedStat, omittedStrokeRateSupport, storeOmittedStrokeRateSupport } from '../stats/generated-stat-ownership';

/** A precise crop is relative to the exact activity start, in milliseconds. */
export interface PreciseCropOptions { start: number; end: number }

/** Offset alignment locates the source activity's start on the destination elapsed clock. */
export interface StreamTransferOptions { alignment?: 'absolute' | 'relative' | { offsetMs: number } }

const retainedStatTypes = new Set([DataFTP.type, DataMaxHRSetting.type, DataPoolLength.type, DataSportProfileName.type, DataWeight.type, DataAge.type, DataGender.type, DataDescription.type]);

function copyStats(source: StatsClassInterface, target: StatsClassInterface, partial = false): void {
  for (const [type, stat] of source.getStats()) {
    const generated = isGeneratedStat(source, type);

    if (partial && (!retainedStatTypes.has(type) || generated)) continue;
    const copy = DynamicDataLoader.getDataInstanceFromDataType(type, copySerializableMetadata(stat.toJSON()[type]));
    target.addStat(copy);

    if (generated) {
      const witness = generatedStatOwnership(source)?.get(type);
      markGeneratedStat(target, type, copy, witness?.method, witness?.strokeRateSource);
    }
  }

  const scoreStatus = generatedTrainingStressStatus(source);

  if (!partial && scoreStatus) markGeneratedTrainingStressStatus(target, scoreStatus);
  storeOmittedStrokeRateSupport(target, omittedStrokeRateSupport(source));
}

function cloneLap(source: LapInterface, start = +source.startDate, end = +source.endDate, partial = start !== +source.startDate || end !== +source.endDate): Lap {
  const lap = new Lap(new Date(start), new Date(end), source.lapId, source.type);
  lap.timingValidity = copySerializableMetadata(source.timingValidity);
  copyStats(source, lap, partial);

  if (source.sourceLap) lap.sourceLap = Object.freeze(copySerializableMetadata(source.sourceLap));
  else if (partial) {
    const original = source.toJSON();
    lap.sourceLap = Object.freeze(copySerializableMetadata({ ...original, ...nativeStatMetadata(source, original.stats) }));
  }

  return lap;
}

function cloneSwimLength(source: SwimLengthInterface, start = +source.startDate, end = +source.endDate, partial = false): SwimLength {
  const original = copySerializableMetadata(source.toJSON());

  const length = SwimLength.fromJSON(partial ? {
    ...original, startDate: start, endDate: end, strokes: null, elapsedTime: null, timerTime: null,
    distance: null, avgSpeed: null, avgCadence: null, avgHeartRate: null, maxHeartRate: null, swolf: null, calories: null
  } : original);

  if (partial || source.sourceLength) length.sourceLength = Object.freeze(copySerializableMetadata(source.sourceLength ?? original));

  return length;
}

function dateOnClock(base: number, clock: ActivityRecordingTimeline, time: number): number {
  return base + recordingDateOffset(clock.originFractionMs, time);
}

function originalRowDateOffsets(activity: ActivityInterface, row: { startDate: Date; endDate: Date }, clock: ActivityRecordingTimeline, bounds: RecordingWindow): RecordingWindow | undefined {
  const base = +activity.startDate;
  const start = shiftRecordingTime(shiftRecordingTime(bounds.start, clock.originFractionMs), -(+row.startDate - base));
  const end = shiftRecordingTime(shiftRecordingTime(bounds.end, clock.originFractionMs), -(+row.endDate - base));

  return start || end ? Object.freeze({ start, end }) : undefined;
}

function clipRow(bounds: RecordingWindow, window: RecordingWindow): RecordingWindow | undefined {
  const start = Math.max(bounds.start, window.start), end = Math.min(bounds.end, window.end);

  return end > start ? { start, end } : undefined;
}

export function copyEvent(event: DataEvent, time = event.timestamp, timerTime = preciseTimerTime(event), observedBoundary = retainedTimerBoundary(event)): DataEvent {
  if (event.getType() === DataRiderPositionChangeEvent.type && 'positionChange' in event) {
    const position = event.positionChange;

    if (position === RiderPosition.SEATED || position === RiderPosition.STANDING || position === RiderPosition.TRANSITION_TO_SEATED || position === RiderPosition.TRANSITION_TO_STANDING)
      return new DataRiderPositionChangeEvent(time, position);
  }

  const copy = activityEventFromJSON(copySerializableMetadata(event.toJSON())).setValue(time);

  if (timerTime !== undefined) retainTimerTime(copy, timerTime, observedBoundary);

  return copy;
}

function eventTime(event: DataEvent, clock: ActivityRecordingTimeline): number {
  return isTimerEventType(event.getType()) ? timerEventTime(event, clock.start) : event.timestamp * 1000;
}

function shiftEvent(event: DataEvent, time: number, shift: number, targetStart: number, observedBoundary = retainedTimerBoundary(event)): DataEvent {
  const shifted = shiftRecordingTime(time, shift);

  if (!isTimerEventType(event.getType()) || !Number.isFinite(shifted)) return copyEvent(event, shifted / 1000);
  const seconds = event.timestamp === 0 && shifted === targetStart ? 0 : shift === 0 ? event.timestamp : shifted / 1000;

  return copyEvent(event, seconds, shifted, observedBoundary);
}

function ownedEvents(activity: ActivityInterface, clock: ActivityRecordingTimeline): Array<{ event: DataEvent; time: number }> {
  return activity.getAllEvents().map(event => ({ event, time: eventTime(event, clock) }))
    .filter(({ event, time }) => !isTimerEventType(event.getType()) || time >= clock.start && time <= clock.end);
}

function cropEvents(activity: ActivityInterface, window: RecordingWindow, clock: ActivityRecordingTimeline): DataEvent[] {
  const { start, end } = window;

  const events = ownedEvents(activity, clock).filter(({ time }) => Number.isFinite(time)).sort((left, right) => left.time - right.time);

  const targetStart = shiftRecordingTime(Math.max(start, clock.start), -start);

  const active = activeRecordingSegments(activity);
  const stopAtStart = active.some(segment => segment.end === start);
  const resumeAtEnd = active.some(segment => segment.start === end);

  const retained = events.filter(({ time }) => time >= start && time <= end)
    .map(({ event, time }) => {
      const observedBoundary = isTimerEventType(event.getType()) && (retainedTimerBoundary(event) ||
        (event.getType() === DataStartEvent.type ? time === end && resumeAtEnd : time === start && stopAtStart));

      return shiftEvent(event, time, -start, targetStart, observedBoundary);
    });

  const previous = events.filter(({ event, time }) => time < start && isTimerEventType(event.getType())).pop()?.event;

  if (previous && previous.getType() !== DataStartEvent.type && !retained.some(event => isTimerEventType(event.getType()) && timerEventTime(event, targetStart) === targetStart))
    retained.unshift(copyEvent(previous, 0, targetStart, false));

  return retained;
}

/** Install whole-source timing after stream replacement invalidates former
 * destination results. The copied stats keep their independent/generated authority. */
function copyTransferredTiming(source: ActivityInterface, target: ActivityInterface, incomingSupportChanged: boolean, movingSource?: MovingTimeSource): DataInterface<unknown> | undefined {
  let retainedMoving: DataInterface<unknown> | undefined;

  for (const type of TIMING_STAT_TYPES) {
    const stat = source.getStat(type);
    target.removeStat(type);
    const generated = !stat || isGeneratedStat(source, type);
    let value = stat?.toJSON()[type];
    let method = generated ? generatedStatOwnership(source)?.get(type)?.method : undefined;

    if (method === 'elapsed-date') value = elapsedDateSeconds(target);

    if (type === DataMovingTime.type && movingSource?.kind === 'laps') {
      value = movingSource.seconds;
      method = 'laps';
    }

    if (type === DataMovingTime.type && movingSource?.kind === 'recording' && movingSource.seconds !== undefined) {
      value = movingSource.seconds;
      method = undefined;
    }

    // Generated pause depends on the receiver’s final timing, including any newly available moving time.
    if (generated && type === DataPause.type) continue;

    if (generated && type === DataMovingTime.type && movingSource?.kind === 'refresh') continue;

    if (incomingSupportChanged && generated && type === DataMovingTime.type) {
      const lapMoving = lapMovingSummary(source, movingTimeLimit(source));

      // The independently supplied laps can still establish moving time,
      // even if an earlier timer invalidation removed its generated total.
      if (!lapMoving?.independent) continue;
      value = lapMoving.seconds;
      method = 'laps';
    }

    if (value === undefined) continue;
    const copy = DynamicDataLoader.getDataInstanceFromDataType(type, copySerializableMetadata(value));
    target.addStat(copy);

    if (generated) markGeneratedStat(target, type, copy, method);

    if (generated && type === DataMovingTime.type) retainedMoving = copy;
  }

  return retainedMoving;
}

function prepareEvidence(source: ActivityInterface, transform?: RecordingTransform, { wholeTransfer = false, receivingSupportChanged = false, strictGnssCrop }: { wholeTransfer?: boolean; receivingSupportChanged?: boolean; strictGnssCrop?: MovementCrop } = {}) {
  const detachedCrops = strictGnssCrop ? new Map([[STRICT_GNSS_COUNTER_EVIDENCE, strictGnssCrop]]) : undefined;
  const retainSource = prepareSourceEvidence(source, transform, detachedCrops), retainFill = prepareImportedFillTimes(source, transform);

  const retainOwnership = prepareLifecycleCalculationState(source, transform, { wholeTransfer, receivingSupportChanged,
    ...(wholeTransfer && { readMoving: () => eventMovementTiming(source, pendingAggregationSupport).moving }) });

  const ftp = fileFunctionalThresholdPower.get(source), hr = fileHeartRateCalibration.get(source), active = currentFileActiveDuration(source);
  const evaluations = trainingStressScoreEvaluations.get(source), pool = recordedPoolHeartRate.has(source);
  const timing = timingReconstructionToJSON(source);

  const restore = (target: ActivityInterface, terminal: number, clone: boolean, whole: boolean): DataInterface<unknown> | undefined => {
    retainSource(target);
    retainFill(target, clone);

    const retainedMoving = whole && !clone && source !== target ? copyTransferredTiming(source, target, retainOwnership.incomingSupportChanged, retainOwnership.movingSource) : undefined;
    retainOwnership.restore(target, terminal, clone);
    journalWeakMap(fileFunctionalThresholdPower, target);
    journalWeakMap(fileHeartRateCalibration, target);
    journalWeakMap(fileActiveDuration, target);

    if (ftp !== undefined) fileFunctionalThresholdPower.set(target, ftp);
    else fileFunctionalThresholdPower.delete(target);

    if (hr) fileHeartRateCalibration.set(target, { ...hr });
    else fileHeartRateCalibration.delete(target);

    if (whole || source === target) {
      if (whole && active !== undefined) fileActiveDuration.set(target, active);
      else fileActiveDuration.delete(target);
    }

    if (whole) {
      restoreTimingReconstruction(target, timing);

      if (timing !== undefined && active != null) {
        const segments = activeRecordingSegments(target);

        if (wholeTransfer && retainOwnership.incomingSupportChanged || active !== secondsFromMilliseconds(activeRecordingDurationMs(segments))) refreshReconstructedTiming(target, segments);
      }
    } else if (source === target) restoreTimingReconstruction(target);
    const previousPool = recordedPoolHeartRate.has(target);
    currentEdit()?.undo.push(() => previousPool ? recordedPoolHeartRate.add(target) : recordedPoolHeartRate.delete(target));

    if (pool) recordedPoolHeartRate.add(target);
    else recordedPoolHeartRate.delete(target);

    if (clone && evaluations !== undefined) trainingStressScoreEvaluations.set(target, evaluations && copySerializableMetadata(evaluations));

    return retainedMoving;
  };

  return { retireTransferred: retainOwnership.retireTransferred, retireBalanceSelection: retainOwnership.retireBalanceSelection, restore, incomingSupportChanged: retainOwnership.incomingSupportChanged };
}

function preserveClosingDisplay(source: readonly StreamInterface[], target: ActivityInterface, index?: number): void {
  for (const stream of source) {
    const attached = target.getAllStreams().find(item => item.type === stream.type);

    if (isInternalStream(stream) && attached && isInternalStream(attached)) stream.transferBoundaryDisplay(attached, index);
  }
}

function validateReplacements(originals: readonly StreamInterface[], replacements: readonly StreamInterface[], target?: ActivityInterface): void {
  const owned = new Set([...originals, ...target?.getAllStreams() ?? []]);

  if (new Set(originals.map(stream => stream.type)).size !== originals.length || replacements.length !== originals.length ||
    new Set(replacements).size !== replacements.length || replacements.some((stream, index) => target !== undefined && !isInternalStream(stream) || owned.has(stream) || stream.type !== originals[index].type))
    throw new Error('Invalid independent replacement recordings');
}

/** Independently own the complete original recording and its applicable authority. */
export function cloneActivity(source: ActivityInterface): Activity {
  const clock = recordingTimeline(source);
  const originals = source.getAllStreams();
  const streams = originals.map(stream => transformRecording(stream, { shift: 0 }, 0, 0));
  validateReplacements(originals, streams);

  const target = new Activity(new Date(+source.startDate), new Date(+source.endDate), source.type,
    creatorFromJSON(copySerializableMetadata(source.creator.toJSON())), new ActivityParsingOptions(source.parseOptions), source.name);

  const id = source.getID();

  if (id !== null) target.setID(id);
  copyStats(source, target);

  if (source.powerCurve) {
    const curve = target.getStat<DataPowerCurvePoint[]>(DataPowerCurve.type);
    target.powerCurve = curve instanceof DataPowerCurve && source.powerCurve === source.getStat<DataPowerCurvePoint[]>(DataPowerCurve.type)
      ? curve : new DataPowerCurve(copySerializableMetadata(source.powerCurve.toJSON()[DataPowerCurve.type]));
  }

  target.intensityZones = source.intensityZones.map(zone => intensityZonesFromJSON(copySerializableMetadata(zone.toJSON())));

  for (const lap of source.getLaps()) {
    const clone = cloneLap(lap);
    setRowBoundsOnClock(+source.startDate, clock, clone, recordingRowBounds(source, lap, clock));
    copyAppliedRowBounds(lap, clone);
    target.addLap(clone);
  }

  target.setSwimLengths(source.getSwimLengths().map(length => {
    const clone = cloneSwimLength(length);
    setRowBoundsOnClock(+source.startDate, clock, clone, recordingRowBounds(source, length, clock));

    return clone;
  }));
  setRecordingTimeline(target, clock);
  const retainedTimeline = retainedPreciseDateWindow(source);

  if (retainedTimeline) restoreAppliedDateWindow(target, retainedTimeline);
  withCalculationPreparation(target, () => target.setAllEvents(source.getAllEvents().map(event => isTimerEventType(event.getType()) ? event : copyEvent(event))));
  target.setDiveSourceRecords(source.getDiveSourceRecords());
  withCalculationPreparation(target, () => target.addStreams(streams));

  for (const stream of originals) {
    const attached = target.getStream(stream.type);

    if (isInternalStream(stream) && isInternalStream(attached)) stream.copyPreparedDisplayTo(attached);
  }

  preserveClosingDisplay(originals, target);
  prepareEvidence(source).restore(target, clock.end, true, true);

  return target;
}

/** Lifecycle replacement records the removal of each preceding stream while
 * reserving explicit clear intent for the public clearStreams operation. */
function replaceActivityStreams(activity: ActivityInterface, streams: StreamInterface[]): void {
  for (const stream of activity.getAllStreams().slice()) activity.removeStream(stream);
  activity.addStreams(streams);
}

function timeProjectionEnd(duration: number): number {
  return duration + Math.max(Number.EPSILON, Math.abs(duration) * Number.EPSILON);
}

function terrainRegenerationStreams(activity: ActivityInterface, streams: readonly StreamInterface[], bounds: RecordingWindow,
  receiver?: { activity: ActivityInterface; active: readonly RecordingWindow[] }): readonly StreamInterface[] {
  const replacements = terrainRegenerationPlan(activity, streams, bounds, { receiver, isGenerated: type => isGeneratedActivityStream(activity, type) });

  return replacements.size ? streams.filter(stream => !replacements.has(stream)) : streams;
}

/** Reproduce a still-owned conversion from its actual retained base after
 * changing the clock; independent and detached conversions keep their recording. */
function reprojectGeneratedUnits(source: ActivityInterface, originals: readonly StreamInterface[], aligned: StreamInterface[]): StreamInterface[] {
  const filtered = new Set(originals.flatMap(stream => stream.hasFilter() ? [stream.type] : []));
  const inputs = filtered.size ? originals.filter(stream => !filtered.has(stream.type)) : originals;

  const types = inputs.flatMap(stream => isInternalStream(stream) && !stream.hasBoundaryDisplay() && isUnitConversion(stream.type) &&
    isGeneratedActivityStream(source, stream.type) ? [stream.type] : []);

  if (!types.length) return aligned;
  const projected = filtered.size ? aligned.filter(stream => !filtered.has(stream.type)) : aligned;
  const replay = replayUnitConversions(projected, source.type, types);

  const candidates = originals.filter((stream, index) => {
    if (!types.includes(stream.type)) return false;
    const converted = replay.get(stream.type), parents = competingUnitParents(stream.type);
    const competing = parents.length && parents.every(type => !types.includes(type) && inputs.some(input => input.type === type));

    return !!unitConversionParent(stream) || !!competing || converted && !sameUnitProjection(aligned[index], converted);
  });

  const generatedTypes = new Set(originals.flatMap(stream => isGeneratedActivityStream(source, stream.type) ? [stream.type] : []));
  const selectedTypes = source.parseOptions && (getStreamSelectionOutputTypes(source.parseOptions) ?? undefined);
  const proven = matchingOriginalUnitConversions(originals, source.type, candidates, generatedTypes, selectedTypes);

  return aligned.map(stream => {
    if (!proven.has(stream.type)) return stream;
    const parent = proven.get(stream.type);
    const replacement = parent ? replayUnitFromParent(projected, stream.type, parent) : replay.get(stream.type);

    if (!replacement) return stream;

    if (!sameUnitProjection(stream, replacement)) return replacement;

    if (parent && isInternalStream(stream)) stream[streamUnitConversionParent] = { parent };

    return stream;
  });
}

function cropStreams(activity: ActivityInterface, originals: readonly StreamInterface[], transform: RecordingTransform, startDate: Date, endDate: Date, precise: boolean, boundaries?: ReturnType<typeof nativeMovementCropBoundaries>['candidates']): StreamInterface[] {
  const duration = shiftRecordingTime(transform.window!.end, transform.shift);
  const size = Math.ceil(duration / 1000) + 1;

  const aligned = originals.map(stream => {
    if (precise || isRawIBI(stream)) return transformRecording(stream, transform, size, timeProjectionEnd(duration), undefined, boundaries?.get(stream.type));
    const values = measurementGrid(activity, stream, startDate, endDate);

    return transformRecording(stream, transform, size, timeProjectionEnd(duration), values);
  });

  return reprojectGeneratedUnits(activity, originals, aligned);
}

function clearWindowStats(activity: ActivityInterface): void {
  for (const type of activity.getStats().keys()) if (!retainedStatTypes.has(type) || isGeneratedStat(activity, type)) activity.removeStat(type);
  activity.powerCurve = undefined;
  // Zone durations describe the former whole recording; their limits remain calibration.

  for (const zone of activity.intensityZones) {
    for (const key of ['zone1Duration', 'zone2Duration', 'zone3Duration', 'zone4Duration', 'zone5Duration', 'zone6Duration', 'zone7Duration'] as const) Reflect.deleteProperty(zone, key);
  }
}

function setCroppedTiming(activity: ActivityInterface, duration: number, timer: number | null): void {
  const elapsed = secondsFromMilliseconds(duration);
  addGeneratedStat(activity, new DataElapsedTime(elapsed));
  setReconstructedTiming(activity, timer);

  if (timer === null) return;

  // All cropped timing fields derive from the retained active window. The
  // validated source association supplies score time independently of rounding.
  addGeneratedStat(activity, new DataDuration(timer));
  addGeneratedStat(activity, new DataTimerTime(timer));
  addGeneratedStat(activity, new DataPause(shiftRecordingTime(elapsed, -timer)));
}

/** Legacy grid crop and precise crop use the same validated before-replacement path. */
export function cropActivity(activity: ActivityInterface, window: RecordingWindow, precise: boolean, recalculate?: () => void): void {
  const clock = recordingTimeline(activity);
  const { start, end } = window;
  const base = +activity.startDate, duration = shiftRecordingTime(end, -start);
  const absoluteStart = shiftRecordingTime(start, clock.originFractionMs), absoluteEnd = shiftRecordingTime(end, clock.originFractionMs);
  const startDate = new Date(start === clock.start ? +activity.startDate : dateOnClock(base, clock, start));
  const endDate = new Date(end === clock.end ? +activity.endDate : dateOnClock(base, clock, end));

  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || !Number.isFinite(+startDate) || !Number.isFinite(+endDate))
    throw new RangeError('Crop must retain a finite activity interval');
  const whole = start === clock.start && end === clock.end;

  pendingUnitConversions(activity);

  if (precise && whole) requireWholeMovementCropSources(activity);

  const sourceActive = activeRecordingSegments(activity);

  if (!whole) {
    const retained = clipMeasurementWindow(window, sourceActive);

    if (recordingSupportKey(sourceActive) !== recordingSupportKey(retained)) requireGnssEditSource(activity, sourceActive, retained);
  }

  const transform = { window, shift: -start, rebaseDistance: precise };
  const assessment = precise ? assessCounterBeforeCrop(activity) : undefined;
  const sourceStreams = activity.getAllStreams();
  const movement = precise ? nativeMovementCropBoundaries(activity, window, assessment) : undefined;
  const movementDecision = movement && !whole ? croppedMovementOutputs(activity, movement) : undefined;
  const terrainStreams = precise && !whole ? terrainRegenerationStreams(activity, sourceStreams, window) : sourceStreams;
  const retainedStreams = movementDecision?.replaceStreams.size ? terrainStreams.filter(stream => !movementDecision.replaceStreams.has(stream.type)) : terrainStreams;
  const streams = cropStreams(activity, retainedStreams, transform, startDate, endDate, precise, movement?.candidates);

  validateReplacements(retainedStreams, streams);
  const events = cropEvents(activity, window, clock);
  const evidence = prepareEvidence(activity, transform, { strictGnssCrop: movement?.strictGnssCrop });

  const activeMs = activeRecordingDurationMs(sourceActive);
  const active = independentCropDuration(activity, activeMs);
  const located = secondsFromMilliseconds(activeMs);
  const resolved = active === undefined || active !== null && active === located;
  const dive = precise ? activity.getDiveSourceRecords() : undefined;

  const retainedStart = shiftRecordingTime(Math.max(start, clock.start), -start);
  const retainedEnd = shiftRecordingTime(Math.min(end, clock.end), -start);
  const retainedClock = { originFractionMs: shiftRecordingTime(absoluteStart, -(+startDate - base)), start: retainedStart, end: Math.max(retainedStart, retainedEnd) };

  const sourceLaps = activity.getLaps().slice();

  const retainedLaps = precise ? sourceLaps.flatMap(row => {
    const bounds = recordingRowBounds(activity, row, clock);
    const retained = whole ? bounds : clipRow(bounds, window);

    return retained ? [{ row, bounds, retained }] : [];
  }) : undefined;

  const laps = retainedLaps?.map(({ row, bounds, retained }) => {
    const partial = retained.start !== bounds.start || retained.end !== bounds.end;
    const clone = cloneLap(row, retained.start === bounds.start ? +row.startDate : dateOnClock(base, clock, retained.start), retained.end === bounds.end ? +row.endDate : dateOnClock(base, clock, retained.end), partial);

    setRowBoundsOnClock(+startDate, retainedClock, clone, { start: shiftRecordingTime(retained.start, -start), end: shiftRecordingTime(retained.end, -start) });

    if (!partial && pendingLapRecordingBounds(activity, row)) copyAppliedRowBounds(row, clone, { base: +startDate, originFractionMs: retainedClock.originFractionMs, shift: -start });

    if (clone.sourceLap && !row.sourceLap) {
      const offsets = originalRowDateOffsets(activity, row, clock, bounds);

      if (offsets) clone.sourceLap = Object.freeze({ ...clone.sourceLap, sourceDateOffsets: offsets });
    }

    return clone;
  });

  const lengths = precise ? activity.getSwimLengths().flatMap(length => {
    const bounds = recordingRowBounds(activity, length, clock);
    const retained = whole ? bounds : clipRow(bounds, window);

    if (!retained) return [];

    const clone = cloneSwimLength(length, retained.start === bounds.start ? +length.startDate : dateOnClock(base, clock, retained.start), retained.end === bounds.end ? +length.endDate : dateOnClock(base, clock, retained.end),
      retained.start !== bounds.start || retained.end !== bounds.end);

    setRowBoundsOnClock(+startDate, retainedClock, clone, { start: shiftRecordingTime(retained.start, -start), end: shiftRecordingTime(retained.end, -start) });
    const sourceLap = length.lapIndex === null ? undefined : sourceLaps[length.lapIndex - 1];
    const lapIndex = sourceLap ? retainedLaps!.findIndex(entry => entry.row === sourceLap) + 1 : 0;
    const index = whole ? clone.lapIndex : lapIndex || null;

    if (index !== clone.lapIndex) {
      clone.sourceLength ??= Object.freeze(copySerializableMetadata(length.toJSON()));
      clone.lapIndex = index;
    }

    if (clone.sourceLength && !length.sourceLength) {
      const offsets = originalRowDateOffsets(activity, length, clock, bounds);

      if (offsets) clone.sourceLength = Object.freeze({ ...clone.sourceLength, sourceDateOffsets: offsets });
    }

    return [clone];
  }) : undefined;

  const replace = (): void => {
    replaceActivityStreams(activity, streams);
    evidence.retireBalanceSelection(activity);
    activity.startDate = startDate;
    activity.endDate = endDate;
    setRecordingTimeline(activity, retainedClock);
    activity.setAllEvents(events);

    // The source proof was reconciled before replacement. The retained clock
    // gets its own proof in finish, after invalidating the former calculations.
    if (!whole) fileActiveDuration.delete(activity);

    if (laps) activity.getLaps().splice(0, activity.getLaps().length, ...laps);

    if (lengths) activity.setSwimLengths(lengths);

    if (dive) activity.setDiveSourceRecords({ ...dive, tankUpdates: dive.tankUpdates.filter(record => !record.timestamp || +record.timestamp - base >= absoluteStart && +record.timestamp - base <= absoluteEnd) });

    if (precise && !whole) {
      clearWindowStats(activity);

      if (movementDecision) invalidateCroppedMovementSummaries(activity, movementDecision);
      invalidateCroppedParentSummaries(activity, retainedStatTypes);
    }
  };

  const finish = (): void => {
    evidence.restore(activity, duration, false, whole);

    if (assessment !== undefined) recordCounterAssessment(activity, assessment, whole ? undefined : true);

    if (end === clock.end) preserveClosingDisplay(sourceStreams, activity, Math.round(duration / 1000));

    if (!whole) {
      const timer = resolved ? secondsFromMilliseconds(activeRecordingDurationMs(activeRecordingSegments(activity))) : null;

      if (precise) {
        setCroppedTiming(activity, duration, timer);
        requalifyCroppedHeartRate(activity);
      } else {
        // Both crop modes reconcile on the original timeline. Legacy keeps
        // its public former-window totals and records only the retained proof.
        setReconstructedTiming(activity, timer, true);
      }
    }

    recalculate?.();
  };

  if (membershipSnapshot in activity) atomicActivityEdit(activity, replace, finish, false);
  else {
    replace();
    finish();
  }
}

export function cropPreciseActivity(activity: ActivityInterface, { start, end }: PreciseCropOptions, recalculate: () => void): void {
  const clock = recordingTimeline(activity), span = shiftRecordingTime(clock.end, -clock.start);
  const wholeSpan = end === span || end === clock.end - clock.start;

  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || end > span && !wholeSpan)
    throw new RangeError('Precise crop lies outside the recording timeline');
  // Retain the source endpoint itself for a full-range crop, rather than
  // reconstructing it via a subtraction followed by floating-point addition.
  cropActivity(activity, { start: shiftRecordingTime(clock.start, start), end: wholeSpan ? clock.end : shiftRecordingTime(clock.start, end) }, true, recalculate);
}

function alignedShift(source: ActivityInterface, target: ActivityInterface, from: ActivityRecordingTimeline, to: ActivityRecordingTimeline, alignment?: StreamTransferOptions['alignment']): number {
  const absolute = shiftRecordingTime(+source.startDate - +target.startDate, shiftRecordingTime(from.originFractionMs, -to.originFractionMs));
  const relative = shiftRecordingTime(to.start, -from.start);

  if (alignment === undefined) {
    if (shiftRecordingTime(from.start, absolute) !== to.start || shiftRecordingTime(from.end, absolute) !== to.end) throw new RangeError('Different recording timelines require explicit alignment');

    return absolute;
  }

  const offset = alignment !== 'absolute' && alignment !== 'relative' && alignment !== null ? alignment.offsetMs : undefined;

  const shift = alignment === 'absolute' ? absolute : alignment === 'relative' ? relative :
    Number.isFinite(offset) ? shiftRecordingTime(relative, offset!) : NaN;

  if (!Number.isFinite(shift) || shiftRecordingTime(from.start, shift) < to.start || shiftRecordingTime(from.end, shift) > to.end) throw new RangeError('Invalid recording alignment');

  return shift;
}

/** Validate every independent replacement before clearing the destination recording. */
export function transferActivityStreams(target: ActivityInterface, source: ActivityInterface, options: StreamTransferOptions, recalculate: () => void): void {
  if (source === target) return;
  pendingUnitConversions(source);
  const from = recordingTimeline(source), to = recordingTimeline(target);
  const shift = alignedShift(source, target, from, to, options.alignment);
  const whole = shiftRecordingTime(from.start, shift) === to.start && shiftRecordingTime(from.end, shift) === to.end;

  requireMovingTimeTransferSource(source);

  const transform: RecordingTransform = { shift, sourceBounds: { start: from.start, end: from.end },
    targetBounds: whole ? undefined : { start: to.start, end: to.end }, sourceDiscontinuities: whole ? undefined : explicitSourcePauses(source, from),
    sourceTimerStops: whole ? undefined : locatedTimerStops(source) };

  const onSourceClock = (range: RecordingWindow): RecordingWindow => ({ start: shiftRecordingTime(range.start, -shift), end: shiftRecordingTime(range.end, -shift) });

  const sourceActive = whole ? [] : activeRecordingSegments(source);
  const targetActive = whole ? [] : activeRecordingSegments(target).map(onSourceClock);
  const receivingActive = sourceActive.flatMap(segment => clipMeasurementWindow(segment, targetActive));
  const changedSupport = !whole && recordingSupportKey(sourceActive) !== recordingSupportKey(receivingActive);

  if (changedSupport) requireGnssEditSource(source, sourceActive, receivingActive);

  const originals = whole || changedSupport ? source.getAllStreams() : terrainRegenerationStreams(source, source.getAllStreams(),
    onSourceClock(to), { activity: target, active: receivingActive });

  if (new Set(originals.map(stream => stream.type)).size !== originals.length) throw new Error('Duplicate transferred stream type');
  const length = Math.ceil(to.end / 1000) + 1;
  const aligned = originals.map(stream => transformRecording(stream, whole && shift === 0 ? { shift } : transform, length, timeProjectionEnd(to.end)));
  const streams = whole && shift === 0 ? aligned : reprojectGeneratedUnits(source, originals, aligned);

  validateReplacements(originals, streams, target);
  const evidence = prepareEvidence(source, whole && shift === 0 ? undefined : transform, { wholeTransfer: whole, receivingSupportChanged: changedSupport });
  const events = whole ? ownedEvents(source, from).map(({ event, time }) => shiftEvent(event, time, shift, to.start)) : undefined;
  let geographicSupport: (() => boolean) | undefined;

  if (!streams.some(stream => stream.type === DataDistance.type) && ownsGeographicOutput(source, DataGNSSDistance.type)) {
    const transferredGnss = streams.find(stream => stream.type === DataGNSSDistance.type);
    let incomingGnss = geographicCounterInput(transferredGnss);

    if (!incomingGnss && transferredGnss) {
      const originalGnss = originals.find(stream => stream.type === DataGNSSDistance.type);
      const strictGnss = geographicCounterInput(originalGnss, source);

      if (strictGnss) incomingGnss = geographicCounterInput(transformRecording(strictGnss, transform, length, timeProjectionEnd(to.end)));
    }

    if (incomingGnss) geographicSupport = () => {
      const active = whole ? activeRecordingSegments(source).map(segment => ({ start: shiftRecordingTime(segment.start, shift), end: shiftRecordingTime(segment.end, shift) })) : activeRecordingSegments(target);

      return hasSupportedCounterMovement(incomingGnss, active);
    };
  }

  atomicActivityEdit(target, () => {
    // Whole transfer replaces the activity's timing. The former generated
    // moving duration must not require its source during this replacement.
    if (whole) removeGeneratedStat(target, DataMovingTime.type);
    replaceActivityStreams(target, streams);

    evidence.retireTransferred(target, geographicSupport);

    if (events) {
      fileActiveDuration.delete(target);
      target.setAllEvents(events);
      target.setDiveSourceRecords(source.getDiveSourceRecords());
    }
  }, () => {
    const retainedMoving = evidence.restore(target, to.end, false, whole);

    recordTransferredMovementSupport(target, changedSupport || evidence.incomingSupportChanged, retainedMoving);

    if (changedSupport) retirePausedAdjustmentDisplay(target, sourceActive.map(section => ({
      start: shiftRecordingTime(section.start, shift), end: shiftRecordingTime(section.end, shift)
    })));

    if (whole) {
      preserveClosingDisplay(originals, target, Math.round(to.end / 1000));
      invalidateTransferredParentTiming(target);
    }

    recalculate();

    // Resolve the receiving sport and its requested recording roles before
    // persisting the incoming recording's known prior selection.
    const scope = transferredRecordingSelection(target, streams, source.parseOptions.streams.includeTypes);

    if (scope?.length || target.parseOptions.streams.includeTypes?.length) target.parseOptions = new ActivityParsingOptions({
      ...target.parseOptions, streams: { ...target.parseOptions.streams, includeTypes: scope }
    });

    revalidateCalculationEvidence(target);
  });
}
