import type { ActivityInterface } from './activity.interface';
import { DataIBI } from '../data/data.ibi';
import { DataTime } from '../data/data.time';
import { isNumber } from '../events/utilities/helpers';
import { filteredGrid, hasNativeRecording, recordedGrid } from '../streams/stream-views';

/** Build occupancy from recorded values for fill, or the historical legacy display for public Time. */
export function activityTimeGrid(
  activity: ActivityInterface,
  activityLength: number,
  streamTypes: readonly string[],
  recordedOnly: boolean
): (number | null)[] {
  const streams = activity.getAllStreams().filter(stream => streamTypes.length
    ? streamTypes.includes(stream.type)
    : stream.type !== DataIBI.type && stream.type !== DataTime.type);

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
      const grid = recordedOnly || hasNativeRecording(stream) ? recordedGrid(stream) : filteredGrid(stream);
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
