import { activityExtensionNamespace, children, numericText, tcxNamespace, uniqueChild } from './tcx.compatibility';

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

/** Determine all eligible speed field locations and their established precedence. */
export function getTCXSpeedFields(point: Element, corosDirectSpeed: boolean, extensions = uniqueChild(point, 'Extensions', [point.namespaceURI || '']),
  tpx = extensions && uniqueChild(extensions, 'TPX', [activityExtensionNamespace, point.namespaceURI || '', ''])) {
  const namespace = point.namespaceURI || '';
  const standard = tpx && uniqueChild(tpx, 'Speed', [activityExtensionNamespace, namespace, '']);
  const direct = corosDirectSpeed && namespace === tcxNamespace && extensions ? uniqueChild(extensions, 'Speed', [namespace]) : null;
  const unwrappedContainer = uniqueChild(point, 'TPX', [activityExtensionNamespace]);
  const unwrapped = unwrappedContainer && uniqueChild(unwrappedContainer, 'Speed', [activityExtensionNamespace, tcxNamespace, '']);
  const preferred = children(point, 'Extensions').length ? standard ?? (extensions && !children(extensions, 'TPX').length ? direct : null) : unwrapped;

  return { standard, direct, unwrapped, preferred };
}

export const findTCXSpeed = (point: Element, corosDirectSpeed = false): number | null => {
  const { preferred, direct } = getTCXSpeedFields(point, corosDirectSpeed);
  const value = numericText(preferred);

  return value !== null && value >= 0 ? preferred === direct ? value / 3.6 : value : null;
};
