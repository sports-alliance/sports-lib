export const tcxNamespace = 'http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2';
export const tcxNamespaces = [tcxNamespace, 'http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v1', ''];
export const activityExtensionNamespace = 'http://www.garmin.com/xmlschemas/ActivityExtension/v2';

export const children = (parent: Element, name: string): Element[] =>
  Array.from(parent.childNodes).filter(
    (node): node is Element => node.nodeType === 1 && (node as Element).localName === name
  );

export function getTCXTracks(lap: Element): Element[] {
  return children(lap, 'Track').filter(track => track.namespaceURI === lap.namespaceURI);
}

export function getTCXTrackPoints(track: Element): Element[] {
  return children(track, 'Trackpoint').filter(point => point.namespaceURI === track.namespaceURI);
}

const unownedLaps = (activity: Element): Element[] =>
  Array.from(activity.getElementsByTagNameNS('*', 'Lap')).filter(
    lap => lap.parentNode !== activity || (lap.namespaceURI || '') !== (activity.namespaceURI || '')
  );

/** Keep lap selection, descendant summary lookups and trackpoint reads on the same source. */
export const getTCXActivitySource = (activityElement: Element) => {
  if (!tcxNamespaces.includes(activityElement.namespaceURI || '')) return { activityElement, lapElements: [] };

  // Only copy documents with unrelated laps. Removing them from the caller's DOM
  // would change the result of a later import of that same document.
  if (unownedLaps(activityElement).length) {
    activityElement = activityElement.cloneNode(true) as Element;
    for (const lap of unownedLaps(activityElement)) lap.parentNode?.removeChild(lap);
  }
  return { activityElement, lapElements: children(activityElement, 'Lap') as HTMLElement[] };
};

// Count foreign-namespace lookalikes too: a conflicting candidate must not make
// a malformed container appear unambiguous.
export const uniqueChild = (parent: Element, name: string, namespaces = [tcxNamespace]): Element | null => {
  const matches = children(parent, name);
  return matches.length === 1 && namespaces.includes(matches[0].namespaceURI || '') ? matches[0] : null;
};

export const scalarField = (element: Element | null, metres = false): element is Element => {
  // These compatibility layouts establish units only for a plain scalar.
  // Unknown attributes may specify conflicting units or invalidity; xmlns is metadata.
  return !!element && !Array.from(element.childNodes).some(node => node.nodeType === 1) &&
    !Array.from(element.attributes).some(attr => attr.namespaceURI !== 'http://www.w3.org/2000/xmlns/' &&
      !(metres && !attr.namespaceURI && ['unit', 'uom'].includes(attr.localName) && attr.value === 'm'));
};

export const numericText = (element: Element | null, metres = false): number | null => {
  if (!scalarField(element, metres)) return null;
  const text = element.textContent?.trim() || '';
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
};

export function ownedNonnegative(owner: Element, field: string): number | null {
  const value = numericText(uniqueChild(owner, field, [owner.namespaceURI || '']), field === 'DistanceMeters');

  return value !== null && value >= 0 ? value : null;
}

/** Some TCX exporters put metre-valued altitude inside Position. An existing
 * standard field retains precedence, even when it is empty or malformed. */
export const findTCXAltitude = (point: Element): number | null => {
  if (children(point, 'AltitudeMeters').length) return numericText(uniqueChild(point, 'AltitudeMeters', [point.namespaceURI || '']));

  if (point.namespaceURI !== tcxNamespace) return null;
  const position = uniqueChild(point, 'Position');
  return position ? numericText(uniqueChild(position, 'AltitudeMeters')) : null;
};

const cadenceValue = (field: Element | null): number | null => {
  const value = numericText(field);
  return value !== null && value >= 0 ? value : null;
};

/** A lap or trackpoint can only claim its own Cadence in its TCX namespace.
 * Descendants can belong to a different scope or carry vendor-specific units. */
export const findTCXDirectCadence = (owner: Element): number | null => {
  const namespace = owner.namespaceURI || '';
  if (!tcxNamespaces.includes(namespace)) return null;
  return cadenceValue(uniqueChild(owner, 'Cadence', [namespace]));
};

export const findTCXRunCadence = (point: Element): number | null => {
  const namespace = point.namespaceURI || '';
  if (!tcxNamespaces.includes(namespace)) return null;
  const extensions = uniqueChild(point, 'Extensions', [namespace]);
  if (!extensions) return null;

  // Unprefixed fields can inherit the TCX default namespace inside a prefixed TPX.
  const allowed = [activityExtensionNamespace, namespace, ''];
  const tpx = uniqueChild(extensions, 'TPX', allowed);
  return cadenceValue(tpx && uniqueChild(tpx, 'RunCadence', allowed));
};
