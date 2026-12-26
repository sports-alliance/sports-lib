import { DataActivityTypes } from '../data/data.activity-types';
import { DataDeviceNames } from '../data/data.device-names';
import type { DataInterface } from '../data/data.interface';
import { DataPowerCurve, type DataPowerCurvePoint } from '../data/data.power-curve';

interface CurvePointWitness {
  point: DataPowerCurvePoint;
  duration: DataPowerCurvePoint['duration'];
  elapsed: number;
  power: DataPowerCurvePoint['power'];
  watts: number;
  wattsPerKg: DataPowerCurvePoint['wattsPerKg'];
  relative: number | undefined;
}

interface CurveWitness {
  points: DataPowerCurvePoint[];
  entries: CurvePointWitness[];
}

/** Retain exact curve values and their constituent metric identities, so a held
 * nested replacement or edit can independently own the event result. */
export function captureCurveValue(stat: DataInterface<unknown>): CurveWitness {
  // SAFETY: Only a canonical power-curve stat or typed curve property enters this helper.
  const points = stat.getValue() as DataPowerCurvePoint[];

  return { points, entries: points.map(point => ({
    point, duration: point.duration, elapsed: point.duration.getValue(),
    power: point.power, watts: point.power.getValue(),
    wattsPerKg: point.wattsPerKg, relative: point.wattsPerKg?.getValue()
  })) };
}

export function matchesCurveValue(stat: DataInterface<unknown>, witness: CurveWitness): boolean {
  if (stat.getValue() !== witness.points || witness.points.length !== witness.entries.length) return false;

  return witness.entries.every((entry, index) => {
    const point = witness.points[index];

    return point === entry.point && point.duration === entry.duration && Object.is(point.duration.getValue(), entry.elapsed) &&
      point.power === entry.power && Object.is(point.power.getValue(), entry.watts) && point.wattsPerKg === entry.wattsPerKg &&
      Object.is(point.wattsPerKg?.getValue(), entry.relative);
  });
}

/** Only mutable, defined structured metric shapes need more than the existing
 * stat reference and value witness. Coordinates and string arrays retain their exact values. */
export function captureEventStatValue(stat: DataInterface<unknown>) {
  if (stat.getType() === DataPowerCurve.type) return { kind: 'curve' as const, curve: captureCurveValue(stat) };
  const value = stat.getValue();

  if (Array.isArray(value) && (stat.getType() === DataActivityTypes.type || stat.getType() === DataDeviceNames.type)) {
    return { kind: 'strings' as const, values: Array.from(value) };
  }

  if (value instanceof Object && 'latitudeDegrees' in value && 'longitudeDegrees' in value) {
    return { kind: 'position' as const, latitude: value.latitudeDegrees, longitude: value.longitudeDegrees };
  }
}

export function matchesEventStatValue(stat: DataInterface<unknown>, witness: NonNullable<ReturnType<typeof captureEventStatValue>>): boolean {
  if (witness.kind === 'curve') return matchesCurveValue(stat, witness.curve);
  const value = stat.getValue();

  if (witness.kind === 'strings') return Array.isArray(value) && value.length === witness.values.length &&
    witness.values.every((entry, index) => Object.is(value[index], entry));

  return value instanceof Object && 'latitudeDegrees' in value && 'longitudeDegrees' in value &&
    Object.is(value.latitudeDegrees, witness.latitude) && Object.is(value.longitudeDegrees, witness.longitude);
}
