import type { ActivityInterface } from './activity.interface';
import type { DataPositionInterface } from '../data/data.position.interface';
import { DataLatitudeDegrees } from '../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../data/data.longitude-degrees';
import { isNumber } from '../events/utilities/helpers';
import type { StreamInterface } from '../streams/stream.interface';
import { filteredGrid, isInternalStream } from '../streams/stream-views';
import { isGradeAdjustedOutput } from './activity-movement-families';

/** Historical one-sided bounds are strict; a two-sided range includes both endpoints. */
export function rangeActivityGrid(values: readonly (number | null)[], activityStart: Date, start?: Date, end?: Date): (number | null)[] {
  const origin = +activityStart;

  if (start && end) return values.filter((_value, index) => origin + index * 1000 <= +end)
    .filter((_value, index) => origin + index * 1000 >= +start);

  if (start) return values.filter((_value, index) => origin + index * 1000 > +start);

  if (end) return values.filter((_value, index) => origin + index * 1000 < +end);

  return values.slice();
}

export function positionPairs(latitude: readonly (number | null)[], longitude: readonly (number | null)[]): (DataPositionInterface | null)[] {
  return latitude.reduce((positions: (DataPositionInterface | null)[], value, index) => {
    positions.push(isNumber(value) && isNumber(longitude[index])
      ? { latitudeDegrees: Number(value), longitudeDegrees: Number(longitude[index]) } : null);

    return positions;
  }, []);
}

function hasBoundaryDisplay(stream: StreamInterface): boolean {
  return isInternalStream(stream) && (stream.hasBoundaryDisplay() || !!stream.getClosingDisplayPoints()?.length);
}

/** Measurement callers omit adjacent display-only points, preserving legacy structural provider reads. */
export function measurementGrid(activity: ActivityInterface, stream: StreamInterface, start?: Date, end?: Date): readonly (number | null)[] {
  if (!start && !end) return filteredGrid(stream);

  if (!hasBoundaryDisplay(stream)) return activity.getStreamData(stream, start, end);

  return rangeActivityGrid(filteredGrid(stream), activity.startDate, start, end);
}

export function measurementValues(activity: ActivityInterface, type: string, start?: Date, end?: Date): number[] {
  const stream = activity.getStream(type);

  if (!hasBoundaryDisplay(stream)) return activity.getSquashedStreamData(type, start, end);

  return measurementGrid(activity, stream, start, end).filter((value): value is number => isNumber(value));
}

export function measurementPositions(activity: ActivityInterface, start?: Date, end?: Date): (DataPositionInterface | null)[] {
  if (!activity.hasStreamData(DataLatitudeDegrees.type) || !activity.hasStreamData(DataLongitudeDegrees.type)) return activity.getPositionData(start, end);
  const latitude = activity.getStream(DataLatitudeDegrees.type), longitude = activity.getStream(DataLongitudeDegrees.type);

  if (!hasBoundaryDisplay(latitude) && !hasBoundaryDisplay(longitude)) return activity.getPositionData(start, end);

  return positionPairs(measurementGrid(activity, latitude, start, end), measurementGrid(activity, longitude, start, end));
}

export function measurementSamplesByDuration(activity: ActivityInterface, type: string): { duration: number; value: number }[] {
  const stream = activity.getStream(type);

  if (hasBoundaryDisplay(stream)) {
    return filteredGrid(stream).flatMap((value, duration) => Number.isFinite(value) ? [{ duration, value: Number(value) }] : []);
  }

  return activity.getStreamDataByDuration(type, true, true)
    .filter(sample => Number.isFinite(sample.time / 1000) && Number.isFinite(sample.value))
    .map(sample => ({ duration: sample.time / 1000, value: Number(sample.value) }));
}

/** Sparse adjustments are local calculated display outputs, even when no
 * duration was supported. Keep them available for unit conversion, with
 * measurement reads still using their empty original recording. */
export function isSparseAdjustmentDisplay(stream: StreamInterface): boolean {
  return isGradeAdjustedOutput(stream.type) && isInternalStream(stream) && !stream.hasBoundaryDisplay() && !!stream.getClosingDisplayPoints()?.length;
}

/** Temporarily exclude adjacent display-only placeholders from calculation dependencies. */
export function withOwnedBoundaryStreams<T>(activity: ActivityInterface, calculate: () => T): T {
  const placeholders = activity.getAllStreams().filter(stream => isInternalStream(stream) && stream.isBoundaryDisplayOnly?.() && !isSparseAdjustmentDisplay(stream));

  if (!placeholders.length) return calculate();

  for (const stream of placeholders) activity.removeStream(stream);

  try {
    return calculate();
  } finally {
    for (const stream of placeholders) {
      const target = activity.getAllStreams().find(candidate => candidate.type === stream.type);

      if (!target) activity.addStream(stream);
      else if (isInternalStream(stream) && isInternalStream(target)) stream.transferBoundaryDisplay(target);
    }
  }
}
