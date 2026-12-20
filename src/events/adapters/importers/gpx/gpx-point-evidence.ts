import type { SampleEvidence } from '../../../../streams/native-stream';
import { createGPXRecordedSpeedObservationReader, GPXSpeedObservation } from '../../gpx-speed';

const CLUETRUST = 'http://www.cluetrust.com/XML/GPXDATA/1/0';
const xmlns = 'http://www.w3.org/2000/xmlns/';
const garmin = new Set(['http://www.garmin.com/xmlschemas/TrackPointExtension/v1', 'http://www.garmin.com/xmlschemas/TrackPointExtension/v2']);
const directNames = new Set(['heartrate', 'cadence', 'temp', 'distance', 'seaLevelPressure', 'speed', 'verticalSpeed', 'power']);
const wrappedNames = new Set(['hr', 'cad', 'atemp']);

export interface GPXSourceField {
  raw: string;
  sourceId: string;
  ordinal: number;
}

export interface GPXPointEvidence {
  fields: ReadonlyMap<string, readonly GPXSourceField[]>;
  latitude?: string;
  longitude?: string;
  quality?: SampleEvidence['coordinateQuality'];
  speed?: GPXSpeedObservation;
}

function elements(node: Element): Element[] {
  return Array.from(node.childNodes).filter((child): child is Element => child.nodeType === 1);
}

function scalar(element: Element | undefined, accuracy = false): string | undefined {
  if (!element || elements(element).length) return undefined;
  const attributes = Array.from(element.attributes).filter(attribute => attribute.namespaceURI !== xmlns);

  if (attributes.some(attribute => !accuracy || !['unit', 'uom'].includes(attribute.localName) || attribute.value !== 'm')) return undefined;

  return element.textContent ?? '';
}

function qualified(element: Element): string {
  return element.namespaceURI ? `{${element.namespaceURI}}${element.localName}` : element.localName;
}

function nonnegative(value: string | undefined): number | undefined {
  if (value === undefined || !value.trim()) return undefined;
  const number = Number(value);

  return Number.isFinite(number) && number >= 0 ? number : undefined;
}

/** Retain the actual eligible field path and the coordinate quality attached to a GPX trackpoint. */
export function createGPXPointEvidenceReader(root: Element): (point: Element) => GPXPointEvidence {
  const readSpeed = createGPXRecordedSpeedObservationReader(root);

  return point => {
    const children = elements(point);
    const extension = children.find(child => child.localName === 'extensions' && child.namespaceURI === point.namespaceURI);
    const fields = new Map<string, GPXSourceField[]>();
    const extensions = extension ? elements(extension) : [];
    const wrapped: Element[] = [];

    const register = (key: string, raw: string | undefined, sourceId: string, ordinal: number) => {
      if (raw === undefined) return;
      const readings = fields.get(key) ?? [];
      readings.push({ raw, sourceId, ordinal });
      fields.set(key, readings);
    };

    for (let index = 0; index < extensions.length; index++) {
      const element = extensions[index];

      if (directNames.has(element.localName)) register(element.localName, scalar(element), `gpx:extensions:${qualified(element)}`, index);

      if (element.localName !== 'TrackPointExtension' || !element.namespaceURI || !garmin.has(element.namespaceURI)) continue;
      const children = elements(element);

      for (let childIndex = 0; childIndex < children.length; childIndex++) {
        const child = children[childIndex];

        if (child.namespaceURI !== element.namespaceURI) continue;
        wrapped.push(child);

        if (wrappedNames.has(child.localName)) register(`TrackPointExtension/${child.localName}`, scalar(child),
          `gpx:extensions:${qualified(element)}/${qualified(child)}`, index + (childIndex + 1) / (children.length + 1));
      }
    }

    const clueTrust = extensions.filter(child => child.localName === 'hr' && child.namespaceURI === CLUETRUST);
    // The qualified GPXDATA alias historically accepts scalar metadata, including units="bpm".

    if (clueTrust.length === 1 && !elements(clueTrust[0]).length) register('cluetrust:hr', clueTrust[0].textContent ?? '',
      `gpx:extensions:${qualified(clueTrust[0])}`, extensions.indexOf(clueTrust[0]));
    const core = (name: string) => scalar(children.find(child => child.localName === name && child.namespaceURI === point.namespaceURI));

    const accuracy = (names: readonly string[]) => {
      const element = children.find(child => names.includes(child.localName)) ?? extensions.find(child => names.includes(child.localName)) ?? wrapped.find(child => names.includes(child.localName));

      return nonnegative(scalar(element, true));
    };

    const satellites = nonnegative(core('sat'));

    const quality = {
      horizontalAccuracy: accuracy(['horizontalAccuracy', 'hacc']), verticalAccuracy: accuracy(['verticalAccuracy', 'vacc']),
      hdop: nonnegative(core('hdop')), vdop: nonnegative(core('vdop')), pdop: nonnegative(core('pdop')),
      satellites: Number.isInteger(satellites) ? satellites : undefined, fix: core('fix')?.trim() || undefined
    };

    return { fields, latitude: point.hasAttribute('lat') ? point.getAttribute('lat') ?? '' : undefined,
      longitude: point.hasAttribute('lon') ? point.getAttribute('lon') ?? '' : undefined,
      quality: Object.values(quality).some(value => value !== undefined) ? quality : undefined, speed: readSpeed(point) };
  };
}
