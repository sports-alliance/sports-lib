import type { StreamJSONOptions } from '../streams/recording-json';

/** Information which cannot survive the historical one-second event representation. */
export type LegacyJSONLoss = 'timing' | 'sample-identity' | 'source-evidence' | 'invalid-observations' | 'interval-support' | 'calculation-evidence' | 'confirmed-exclusions';

export interface LegacyJSONWarning {
  loss: LegacyJSONLoss;
  streamType?: string;
  activityIndex?: number;
}

/** Native is the default for activity and event JSON. Legacy warnings are reported without changing the historical payload. */
export interface EventJSONOptions extends StreamJSONOptions {
  onWarning?: (warning: LegacyJSONWarning) => void;
}
