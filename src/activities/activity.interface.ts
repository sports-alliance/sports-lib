import type { EventJSONOptions } from '../events/event-json-options';
import type { PreciseCropOptions, StreamTransferOptions } from './activity-lifecycle';
import type { ActivityCalculationEvidence, ConfirmedPaceExclusion } from './activity-calculation-evidence';
import type { ActivityRecordingTimeline } from './activity-recording-timeline';
import { CreatorInterface } from '../creators/creator.interface';
import { SerializableClassInterface } from '../serializable/serializable.class.interface';
import { LapInterface } from '../laps/lap.interface';
import { IntensityZonesInterface } from '../intensity-zones/intensity-zones.interface';
import { StatsClassInterface } from '../stats/stats.class.interface';
import { DurationClassInterface } from '../duration/duration.class.interface';
import { DataPowerCurve } from '../data/data.power-curve';
import { ActivityTypes } from './activity.types';
import { StreamDataItem, StreamInterface } from '../streams/stream.interface';
import { ActivityJSONInterface } from './activity.json.interface';
import { IDClassInterface } from '../id/id.class.interface';
import { DataPositionInterface } from '../data/data.position.interface';
import { DataEvent } from '../data/data.event';
import { DataStartEvent } from '../data/data.start-event';
import { DataStopEvent } from '../data/data.stop-event';
import { DataStopAllEvent } from '../data/data.stop-all-event';
import { DataRiderPositionChangeEvent } from '../data/data.rider-position-change-event';
import { ActivityParsingOptions } from './activity-parsing-options';
import { SwimLengthInterface } from '../swim-lengths/swim-length.interface';
import { DiveSourceRecords, DiveSourceRecordsInput } from './dive-source-records';

/**
 * A recorded activity within an event. Activities own time-indexed streams, metrics, laps,
 * and source metadata.
 */
export interface ActivityInterface
  extends StatsClassInterface, DurationClassInterface, SerializableClassInterface, IDClassInterface {
  name: string;
  type: ActivityTypes;
  creator: CreatorInterface;
  parseOptions: ActivityParsingOptions;
  // Probably kill intensity zones and use the stats
  intensityZones: IntensityZonesInterface[];
  powerCurve?: DataPowerCurve;

  /** Optional lifecycle capabilities on built-in activities. */
  hasStaleCalculations?(): boolean;
  recalculate?(): this;
  editAndRecalculate?<T>(edit: () => T): T;
  clone?(): ActivityInterface;
  getRecordingTimeline?(): ActivityRecordingTimeline;
  /** Immutable, explicitly confirmed half-open ranges on the exact activity-relative millisecond clock. */
  getConfirmedPaceExclusions?(): readonly ConfirmedPaceExclusion[];
  /** Replace the full confirmed range set; an empty set clears it. Missing required pace inputs reject the edit atomically. */
  setConfirmedPaceExclusions?(ranges: readonly ConfirmedPaceExclusion[]): this;
  getCalculationEvidence?(): ActivityCalculationEvidence | undefined;
  setCalculationEvidence?(evidence?: ActivityCalculationEvidence): this;
  /** Crop the native timeline atomically. Edits that can change GNSS dropout support require the original coordinates. */
  cropPrecise?(options: PreciseCropOptions): this;
  /** Replace the recording atomically. Receiving timer changes that can alter GNSS dropout support require the original coordinates. */
  transferStreamsFrom?(source: ActivityInterface, options?: StreamTransferOptions): this;

  /**
   * Checks if there are data for that stream type
   * @param streamType
   * @param startDate
   * @param endDate
   */
  hasStreamData(streamType: string | StreamInterface, startDate?: Date, endDate?: Date): boolean;

  /**
   * Checks if there are lat,long data pairs
   * @param startDate
   * @param endDate
   */
  hasPositionData(startDate?: Date, endDate?: Date): boolean;

  /**
   * Checks if the equipment is a trainer
   */
  isTrainer(): boolean;

  /**
   * Checks if the activity has a power meter
   */
  hasPowerMeter(): boolean;

  /**
   * Gets the data of a stream with optional params of start and end
   * @param streamType
   * @param startDate
   * @param endDate
   */
  getStreamData(streamType: string | StreamInterface, startDate?: Date, endDate?: Date): (number | null)[];

  /**
   * Gets the data of a stream with optional params of start and end but removes nulls
   * @param streamType
   * @param startDate
   * @param endDate
   */
  getSquashedStreamData(streamType: string, startDate?: Date, endDate?: Date): number[];

  /**
   * Gets the data of the stream based on timestamps
   * @param streamType
   * @param filterNull
   */
  getStreamDataByTime(streamType: string, filterNull?: boolean): StreamDataItem[];

  /**
   * Gets the data of the stream based on duration
   * @param streamType
   * @param filterNull
   * @param filterInfinity
   */
  getStreamDataByDuration(streamType: string, filterNull?: boolean, filterInfinity?: boolean): StreamDataItem[];

  /**
   * Gets more than one stream data based on time
   * @param streamTypes
   */
  getStreamDataTypesBasedOnTime(streamTypes?: string[]): { [type: number]: { [type: string]: number | null } };

  /**
   * Gets more than one stream type based on another stream type
   * @param streamTypeToBaseOn
   * @param streamTypes
   */
  getStreamDataTypesBasedOnDataType(
    streamTypeToBaseOn: string,
    streamTypes: string[]
  ): { [type: string]: number | null }[];

  /**
   * Creates a stream with null filled data values
   * @param type
   */
  createStream(type: string): StreamInterface;

  /**
   * Gets a stream
   * @param type
   */
  getStream(type: string): StreamInterface;

  /**
   * Adds a stream. Attaching an already-owned stream makes an independent recording
   * for this activity, with its own filters and activity-specific display fill. The original
   * supplied reference resolves to this local recording until removal or clearing.
   * @param stream
   */
  addStream(stream: StreamInterface): this;

  /**
   * Adds multiple streams with the same independent-ownership rule as addStream.
   * @param streams
   */
  addStreams(streams: StreamInterface[]): this;

  /**
   * Removes a stream
   * @param streamType
   */
  removeStream(streamType: string | StreamInterface): this;

  /**
   * Replace stream data by another
   * @param streamType
   * @param data
   */
  replaceStreamData(streamType: string, data: (number | null)[]): this;

  /**
   * Gets a detached array of the available streams. Mutations of this array do not change activity membership.
   */
  getAllStreams(): StreamInterface[];

  /**
   * Gets all non-unitbased streams (essential streams)
   */
  getAllExportableStreams(): StreamInterface[];

  /**
   * Removes all streams
   */
  clearStreams(): this;

  /**
   * Adds a value to the original legacy one-second grid and invalidates calculated interval weights.
   * Built-in timestamped native streams and raw IBI streams reject compatibility index writes. Use identity-based
   * sample edits for those recordings. Active read filters stay enabled; their display values are not persisted.
   * @param type
   * @param date
   * @param value
   */
  addDataToStream(type: string, date: Date, value: number): this;

  /**
   * Gets the data of 2 streams (lat,long) formated as positional data
   * @param startDate
   * @param endDate
   */
  getPositionData(startDate?: Date, endDate?: Date): (DataPositionInterface | null)[];

  /**
   * Gets the data of 2 streams (lat,long) formated as positional data but ommits nulls
   * @param startDate
   * @param endDate
   */
  getSquashedPositionData(startDate?: Date, endDate?: Date): (DataPositionInterface | null)[];

  /**
   * Gets the laps of the activity
   */
  getLaps(): LapInterface[];

  /**
   * Adds a lap to the activity
   * @param lap
   */
  addLap(lap: LapInterface): this;

  /**
   * Gets the laps of the activity
   */
  hasLaps(): boolean;

  /**
   * Gets pool swim lengths of the activity.
   */
  getSwimLengths(): SwimLengthInterface[];

  /**
   * Adds a pool swim length to the activity.
   * @param swimLength
   */
  addSwimLength(swimLength: SwimLengthInterface): this;

  /**
   * Replaces pool swim lengths of the activity.
   * @param swimLengths
   */
  setSwimLengths(swimLengths: SwimLengthInterface[]): this;

  /**
   * Checks whether the activity has pool swim length rows.
   */
  hasSwimLengths(): boolean;

  /**
   * Returns source-native FIT dive gas and tank records. These records are
   * separate from numeric summary stats and streams, and round-trip through
   * native activity JSON.
   */
  getDiveSourceRecords(): DiveSourceRecords;

  /**
   * Replaces source-native FIT dive gas and tank records.
   */
  setDiveSourceRecords(records: DiveSourceRecordsInput): this;

  /**
   * Gets all the timebased events of the activity
   */
  getAllEvents(): DataEvent[];

  /**
   * Adds an event to the activity
   * @param event
   */
  addEvent(event: DataEvent): this;

  /**
   * Sets all the events to the activity
   * @param events
   */
  setAllEvents(events: DataEvent[]): this;

  /**
   * Gets only the start type of events
   */
  getStartEvents(): DataStartEvent[];

  /**
   * Gets only the stop type of events
   */
  getStopEvents(): DataStopEvent[];

  /**
   * Gets the stop all type of events
   */
  getStopAllEvents(): DataStopAllEvent[];

  /**
   * Gets all rider position change events
   */
  getAllRiderPositionChangeEvents(): DataRiderPositionChangeEvent[];

  /**
   * Generates a time stream based on the type of streams requested
   * @param streamTypes
   */
  generateTimeStream(streamTypes?: string[]): StreamInterface;

  /**
   * Generates a duration stream based on the type of streams requested
   * @param streamTypes
   */
  generateDurationStream(streamTypes?: string[]): StreamInterface;

  /**
   * Gets the date index/duration from a date relative to the activity
   * @param date
   */
  getDateIndex(date: Date): number;

  toJSON(options?: EventJSONOptions): ActivityJSONInterface;
}
