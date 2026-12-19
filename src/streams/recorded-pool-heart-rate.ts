import type { ActivityInterface } from '../activities/activity.interface';

/** Real HR records in a length-based pool file must retain their coverage instead
 * of inheriting synthetic swim-stream timestamps. Parse-instance state also
 * survives explicit stat regeneration without changing the serialized schema. */
const poolHeartRateKey = Symbol.for('@sports-alliance/sports-lib/recorded-pool-heart-rate');

// SAFETY: this package owns the registered key and shares its weak association between ESM and CJS.
const scope = globalThis as typeof globalThis & { [poolHeartRateKey]?: WeakSet<ActivityInterface> };
export const recordedPoolHeartRate = (scope[poolHeartRateKey] ??= new WeakSet());
