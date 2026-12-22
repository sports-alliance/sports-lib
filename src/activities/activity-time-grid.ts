import { DataPower } from '../data/data.power';
import { DataHeartRate } from '../data/data.heart-rate';
import { recordedPoolHeartRate } from '../streams/recorded-pool-heart-rate';
import { getImportedSensorFillTimes, hasExclusiveImportedSensorFillTimes } from '../events/utilities/imported-sensor-fill-times';
import type { ActivityInterface } from './activity.interface';
import type { StreamInterface } from '../streams/stream.interface';
import { DataIBI } from '../data/data.ibi';
import { DataTime } from '../data/data.time';
import { isNumber } from '../events/utilities/helpers';
import { filteredGrid, hasNativeRecording, recordedGrid, sensorSourceGrid } from '../streams/stream-views';

/** Build occupancy from recorded values for fill, or the historical legacy display for public Time. */
export function activityTimeGrid(
  activity: ActivityInterface,
  activityLength: number,
  streamTypes: readonly string[],
  recordedOnly: boolean
): (number | null)[] {
  return occupancyGrid(activity, activityLength, streamTypes, stream => recordedOnly || hasNativeRecording(stream) ? recordedGrid(stream) : filteredGrid(stream));
}

function occupancyGrid(activity: ActivityInterface, activityLength: number, streamTypes: readonly string[],
  read: (stream: StreamInterface) => readonly (number | null)[], exclude?: (type: string) => boolean): (number | null)[] {
  const streams = activity.getAllStreams().filter(stream => !exclude?.(stream.type) && (streamTypes.length
    ? streamTypes.includes(stream.type)
    : stream.type !== DataIBI.type && stream.type !== DataTime.type));

  let length = activityLength;
  const regular: (readonly (number | null)[])[] = [];
  const beatIndices: number[] = [];

  for (const stream of streams) {
    if (stream.type === DataIBI.type) {
      for (const item of stream.getStreamDataByDuration(0, true, false)) {
        const index = Math.round(item.time / 1000);

        if (!Number.isSafeInteger(index) || index < 0) continue;
        beatIndices.push(index);
        length = Math.max(length, index + 1);
      }
    } else {
      const grid = read(stream);
      regular.push(grid);
      length = Math.max(length, grid.length);
    }
  }

  const time: (number | null)[] = Array(length).fill(null);

  for (const grid of regular) {
    for (let index = 0; index < grid.length; index++) {
      if (isNumber(grid[index])) time[index] = index;
    }
  }

  for (const index of beatIndices) time[index] = index;

  return time;
}

/** The shared eligible sensor compatibility-fill clock, independent of display values. */
export function activitySensorFillGrid(activity: ActivityInterface, length: number, isGenerated: (type: string) => boolean): (number | null)[] {
  const hasPoolLengths = activity.getSwimLengths().length > 0, poolHR = recordedPoolHeartRate.has(activity);

  const types = poolHR || hasPoolLengths ? activity.getAllStreams().filter(stream =>
    stream.type !== DataIBI.type && !(stream.type === DataHeartRate.type && poolHR) && !(stream.type === DataPower.type && hasPoolLengths)).map(stream => stream.type) : [];

  const exclusive = hasExclusiveImportedSensorFillTimes(activity);
  const grid: (number | null)[] = exclusive ? Array(length).fill(null) : occupancyGrid(activity, length, types, sensorSourceGrid, isGenerated);

  if (exclusive || !hasPoolLengths && !poolHR) {
    for (const index of getImportedSensorFillTimes(activity)) if (index < grid.length) grid[index] = index;
  }

  return grid;
}
