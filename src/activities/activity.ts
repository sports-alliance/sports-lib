import { StatsUtilities } from '../stats/stats.utilities';
import { ActivityInterface } from './activity.interface';
import { LapInterface } from '../laps/lap.interface';
import { IntensityZonesInterface } from '../intensity-zones/intensity-zones.interface';
import { Creator } from '../creators/creator';
import { ActivityTypes } from './activity.types';
import { DurationClassAbstract } from '../duration/duration.class.abstract';
import { CreatorInterface } from '../creators/creator.interface';
import { DataLatitudeDegrees } from '../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../data/data.longitude-degrees';
import { StreamDataItem, StreamInterface } from '../streams/stream.interface';
import { ActivityJSONInterface } from './activity.json.interface';
import { DataPositionInterface } from '../data/data.position.interface';
import { Stream, StreamJSONInterface } from '../streams/stream';
import { displayGrid, recordedGrid } from '../streams/stream-views';
import { IntensityZonesJSONInterface } from '../intensity-zones/intensity-zones.json.interface';
import { isNumber } from '../events/utilities/helpers';
import { DataPower } from '../data/data.power';
import { DataPowerCurve } from '../data/data.power-curve';
import { DataEvent } from '../data/data.event';
import { DataStartEvent } from '../data/data.start-event';
import { DataStopEvent } from '../data/data.stop-event';
import { DataJSONInterface } from '../data/data.json.interface';
import { DataStopAllEvent } from '../data/data.stop-all-event';
import { DataTime } from '../data/data.time';
import { DataIBI } from '../data/data.ibi';
import { ActivityUtilities } from '../events/utilities/activity.utilities';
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

    if (stream instanceof Stream) stream.setDataAtIndex(index, value);
    else {
      if (!Number.isSafeInteger(index) || index < 0 || index >= 0xffffffff) throw new RangeError('Invalid compatibility grid index');
      const values = recordedGrid(stream).slice();
      values[index] = value;
      stream.setData(values);
    }

    return this;
  }

  addStream(stream: StreamInterface): this {
    if (this.streams.find(activityStream => activityStream.type === stream.type)) {
      throw new Error(`Duplicate type of stream when adding ${stream.type} to activity ${this.getID()}`);
    }
    this.streams.push(stream);
    return this;
  }

  clearStreams(): this {
    this.streams = [];
    return this;
  }

  removeStream(streamType: string | StreamInterface): this {
    const stream = streamType instanceof Stream ? streamType : this.getStream(<string>streamType);
    this.streams = this.streams.filter(activityStream => stream !== activityStream);
    return this;
  }

  replaceStreamData(streamType: string, data: (number | null)[]): this {
    this.removeStream(streamType);
    this.addStream(this.createStream(streamType).setData(data));
    return this;
  }

  addStreams(streams: StreamInterface[]): this {
    const existingTypes = new Set(this.streams.map(stream => stream.type));
    streams.forEach(stream => {
      if (existingTypes.has(stream.type)) {
        return;
      }
      this.streams.push(stream);
      existingTypes.add(stream.type);
    });
    return this;
  }

  getAllStreams(): StreamInterface[] {
    return this.streams;
  }

  // @todo needs more logic improvement and transparency
  getAllExportableStreams(): StreamInterface[] {
    return this.getAllStreams().filter(stream => stream.isExportable());
  }

  hasStreamData(streamType: string | StreamInterface, startDate?: Date, endDate?: Date): boolean {
    try {
      this.getStreamData(streamType, startDate, endDate);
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
    const stream = streamType instanceof Stream ? streamType : this.getStream(<string>streamType);
    if (!startDate && !endDate) {
      return stream.getData();
    }

    if (startDate && endDate) {
      return stream
        .getData()
        .filter((_value, index) => new Date(this.startDate.getTime() + index * 1000) <= endDate)
        .filter((_value, index) => new Date(this.startDate.getTime() + index * 1000) >= startDate);
    }

    if (startDate) {
      return stream.getData().filter((_value, index) => new Date(this.startDate.getTime() + index * 1000) > startDate);
    }

    if (endDate) {
      return stream.getData().filter((_value, index) => new Date(this.startDate.getTime() + index * 1000) < endDate);
    }

    return [];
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
    return <number[]>this.getStreamData(streamType, startDate, endDate).filter(data => isNumber(data));
  }

  getPositionData(startDate?: Date, endDate?: Date): (DataPositionInterface | null)[] {
    const latitudeStreamData = this.getStreamData(DataLatitudeDegrees.type, startDate, endDate);
    const longitudeStreamData = this.getStreamData(DataLongitudeDegrees.type, startDate, endDate);
    return latitudeStreamData.reduce((positionArray: (DataPositionInterface | null)[], _value, index, _array) => {
      const currentLatitude = latitudeStreamData[index];
      const currentLongitude = longitudeStreamData[index];
      if (!isNumber(currentLatitude) || !isNumber(currentLongitude)) {
        positionArray.push(null);
        return positionArray;
      }
      positionArray.push({
        latitudeDegrees: <number>currentLatitude,
        longitudeDegrees: <number>currentLongitude
      });
      return positionArray;
    }, []);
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
        .filter(stream => streamTypes.indexOf(stream.type) !== -1)
    );
  }

  getStreamDataTypesBasedOnTime(streamTypes?: string[]): { [type: number]: { [type: string]: number | null } } {
    return ActivityUtilities.getStreamDataTypesBasedOnTime(
      this.startDate,
      this.endDate,
      !streamTypes
        ? this.getAllStreams()
        : this.getAllStreams().filter(stream => streamTypes.indexOf(stream.type) !== -1)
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

  addEvent(event: DataEvent): this {
    this.events.push(event);
    return this;
  }

  setAllEvents(events: DataEvent[]): this {
    this.events = events;
    return this;
  }

  /** Generates elapsed timestamps from the selected streams, or the union of regular sensor streams.
   * Existing Time and irregular IBI streams do not define the default occupancy grid.
   */
  generateTimeStream(streamTypes: string[] = []): StreamInterface {
    let streams = this.getAllStreams();
    if (streamTypes.length) {
      streams = streams.filter(stream => streamTypes.indexOf(stream.type) !== -1);
    } else {
      // Irregular event streams should not define the default 1 Hz occupancy grid.
      streams = streams.filter(stream => stream.type !== DataIBI.type && stream.type !== DataTime.type);
    }

    const timeStreamData: (number | null)[] = Array(this.getTimeGridLength(streams)).fill(null);
    streams.forEach(stream => {
      if (stream.type === DataIBI.type) {
        this.getStreamDataByDuration(stream.type, true, false).forEach((data: StreamDataItem) => {
          const timeIndex = Activity.projectMillisecondsToSecondGrid(data.time);
          if (Number.isInteger(timeIndex) && timeIndex >= 0 && timeIndex < timeStreamData.length) {
            timeStreamData[timeIndex] = timeIndex;
          }
        });
        return;
      }

      const streamData = stream instanceof Stream && stream.hasNativeObservations() ? recordedGrid(stream) : displayGrid(stream);
      const dataLength = Math.min(streamData.length, timeStreamData.length);
      for (let index = 0; index < dataLength; index++) {
        if (isNumber(streamData[index])) {
          timeStreamData[index] = index;
        }
      }
    });

    return new Stream(DataTime.type, timeStreamData);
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

  private getTimeGridLength(streams: StreamInterface[]): number {
    const activityLength = ActivityUtilities.getDataLength(this.startDate, this.endDate);
    return streams.reduce((maxLength, stream) => {
      if (stream.type === DataIBI.type) {
        const ibiLength = stream
          .getStreamDataByDuration(0, true, false)
          .reduce(
            (maxTimeIndex, data) => Math.max(maxTimeIndex, Activity.projectMillisecondsToSecondGrid(data.time) + 1),
            0
          );
        return Math.max(maxLength, ibiLength);
      }

      return Math.max(maxLength, (stream instanceof Stream && stream.hasNativeObservations() ? recordedGrid(stream) : displayGrid(stream)).length);
    }, activityLength);
  }

  /** Exports native activity JSON, retaining gaps and interval evidence, with one union-of-sensors Time stream. */
  toJSON(): ActivityJSONInterface {
    const intensityZones: IntensityZonesJSONInterface[] = [];
    this.intensityZones.forEach((value: IntensityZonesInterface) => {
      intensityZones.push(value.toJSON());
    });
    const stats = StatsUtilities.serializeStats(this.stats);

    // Fetch streams from activity
    const streams = this.getAllStreams().reduce((streams: StreamJSONInterface[], stream) => {
      if (stream.type !== DataTime.type) streams.push(stream.toJSON());
      return streams;
    }, []);

    // Now append missing time stream to JSON export
    if (streams?.length) {
      const hasRegularStream = streams.some(stream => stream.type !== DataIBI.type);
      const timeStream = this.generateTimeStream(hasRegularStream ? [] : [DataIBI.type]).toJSON();
      streams.push(timeStream);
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
      powerCurve: this.powerCurve ? this.powerCurve.toJSON() : null,
      stats: stats,
      streams: streams,
      events: this.getAllEvents().reduce((eventsArray: DataJSONInterface[], event) => {
        eventsArray.push(event.toJSON());
        return eventsArray;
      }, []),
      ...(hasDiveSourceRecords ? { diveSourceRecords: serializeDiveSourceRecords(this.diveSourceRecords) } : {}),
      laps: this.getLaps().reduce((jsonLapsArray: LapJSONInterface[], lap: LapInterface) => {
        jsonLapsArray.push(lap.toJSON(this));
        return jsonLapsArray;
      }, []),
      swimLengths: this.getSwimLengths().reduce(
        (jsonSwimLengthsArray: SwimLengthJSONInterface[], swimLength: SwimLengthInterface) => {
          jsonSwimLengthsArray.push(swimLength.toJSON());
          return jsonSwimLengthsArray;
        },
        []
      )
    };

    return activityJSON;
  }
}
