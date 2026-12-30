import { isTimerEventType, preciseTimerTime, requireTimerOffsetOnClock, retainedTimerBoundary } from './timer-event-clock';
import { activityEventToNativeJSON, copySerializableMetadata } from './activity-metadata';
import { activityUnitReconstruction } from './activity-json-derived';
import { aggregationEvidenceEntries, appliedAggregationBounds, calculationEvidence, confirmedPaceExclusions, retainedPaceExclusionWindow, storeCalculationEvidence, type ActivityCalculationEvidence, type ConfirmedPaceExclusion } from './activity-calculation-evidence';
import { nativePowerCapacityCurve } from './activity-power-capacity-evidence';
import { reportLegacyActivityLosses } from './activity-json-warnings';
import { cloneActivity, copyEvent, cropPreciseActivity, transferActivityStreams, type PreciseCropOptions, type StreamTransferOptions } from './activity-lifecycle';
import { localRecordingTimeline, recordingRowBounds, retainedPreciseDateWindow, type ActivityRecordingTimeline } from './activity-recording-timeline';
import { StatsUtilities } from '../stats/stats.utilities';
import { generatedTrainingStressStatus } from '../stats/generated-stat-ownership';
import { nativeStatMetadata } from '../stats/native-stat-metadata';
import { canonicalRecordingType, nativeActivityStreamJSON } from '../streams/activity-stream-json';
import { NATIVE_JSON_VERSION } from '../streams/recording-json';
import type { EventJSONOptions } from '../events/event-json-options';
import { importedSourceEvidenceToJSON, clearStrictGnssCounterEvidence } from '../events/utilities/imported-source-evidence';
import { importedFillClockLength, importedFillTimesToJSON } from '../events/utilities/imported-sensor-fill-times';
import { currentFileActiveDuration, elapsedDateStatTypes, timingReconstructionToJSON } from '../events/utilities/tss/scoring-duration';
import { recordedPoolHeartRate } from '../streams/recorded-pool-heart-rate';
import { ActivityInterface } from './activity.interface';
import { LapInterface } from '../laps/lap.interface';
import { IntensityZonesInterface } from '../intensity-zones/intensity-zones.interface';
import { Creator } from '../creators/creator';
import { ActivityTypes } from './activity.types';
import { DurationClassAbstract } from '../duration/duration.class.abstract';
import { CreatorInterface } from '../creators/creator.interface';
import { DataLatitudeDegrees } from '../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../data/data.longitude-degrees';
import { DataGNSSDistance } from '../data/data.gnss-distance';
import { StreamDataItem, StreamInterface } from '../streams/stream.interface';
import { ActivityJSONInterface } from './activity.json.interface';
import { DataPositionInterface } from '../data/data.position.interface';
import { Stream, StreamJSONInterface } from '../streams/stream';
import { isNativeStream, isInternalStream, isRawIBI, ownStream, recordedGrid, filteredGrid, isStreamReference, writeLegacyGrid } from '../streams/stream-views';
import { activityTimeGrid, activitySensorFillGrid } from './activity-time-grid';
import { rangeActivityGrid, positionPairs } from './activity-stream-data';
import { IntensityZonesJSONInterface } from '../intensity-zones/intensity-zones.json.interface';
import { isNumber } from '../events/utilities/helpers';
import { DataPower } from '../data/data.power';
import { DataPowerCurve, type DataPowerCurvePoint } from '../data/data.power-curve';
import { DataEvent } from '../data/data.event';
import { DataStartEvent } from '../data/data.start-event';
import { DataStopEvent } from '../data/data.stop-event';
import type { DataInterface } from '../data/data.interface';
import { DataJSONInterface } from '../data/data.json.interface';
import { DataStopAllEvent } from '../data/data.stop-all-event';
import { DataTime } from '../data/data.time';
import { DataStrokeRateAvg } from '../data/data.stroke-rate-avg';
import { DataIBI } from '../data/data.ibi';
import { DataAltitudeSmooth } from '../data/data.altitude-smooth';
import { retireWithdrawnSummaryDependents } from './activity-movement-families';
import { ActivityUtilities } from '../events/utilities/activity.utilities';
import { EventUtilities } from '../events/utilities/event.utilities';
import { attachEditingOwner, detachEditingOwner, membershipEdited, atomicActivityEdit, recalculateActivity, atomicMembershipEdit, hasStaleCalculations, isActivityEditPending, refreshParentEvents, confirmPaceExclusions, editActivityTimerEvents } from './activity-editing';
import { activityCalculationStateToJSON, suuntoHeartRateSelectionToJSON } from './activity-calculation-state-json';
import { recordRetainedEvidenceSupport } from './activity-calculation-status';
import { retirePowerBalanceSource } from './activity-stream-metric-semantics';
import { trainingStressSummaryEdited } from './activity-calculation-scoring';
import { pendingLapRecordingBounds, pendingAggregationSupport } from './activity-calculation-timing';
import { isGeneratedActivityStream } from './activity-calculation-state';
import { currentPowerRollingTails } from './activity-rolling-evidence';
import { currentEdit, assertActivityEditOwner, journalWeakMap, membershipSnapshot, replaceStreamAttachment, EditJournal } from '../streams/recording-edits';
import { LapJSONInterface } from '../laps/lap.json.interface';
import { DataDuration } from '../data/data.duration';
import { DataRiderPositionChangeEvent } from '../data/data.rider-position-change-event';
import { ActivityParsingOptions } from './activity-parsing-options';
import { ParsingEventLibError } from '../errors/parsing-event-lib.error';
import { DurationExceededEventLibError } from '../errors/duration-exceeded-event-lib.error';
import { SwimLengthInterface } from '../swim-lengths/swim-length.interface';
import { SwimLengthJSONInterface } from '../swim-lengths/swim-length.json.interface';
import {
  cloneDiveSourceRecords,
  DiveSourceRecords,
  DiveSourceRecordsInput,
  serializeDiveSourceRecords
} from './dive-source-records';

interface StreamAttachment {
  stream: StreamInterface | undefined;
}

export class Activity extends DurationClassAbstract implements ActivityInterface {
  private static readonly TRAINER_TYPES: ActivityTypes[] = [
    ActivityTypes.VirtualRun,
    ActivityTypes.VirtualCycling,
    ActivityTypes.Treadmill,
    ActivityTypes.IndoorCycling,
    ActivityTypes.LesMillsRPM,
    ActivityTypes.LesMillsSprint,
    ActivityTypes.LesMillsTheTrip,
    ActivityTypes.IndoorRunning,
    ActivityTypes.IndoorRowing,
    ActivityTypes.VirtualRowing,
    ActivityTypes.Crosstrainer,
    ActivityTypes.EllipticalTrainer,
    ActivityTypes.FitnessEquipment,
    ActivityTypes.StairStepper
  ];

  public name: string;
  public type: ActivityTypes;
  public creator: CreatorInterface;
  public parseOptions: ActivityParsingOptions;
  public intensityZones: IntensityZonesInterface[] = []; // maybe rename
  public powerCurve?: DataPowerCurve;

  private laps: LapInterface[] = [];
  private swimLengths: SwimLengthInterface[] = [];
  private streams: StreamInterface[] = [];
  private readonly streamOwner = Symbol();
  private readonly streamReferences = new WeakMap<StreamInterface, StreamAttachment>();
  private diveSourceRecords: DiveSourceRecords = cloneDiveSourceRecords();

  private events: DataEvent[] = [];

  constructor(
    startDate: Date,
    endDate: Date,
    type: ActivityTypes,
    creator: Creator,
    options: ActivityParsingOptions = ActivityParsingOptions.DEFAULT,
    name = ''
  ) {
    super(startDate, endDate);
    if (!startDate || !endDate) {
      throw new ParsingEventLibError('Start and end dates are required');
    }
    if (endDate < startDate) {
      throw new ParsingEventLibError('Activity end date is before the start date and that is not acceptable');
    }
    if (+endDate - +startDate > options.maxActivityDurationDays * 24 * 60 * 60 * 1000) {
      throw new DurationExceededEventLibError(
        `Activity duration exceeds ${options.maxActivityDurationDays} days. That is not supported`
      );
    }
    this.type = type;
    this.creator = creator;
    this.parseOptions = options;
    this.name = name;
  }

  createStream(type: string): Stream {
    const stream = new Stream(type, Array(ActivityUtilities.getDataLength(this.startDate, this.endDate)).fill(null));
    return stream;
  }

  /** Edits the original stream and invalidates calculation intervals, including while a read filter is active. */
  addDataToStream(type: string, date: Date, value: number): this {
    const stream = this.getStream(type);
    const index = this.getDateIndex(date);

    if (isNativeStream(stream)) stream.setDataAtIndex(index, value);
    else {
      if (isRawIBI(stream)) throw new Error('Cannot edit raw IBI observations by compatibility index');

      if (currentEdit()) throw new Error('Coordinated edits require library-owned streams');

      if (!Number.isSafeInteger(index) || index < 0 || index >= 0xffffffff) throw new RangeError('Invalid compatibility grid index');
      const values = recordedGrid(stream).slice();
      values[index] = value;
      writeLegacyGrid(stream, values);
      membershipEdited(this, stream.type);
    }

    return this;
  }

  addStream(stream: StreamInterface): this {
    if (this.streams.find(activityStream => activityStream.type === stream.type)) {
      throw new Error(`Duplicate type of stream when adding ${stream.type} to activity ${this.getID()}`);
    }

    atomicMembershipEdit(this, () => this.attachStream(stream), { libraryOwned: isInternalStream(stream) });

    return this;
  }

  private attachStream(source: StreamInterface): void {
    const journal = currentEdit();

    if (journal && (journal.activity !== this || !isInternalStream(source))) throw new Error('Coordinated edits require library-owned streams on this activity');
    journal?.capture(source);
    const stream = ownStream(source, this.streamOwner);
    const attachment = this.streamReferences.get(stream) ?? { stream };
    journal?.capture(attachment);
    attachment.stream = stream;
    journalWeakMap(this.streamReferences, source);
    journalWeakMap(this.streamReferences, stream);
    this.streamReferences.set(source, attachment);
    this.streamReferences.set(stream, attachment);
    this.streams.push(stream);
    attachEditingOwner(this, stream);
    membershipEdited(this, stream.type);
  }

  private detachStream(stream: StreamInterface): void {
    if (stream.type === DataGNSSDistance.type) clearStrictGnssCounterEvidence(this);
    const attachment = this.streamReferences.get(stream);

    if (attachment) {
      currentEdit()?.capture(attachment);
      attachment.stream = undefined;
    }

    detachEditingOwner(this, stream);
  }

  private resolveStream(streamType: string | StreamInterface): StreamInterface {
    if (!isStreamReference(streamType)) return this.getStream(streamType);
    const attachment = this.streamReferences.get(streamType);

    if (!attachment) return streamType;

    if (!attachment.stream) throw new Error(`No stream found with type ${streamType.type}`);

    return attachment.stream;
  }

  clearStreams(): this {
    atomicMembershipEdit(this, () => {
      const previous = this.streams;
      previous.forEach(stream => this.detachStream(stream));
      this.streams = [];
      previous.forEach(stream => membershipEdited(this, stream.type));
    }, { disposal: true, clear: true });

    return this;
  }

  removeStream(streamType: string | StreamInterface): this {
    atomicMembershipEdit(this, () => {
      const stream = isStreamReference(streamType) ? this.streamReferences.get(streamType)?.stream ?? streamType : this.getStream(streamType);
      const index = this.streams.indexOf(stream);

      if (index >= 0) {
        this.detachStream(stream);
        this.streams.splice(index, 1);
        membershipEdited(this, stream.type);
      }
    }, { disposal: true });

    return this;
  }

  replaceStreamData(streamType: string, data: (number | null)[]): this {
    const replacement = this.createStream(streamType).setData(data);

    const replace = () => {
      this.removeStream(streamType);
      this.addStream(replacement);
    };

    if (currentEdit()) replace();
    else atomicActivityEdit(this, replace, undefined, false);

    return this;
  }

  /** @internal @hidden Replace a recording at its original membership position. */
  [replaceStreamAttachment](original: StreamInterface, replacement: StreamInterface): void {
    const index = this.streams.indexOf(original);

    if (index < 0 || this.streams.some(stream => stream !== original && stream.type === replacement.type))
      throw new Error('Invalid replacement stream attachment');

    atomicMembershipEdit(this, () => {
      this.detachStream(original);
      this.streams.splice(index, 1);
      membershipEdited(this, original.type);
      this.attachStream(replacement);
      this.streams.splice(index, 0, this.streams.pop()!);
    }, { libraryOwned: isInternalStream(replacement) });
  }

  /** Independently own the recording, source evidence and activity metadata. */
  clone(): Activity {
    return cloneActivity(this);
  }

  /** Exact source-relative bounds, including any fractional Date-origin offset. */
  getRecordingTimeline(): ActivityRecordingTimeline {
    return Object.freeze({ ...localRecordingTimeline(this) });
  }

  /** Confirmed calculation instructions on the exact activity clock. */
  getConfirmedPaceExclusions(): readonly ConfirmedPaceExclusion[] {
    return confirmedPaceExclusions(this);
  }

  /** Replace the full confirmed range set on the exact activity clock. Recalculate to refresh dependent scores. */
  setConfirmedPaceExclusions(ranges: readonly ConfirmedPaceExclusion[]): this {
    confirmPaceExclusions(this, ranges);

    return this;
  }

  getCalculationEvidence(): ActivityCalculationEvidence | undefined {
    return calculationEvidence(this);
  }

  /** Replace the retained evidence, rejecting contradictions with known recording and applied timer support. */
  setCalculationEvidence(evidence?: ActivityCalculationEvidence): this {
    assertActivityEditOwner(this);

    const pending = evidence ? pendingAggregationSupport(this) : undefined;

    const verify = pending ? { priorTimer: pending.priorTimer, priorBounds: pending.priorBounds,
      powerRollingTails: currentPowerRollingTails(this), generatedAltitudeSmooth: isGeneratedActivityStream(this, DataAltitudeSmooth.type) } : undefined;

    storeCalculationEvidence(this, evidence, verify);
    recordRetainedEvidenceSupport(this);

    return this;
  }

  /** Crop on the original millisecond clock, preserving measurement identity and clipped support.
   * Changes to possible GNSS dropout corroboration require both original native coordinates. */
  cropPrecise(options: PreciseCropOptions): this {
    cropPreciseActivity(this, options, () => this.recalculateEditedActivity());

    return this;
  }

  /** Atomically replace streams from an independent recording and refresh dependent results.
   * Changes to possible GNSS dropout corroboration require both original native coordinates. */
  transferStreamsFrom(source: ActivityInterface, options: StreamTransferOptions = {}): this {
    transferActivityStreams(this, source, options, () => this.recalculateEditedActivity());

    return this;
  }

  protected override writeStat(type: string, stat: DataInterface<unknown>): void {
    trainingStressSummaryEdited(this, type, stat);
    super.writeStat(type, stat);
  }

  override removeStat(type: string): void {
    trainingStressSummaryEdited(this, type);
    retireWithdrawnSummaryDependents(this, type);
    super.removeStat(type);
    retirePowerBalanceSource(this, type);
  }

  override clearStats(): void {
    trainingStressSummaryEdited(this);
    super.clearStats();
    retirePowerBalanceSource(this);
  }

  /** Whether a consumer edit invalidated generated results. */
  hasStaleCalculations(): boolean {
    return hasStaleCalculations(this);
  }

  /** Recalculate existing compatibility results and the attached event summary. */
  recalculate(): this {
    recalculateActivity(this, () => this.recalculateEditedActivity());

    return this;
  }

  /** Apply synchronous edits and recalculate once, or restore the original state on failure. */
  editAndRecalculate<T>(edit: () => T): T {
    return atomicActivityEdit(this, edit, () => this.recalculateEditedActivity());
  }

  private recalculateEditedActivity(): void {
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(this);
    refreshParentEvents(this, event => EventUtilities.reGenerateStatsForEvent(event));
  }

  addStreams(streams: StreamInterface[]): this {
    atomicMembershipEdit(this, () => {
      const existingTypes = new Set(this.streams.map(stream => stream.type));
      streams.forEach(stream => {
        if (existingTypes.has(stream.type)) return;
        this.attachStream(stream);
        existingTypes.add(stream.type);
      });
    }, { libraryOwned: streams.every(isInternalStream), batch: streams.length > 1 });

    return this;
  }

  /** @internal @hidden */
  [membershipSnapshot](journal: EditJournal): void {
    journal.capture(this.streams);
  }

  /** A detached membership snapshot; attach and remove streams through the activity methods. */
  getAllStreams(): StreamInterface[] {
    return this.streams.slice();
  }

  /** @internal Reopen omitted derived members in the recorded order without detaching existing recordings. */
  restoreStreamOrder(order: readonly StreamInterface[]): void {
    const original = new Map(this.streams.map(stream => [stream.type, stream]));
    const requested = new Map(order.map(stream => [stream.type, stream]));

    if (requested.size !== order.length || this.streams.some(stream => requested.get(stream.type) !== stream)) throw new RangeError('Invalid native stream order');
    this.addStreams(order.filter(stream => !original.has(stream.type)));
    const attached = new Map(this.streams.map(stream => [stream.type, stream]));
    this.streams = order.map(stream => attached.get(stream.type)!);
  }

  // @todo needs more logic improvement and transparency
  getAllExportableStreams(): StreamInterface[] {
    return this.getAllStreams().filter(stream => stream.isExportable());
  }

  hasStreamData(streamType: string | StreamInterface, startDate?: Date, endDate?: Date): boolean {
    try {
      const stream = this.resolveStream(streamType);

      if (startDate || endDate) this.getStreamData(stream, startDate, endDate);
      else filteredGrid(stream);
    } catch (_e) {
      return false;
    }
    return true;
  }

  hasPositionData(startDate?: Date, endDate?: Date): boolean {
    return (
      this.hasStreamData(DataLatitudeDegrees.type, startDate, endDate) &&
      this.hasStreamData(DataLongitudeDegrees.type, startDate, endDate)
    );
  }

  /** Identifies trainer activities, including named indoor cycling classes. */
  isTrainer(): boolean {
    return Activity.TRAINER_TYPES.indexOf(this.type) !== -1;
  }

  hasPowerMeter(): boolean {
    return this.hasStreamData(DataPower.type);
  }

  getStream(streamType: string): StreamInterface {
    const find = this.streams.find(stream => stream.type === streamType);
    if (!find) {
      throw Error(`No stream found with type ${streamType}`);
    }
    return find;
  }

  getStreamData(streamType: string | StreamInterface, startDate?: Date, endDate?: Date): (number | null)[] {
    const stream = this.resolveStream(streamType);

    if (!startDate && !endDate) {
      return stream.getData();
    }

    return rangeActivityGrid(stream.getData(), this.startDate, startDate, endDate);
  }

  // @todo see how this fits with the filtering on the stream class
  /**
   * Gets the data array of an activity stream excluding the non numeric ones
   * @todo include strings and all data abstract types
   * @param streamType
   * @param startDate
   * @param endDate
   */
  getSquashedStreamData(streamType: string, startDate?: Date, endDate?: Date): number[] {
    const data = this.getStreamData(streamType, startDate, endDate);

    return data.filter((value): value is number => isNumber(value));
  }

  getPositionData(startDate?: Date, endDate?: Date): (DataPositionInterface | null)[] {
    return positionPairs(this.getStreamData(DataLatitudeDegrees.type, startDate, endDate),
      this.getStreamData(DataLongitudeDegrees.type, startDate, endDate));
  }

  getSquashedPositionData(startDate?: Date, endDate?: Date): DataPositionInterface[] {
    return <DataPositionInterface[]>this.getPositionData(startDate, endDate).filter(data => data !== null);
  }

  getStreamDataTypesBasedOnDataType(
    streamTypeToBaseOn: string,
    streamTypes: string[]
  ): { [type: string]: number | null }[] {
    return ActivityUtilities.getStreamDataTypesBasedOnDataType(
      this.getStream(streamTypeToBaseOn),
      this.getAllStreams()
        .filter(stream => stream.type !== streamTypeToBaseOn)
        .filter(stream => streamTypes.indexOf(stream.type) !== -1),
      true
    );
  }

  getStreamDataTypesBasedOnTime(streamTypes?: string[]): { [type: number]: { [type: string]: number | null } } {
    return ActivityUtilities.getStreamDataTypesBasedOnTime(
      this.startDate,
      this.endDate,
      !streamTypes
        ? this.getAllStreams()
        : this.getAllStreams().filter(stream => streamTypes.indexOf(stream.type) !== -1),
      true
    );
  }

  getStreamDataByTime(streamType: string, filterNull = false, filterInfinity = false): StreamDataItem[] {
    return this.getStream(streamType).getStreamDataByTime(this.startDate, filterNull, filterInfinity);
  }

  getStreamDataByDuration(streamType: string, filterNull = false, filterInfinity = false): StreamDataItem[] {
    return this.getStream(streamType).getStreamDataByDuration(0, filterNull, filterInfinity);
  }

  addLap(lap: LapInterface): this {
    this.laps.push(lap);
    return this;
  }

  getLaps(_activity?: ActivityInterface): LapInterface[] {
    return this.laps;
  }

  hasLaps(): boolean {
    return this.laps.length > 0;
  }

  getSwimLengths(): SwimLengthInterface[] {
    return this.swimLengths;
  }

  addSwimLength(swimLength: SwimLengthInterface): this {
    this.swimLengths.push(swimLength);
    return this;
  }

  setSwimLengths(swimLengths: SwimLengthInterface[]): this {
    this.swimLengths = swimLengths;
    return this;
  }

  hasSwimLengths(): boolean {
    return this.swimLengths.length > 0;
  }

  getDiveSourceRecords(): DiveSourceRecords {
    return cloneDiveSourceRecords(this.diveSourceRecords);
  }

  setDiveSourceRecords(records: DiveSourceRecordsInput): this {
    this.diveSourceRecords = cloneDiveSourceRecords(records);
    return this;
  }

  getAllEvents(): DataEvent[] {
    return this.events;
  }

  getStartEvents(): DataStartEvent[] {
    return this.events.filter(event => event instanceof DataStartEvent);
  }

  getStopEvents(): DataStopEvent[] {
    return this.events.filter(event => event instanceof DataStopEvent);
  }

  getStopAllEvents(): DataStopEvent[] {
    return this.events.filter(event => event instanceof DataStopAllEvent);
  }

  getAllRiderPositionChangeEvents(): DataRiderPositionChangeEvent[] {
    return this.events.filter(event => event instanceof DataRiderPositionChangeEvent) as DataRiderPositionChangeEvent[];
  }

  private copyAttachedTimer(event: DataEvent, clock: ActivityRecordingTimeline): DataEvent {
    const offset = preciseTimerTime(event);

    if (offset !== undefined) requireTimerOffsetOnClock(event.timestamp, offset, clock, retainedTimerBoundary(event) ? event.getType() : undefined);

    return copyEvent(event);
  }

  addEvent(event: DataEvent): this {
    assertActivityEditOwner(this);

    if (isTimerEventType(event.getType())) editActivityTimerEvents(this, () => { this.events.push(this.copyAttachedTimer(event, this.getRecordingTimeline())); });
    else this.events.push(event);

    return this;
  }

  setAllEvents(events: DataEvent[]): this {
    assertActivityEditOwner(this);

    if (this.events.some(event => isTimerEventType(event.getType())) || events.some(event => isTimerEventType(event.getType())))
      editActivityTimerEvents(this, () => {
        const clock = this.getRecordingTimeline();
        this.events = events.map(event => isTimerEventType(event.getType()) ? this.copyAttachedTimer(event, clock) : event);
      });
    else this.events = events.slice();

    return this;
  }

  /** Native observations supply recorded occupancy. Legacy Time retains historical display values. */
  generateTimeStream(streamTypes: string[] = []): StreamInterface {
    const length = ActivityUtilities.getDataLength(this.startDate, this.endDate);

    return new Stream(DataTime.type, activityTimeGrid(this, length, streamTypes, false));
  }

  generateDurationStream(streamTypes: string[] = []): StreamInterface {
    const timeStream = this.generateTimeStream(streamTypes);
    const durationStream = this.createStream(DataDuration.type);
    durationStream.setData(timeStream.getData());
    return durationStream;
  }

  getDateIndex(date: Date): number {
    return Activity.projectMillisecondsToSecondGrid(+date - +this.startDate);
  }

  private static projectMillisecondsToSecondGrid(milliseconds: number): number {
    // The library's generic stream model is 1 Hz, so irregular timestamps must be projected onto whole-second slots.
    return Math.round(milliseconds / 1000);
  }

  /** Native JSON retains original recordings; explicit legacy format exports the historical one-second projection. */
  toJSON(options?: EventJSONOptions): ActivityJSONInterface {
    if (isActivityEditPending(this)) throw new Error('Cannot serialize during an unfinished coordinated edit');
    const legacy = options?.format === 'legacy';

    if (legacy && options?.onWarning) reportLegacyActivityLosses(this, options.onWarning);
    const intensityZones: IntensityZonesJSONInterface[] = [];
    this.intensityZones.forEach((value: IntensityZonesInterface) => {
      intensityZones.push(value.toJSON());
    });
    const serializedStats = StatsUtilities.serializeStats(this.stats);
    const stats = legacy ? serializedStats : copySerializableMetadata(serializedStats);

    // Fetch streams from activity
    const allStreams = this.getAllStreams().filter(stream => stream.type !== DataTime.type);
    const preparedDisplay = !legacy && allStreams.some(stream => isInternalStream(stream) && stream.hasPreparedCompatibilityFill());
    const streamNames = new Set(allStreams.map(stream => stream.type)), wireNames = new Map<string, string>();

    if (!legacy) {
      const used = new Set<string>();

      for (const stream of allStreams) {
        const canonical = canonicalRecordingType(stream.type);
        const type = canonical !== stream.type && (streamNames.has(canonical) || used.has(canonical)) ? stream.type : canonical;
        wireNames.set(stream.type, type);
        used.add(type);
      }
    }

    const unitPlan = legacy ? { rebuild: [], parents: [] } : activityUnitReconstruction(this, allStreams);
    const { rebuild, parents } = unitPlan;
    const omitted = new Set(rebuild.map(entry => entry.type));

    const streams = allStreams.reduce((streams: StreamJSONInterface[], stream) => {
      if (!omitted.has(stream.type)) streams.push(legacy ? stream.toJSON() : nativeActivityStreamJSON(stream, wireNames.get(stream.type)));

      return streams;
    }, []);

    // Now append missing time stream to JSON export
    if (legacy && streams.length) {
      const hasRegularStream = streams.some(stream => stream.type !== DataIBI.type);
      const timeStream = this.generateTimeStream(hasRegularStream ? [] : [DataIBI.type]).toJSON();
      streams.push(timeStream);
    }

    const evidence = legacy ? undefined : calculationEvidence(this);

    if (!legacy) {
      streams.push(...importedSourceEvidenceToJSON(this));

      const applied = appliedAggregationBounds(this);
      const fillLength = importedFillClockLength(this, applied);

      const fillTimes = importedFillTimesToJSON(this, fillLength, applied) ?? (preparedDisplay ? {
        indices: activitySensorFillGrid(this, ActivityUtilities.getDataLength(this.startDate, this.endDate), type => isGeneratedActivityStream(this, type)).filter((index): index is number => index !== null && index < fillLength), exclusive: true
      } : undefined);

      const suuntoHeartRate = suuntoHeartRateSelectionToJSON(this);

      const exclusions = confirmedPaceExclusions(this);
      const exclusionWindow = exclusions.length ? retainedPaceExclusionWindow(this) : undefined;

      if (fillTimes || suuntoHeartRate || exclusions.length || evidence) streams.push({ type: DataTime.type, data: [], role: 'source-context', sourceContext: { fillTimes, suuntoHeartRate, confirmedPaceExclusions: exclusions.length ? exclusions : undefined,
        ...(exclusionWindow && { confirmedPaceExclusionWindow: exclusionWindow }), calculationEvidence: evidence } });
    }

    const hasDiveSourceRecords =
      this.diveSourceRecords.gases.length > 0 ||
      this.diveSourceRecords.tankSummaries.length > 0 ||
      this.diveSourceRecords.tankUpdates.length > 0;

    const activityJSON: ActivityJSONInterface = {
      name: this.name || null,
      startDate: this.startDate.getTime(),
      endDate: this.endDate.getTime(),
      type: this.type,
      creator: this.creator.toJSON(),
      intensityZones: intensityZones,
      powerMeter: this.hasPowerMeter(),
      trainer: this.isTrainer(),
      powerCurve: this.powerCurve ? copySerializableMetadata(this.powerCurve.toJSON()) : null,
      stats: stats,
      streams: streams,
      events: this.getAllEvents().reduce((eventsArray: DataJSONInterface[], event) => {
        eventsArray.push(legacy ? event.toJSON() : activityEventToNativeJSON(event));

        return eventsArray;
      }, []),
      ...(hasDiveSourceRecords ? { diveSourceRecords: serializeDiveSourceRecords(this.diveSourceRecords) } : {}),
      laps: this.getLaps().reduce((jsonLapsArray: LapJSONInterface[], lap: LapInterface) => {
        const json = lap.toJSON(this);

        if (!legacy) {
          json.recordingBounds = recordingRowBounds(this, lap);
          const pending = pendingLapRecordingBounds(this, lap);

          if (pending) json.pendingRecordingBounds = pending;

          if (lap.sourceLap) json.sourceLap = copySerializableMetadata(lap.sourceLap);
          Object.assign(json, nativeStatMetadata(lap, json.stats));
        }

        jsonLapsArray.push(json);

        return jsonLapsArray;
      }, []),
      swimLengths: this.getSwimLengths().reduce(
        (jsonSwimLengthsArray: SwimLengthJSONInterface[], swimLength: SwimLengthInterface) => {
          const json = swimLength.toJSON();

          if (!legacy) {
            json.recordingBounds = recordingRowBounds(this, swimLength);

            if (swimLength.sourceLength) json.sourceLength = copySerializableMetadata(swimLength.sourceLength);
          }

          jsonSwimLengthsArray.push(json);

          return jsonSwimLengthsArray;
        },
        []
      )
    };

    if (!legacy) {
      activityJSON.schemaVersion = NATIVE_JSON_VERSION;
      const options = this.parseOptions;
      activityJSON.recording = { timeline: this.getRecordingTimeline(), calculationVersion: 1, options: {
        streams: { smooth: { ...options.streams.smooth }, fixAbnormal: { ...options.streams.fixAbnormal }, includeTypes: options.streams.includeTypes && Array.from(new Set(options.streams.includeTypes)) },
        generateUnitStreams: options.generateUnitStreams, maxActivityDurationDays: options.maxActivityDurationDays, deviceInfoMode: options.deviceInfoMode
      }, calculationState: activityCalculationStateToJSON(this, streams) };

      if (options.tss?.enableHeuristicFallbacks === false) activityJSON.recording.options.tss = { enableHeuristicFallbacks: false };

      if (activityJSON.recording.calculationState) {
        activityJSON.recording.calculationState.generatedStreams = Array.from(new Set(activityJSON.recording.calculationState.generatedStreams.map(type => wireNames.get(type) ?? canonicalRecordingType(type))));
        activityJSON.recording.calculationState.changed = Array.from(new Set(activityJSON.recording.calculationState.changed.map(type => wireNames.get(type) ?? canonicalRecordingType(type))));
      }

      const retainedTimeline = retainedPreciseDateWindow(this, activityJSON.recording.calculationState?.pendingRecordingBounds);

      if (retainedTimeline) activityJSON.recording.retainedTimeline = retainedTimeline;

      if (rebuild.length) activityJSON.recording.rebuildStreams = rebuild.map(entry => ({ ...entry, type: wireNames.get(entry.type) ?? canonicalRecordingType(entry.type) }));

      if (parents.length) activityJSON.recording.unitConversionParents = parents.map(({ type, parent }) => ({ type: wireNames.get(type) ?? canonicalRecordingType(type),
        parent: wireNames.get(parent) ?? canonicalRecordingType(parent) }));
      const statMetadata = nativeStatMetadata(this, stats);

      if (statMetadata.strokeRateMeanSource && aggregationEvidenceEntries(evidence)?.some(item => item.family === DataStrokeRateAvg.type && item.provenance === 'calculated' &&
        item.validity === 'valid' && item.recordings[0]?.type === statMetadata.strokeRateMeanSource))
        delete statMetadata.strokeRateMeanSource;
      Object.assign(activityJSON.recording, statMetadata);
      const scoreStatus = generatedTrainingStressStatus(this);

      if (scoreStatus) activityJSON.recording.trainingStressScoreStatus = { ...scoreStatus };

      if (this.powerCurve && this.powerCurve === this.getStat<DataPowerCurvePoint[]>(DataPowerCurve.type)) activityJSON.recording.powerCurveShared = true;
      const powerCapacityCurve = nativePowerCapacityCurve(this);

      if (powerCapacityCurve) activityJSON.recording.powerCapacityCurve = powerCapacityCurve;

      const activeDuration = currentFileActiveDuration(this);

      if (activeDuration !== undefined) activityJSON.recording.fileActiveDuration = activeDuration;
      const timingReconstruction = timingReconstructionToJSON(this);

      if (timingReconstruction !== undefined) activityJSON.recording.timingReconstruction = timingReconstruction;
      const elapsedDateTypes = elapsedDateStatTypes(this);

      if (elapsedDateTypes.length) activityJSON.recording.elapsedDateStatTypes = elapsedDateTypes;

      if (recordedPoolHeartRate.has(this)) activityJSON.recording.recordedPoolHeartRate = true;

      if (preparedDisplay) activityJSON.recording.preparedDisplay = true;
      const id = this.getID();

      if (id !== null) activityJSON.id = id;
    }

    return activityJSON;
  }
}
