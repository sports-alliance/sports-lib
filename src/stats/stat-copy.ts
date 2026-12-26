import { copySerializableMetadata } from '../activities/activity-metadata';
import type { DataInterface } from '../data/data.interface';
import { DataPowerCurve } from '../data/data.power-curve';

/** Retain the concrete metric and its display configuration. Copy only its
 * semantic value, using the existing typed hydration for nested curve points. */
export function copyStat<T extends DataInterface<unknown>>(stat: T): T {
  // SAFETY: The metric shell retains its prototype and own property descriptors;
  // supported stat values are independently copied below.
  const copy = Object.create(Object.getPrototypeOf(stat), Object.getOwnPropertyDescriptors(stat)) as T;
  const value = stat.getValue();

  if (stat.getType() === DataPowerCurve.type) {
    const points = stat.toJSON()[DataPowerCurve.type];

    if (!Array.isArray(points)) throw new TypeError('Invalid power curve stat');
    copy.setValue(DataPowerCurve.hydrate(points));
  } else if (value instanceof Object) copy.setValue(copySerializableMetadata(value));

  return copy;
}
