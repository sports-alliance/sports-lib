import type { GeographicSmoothing } from './activity-parsing-options';
import { DataDistance } from '../data/data.distance';
import { DataGNSSDistance } from '../data/data.gnss-distance';
import { DataSpeed } from '../data/data.speed';
import { DataMovingTime } from '../data/data.moving-time';

export const GEOGRAPHIC_OUTPUT_TYPES = [DataDistance.type, DataGNSSDistance.type, DataSpeed.type, DataMovingTime.type];
export const GEOGRAPHIC_DISTANCE_SOURCE = 'calculated:geographic-distance';
export const BRIDGED_GNSS_DISTANCE_SOURCE = 'calculated:geographic-gnss-dropout-distance';
export const STRICT_GNSS_COUNTER_EVIDENCE = 'calculated:geographic-gnss-strict-counter';
export const GEOGRAPHIC_SPEED_SOURCE = 'calculated:geographic-speed';
export const GEOGRAPHIC_COUNTER_FALLBACK_SOURCE = 'calculated:geographic-speed:counter-fallback';
const sources = [GEOGRAPHIC_DISTANCE_SOURCE, BRIDGED_GNSS_DISTANCE_SOURCE, GEOGRAPHIC_SPEED_SOURCE, GEOGRAPHIC_COUNTER_FALLBACK_SOURCE];

export function validGeographicSmoothing(value: unknown): value is GeographicSmoothing {
  return value === 'raw' || value === 0.05 || value === 0.1;
}

export function geographicStreamSource(source: string, policy: GeographicSmoothing): string {
  return policy === 'raw' ? source : `${source}:path-excess-${policy === 0.05 ? '5' : '10'}`;
}

/** The enhanced GNSS counter cannot supply ordinary movement directly. */
export function isBridgedGnssSource(source?: string): boolean {
  return source === BRIDGED_GNSS_DISTANCE_SOURCE || source === geographicStreamSource(BRIDGED_GNSS_DISTANCE_SOURCE, 0.05) || source === geographicStreamSource(BRIDGED_GNSS_DISTANCE_SOURCE, 0.1);
}

/** Only known generated geography identifies an applied calculation policy. */
export function geographicStreamPolicy(source?: string): GeographicSmoothing | undefined {
  if (!source) return undefined;

  if (sources.includes(source)) return 'raw';

  for (const base of sources) {
    if (source === geographicStreamSource(base, 0.05)) return 0.05;

    if (source === geographicStreamSource(base, 0.1)) return 0.1;
  }

  return undefined;
}
