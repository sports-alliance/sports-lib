import { DataLatitudeDegrees } from '../../../../data/data.latitude-degrees';
import { DataAltitude } from '../../../../data/data.altitude';
import { DataHeartRate } from '../../../../data/data.heart-rate';
import { DataCadence } from '../../../../data/data.cadence';
import { DataTemperature } from '../../../../data/data.temperature';
import { DataDistance } from '../../../../data/data.distance';
import { DataSeaLevelPressure } from '../../../../data/data.sea-level-pressure';
import { DataSpeed } from '../../../../data/data.speed';
import { DataVerticalSpeed } from '../../../../data/data.vertical-speed';
import { DataPower } from '../../../../data/data.power';
import { DataLongitudeDegrees } from '../../../../data/data.longitude-degrees';
import { isNumberOrString } from '../../../utilities/helpers';
import type { SampleInfo } from '../sample-info.interface';
import { CLUETRUST_HEART_RATE, GPX_POINT_EVIDENCE, GPX_RECORDED_SPEED } from './gx-parser';
import type { GPXPointEvidence } from './gpx-point-evidence';

export interface GPXObservation {
  value: number | null;
  validity: 'valid' | 'invalid' | 'missing';
  sourceId: string;
  ordinal?: number;
}

type GPXReadings = GPXObservation | GPXObservation[] | undefined;

interface GPXMapping {
  dataType: string;
  hasAliases: boolean;
  getObservations(sample: any): GPXReadings;
  getSampleValue(sample: any, sampleInfo?: SampleInfo): number | null;
}

function numberObservation(raw: string | number | null | undefined, sourceId: string, minimum = -Infinity, ordinal?: number): GPXObservation | undefined {
  if (!isNumberOrString(raw)) return undefined;
  const value = String(raw).trim() ? Number(raw) : NaN;

  return { value: Number.isFinite(value) ? value : null,
    validity: Number.isFinite(value) && value >= minimum ? 'valid' : 'invalid', sourceId, ordinal };
}

function evidence(sample: any): GPXPointEvidence | undefined {
  return sample[GPX_POINT_EVIDENCE];
}

function extension(sample: any, name: string, minimum = -Infinity): GPXReadings {
  const parsed = evidence(sample);

  if (parsed) {
    const fields = parsed.fields.get(name);

    return fields ? alternatives(...fields.map(field => numberObservation(field.raw, field.sourceId, minimum, field.ordinal))) : undefined;
  }

  const ext = sample.extensions?.[0];

  const raw = name === 'cluetrust:hr' ? ext?.[CLUETRUST_HEART_RATE]?.length === 1 ? ext[CLUETRUST_HEART_RATE][0] : undefined :
    name.startsWith('TrackPointExtension/') ? ext?.TrackPointExtension?.[0]?.[name.split('/')[1]]?.[0] : ext?.[name]?.[0];

  const source = name === 'cluetrust:hr' ? CLUETRUST_HEART_RATE : name;

  return numberObservation(raw, `gpx:extensions:${source}`, minimum);
}

/** Both coordinate fields are one source point. Preserve the supplied scalar and classify the pair together. */
export function coordinates(sample: any): { latitude: GPXObservation; longitude: GPXObservation } | undefined {
  const original = evidence(sample);
  const latitude = numberObservation(original ? original.latitude : sample.lat, 'gpx:trkpt/lat');
  const longitude = numberObservation(original ? original.longitude : sample.lon, 'gpx:trkpt/lon');
  const quality = original?.quality;

  if (!latitude && !longitude && !quality) return undefined;

  const validity = !latitude && !longitude ? 'missing' : latitude?.validity === 'valid' && longitude?.validity === 'valid' &&
    Math.abs(latitude.value!) <= 90 && Math.abs(longitude.value!) <= 180 && quality?.fix !== 'none' ? 'valid' : 'invalid';

  return {
    latitude: { value: latitude?.value ?? null, sourceId: 'gpx:trkpt/lat', validity },
    longitude: { value: longitude?.value ?? null, sourceId: 'gpx:trkpt/lon', validity }
  };
}

function alternatives(...observations: GPXReadings[]): GPXReadings {
  const supplied = observations.flatMap(item => Array.isArray(item) ? item : item ? [item] : []);

  return supplied.length > 1 ? supplied : supplied[0];
}

function heartRate(readings: GPXReadings): GPXReadings {
  for (const reading of Array.isArray(readings) ? readings : readings ? [readings] : []) {
    if (reading.value !== null && reading.value <= 0) reading.validity = 'invalid';
  }

  return readings;
}

function mapping(dataType: string, getObservations: GPXMapping['getObservations'], hasAliases = false): GPXMapping {
  return { dataType, getObservations, hasAliases, getSampleValue(sample, info) {
    if (dataType === DataPower.type && !info?.hasPowerMeter) return null;
    const supplied = getObservations(sample);
    const observation = Array.isArray(supplied) ? supplied[0] : supplied;

    return observation?.validity === 'valid' || dataType === DataHeartRate.type && observation?.value === 0 ? observation.value : null;
  } };
}

export const GPXSampleMapper: GPXMapping[] = [
  mapping(DataLatitudeDegrees.type, sample => coordinates(sample)?.latitude),
  mapping(DataLongitudeDegrees.type, sample => coordinates(sample)?.longitude),
  mapping(DataAltitude.type, sample => numberObservation(sample.ele?.[0], 'gpx:trkpt/ele')),
  mapping(DataHeartRate.type, sample => alternatives(heartRate(extension(sample, 'heartrate')), heartRate(extension(sample, 'TrackPointExtension/hr')), heartRate(extension(sample, 'cluetrust:hr'))), true),
  mapping(DataCadence.type, sample => alternatives(extension(sample, 'cadence', 0), extension(sample, 'TrackPointExtension/cad', 0)), true),
  mapping(DataTemperature.type, sample => alternatives(extension(sample, 'temp'), extension(sample, 'TrackPointExtension/atemp')), true),
  // Vendor-specific distance and direct speed units keep their established compatibility convention.
  mapping(DataDistance.type, sample => extension(sample, 'distance', 0), true),
  mapping(DataSeaLevelPressure.type, sample => extension(sample, 'seaLevelPressure'), true),
  mapping(DataSpeed.type, sample => alternatives(extension(sample, 'speed', 0), evidence(sample)?.speed ?? numberObservation(sample[GPX_RECORDED_SPEED], 'gpx:extensions:TrackPointExtension/speed', 0)), true),
  mapping(DataVerticalSpeed.type, sample => extension(sample, 'verticalSpeed'), true),
  mapping(DataPower.type, sample => extension(sample, 'power', 0), true)
];
