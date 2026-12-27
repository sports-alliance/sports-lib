import type { ActivityInterface } from '../../activities/activity.interface';
import { activityEventParents } from '../../activities/activity-editing';
import { journalWeakMap, sharedWeakMap } from '../../streams/recording-edits';
import { compareExactDecimals, exactDecimal } from '../../streams/recording-clock';
import { requireJSONArray, requireJSONIndex, requireJSONRecord } from '../../streams/recording-json';
import type { RecordingWindow } from '../../streams/recording-transform';
import type { EventInterface } from '../event.interface';
import type { EventObservationOverlapJSON } from '../event.json.interface';
import { copyEventExactIntegral, requireRetainableIntervalTerms, sameIntegral, type Integral } from './aggregation-integrals';
import { CapacityFingerprint } from './capacity-fingerprint';
import { groupOverlappingLegs, overlappingEventLegs, type EventTotalSupport } from './event-recording-timing';

import { hasOriginalSupport, possibleWindows, relatedOverlapFamilies, subset, type ObservationAssociation, type EventObservationComponent, type EventObservationMember, type StoredOverlap, type OverlapWeighting } from './event-measurement-overlap-support';
import { agreesWithMaximum, reconcile, validObservedBounds, validateOverlapResult } from './event-observation-reconciliation';
import { reconcileIntervals, validIntervalBounds, validateIntervalResult } from './event-interval-reconciliation';

export interface MeasurementOverlapPlacement {
  groups: ReturnType<typeof overlappingEventLegs>;
  reportedWindows?: ReadonlyMap<ActivityInterface, readonly RecordingWindow[]>;
  priorReported?: EventTotalSupport['priorReported'];
  unplaced?: ReadonlySet<ActivityInterface>;
}

export { observationFingerprints } from './event-observation-reconciliation';

export type { EventObservationComponent, EventObservationMember } from './event-measurement-overlap-support';

type ComponentIndex<T> = Map<string, Map<ActivityInterface, T>>;

type RetainedProof = Omit<StoredOverlap, 'members'> & { memberCount: number };

interface RetainedMember {
  proof: RetainedProof;
  association: ObservationAssociation & { owner?: object };
}

type RetainedMembership = WeakMap<ActivityInterface, ReadonlyMap<string, readonly RetainedMember[]>>;

// Each activity is an independent weak key. The shared proof contains no
// contributor objects, so a detached recording can be collected even while
// its former parent and another contributor are still reachable.
const retained = sharedWeakMap<EventInterface, RetainedMembership>('event-observation-overlap');

function indexComponent<T extends { family: string; members: readonly { activity: ActivityInterface }[] }>(index: ComponentIndex<T>, component: T): void {
  const members = index.get(component.family) ?? new Map<ActivityInterface, T>();

  for (const member of component.members) members.set(member.activity, component);
  index.set(component.family, members);
}

function indexComponents<T extends { family: string; members: readonly { activity: ActivityInterface }[] }>(components: readonly T[]): ComponentIndex<T> {
  const index: ComponentIndex<T> = new Map();

  for (const component of components) indexComponent(index, component);

  return index;
}

export function observationComponents<T extends { activity: ActivityInterface }>(items: readonly T[], family: string,
  read: (item: T) => EventObservationMember, applied = false, event?: EventInterface, includeSingles = false, weighting?: OverlapWeighting, placement?: MeasurementOverlapPlacement): EventObservationComponent[] {
  const byActivity = new Map(items.map(item => [item.activity, item]));
  const grouped = new Set<ActivityInterface>();

  const groups = placement ? placement.groups.flatMap(group => groupOverlappingLegs(group.filter(leg => byActivity.has(leg.activity) && (weighting === undefined || compareExactDecimals(leg.elapsed.start, leg.elapsed.end) < 0)), weighting === undefined)) :
    overlappingEventLegs(items.map(item => item.activity), weighting === undefined, applied);

  const components = groups.flatMap(group => {
    const component = { family, weighting, members: group.map(leg => read(byActivity.get(leg.activity)!)), offsets: group.map(leg => leg.offset), windows: group.map(leg => leg.elapsed) };

    for (const leg of group) grouped.add(leg.activity);

    return supportComponents(component, includeSingles ? [] : ownedComponents(component, event), includeSingles);
  });

  if (includeSingles) for (const item of items) {
    if (grouped.has(item.activity)) continue;
    const member = read(item);

    components.push({ family, weighting, members: [member], offsets: [exactDecimal(0)], windows: [{ start: exactDecimal(member.recording.start), end: exactDecimal(member.recording.end) }] });
  }

  return components;
}

interface OwnedComponent { proof: StoredOverlap; indices: number[] }

/** Each leg owns one indivisible count. Connect only intersecting possible
 * observation windows, including all sections of a leg that joins components. */
function supportComponents(component: EventObservationComponent, established: readonly OwnedComponent[] = [], includeSingles = false,
  useObserved = established.length > 0): EventObservationComponent[] {
  const associations = new Map<number, { group: OwnedComponent; bounds?: RecordingWindow }>();

  for (const group of established) group.indices.forEach((leg, index) => associations.set(leg, { group, bounds: group.proof.members[index].bounds }));

  const windows = component.members.flatMap((member, leg) => {
    const observed = useObserved ? member.observedBounds ?? associations.get(leg)?.bounds : undefined;

    return possibleWindows(component, leg, observed).map(window => ({ ...window, leg }));
  })
    .sort((a, b) => compareExactDecimals(a.start, b.start));

  const parents = component.members.map((_, index) => index);

  const root = (leg: number): number => {
    while (parents[leg] !== leg) {
      parents[leg] = parents[parents[leg]];
      leg = parents[leg];
    }

    return leg;
  };

  for (const group of established) for (const leg of group.indices) parents[root(leg)] = root(group.indices[0]);

  let latest = windows[0];

  for (let index = 1; index < windows.length; index++) {
    const window = windows[index];

    const direction = compareExactDecimals(window.start, latest.end);

    if (direction < 0 || direction === 0 && component.weighting === undefined) parents[root(window.leg)] = root(latest.leg);

    if (compareExactDecimals(window.end, latest.end) > 0) latest = window;
  }

  const groups = new Map<number, number[]>();

  for (let index = 0; index < component.members.length; index++) {
    const key = root(index), members = groups.get(key) ?? [];

    members.push(index);
    groups.set(key, members);
  }

  return [...groups.values()].flatMap(indices => {
    if (!includeSingles && indices.length < 2) return [];
    const group = subset(component, indices), established = associations.get(indices[0])?.group;

    if (established?.indices.length === indices.length) group.proof = established.proof;

    return [group];
  });
}

/** Bind the retained value and the contributor evidence at capture. Ordering
 * the associations canonically preserves the same proof across event order. */
function associationFingerprint(proof: StoredOverlap): string {
  const hash = new CapacityFingerprint();
  hash.add('family', proof.family);
  hash.add('result', proof.result === null ? 'conflict' : JSON.stringify([proof.result.numerator, proof.result.denominator]));
  hash.add('reconciled', proof.reconciledFingerprint);

  if (proof.weighting) {
    hash.add('weighting', proof.weighting);
    hash.add('exact', proof.result?.exact && JSON.stringify(proof.result.exact));
  }

  const members = proof.members.map(member => JSON.stringify([member.basis, member.fingerprint, member.bounds?.start, member.bounds?.end])).sort();

  for (const member of members) hash.add('member', member);

  return hash.digest('observation-overlap-v1');
}

function matching(component: EventObservationComponent, proof: StoredOverlap, equivalent = false): boolean {
  const families = equivalent ? relatedOverlapFamilies(component.family) : [component.family];

  if (!families.includes(proof.family) || proof.weighting !== component.weighting || proof.members.length !== component.members.length) return false;
  const members = new Map(proof.members.map(member => [member.activity, member]));

  const validBounds = component.weighting ? validIntervalBounds : validObservedBounds;

  return component.members.every(member => {
    const saved = members.get(member.activity);

    return !!saved && saved.basis === member.basis && validBounds(member, saved.bounds, saved.fingerprint) &&
      (member.fingerprint !== undefined ? saved.fingerprint === undefined || saved.fingerprint === member.fingerprint || saved.fingerprint === member.legacyFingerprint : !saved.owner || saved.owner === member.owner);
  });
}

function proofSubset(component: EventObservationComponent, proof: StoredOverlap, indices: ReadonlyMap<ActivityInterface, number>, equivalent = false): OwnedComponent | undefined {
  const members = proof.members.map(member => indices.get(member.activity));

  const selected = members.filter(index => index !== undefined);

  if (selected.length !== members.length) return;

  return matching(subset(component, selected), proof, equivalent) ? { proof, indices: selected } : undefined;
}

function ownedComponents(component: EventObservationComponent, event?: EventInterface): OwnedComponent[] {
  const activities = component.members.map(member => member.activity);

  return matchingComponents(component, retainedProofs(activities, event, component.family));
}

/** Bounds belong to the actual contributor and can survive a smaller group. */
function boundedMemberProofs(family: string, members: readonly StoredOverlap['members'][number][], weighting?: OverlapWeighting): StoredOverlap[] {
  return members.flatMap(member => {
    if (!member.bounds || !member.individual) return [];
    const singleton: StoredOverlap = { family, weighting, members: [member], result: member.individual };
    singleton.associationFingerprint = associationFingerprint(singleton);

    return [singleton];
  });
}

function matchingComponents(component: EventObservationComponent, proofs: Iterable<StoredOverlap>): OwnedComponent[] {
  const claimed = new Set<number>(), result: OwnedComponent[] = [], fallback: StoredOverlap[] = [];
  const indices = new Map(component.members.map((member, index) => [member.activity, index]));

  const accept = (owned: OwnedComponent | undefined) => {
    if (!owned || owned.indices.some(index => claimed.has(index))) return;
    result.push(owned);

    for (const index of owned.indices) claimed.add(index);
  };

  const related = relatedOverlapFamilies(component.family).length > 1;
  const ordered = related ? [...proofs].sort((a, b) => b.members.length - a.members.length || Number(b.family === component.family) - Number(a.family === component.family)) : proofs;

  for (const proof of ordered) {
    const owned = proofSubset(component, proof, indices, true);

    if (!owned && proof.members.length > 1) fallback.push(...boundedMemberProofs(proof.family, proof.members, proof.weighting));
    else accept(owned);
  }

  for (const proof of fallback) accept(proofSubset(component, proof, indices, true));

  return result;
}

/** Reconcile only the overlapping eligible contributors for this field.
 * Disjoint contributions retain their original unrounded terms. */
export function reconcileObservationContributions<T extends { activity: ActivityInterface; integral: Integral }>(items: readonly T[], family: string,
  read: (item: T) => EventObservationMember, event?: EventInterface, weighting?: OverlapWeighting, placement?: MeasurementOverlapPlacement): Integral[] | null {
  const components = observationComponents(items, family, read, false, event, false, weighting, placement), grouped = new Set<ActivityInterface>();
  const result: Integral[] = [];

  for (const component of components) {
    let integral: Integral | null | undefined, independent: boolean;

    if (weighting) {
      const resolution = reconcileIntervals(component), saved = component.proof?.result;
      const resolved = weighting === 'increment-total' && resolution.result !== undefined;
      integral = resolution.result === null || resolved ? resolution.result : component.members.some(member => !member.intervals) && saved !== undefined ? saved : resolution.result;
      independent = weighting !== 'increment-total' && resolution.result !== undefined && !resolution.duplicate;
    } else {
      const resolution = reconcile(component), live = resolution.result, saved = component.proof?.result;
      integral = live === undefined || live && saved && agreesWithMaximum(resolution, saved) !== false ? saved : live;
      independent = integral?.denominator === component.members.reduce((total, member) => total + member.integral.denominator, 0);
    }

    if (!integral) return null;

    if (independent) {
      for (const member of component.members) result.push(member.integral);
    }
    else result.push(integral);

    for (const member of component.members) grouped.add(member.activity);
  }

  return result.concat(items.flatMap(item => grouped.has(item.activity) ? [] : [item.integral]));
}

export function hasRetainedObservationOverlaps(event: EventInterface): boolean {
  const membership = retained.get(event);

  return !!membership && event.getActivities().some(activity => membership.has(activity));
}

/** The shared proof identity is independent of its parent event. Collect
 * each requested contributor's actual active associations once. An explicit
 * event restricts collection to that event's own weak memberships. */
function retainedProofs(activities: readonly ActivityInterface[], event?: EventInterface, family?: string): StoredOverlap[] {
  if (event && !retained.has(event)) return [];
  const direct = event ? [event] : undefined, grouped = new Map<RetainedProof, StoredOverlap['members']>();

  for (const activity of new Set(activities)) {
    const seen = new Set<RetainedProof>();

    for (const owner of direct ?? activityEventParents(activity)) {
      const membership = retained.get(owner)?.get(activity);

      if (!membership) continue;
      const associations = family === undefined ? membership.values() : relatedOverlapFamilies(family).map(type => membership.get(type) ?? []);

      for (const links of associations) for (const { proof, association } of links) {
        if (seen.has(proof)) continue;
        seen.add(proof);
        const members = grouped.get(proof) ?? [];

        members.push({ ...association, activity });
        grouped.set(proof, members);
      }
    }
  }

  const complete: StoredOverlap[] = [], individual: StoredOverlap[] = [];

  for (const [proof, members] of grouped) {
    if (members.length === proof.memberCount) complete.push({ family: proof.family, weighting: proof.weighting, result: proof.result, reconciledFingerprint: proof.reconciledFingerprint, associationFingerprint: proof.associationFingerprint, members });
    else individual.push(...boundedMemberProofs(proof.family, members, proof.weighting));
  }

  return complete.concat(individual);
}

export function retainedObservationActivities(event: EventInterface): ReadonlySet<ActivityInterface> {
  const membership = retained.get(event);

  return new Set(event.getActivities().filter(activity => membership?.has(activity)));
}

function membershipForWrite(event: EventInterface): RetainedMembership {
  const current = retained.get(event);

  if (current) return current;
  const membership: RetainedMembership = new WeakMap();
  journalWeakMap(retained, event);
  retained.set(event, membership);

  return membership;
}

function attachMember(membership: RetainedMembership, activity: ActivityInterface, member: RetainedMember): void {
  const previous = membership.get(activity), family = member.proof.family;
  const links = previous?.get(family) ?? [];

  if (links.some(link => link.proof === member.proof)) return;
  const families = new Map(previous);
  families.set(family, [...links, member]);
  journalWeakMap(membership, activity);
  membership.set(activity, families);
}

function retainProofs(event: EventInterface, proofs: readonly StoredOverlap[]): void {
  if (!proofs.length) return;
  const membership = membershipForWrite(event);

  for (const evidence of proofs) {
    const { family, weighting, members, result, reconciledFingerprint } = evidence;
    const proof = { family, weighting, memberCount: members.length, result, reconciledFingerprint, associationFingerprint: associationFingerprint(evidence) };

    for (const { activity, ...association } of members) attachMember(membership, activity, { proof, association });
  }
}

/** A new event can own an already established complete contributor association.
 * It no longer needs the previous event to remain a parent of those objects. */
export function adoptObservationOverlaps(event: EventInterface, activity: ActivityInterface): void {
  for (const parent of activityEventParents(activity)) {
    if (parent === event) continue;
    const source = retained.get(parent)?.get(activity);

    if (!source) continue;
    const target = membershipForWrite(event);

    for (const links of source.values()) for (const link of links) attachMember(target, activity, link);
  }
}

function availableComponent(component: EventObservationComponent, captured: ReadonlyMap<ActivityInterface, ReadonlyMap<string, EventObservationMember>>): EventObservationComponent {
  return { ...component, members: component.members.map(member => {
    const original = captured.get(member.activity)?.get(component.family);

    return !hasOriginalSupport(member) && original?.basis === member.basis ? original : member;
  }) };
}

/** Validate incoming associations against the actual contributor objects and
 * any still available observations before accepting detached evidence. */
export function restoreObservationOverlaps(event: EventInterface, activities: readonly ActivityInterface[], components: readonly EventObservationComponent[],
  captured: ReadonlyMap<ActivityInterface, ReadonlyMap<string, EventObservationMember>>, input?: readonly EventObservationOverlapJSON[]): void {
  const proofs: StoredOverlap[] = [];
  const seen = new Map<string, Set<ActivityInterface>>();
  const index = indexComponents(components);
  const positions = new Map(components.map(component => [component, new Map(component.members.map((member, index) => [member.activity, index]))]));

  const admitted: ComponentIndex<StoredOverlap> = new Map();

  const remember = (proof: StoredOverlap) => {
    if (proof.weighting) requireRetainableIntervalTerms(proof.result);
    proofs.push(proof);
    indexComponent(admitted, proof);
  };

  if (input !== undefined) {
    requireJSONArray(input, components.reduce((total, component) => total + component.members.length, 0));

    for (const wire of input) {
      requireJSONRecord(wire);
      requireJSONArray(wire.members, activities.length);
      const weighting = wire.weighting;

      if (weighting !== undefined && weighting !== 'measurement-integral' && weighting !== 'increment-total' || weighting && (!wire.associationFingerprint || wire.reconciledFingerprint !== undefined))
        throw new RangeError('Invalid native interval overlap evidence');
      const fingerprintPattern = weighting ? /^intervals-v1:[0-9a-f]{16}$/ : /^observations-v[12]:[0-9a-f]{16}$/;

      const members = wire.members.map(member => {
        requireJSONRecord(member);
        requireJSONIndex(member.activity, activities.length);

        if (String(member.basis) !== member.basis || !/^observation-basis-v1:[0-9a-f]{16}$/.test(member.basis) || member.fingerprint !== undefined &&
          (String(member.fingerprint) !== member.fingerprint || !fingerprintPattern.test(member.fingerprint))) throw new RangeError('Invalid native observation contributor');

        if (member.bounds !== undefined) requireJSONRecord(member.bounds);

        return { activity: activities[member.activity], basis: member.basis, fingerprint: member.fingerprint, bounds: member.bounds && { start: member.bounds.start, end: member.bounds.end } };
      });

      if (wire.reconciledFingerprint !== undefined && (String(wire.reconciledFingerprint) !== wire.reconciledFingerprint || !/^observations-v2:[0-9a-f]{16}$/.test(wire.reconciledFingerprint))) throw new RangeError('Invalid native observation overlap evidence');
      const proof: StoredOverlap = { family: wire.family, weighting, members, result: wire.result, reconciledFingerprint: wire.reconciledFingerprint, associationFingerprint: wire.associationFingerprint };
      const broad = index.get(wire.family)?.get(members[0]?.activity), match = broad && proofSubset(broad, proof, positions.get(broad)!);
      const claimed = seen.get(wire.family) ?? new Set<ActivityInterface>();

      if (!broad || !match || !members.some(member => member.fingerprint) || (members.length === 1 ? !members[0].bounds : !wire.associationFingerprint && members.some(member => member.bounds)) ||
        new Set(members.map(member => member.activity)).size !== members.length || members.some(member => claimed.has(member.activity)))
        throw new RangeError('Invalid native observation overlap association');

      for (const member of members) claimed.add(member.activity);
      seen.set(wire.family, claimed);
      const component = subset(broad, match.indices), available = availableComponent(component, captured);

      if (!matching(available, proof)) throw new RangeError('Invalid native observation overlap association');

      if (proof.result !== null) {
        requireJSONRecord(proof.result);

        if (weighting && proof.result.exact !== undefined) proof.result = { ...proof.result, exact: copyEventExactIntegral(proof.result.exact, proof.result.numerator, proof.result.denominator) };
      }

      if (wire.associationFingerprint !== undefined && (String(wire.associationFingerprint) !== wire.associationFingerprint ||
        wire.associationFingerprint !== associationFingerprint(proof))) throw new RangeError('Invalid native observation overlap evidence');

      if (members.length === 1 && (!proof.result || !sameIntegral(component.members[0].integral, proof.result))) throw new RangeError('Invalid native observation overlap evidence');

      if (weighting) validateIntervalResult(available, proof);
      else validateOverlapResult(available, proof);

      for (const family of relatedOverlapFamilies(proof.family)) {
        const previous = admitted.get(family)?.get(members[0].activity);

        if (previous && family !== proof.family && matching(available, previous, true) && (previous.result === null || proof.result === null ? previous.result !== proof.result : !sameIntegral(previous.result, proof.result)))
          throw new RangeError('Conflicting native speed overlap evidence');
      }

      if (component.members.some(member => !hasOriginalSupport(member))) {
        const owners = new Map(component.members.map(member => [member.activity, member]));

        remember({ ...proof, members: members.map(member => ({ ...member, owner: owners.get(member.activity)?.owner, individual: member.bounds ? owners.get(member.activity)?.integral : undefined })),
          result: proof.result && { numerator: proof.result.numerator, denominator: proof.result.denominator, ...(proof.result.exact && { exact: proof.result.exact }) } });
      }
    }
  }

  for (const component of components) {
    if (component.members.length < 2 && !component.retainSingleton || component.members.every(hasOriginalSupport)) continue;
    const available = availableComponent(component, captured);
    const current = new Map(component.members.map(member => [member.activity, member]));

    const candidates = new Set(available.members.flatMap(member => relatedOverlapFamilies(component.family).flatMap(family => {
      const proof = admitted.get(family)?.get(member.activity);

      return proof && (family === component.family || proof.members.every(item => current.has(item.activity))) ? [proof] : [];
    })));

    const established = matchingComponents(available, candidates);
    const associated = new Set(established.flatMap(group => group.proof.members.map(member => member.activity)));

    // Reconcile newly available contributors independently of established
    // subgroups. Their own evidence survives even if the larger event is
    // unresolved. Keep eligible bounds only where an earlier subgroup makes
    // the distinction necessary after selection.
    const unassociated = available.members.flatMap((member, index) => associated.has(member.activity) ? [] : [index]);

    if (!unassociated.length) continue;

    for (const group of supportComponents(subset(available, unassociated), [], true, !!component.weighting || established.length > 0)) {
      const omitted = group.members.filter(member => !hasOriginalSupport(current.get(member.activity)!));

      if (!omitted.length) continue;
      const { result, fingerprint } = group.weighting ? { ...reconcileIntervals(group), fingerprint: undefined } : reconcile(group, true);

      if (group.members.length > 1 && result !== undefined && group.members.some(member => member.fingerprint)) {
        remember({ family: group.family, weighting: group.weighting, result, reconciledFingerprint: fingerprint, members: group.members.map(member => ({ activity: member.activity, basis: member.basis, fingerprint: member.fingerprint,
          bounds: (established.length || group.weighting) && member.fingerprint ? member.observedBounds : undefined, individual: (established.length || group.weighting) && member.fingerprint && member.observedBounds ? member.integral : undefined, owner: current.get(member.activity)?.owner })) });
      } else if (established.length || group.weighting) {
        for (const member of omitted) {
          if (!member.fingerprint || !member.observedBounds) continue;
          remember({ family: group.family, weighting: group.weighting, result: member.integral, members: [{ activity: member.activity, basis: member.basis, fingerprint: member.fingerprint, bounds: member.observedBounds, individual: member.integral, owner: current.get(member.activity)?.owner }] });
        }
      }
    }
  }

  retainProofs(event, proofs);
}

export function serializeObservationOverlaps(event: EventInterface, activities: readonly ActivityInterface[], components: readonly EventObservationComponent[]): EventObservationOverlapJSON[] | undefined {
  const index = indexComponents(components), indices = new Map(activities.map((activity, index) => [activity, index]));
  const candidates = new Map<EventObservationComponent, StoredOverlap[]>();

  for (const proof of retainedProofs(activities, event)) {
    const component = index.get(proof.family)?.get(proof.members[0].activity);

    if (!component) continue;
    const proofs = candidates.get(component) ?? [];
    proofs.push(proof);
    candidates.set(component, proofs);
  }

  const result = [...candidates].flatMap(([component, proofs]) => matchingComponents(component, proofs).flatMap(({ proof, indices: members }) => members.some(index => !hasOriginalSupport(component.members[index])) ?
    [{ family: proof.family, ...(proof.weighting && { weighting: proof.weighting }), result: proof.result && { ...proof.result, ...(proof.result.exact && { exact: { ...proof.result.exact } }) }, associationFingerprint: proof.associationFingerprint, ...(proof.reconciledFingerprint && { reconciledFingerprint: proof.reconciledFingerprint }),
      members: proof.members.map(member => ({ basis: member.basis, ...(member.fingerprint && { fingerprint: member.fingerprint }), ...(member.bounds && { bounds: { ...member.bounds } }), activity: indices.get(member.activity)! })) }] : []));

  // General and scope-specific speed associations with the same actual
  // contributor set and proof are interchangeable. Keep their original
  // semantic family when distinct, preferring general speed for an exact copy.
  const compact: EventObservationOverlapJSON[] = [], equivalent = new Map<string, number>();

  for (const proof of result) {
    const related = relatedOverlapFamilies(proof.family);

    if (related.length === 1) {
      compact.push(proof);
      continue;
    }

    const key = JSON.stringify([proof.weighting, proof.result, proof.members.slice().sort((a, b) => a.activity - b.activity)]);
    const previous = equivalent.get(key);

    if (previous === undefined) {
      equivalent.set(key, compact.length);
      compact.push(proof);
    } else if (proof.family === related[0]) compact[previous] = proof;
  }

  return compact.length ? compact : undefined;
}
