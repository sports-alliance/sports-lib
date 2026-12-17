import { findChildNode, findChildNodeValue, findTrackPointExtensionValue } from './utils.tcx';

const tcxNamespace = 'http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2';
const tcxNamespaces = [tcxNamespace, 'http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v1', ''];
const activityExtensionNamespace = 'http://www.garmin.com/xmlschemas/ActivityExtension/v2';

const children = (parent: Element, name: string): Element[] =>
  Array.from(parent.childNodes).filter(
    (node): node is Element => node.nodeType === 1 && (node as Element).localName === name
  );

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
const uniqueChild = (parent: Element, name: string, namespaces = [tcxNamespace]): Element | null => {
  const matches = children(parent, name);
  return matches.length === 1 && namespaces.includes(matches[0].namespaceURI || '') ? matches[0] : null;
};

const numericText = (element: Element | null): number | null => {
  // These compatibility layouts establish units only for a plain scalar.
  // Unknown attributes may specify conflicting units or invalidity; xmlns is metadata.
  if (
    !element ||
    Array.from(element.childNodes).some(node => node.nodeType === 1) ||
    Array.from(element.attributes).some(attr => attr.namespaceURI !== 'http://www.w3.org/2000/xmlns/')
  )
    return null;
  const text = element.textContent?.trim() || '';
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
};

/** COROS's direct Extensions/Speed layout records km/h, unlike standard TPX
 * speed in m/s. Match the activity-owned exporter identity, never the magnitude
 * of its speed samples or the identity of another activity in the file. */
export const hasCorosDirectSpeed = (activity: Element): boolean => {
  if (activity.namespaceURI !== tcxNamespace) return false;
  const creator = uniqueChild(activity, 'Creator');
  const name = creator && uniqueChild(creator, 'Name');
  return (
    !!name &&
    !Array.from(name.childNodes).some(node => node.nodeType === 1) &&
    name.textContent?.trim() === 'COROS Wearables'
  );
};

export const findTCXSpeed = (point: Element, corosDirectSpeed = false): number | null => {
  const standard = findTrackPointExtensionValue(point.childNodes, 'Speed');
  if (standard !== null || !corosDirectSpeed || point.namespaceURI !== tcxNamespace) return standard;
  const extensions = uniqueChild(point, 'Extensions');
  // A TPX, including an empty or invalid one, retains existing precedence.
  if (!extensions || children(extensions, 'TPX').length) return null;
  const value = numericText(uniqueChild(extensions, 'Speed'));
  return value !== null && value >= 0 ? value / 3.6 : null;
};

/** Some TCX exporters put metre-valued altitude inside Position. An existing
 * standard field retains precedence, even when it is empty or malformed. */
export const findTCXAltitude = (point: Element): number | null => {
  if (findChildNode(point.childNodes, 'AltitudeMeters')) {
    return findChildNodeValue(point.childNodes, 'AltitudeMeters');
  }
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
