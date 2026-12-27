import type { ActivityInterface } from '../../activities/activity.interface';
import { activityEventParents } from '../../activities/activity-editing';
import { journalWeakMap, sharedWeakMap } from '../../streams/recording-edits';
import { compareExactDecimals, exactDecimal } from '../../streams/recording-clock';
import { requireJSONArray, requireJSONIndex, requireJSONRecord } from '../../streams/recording-json';
import type { RecordingWindow } from '../../streams/recording-transform';
import type { EventInterface } from '../event.interface';
import type { EventObservationOverlapJSON } from '../event.json.interface';
import { sameIntegral, type Integral } from './aggregation-integrals';
import { CapacityFingerprint } from './capacity-fingerprint';
import { overlappingEventLegs } from './event-recording-timing';
import { possibleWindows, subset, type ObservationAssociation, type EventObservationComponent, type EventObservationMember, type StoredOverlap } from './event-measurement-overlap-support';
import { agreesWithMaximum, reconcile, validObservedBounds, validateOverlapResult } from './event-observation-reconciliation';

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

function indexComponents<T extends { family: string; members: readonly { activity: ActivityInterface }[] }>(components: readonly T[]): ComponentIndex<T> {
  const index: ComponentIndex<T> = new Map();

  for (const component of components) {
    const members = index.get(component.family) ?? new Map<ActivityInterface, T>();

    for (const member of component.members) members.set(member.activity, component);
    index.set(component.family, members);
  }

  return index;
}

export function observationComponents<T extends { activity: ActivityInterface }>(items: readonly T[], family: string,
  read: (item: T) => EventObservationMember, applied = false, event?: EventInterface, includeSingles = false): EventObservationComponent[] {
  const byActivity = new Map(items.map(item => [item.activity, item]));
  const grouped = new Set<ActivityInterface>();

  const components = overlappingEventLegs(items.map(item => item.activity), true, applied).flatMap(group => {
    const component = { family, members: group.map(leg => read(byActivity.get(leg.activity)!)), offsets: group.map(leg => leg.offset), windows: group.map(leg => leg.elapsed) };

    for (const leg of group) grouped.add(leg.activity);

    return supportComponents(component, includeSingles ? [] : ownedComponents(component, event), includeSingles);
  });

  if (includeSingles) for (const item of items) {
    if (grouped.has(item.activity)) continue;
    const member = read(item);

    components.push({ family, members: [member], offsets: [exactDecimal(0)], windows: [{ start: exactDecimal(member.recording.start), end: exactDecimal(member.recording.end) }] });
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

    if (compareExactDecimals(window.start, latest.end) <= 0) parents[root(window.leg)] = root(latest.leg);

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
  const members = proof.members.map(member => JSON.stringify([member.basis, member.fingerprint, member.bounds?.start, member.bounds?.end])).sort();

  for (const member of members) hash.add('member', member);

  return hash.digest('observation-overlap-v1');
}

function matching(component: EventObservationComponent, proof: StoredOverlap): boolean {
  if (proof.family !== component.family || proof.members.length !== component.members.length) return false;
  const members = new Map(proof.members.map(member => [member.activity, member]));

  return component.members.every(member => {
    const saved = members.get(member.activity);

    return !!saved && saved.basis === member.basis && validObservedBounds(member, saved.bounds, saved.fingerprint) &&
      (member.fingerprint !== undefined ? saved.fingerprint === undefined || saved.fingerprint === member.fingerprint || saved.fingerprint === member.legacyFingerprint : !saved.owner || saved.owner === member.owner);
  });
}

function proofSubset(component: EventObservationComponent, proof: StoredOverlap, indices: ReadonlyMap<ActivityInterface, number>): OwnedComponent | undefined {
  const members = proof.members.map(member => indices.get(member.activity));

  const selected = members.filter(index => index !== undefined);

  if (selected.length !== members.length) return;

  return matching(subset(component, selected), proof) ? { proof, indices: selected } : undefined;
}

function ownedComponents(component: EventObservationComponent, event?: EventInterface): OwnedComponent[] {
  const activities = component.members.map(member => member.activity);

  return matchingComponents(component, retainedProofs(activities, event, component.family));
}

/** Bounds belong to the actual contributor and can survive a smaller group. */
function boundedMemberProofs(family: string, members: readonly StoredOverlap['members'][number][]): StoredOverlap[] {
  return members.flatMap(member => {
    if (!member.bounds || !member.individual) return [];
    const singleton: StoredOverlap = { family, members: [member], result: member.individual };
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

  for (const proof of proofs) {
    const owned = proofSubset(component, proof, indices);

    if (!owned && proof.members.length > 1) fallback.push(...boundedMemberProofs(proof.family, proof.members));
    else accept(owned);
  }

  for (const proof of fallback) accept(proofSubset(component, proof, indices));

  return result;
}

/** Counted observations alone require this reconciliation. Disjoint fields and
 * independent timer estimates retain their existing accumulation rules. */
export function reconcileObservationContributions<T extends { activity: ActivityInterface; integral: Integral }>(items: readonly T[], family: string,
  read: (item: T) => EventObservationMember, event?: EventInterface): Integral[] | null {
  const components = observationComponents(items, family, read, false, event), grouped = new Set<ActivityInterface>();
  const result: Integral[] = [];

  for (const component of components) {
    const resolution = reconcile(component), live = resolution.result, saved = component.proof?.result;
    const integral = live === undefined || live && saved && agreesWithMaximum(resolution, saved) !== false ? saved : live;

    if (!integral) return null;

    if (integral.denominator === component.members.reduce((total, member) => total + member.integral.denominator, 0)) {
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
      const associations = family === undefined ? membership.values() : [membership.get(family) ?? []];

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
    if (members.length === proof.memberCount) complete.push({ family: proof.family, result: proof.result, reconciledFingerprint: proof.reconciledFingerprint, associationFingerprint: proof.associationFingerprint, members });
    else individual.push(...boundedMemberProofs(proof.family, members));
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
    const { family, members, result, reconciledFingerprint } = evidence;
    const proof = { family, memberCount: members.length, result, reconciledFingerprint, associationFingerprint: associationFingerprint(evidence) };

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

    return !member.points && original?.basis === member.basis ? original : member;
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

  if (input !== undefined) {
    requireJSONArray(input, components.reduce((total, component) => total + component.members.length, 0));

    for (const wire of input) {
      requireJSONRecord(wire);
      requireJSONArray(wire.members, activities.length);

      const members = wire.members.map(member => {
        requireJSONRecord(member);
        requireJSONIndex(member.activity, activities.length);

        if (String(member.basis) !== member.basis || !/^observation-basis-v1:[0-9a-f]{16}$/.test(member.basis) || member.fingerprint !== undefined &&
          (String(member.fingerprint) !== member.fingerprint || !/^observations-v[12]:[0-9a-f]{16}$/.test(member.fingerprint))) throw new RangeError('Invalid native observation contributor');

        if (member.bounds !== undefined) requireJSONRecord(member.bounds);

        return { activity: activities[member.activity], basis: member.basis, fingerprint: member.fingerprint, bounds: member.bounds && { start: member.bounds.start, end: member.bounds.end } };
      });

      if (wire.reconciledFingerprint !== undefined && (String(wire.reconciledFingerprint) !== wire.reconciledFingerprint || !/^observations-v2:[0-9a-f]{16}$/.test(wire.reconciledFingerprint))) throw new RangeError('Invalid native observation overlap evidence');
      const proof: StoredOverlap = { family: wire.family, members, result: wire.result, reconciledFingerprint: wire.reconciledFingerprint, associationFingerprint: wire.associationFingerprint };
      const broad = index.get(wire.family)?.get(members[0]?.activity), match = broad && proofSubset(broad, proof, positions.get(broad)!);
      const claimed = seen.get(wire.family) ?? new Set<ActivityInterface>();

      if (!broad || !match || !members.some(member => member.fingerprint) || (members.length === 1 ? !members[0].bounds : !wire.associationFingerprint && members.some(member => member.bounds)) ||
        new Set(members.map(member => member.activity)).size !== members.length || members.some(member => claimed.has(member.activity)))
        throw new RangeError('Invalid native observation overlap association');

      for (const member of members) claimed.add(member.activity);
      seen.set(wire.family, claimed);
      const component = subset(broad, match.indices), available = availableComponent(component, captured);

      if (!matching(available, proof)) throw new RangeError('Invalid native observation overlap association');

      if (proof.result !== null) requireJSONRecord(proof.result);

      if (wire.associationFingerprint !== undefined && (String(wire.associationFingerprint) !== wire.associationFingerprint ||
        wire.associationFingerprint !== associationFingerprint(proof))) throw new RangeError('Invalid native observation overlap evidence');

      if (members.length === 1 && (!proof.result || !sameIntegral(component.members[0].integral, proof.result))) throw new RangeError('Invalid native observation overlap evidence');
      validateOverlapResult(available, proof);

      if (component.members.some(member => !member.points)) {
        const owners = new Map(component.members.map(member => [member.activity, member]));

        proofs.push({ ...proof, members: members.map(member => ({ ...member, owner: owners.get(member.activity)?.owner, individual: member.bounds ? owners.get(member.activity)?.integral : undefined })),
          result: wire.result && { numerator: wire.result.numerator, denominator: wire.result.denominator } });
      }
    }
  }

  const admitted = indexComponents(proofs);

  for (const component of components) {
    if (component.members.length < 2 || component.members.every(member => member.points)) continue;
    const available = availableComponent(component, captured);
    const current = new Map(component.members.map(member => [member.activity, member]));
    const previous = admitted.get(component.family);

    const candidates = new Set(available.members.flatMap(member => {
      const proof = previous?.get(member.activity);

      return proof ? [proof] : [];
    }));

    const established = matchingComponents(available, candidates);
    const associated = new Set(established.flatMap(group => group.proof.members.map(member => member.activity)));

    // Reconcile newly available contributors independently of established
    // subgroups. Their own evidence survives even if the larger event is
    // unresolved. Keep eligible bounds only where an earlier subgroup makes
    // the distinction necessary after selection.
    const unassociated = available.members.flatMap((member, index) => associated.has(member.activity) ? [] : [index]);

    if (!unassociated.length) continue;

    for (const group of supportComponents(subset(available, unassociated), [], true, established.length > 0)) {
      const omitted = group.members.filter(member => !current.get(member.activity)?.points);

      if (!omitted.length) continue;
      const { result, fingerprint } = reconcile(group, true);

      if (group.members.length > 1 && result !== undefined && group.members.some(member => member.fingerprint)) {
        proofs.push({ family: group.family, result, reconciledFingerprint: fingerprint, members: group.members.map(member => ({ activity: member.activity, basis: member.basis, fingerprint: member.fingerprint,
          bounds: established.length && member.fingerprint ? member.observedBounds : undefined, individual: established.length && member.fingerprint && member.observedBounds ? member.integral : undefined, owner: current.get(member.activity)?.owner })) });
      } else if (established.length) {
        for (const member of omitted) {
          if (!member.fingerprint || !member.observedBounds) continue;
          proofs.push({ family: group.family, result: member.integral, members: [{ activity: member.activity, basis: member.basis, fingerprint: member.fingerprint, bounds: member.observedBounds, individual: member.integral, owner: current.get(member.activity)?.owner }] });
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

  const result = [...candidates].flatMap(([component, proofs]) => matchingComponents(component, proofs).flatMap(({ proof, indices: members }) => members.some(index => !component.members[index].points) ?
    [{ family: proof.family, result: proof.result && { ...proof.result }, associationFingerprint: proof.associationFingerprint, ...(proof.reconciledFingerprint && { reconciledFingerprint: proof.reconciledFingerprint }),
      members: proof.members.map(member => ({ basis: member.basis, ...(member.fingerprint && { fingerprint: member.fingerprint }), ...(member.bounds && { bounds: { ...member.bounds } }), activity: indices.get(member.activity)! })) }] : []));

  return result.length ? result : undefined;
}
