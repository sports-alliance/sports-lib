import type { DataPositionInterface } from '../../data/data.position.interface';
import { GeoLibAdapter } from '../../geodesy/adapters/geolib.adapter';
import { shiftRecordingTime } from '../../streams/recording-clock';

const geodesy = new GeoLibAdapter();
const WINDOW_MS = 500;

export interface GeographicCoordinate {
  time: number;
  position: DataPositionInterface;
  distance: number;
  stationaryBefore?: true;
}

function longitudeDifference(left: number, right: number): number {
  const delta = left - right;

  return delta > 180 ? delta - 360 : delta < -180 ? delta + 360 : delta;
}

/** Equivalent longitude representations and the exact poles identify the
 * same geographic position without a numerical displacement tolerance. */
export function sameGeographicPosition(left: DataPositionInterface, right: DataPositionInterface): boolean {
  return left.latitudeDegrees === right.latitudeDegrees && (Math.abs(left.latitudeDegrees) === 90 || longitudeDifference(left.longitudeDegrees, right.longitudeDegrees) === 0);
}

export function geographicDisplacement(left: DataPositionInterface, right: DataPositionInterface): number {
  return sameGeographicPosition(left, right) ? 0 : geodesy.getDistance([left, right], false, 0);
}

/** A coherent turn has one curvature direction. Alternating local turns
 * supply independent evidence of oscillation before fitting the candidate. */
function oscillates(points: readonly GeographicCoordinate[], start: number, end: number): boolean {
  let clockwise = false, anticlockwise = false;

  for (let index = start + 1; index < end; index++) {
    const left = points[index - 1].position, middle = points[index].position, right = points[index + 1].position;

    const cross = longitudeDifference(middle.longitudeDegrees, left.longitudeDegrees) * (right.latitudeDegrees - middle.latitudeDegrees) -
      (middle.latitudeDegrees - left.latitudeDegrees) * longitudeDifference(right.longitudeDegrees, middle.longitudeDegrees);

    clockwise ||= cross < 0;
    anticlockwise ||= cross > 0;
  }

  return clockwise && anticlockwise;
}

/** Least-squares position at the original timestamp. Work in longitude deltas
 * around the center so a date-line crossing does not pull the fit across Earth. */
function fittedPosition(points: readonly GeographicCoordinate[], center: number, start: number, end: number): DataPositionInterface {
  const anchor = points[center];
  let x = 0, xx = 0, latitude = 0, longitude = 0, xLatitude = 0, xLongitude = 0;

  for (let index = start; index <= end; index++) {
    const point = points[index];
    const elapsed = shiftRecordingTime(point.time, -anchor.time) / 1000;
    const lat = point.position.latitudeDegrees - anchor.position.latitudeDegrees;
    const lon = longitudeDifference(point.position.longitudeDegrees, anchor.position.longitudeDegrees);

    x += elapsed;
    xx += elapsed * elapsed;
    latitude += lat;
    longitude += lon;
    xLatitude += elapsed * lat;
    xLongitude += elapsed * lon;
  }

  const count = end - start + 1, denominator = count * xx - x * x;

  if (!(denominator > 0)) return anchor.position;
  const fittedLatitude = anchor.position.latitudeDegrees + (latitude * xx - x * xLatitude) / denominator;
  const fittedLongitude = anchor.position.longitudeDegrees + (longitude * xx - x * xLongitude) / denominator;

  if (!Number.isFinite(fittedLatitude) || !Number.isFinite(fittedLongitude) || Math.abs(fittedLatitude) > 90) return anchor.position;

  const normalized = longitudeDifference(fittedLongitude, 0);

  return Math.abs(normalized) <= 180 ? { latitudeDegrees: fittedLatitude, longitudeDegrees: normalized } : anchor.position;
}

/** Compare path excess over real, bounded neighboring windows. Four dense
 * intervals establish a section. Three of five excess windows corroborate
 * fitting, with original section endpoints and stationary holds retained. This is opt-in only. */
export function smoothGeographicSection(points: readonly GeographicCoordinate[], fraction: 0.05 | 0.1): readonly DataPositionInterface[] {
  const positions = points.map(point => point.position);

  for (let first = 0; first < points.length;) {
    let last = first;

    while (last + 1 < points.length && !points[last + 1].stationaryBefore && shiftRecordingTime(points[last + 1].time, -points[last].time) <= WINDOW_MS) last++;

    if (last - first >= 4) {
      const windows: { start: number; end: number; excess: boolean }[] = [];
      let left = first, right = first;

      for (let index = first; index <= last; index++) {
        const time = points[index].time;

        while (shiftRecordingTime(time, -points[left].time) > WINDOW_MS) left++;

        while (right < last && shiftRecordingTime(points[right + 1].time, -time) <= WINDOW_MS) right++;
        const chord = geographicDisplacement(points[left].position, points[right].position);
        const path = points[right].distance - points[left].distance;

        windows.push({ start: left, end: right, excess: chord > 0 && (path - chord) / chord > fraction });
      }

      for (let index = 2; index + 2 < windows.length; index++) {
        const window = windows[index];
        const corroborated = windows.slice(index - 2, index + 3).filter(candidate => candidate.excess).length >= 3;

        if (corroborated && oscillates(points, window.start, window.end))
          positions[first + index] = fittedPosition(points, first + index, window.start, window.end);
      }
    }

    first = last + 1;
  }

  return positions;
}
