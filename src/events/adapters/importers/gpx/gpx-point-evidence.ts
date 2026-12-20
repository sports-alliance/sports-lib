import type { SampleEvidence } from '../../../../streams/native-stream';
import { createGPXRecordedSpeedObservationReader, GPXSpeedObservation } from '../../gpx-speed';

const CLUETRUST = 'http://www.cluetrust.com/XML/GPXDATA/1/0';
const xmlns = 'http://www.w3.org/2000/xmlns/';

export interface GPXSourceField {
  raw: string;
  sourceId: string;
  ordinal: number;
}

export interface GPXPointEvidence {
  fields: ReadonlyMap<string, GPXSourceField>;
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
    const extension = children.find(child => child.localName === 'extensions');
    const fields = new Map<string, GPXSourceField>();
    const extensions = extension ? elements(extension) : [];
    const trackPointBlock = extensions.find(child => child.localName === 'TrackPointExtension');
    const wrapped = trackPointBlock ? elements(trackPointBlock) : [];

    for (const name of ['heartrate', 'cadence', 'temp', 'distance', 'seaLevelPressure', 'speed', 'verticalSpeed', 'power']) {
      const element = extensions.find(child => child.localName === name);
      const raw = scalar(element);

      if (raw !== undefined && element) fields.set(name, { raw, sourceId: `gpx:extensions:${qualified(element)}`, ordinal: extensions.indexOf(element) });
    }

    if (trackPointBlock) {
      for (const name of ['hr', 'cad', 'atemp']) {
        const element = wrapped.find(child => child.localName === name);
        const raw = scalar(element);

        if (raw !== undefined && element) fields.set(`TrackPointExtension/${name}`, { raw,
          sourceId: `gpx:extensions:${qualified(trackPointBlock)}/${qualified(element)}`, ordinal: extensions.indexOf(trackPointBlock) });
      }
    }

    const clueTrust = extensions.filter(child => child.localName === 'hr' && child.namespaceURI === CLUETRUST);
    const heartRate = clueTrust.length === 1 ? scalar(clueTrust[0]) : undefined;

    if (heartRate !== undefined) fields.set('cluetrust:hr', { raw: heartRate, sourceId: `gpx:extensions:${qualified(clueTrust[0])}`, ordinal: extensions.indexOf(clueTrust[0]) });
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
