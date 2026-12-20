const GPX = 'http://www.topografix.com/GPX/1/1';
const TRACK_POINT_V1 = 'http://www.garmin.com/xmlschemas/TrackPointExtension/v1';
const TRACK_POINT_V2 = 'http://www.garmin.com/xmlschemas/TrackPointExtension/v2';

function children(node: Element, name: string, namespace: string): Element[] {
  return Array.from(node.childNodes)
    .filter((child): child is Element => child.nodeType === 1)
    .filter(child => child.localName === name && child.namespaceURI === namespace);
}

/** Scalar speed from an eligible, independently established TrackPointExtension source. */
export interface GPXSpeedObservation {
  value: number | null;
  validity: 'valid' | 'invalid';
  sourceId: string;
  ordinal?: number;
}

/** V1 never specified speed. These exporter conventions are corroborated by native FIT or our exporter. */
export function createGPXRecordedSpeedObservationReader(root: Element): (point: Element) => GPXSpeedObservation | undefined {
  const creator = root.getAttribute('creator') || '';
  const knownLegacy =
    /^Amazfit(?: |$)/.test(creator) ||
    creator === 'Zepp App' ||
    creator === 'Intervals.icu' ||
    children(root, 'metadata', GPX).some(metadata =>
      children(metadata, 'link', GPX).some(link => link.getAttribute('href') === 'https://quantified-self.io/')
    );

  return point => {
    if (
      root.localName !== 'gpx' ||
      root.namespaceURI !== GPX ||
      point.localName !== 'trkpt' ||
      point.namespaceURI !== GPX
    ) {
      return undefined;
    }
    const extensions = children(point, 'extensions', GPX);

    if (extensions.length !== 1) return undefined;

    const blocks = [
      ...children(extensions[0], 'TrackPointExtension', TRACK_POINT_V1),
      ...children(extensions[0], 'TrackPointExtension', TRACK_POINT_V2)
    ];

    if (blocks.length !== 1 || (blocks[0].namespaceURI === TRACK_POINT_V1 && !knownLegacy)) return undefined;
    const values = children(blocks[0], 'speed', blocks[0].namespaceURI!);

    if (values.length !== 1) return undefined;
    const field = values[0];
    if (
      Array.from(field.childNodes).some(node => node.nodeType === 1) ||
      Array.from(field.attributes).some(attr => attr.namespaceURI !== 'http://www.w3.org/2000/xmlns/')
    ) {
      return undefined;
    }
    const text = field.textContent?.trim() || '';
    const speed = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text) ? Number(text) : NaN;

    return { value: Number.isFinite(speed) ? speed : null,
      validity: Number.isFinite(speed) && speed >= 0 ? 'valid' : 'invalid',
      sourceId: `gpx:extensions:{${blocks[0].namespaceURI}}TrackPointExtension/speed`,
      ordinal: Array.from(extensions[0].childNodes).filter(node => node.nodeType === 1).indexOf(blocks[0]) };
  };
}

/** Legacy scalar reader for consumers using the validated GPX speed adapter. */
export function createGPXRecordedSpeedReader(root: Element): (point: Element) => number | null {
  const read = createGPXRecordedSpeedObservationReader(root);

  return point => {
    const observation = read(point);

    return observation?.validity === 'valid' ? observation.value : null;
  };
}

/** The builder uses truthiness for speed and emits extension fields out of XSD sequence. */
export function setGPXPointSpeed(point: any, speed: number | null | undefined): void {
  const key = 'gpxtpx:TrackPointExtension';
  const fields = { ...point.extensions?.[key] };
  if (typeof speed === 'number' && Number.isFinite(speed) && speed >= 0) {
    fields['gpxtpx:speed'] = speed;
  }
  if (Object.keys(fields).length) {
    point.extensions[key] = Object.fromEntries(
      ['atemp', 'wtemp', 'depth', 'hr', 'cad', 'speed', 'course', 'bearing', 'Extensions']
        .map(name => `gpxtpx:${name}`)
        .filter(name => Object.prototype.hasOwnProperty.call(fields, name))
        .map(name => [name, fields[name]])
    );
  }
}

export function useGPXTrackPointV2(builder: any): void {
  builder.data.attributes['xmlns:gpxtpx'] = TRACK_POINT_V2;
  builder.schemaLocation = builder.schemaLocation.map((uri: string) =>
    uri.replace(TRACK_POINT_V1, TRACK_POINT_V2).replace('TrackPointExtensionv1.xsd', 'TrackPointExtensionv2.xsd')
  );
}
