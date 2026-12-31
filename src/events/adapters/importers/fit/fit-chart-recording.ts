import type { ActivityInterface } from '../../../../activities/activity.interface';
import { isGeneratedActivityStream } from '../../../../activities/activity-calculation-state';
import type { ActivityTypes } from '../../../../activities/activity.types';
import { activeRecordingSegments } from '../../../../activities/active-recording-timeline';
import { recordingRowBounds, recordingTimeline, type ActivityRecordingTimeline } from '../../../../activities/activity-recording-timeline';
import { activityEventToNativeJSON, copySerializableMetadata } from '../../../../activities/activity-metadata';
import { positionPairs, rangeActivityGrid } from '../../../../activities/activity-stream-data';
import { serializeDiveSourceRecords, type DiveSourceRecordsJSONInterface } from '../../../../activities/dive-source-records';
import type { CreatorJSONInterface } from '../../../../creators/creator.json.interface';
import type { DataJSONInterface } from '../../../../data/data.json.interface';
import type { DataPositionInterface } from '../../../../data/data.position.interface';
import { DataGrade } from '../../../../data/data.grade';
import { DataGradeSmooth } from '../../../../data/data.grade-smooth';
import { DataLatitudeDegrees } from '../../../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../../../data/data.longitude-degrees';
import type { TimingValidity } from '../../../../duration/timing-validity';
import type { IntensityZonesJSONInterface } from '../../../../intensity-zones/intensity-zones.json.interface';
import type { LapTypes } from '../../../../laps/lap.types';
import type { NativeTimingEvidence } from '../../../../streams/native-stream';
import type { RecordingWindow } from '../../../../streams/recording-transform';
import type { StreamIntervalSupport } from '../../../../streams/stream';
import { sameGrid } from '../../../../streams/stream-internal';
import type { StreamInterface } from '../../../../streams/stream.interface';
import { displayGrid, isInternalStream, isNativeStream, isRawIBI, recordedGrid, unfilledGrid } from '../../../../streams/stream-views';
import type { SwimLengthJSONInterface } from '../../../../swim-lengths/swim-length.json.interface';
import { hasGeneratedGradeClock } from '../../../utilities/generated-grade-timing';
import { isNumber } from '../../../utilities/helpers';

type ReadonlyMetadata<T> = T extends object ? { readonly [K in keyof T]: ReadonlyMetadata<T[K]> } : T;

/** A one-second compatibility grid, or an ordered beat array for IBI. Holes, nulls and numeric values are preserved. */
export type FITChartGrid = readonly (number | null)[];

/** Position of an already prepared display value. It does not create an observation or imply measurement duration.
 * Ordinary grid positions are relative to the leg's Date origin. Sparse positions use the exact recording clock. */
export interface FITChartDisplayPosition {
  readonly index: number;
  readonly timeMs: number;
  readonly kind: 'fill' | 'transform' | 'boundary' | 'sparse';
}

/** Prepared chart values and relevant clock and source boundaries for one selected stream. */
export interface FITChartStream {
  readonly type: string;
  readonly data: FITChartGrid;
  /** Visible values without original grid occupancy, including fills and closing displays. */
  readonly displayOnlyPositions: readonly FITChartDisplayPosition[];
  /** Original display-only points on the exact recording clock, before one-second projection. */
  readonly sparsePoints?: readonly Readonly<{ timeMs: number; value: number }>[];
  /** Independent elapsed beat-ending timestamps in milliseconds, aligned with IBI data. */
  readonly beatTimesMs?: readonly number[];
  /** Existing compatibility interval weights, separate from display positions.
   * Generated Grade and Grade Smooth may share the same frozen durations array within a leg. */
  readonly intervalSupport?: ReadonlyMetadata<StreamIntervalSupport>;
  /** Source clock and discontinuities, without observation-level supplemental data. */
  readonly timing?: ReadonlyMetadata<Pick<NativeTimingEvidence, 'sourceId' | 'sensorId' | 'timestampPrecisionMs' |
    'nominalFrequencyHz' | 'acquisitionClock' | 'activityBounds' | 'recordingSegments' | 'discontinuities' | 'inheritedTimerStopsMs'>>;
}

/** A map on its own GPS occupancy clock, available when both coordinate streams are selected and present. */
export interface FITChartMap {
  readonly time: FITChartGrid;
  /** Coordinate pairs aligned to their original grid indices. Bounds are UTC milliseconds;
   * two-sided ranges are inclusive, and one-sided ranges exclude the supplied endpoint. */
  readonly getPositions: (startDate?: number, endDate?: number) => readonly (Readonly<DataPositionInterface> | null)[];
  /** The valid pairs in the same range and order, omitting empty positions. */
  readonly getValidPositions: (startDate?: number, endDate?: number) => readonly Readonly<DataPositionInterface>[];
}

/** Source lap marker and precise leg-relative bounds, without calculated lap statistics. */
export interface FITChartLap {
  readonly lapId: number;
  readonly startDate: number;
  readonly endDate: number;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly type: LapTypes;
  readonly recordingBounds: Readonly<RecordingWindow>;
  readonly timingValidity?: ReadonlyMetadata<TimingValidity>;
}

/** A detached FIT recording leg. Date values are UTC milliseconds; native elapsed positions are relative to
 * startDate plus timeline.originFractionMs. */
export interface FITChartLeg {
  readonly startDate: number;
  readonly endDate: number;
  readonly timeline: Readonly<ActivityRecordingTimeline>;
  readonly type: ActivityTypes;
  readonly creator: ReadonlyMetadata<CreatorJSONInterface>;
  /** Selected streams in the same order as the ordinary FIT importer. */
  readonly streams: readonly FITChartStream[];
  /** Ordinary selected-stream occupancy axes in seconds; display-only positions never extend these axes. */
  readonly time: FITChartGrid;
  readonly duration: FITChartGrid;
  readonly map?: FITChartMap;
  readonly laps: readonly FITChartLap[];
  readonly swimLengths: readonly ReadonlyMetadata<SwimLengthJSONInterface & { recordingBounds: RecordingWindow }>[];
  readonly events: readonly ReadonlyMetadata<DataJSONInterface>[];
  /** Located active ranges on the precise leg clock, in milliseconds. */
  readonly activeSegments: readonly Readonly<RecordingWindow>[];
  readonly intensityZones: readonly ReadonlyMetadata<IntensityZonesJSONInterface>[];
  readonly diveSourceRecords: ReadonlyMetadata<DiveSourceRecordsJSONInterface>;
}

/** Read-only FIT chart data in chronological leg order. Leg order does not establish a saved activity identity. */
export interface FITChartRecording {
  readonly legs: readonly FITChartLeg[];
}

const emptyPositions: readonly FITChartDisplayPosition[] = Object.freeze([]);

function freezeGrid(values: FITChartGrid): FITChartGrid {
  return Object.isFrozen(values) ? values : Object.freeze(values.slice());
}

function freezeMetadata<T>(value: T): ReadonlyMetadata<T> {
  const copy = copySerializableMetadata(value);

  function freeze<U>(item: U): void {
    if (!(item instanceof Object)) return;

    for (const child of Object.values(item)) freeze(child);

    Object.freeze(item);
  }

  freeze(copy);

  // SAFETY: All nested DTO objects and arrays have been copied and frozen.
  return copy as ReadonlyMetadata<T>;
}

function chartDisplayPositions(stream: StreamInterface, data: FITChartGrid, recorded: FITChartGrid): readonly FITChartDisplayPosition[] {
  if (data === recorded || isRawIBI(stream)) return emptyPositions;

  const unfilled = unfilledGrid(stream), prepared = displayGrid(stream);
  const sparse = new Map<number, Readonly<{ time: number; value: number }>>();

  if (isInternalStream(stream)) {
    for (const point of stream.getClosingDisplayPoints() ?? []) sparse.set(Math.round(point.time / 1000), point);
  }

  const positions: FITChartDisplayPosition[] = [];

  for (let index = 0; index < data.length; index++) {
    const value = data[index];

    if (!isNumber(value) || isNumber(recorded[index])) continue;

    const point = sparse.get(index);
    const outsidePreparedGrid = !Object.is(prepared[index], value);
    const sparsePoint = outsidePreparedGrid && point && Object.is(point.value, value) ? point : undefined;

    if (outsidePreparedGrid) {
      positions.push(Object.freeze({ index, timeMs: sparsePoint?.time ?? index * 1000, kind: sparsePoint ? 'sparse' : 'boundary' }));
    } else {
      const kind = Object.is(unfilled[index], value) ? 'transform' : 'fill';
      positions.push(Object.freeze({ index, timeMs: index * 1000, kind }));
    }
  }

  return positions.length ? Object.freeze(positions) : emptyPositions;
}

/** Legacy cumulative IBI reads omit array holes. Keep their clock values at the original beat indices. */
function cumulativeBeatTimes(stream: StreamInterface, recorded: FITChartGrid): number[] {
  const beats = stream.getStreamDataByDuration(0);
  let position = 0;

  return recorded.map(() => beats[position++].time);
}

function chartStream(stream: StreamInterface): FITChartStream {
  const data = freezeGrid(stream.getData());
  const recorded = recordedGrid(stream);
  const displayOnlyPositions = chartDisplayPositions(stream, data, recorded);
  const points = isInternalStream(stream) ? stream.getClosingDisplayPoints() : undefined;
  const intervalSupport = stream.getIntervalSupport?.();
  const timing = isNativeStream(stream) ? stream.getNativeTimingEvidence() : undefined;
  const beatTimesMs = isRawIBI(stream) ? stream.getSampleTimes() ?? cumulativeBeatTimes(stream, recorded) : undefined;

  return Object.freeze({
    type: stream.type,
    data,
    displayOnlyPositions,
    ...(points?.length && { sparsePoints: Object.freeze(points.map(point => Object.freeze({ timeMs: point.time, value: point.value }))) }),
    ...(beatTimesMs && { beatTimesMs: Object.freeze(beatTimesMs) }),
    ...(intervalSupport && { intervalSupport: Object.freeze({ direction: intervalSupport.direction, durations: freezeGrid(intervalSupport.durations) }) }),
    ...(timing && { timing: freezeMetadata({ sourceId: timing.sourceId, sensorId: timing.sensorId, timestampPrecisionMs: timing.timestampPrecisionMs,
      nominalFrequencyHz: timing.nominalFrequencyHz, acquisitionClock: timing.acquisitionClock, activityBounds: timing.activityBounds,
      recordingSegments: timing.recordingSegments, discontinuities: timing.discontinuities, inheritedTimerStopsMs: timing.inheritedTimerStopsMs }) })
  });
}

/** Close only over detached arrays and epoch values, never over the temporary activity. */
function createMap(startDate: number, time: FITChartGrid, latitude: FITChartGrid, longitude: FITChartGrid): FITChartMap {
  const getPositions = (start?: number, end?: number): readonly (Readonly<DataPositionInterface> | null)[] => {
    const origin = new Date(startDate), from = start === undefined ? undefined : new Date(start), to = end === undefined ? undefined : new Date(end);
    const lat = from || to ? rangeActivityGrid(latitude, origin, from, to) : latitude;
    const lon = from || to ? rangeActivityGrid(longitude, origin, from, to) : longitude;

    const positions = positionPairs(lat, lon);

    for (const position of positions) if (position) Object.freeze(position);

    return Object.freeze(positions);
  };

  return Object.freeze({ time, getPositions,
    getValidPositions: (start?: number, end?: number) => Object.freeze(getPositions(start, end).filter(position => position !== null))
  });
}

function sameGradeClock(raw: StreamInterface, smooth: StreamInterface, bounds: RecordingWindow): boolean {
  if (!isInternalStream(raw) || !isInternalStream(smooth) || raw.getRecordingRevision() !== 0 || smooth.getRecordingRevision() !== 0 ||
    !raw.hasNativeObservations() || !smooth.hasNativeObservations() || raw.getNativeSampling() !== smooth.getNativeSampling()) return false;
  const a = raw.getNativeTimingEvidence(), b = smooth.getNativeTimingEvidence();

  if (!hasGeneratedGradeClock(a, bounds) || !hasGeneratedGradeClock(b, bounds)) return false;
  const left = a.discontinuities, right = b.discontinuities;

  if (!left || !right) return left === right;

  return left.length === right.length && left.every((gap, index) => Object.is(gap.start, right[index].start));
}

/** Only combine detached arrays from the same unedited generated pair. Native recordings keep their own weights. */
function chartStreams(activity: ActivityInterface, bounds: RecordingWindow): readonly FITChartStream[] {
  const sources = activity.getAllStreams(), streams = sources.map(chartStream);
  const raw = streams.findIndex(stream => stream.type === DataGrade.type);
  const smooth = streams.findIndex(stream => stream.type === DataGradeSmooth.type);
  const a = streams[raw]?.intervalSupport, b = streams[smooth]?.intervalSupport;

  if (a && b && a.direction === 'starting' && b.direction === a.direction &&
    a.durations.length === streams[raw].data.length && b.durations.length === streams[smooth].data.length &&
    isGeneratedActivityStream(activity, DataGrade.type) && isGeneratedActivityStream(activity, DataGradeSmooth.type) &&
    sameGradeClock(sources[raw], sources[smooth], bounds) &&
    a.durations === sources[raw].getIntervalSupport?.()?.durations && b.durations === sources[smooth].getIntervalSupport?.()?.durations &&
    sameGrid(a.durations, b.durations)) {
    streams[smooth] = Object.freeze({ ...streams[smooth], intervalSupport: Object.freeze({ ...b, durations: a.durations }) });
  }

  return Object.freeze(streams);
}

function chartLeg(activity: ActivityInterface): FITChartLeg {
  const startDate = +activity.startDate, endDate = +activity.endDate;
  const timeline = Object.freeze(recordingTimeline(activity));
  const streams = chartStreams(activity, timeline);
  const time = freezeGrid(activity.generateTimeStream().getData());
  const coordinates = [DataLatitudeDegrees.type, DataLongitudeDegrees.type];
  const latitude = streams.find(stream => stream.type === coordinates[0]);
  const longitude = streams.find(stream => stream.type === coordinates[1]);
  const map = latitude && longitude ? createMap(startDate, freezeGrid(activity.generateTimeStream(coordinates).getData()), latitude.data, longitude.data) : undefined;

  return Object.freeze({
    startDate, endDate,
    timeline,
    type: activity.type,
    creator: freezeMetadata(activity.creator.toJSON()),
    streams, time, duration: time,
    ...(map && { map }),
    laps: freezeMetadata(activity.getLaps().map(lap => ({ lapId: lap.lapId, type: lap.type, startDate: +lap.startDate, endDate: +lap.endDate,
      startIndex: lap.getStartIndex(activity), endIndex: lap.getEndIndex(activity), recordingBounds: recordingRowBounds(activity, lap), timingValidity: lap.timingValidity }))),
    swimLengths: freezeMetadata(activity.getSwimLengths().map(length => ({ ...length.toJSON(), recordingBounds: recordingRowBounds(activity, length) }))),
    events: freezeMetadata(activity.getAllEvents().map(activityEventToNativeJSON)),
    activeSegments: freezeMetadata(activeRecordingSegments(activity)),
    intensityZones: freezeMetadata(activity.intensityZones.map(zone => zone.toJSON())),
    diveSourceRecords: freezeMetadata(serializeDiveSourceRecords(activity.getDiveSourceRecords()))
  });
}

/** Snapshot the already prepared and selected activities in importer order. */
export function createFITChartRecording(activities: readonly ActivityInterface[]): FITChartRecording {
  return Object.freeze({ legs: Object.freeze(activities.map(chartLeg)) });
}
