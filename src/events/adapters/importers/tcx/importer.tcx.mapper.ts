import { DataLatitudeDegrees } from '../../../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../../../data/data.longitude-degrees';
import { DataAltitude } from '../../../../data/data.altitude';
import { DataHeartRate } from '../../../../data/data.heart-rate';
import { DataCadence } from '../../../../data/data.cadence';
import { DataDistance } from '../../../../data/data.distance';
import { DataSpeed } from '../../../../data/data.speed';
import { DataPower } from '../../../../data/data.power';
import type { SampleEvidence } from '../../../../streams/native-stream';
import type { XMLObservation } from '../xml-native-records';
import { activityExtensionNamespace, children, numericText, scalarField, tcxNamespace, uniqueChild } from './tcx.compatibility';
import { getTCXSpeedFields } from './tcx-speed-fields';

interface FieldReading extends XMLObservation {
  element: Element;
}

export interface TCXReadings {
  primary?: XMLObservation;
  alternatives: XMLObservation[];
}

export interface TCXPointReadings {
  fields: Map<string, TCXReadings>;
  quality?: SampleEvidence['coordinateQuality'];
  directCadence: boolean;
}

function fieldSource(point: Element, element: Element): string {
  const names: string[] = [];
  let field = element;

  while (field !== point) {
    names.unshift(field.namespaceURI && field.namespaceURI !== point.namespaceURI ? `{${field.namespaceURI}}${field.localName}` : field.localName);
    // SAFETY: All supplied fields are directly owned descendants of the trackpoint.
    field = field.parentNode as Element;
  }

  return `tcx:Trackpoint/${names.join('/')}`;
}

function reading(point: Element, element: Element | null, minimum = -Infinity, divisor = 1): FieldReading | undefined {
  if (!scalarField(element)) return undefined;
  const value = numericText(element);

  return { element, value: value === null ? null : value / divisor, validity: value !== null && value >= minimum ? 'valid' : 'invalid', sourceId: fieldSource(point, element) };
}

function preferred(point: Element, primary: FieldReading | undefined, ...other: (FieldReading | undefined)[]): TCXReadings {
  const alternatives = other.filter((field): field is FieldReading => field !== undefined && field !== primary);

  if (alternatives.length) {
    const nodes = Array.from(point.getElementsByTagName('*'));

    for (const field of primary ? [primary, ...alternatives] : alternatives) field.ordinal = nodes.indexOf(field.element);
    alternatives.sort((a, b) => a.ordinal! - b.ordinal!);
  }

  return { primary, alternatives };
}

function coordinateQuality(position: Element | null, namespace: string): SampleEvidence['coordinateQuality'] {
  if (!position) return undefined;

  const qualityNumber = (name: string, metres = false) => {
    const value = numericText(uniqueChild(position, name, [namespace]), metres);

    return value !== null && value >= 0 ? value : undefined;
  };

  const fix = uniqueChild(position, 'Fix', [namespace]);
  const satellites = qualityNumber('Satellites');

  const quality = { horizontalAccuracy: qualityNumber('HorizontalAccuracy', true), verticalAccuracy: qualityNumber('VerticalAccuracy', true),
    hdop: qualityNumber('HDOP'), vdop: qualityNumber('VDOP'), pdop: qualityNumber('PDOP'),
    satellites: Number.isInteger(satellites) ? satellites : undefined, fix: scalarField(fix) ? fix.textContent?.trim() || undefined : undefined };

  return Object.values(quality).some(value => value !== undefined) ? quality : undefined;
}

/** Read actual source fields before selecting one per metric for compatibility. */
export function readTCXPoint(point: Element, corosDirectSpeed: boolean): TCXPointReadings {
  const namespace = point.namespaceURI || '';
  const core = (name: string) => uniqueChild(point, name, [namespace]);
  const position = core('Position');
  const extensions = core('Extensions');
  const allowed = [activityExtensionNamespace, namespace, ''];
  const tpx = extensions && uniqueChild(extensions, 'TPX', allowed);
  const wrapped = (name: string, minimum = 0) => reading(point, tpx && uniqueChild(tpx, name, allowed), minimum);
  const direct = (name: string, minimum = -Infinity) => reading(point, core(name), minimum);
  const fields = new Map<string, TCXReadings>();

  const set = (type: string, primary: FieldReading | undefined, ...alternatives: (FieldReading | undefined)[]) => {
    if (primary || alternatives.some(field => field !== undefined)) fields.set(type, preferred(point, primary, ...alternatives));
  };

  const latitude = reading(point, position && uniqueChild(position, 'LatitudeDegrees', [namespace]));
  const longitude = reading(point, position && uniqueChild(position, 'LongitudeDegrees', [namespace]));
  const quality = coordinateQuality(position, namespace);

  if (latitude || longitude || quality) {
    const validity = !latitude && !longitude ? 'missing' : latitude?.validity === 'valid' && longitude?.validity === 'valid' &&
      Math.abs(latitude.value!) <= 90 && Math.abs(longitude.value!) <= 180 && quality?.fix !== 'none' ? 'valid' : 'invalid';

    fields.set(DataLatitudeDegrees.type, { primary: { value: latitude?.value ?? null, validity, sourceId: 'tcx:Trackpoint/Position/LatitudeDegrees' }, alternatives: [] });
    fields.set(DataLongitudeDegrees.type, { primary: { value: longitude?.value ?? null, validity, sourceId: 'tcx:Trackpoint/Position/LongitudeDegrees' }, alternatives: [] });
  }

  set(DataDistance.type, direct('DistanceMeters', 0));
  const altitude = direct('AltitudeMeters');
  const nestedAltitude = namespace === tcxNamespace ? reading(point, position && uniqueChild(position, 'AltitudeMeters', [namespace])) : undefined;
  set(DataAltitude.type, children(point, 'AltitudeMeters').length ? altitude : nestedAltitude, nestedAltitude);
  const bpm = core('HeartRateBpm');
  const heart = reading(point, bpm && uniqueChild(bpm, 'Value', [namespace]), 0);

  if (heart?.value === 0) heart.validity = 'invalid';
  set(DataHeartRate.type, heart);
  const cadence = direct('Cadence', 0);
  const run = wrapped('RunCadence');

  for (const field of [cadence, run]) {
    if (field && !field.element.textContent?.trim()) field.validity = 'missing';
  }

  const primaryCadence = cadence?.validity === 'valid' ? cadence : run?.validity === 'valid' ? run : cadence ?? run;
  set(DataCadence.type, primaryCadence, cadence, run);
  const speedFields = getTCXSpeedFields(point, corosDirectSpeed, extensions, tpx);
  const standardSpeed = reading(point, speedFields.standard, 0);
  const directSpeed = reading(point, speedFields.direct, 0, 3.6);
  const unwrappedSpeed = reading(point, speedFields.unwrapped, 0);
  const speed = speedFields.preferred === speedFields.standard ? standardSpeed : speedFields.preferred === speedFields.direct ? directSpeed : unwrappedSpeed;
  set(DataSpeed.type, speed, standardSpeed, directSpeed, unwrappedSpeed);
  set(DataPower.type, wrapped('Watts'));

  return { fields, quality, directCadence: cadence?.validity === 'valid' };
}
