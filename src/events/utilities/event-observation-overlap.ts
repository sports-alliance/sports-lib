import type { ActivityInterface } from '../../activities/activity.interface';
import { activityEventParents } from '../../activities/activity-editing';
import type { pendingAggregationSupport } from '../../activities/activity-calculation-timing';
import { journalWeakMap, sharedWeakMap } from '../../streams/recording-edits';
import { compareExactDecimals, exactDecimal } from '../../streams/recording-clock';
import { MAX_JSON_STREAM_VALUES, requireJSONArray, requireJSONIndex, requireJSONRecord } from '../../streams/recording-json';
import type { RecordingWindow } from '../../streams/recording-transform';
import type { EventInterface } from '../event.interface';
import type { EventObservationOverlapJSON } from '../event.json.interface';
import { combineIntegrals, copyEventExactIntegral, exactTerms, requireRetainableIntervalTerms, sameIntegral, type Integral } from './aggregation-integrals';
import type { EventAggregationInspection } from './event-aggregation-inspection';
import { CapacityFingerprint } from './capacity-fingerprint';
import { groupOverlappingLegs, overlappingEventLegs, type EventTotalSupport } from './event-recording-timing';

import { invalidObservationEvidence, invalidIntervalEvidence, hasOriginalSupport, relatedOverlapFamilies, retainedIntervalGaps, subset, supportComponents, validIntervalGaps, type OwnedComponent, type ObservationAssociation, type EventObservationComponent, type EventObservationMember, type StoredOverlap, type OverlapWeighting } from './event-measurement-overlap-support';
import { agreesWithMaximum, reconcile, validObservedBounds, validateOverlapResult } from './event-observation-reconciliation';
import { completeIntervalProjection, incrementFingerprintContent, matchesHistoricalIncrementFingerprint, projectIncrementTotal, reconcileIntervals, validIntervalBounds, validateIntervalResult } from './event-interval-reconciliation';

type RelatedProofMember = { proof: StoredOverlap; member: StoredOverlap['members'][number]; order: number };

export interface MeasurementOverlapPlacement {
  groups: ReturnType<typeof overlappingEventLegs>;
  reportedWindows?: ReadonlyMap<ActivityInterface, readonly RecordingWindow[]>;
  priorReported?: EventTotalSupport['priorReported'];
  unplaced?: ReadonlySet<ActivityInterface>;
  inspection?: EventAggregationInspection;
  /** The current request's pending eligibility, shared by live aggregation families. */
  readPending?: typeof pendingAggregationSupport;
  /** Request-local validated general speed associations for actual pace members. */
  relatedProofs?: Map<ActivityInterface, RelatedProofMember>;
}

/** Reported contributions on a held Date edit use both possible windows. */
function estimatedOverlapPlacement<T extends { activity: ActivityInterface }>(items: readonly T[], estimated: (item: T) => boolean,
  placement?: MeasurementOverlapPlacement): MeasurementOverlapPlacement | null | undefined {
  if (items.length > 1 && items.some(item => estimated(item) && placement?.unplaced?.has(item.activity))) return null;
  const prior = placement?.priorReported;

  return prior && items.some(item => estimated(item) && prior.windows.has(item.activity)) ? { ...placement, groups: prior.groups } : placement;
}

/** An unplaceable contributor blocks the total. Inspection can still explain
 * independently placeable peers using the very same overlap resolution. */
export function reconcilePlaceableContributions<T extends { activity: ActivityInterface }>(items: readonly T[], estimated: (item: T) => boolean,
  placement: MeasurementOverlapPlacement | undefined, reconcile: (available: readonly T[], placed?: MeasurementOverlapPlacement) => Integral[] | null,
  onUnplaced?: () => void, prepareBlocked?: (available: readonly T[], placed?: MeasurementOverlapPlacement) => void): Integral[] | null {
  const placed = estimatedOverlapPlacement(items, estimated, placement);

  if (placed !== null) return reconcile(items, placed);

  if (placement?.inspection || prepareBlocked) {
    const available = items.filter(item => !estimated(item) || !placement?.unplaced?.has(item.activity));
    const located = estimatedOverlapPlacement(available, estimated, placement) ?? undefined;

    if (placement?.inspection) {
      onUnplaced?.();
      reconcile(available, located);
    } else prepareBlocked?.(available, located);
  }

  return null;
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
  read: (item: T) => EventObservationMember, applied = false, event?: EventInterface, includeSingles = false, weighting?: OverlapWeighting, placement?: MeasurementOverlapPlacement, includeUngrouped?: (activity: ActivityInterface) => boolean): EventObservationComponent[] {
  const byActivity = new Map(items.map(item => [item.activity, item]));
  const grouped = new Set<ActivityInterface>();

  const groups = placement ? placement.groups.flatMap(group => groupOverlappingLegs(group.filter(leg => byActivity.has(leg.activity) && (weighting === undefined || (leg.windows ? leg.windows.some(window => compareExactDecimals(window.start, window.end) < 0) : compareExactDecimals(leg.elapsed.start, leg.elapsed.end) < 0))), weighting === undefined)) :
    overlappingEventLegs(items.map(item => item.activity), weighting === undefined, applied);

  const components = groups.flatMap(group => {
    const component = { family, weighting, members: group.map(leg => read(byActivity.get(leg.activity)!)), offsets: group.map(leg => leg.offset), windows: group.map(leg => leg.elapsed) };

    for (const leg of group) grouped.add(leg.activity);

    const related = placement?.relatedProofs, general = related && relatedOverlapFamilies(family)[0] === family;
    const established = includeSingles ? [] : ownedComponents(component, event, general ? undefined : related);

    if (related && general) for (const { proof } of established) {
      if (!proof.result) continue;
      const indexed = { ...proof, completeContributionCount: proof.completeContributionCount ?? distinctCompleteContributions(proof.weighting, proof.members) };

      proof.members.forEach((member, order) => related.set(member.activity, { proof: indexed, member, order }));
    }

    return supportComponents(component, established, includeSingles, undefined, established.length > 0 || !includeSingles && weighting !== undefined);
  });

  if (includeSingles) for (const item of items) {
    if (grouped.has(item.activity) || includeUngrouped && !includeUngrouped(item.activity)) continue;
    const member = read(item);

    components.push({ family, weighting, members: [member], offsets: [exactDecimal(0)], windows: [{ start: exactDecimal(member.recording.start), end: exactDecimal(member.recording.end) }] });
  }

  return components;
}

/** Repartition only the pending clock groups that can contain a reported peer. */
export function pendingReportedOverlapPeers(groups: ReturnType<typeof groupOverlappingLegs>, reported: ReadonlySet<ActivityInterface> | undefined,
  eligible: readonly { activity: ActivityInterface }[]): ReadonlySet<ActivityInterface> | undefined {
  if (!groups.length || !reported?.size || !eligible.length) return;
  const contributors = new Set([...eligible.map(item => item.activity), ...reported]);
  let peers: Set<ActivityInterface> | undefined;

  for (const group of groups) {
    if (!group.some(leg => reported.has(leg.activity))) continue;

    for (const related of groupOverlappingLegs(group.filter(leg => contributors.has(leg.activity)), true)) {
      if (!related.some(leg => reported.has(leg.activity))) continue;
      peers ??= new Set();

      for (const { activity } of related) peers.add(activity);
    }
  }

  return peers;
}

/** An interval singleton can retain its original support alongside a pending report. */
export function retainPendingOverlapSingletons(components: readonly EventObservationComponent[], peers?: ReadonlySet<ActivityInterface>): void {
  if (!peers?.size) return;

  for (const component of components) if (component.weighting && component.members.length === 1 && peers.has(component.members[0].activity))
    component.retainSingleton = true;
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

  const members = proof.members.map(member => JSON.stringify([member.basis, member.fingerprint, member.bounds?.start, member.bounds?.end,
    ...(member.coversUnion ? [true] : []), ...(member.gaps ? [member.gaps.map(gap => [gap.start, gap.end])] : [])])).sort();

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

    return !!saved && saved.basis === member.basis && validBounds(member, saved.bounds, saved.fingerprint) && (!saved.gaps || validIntervalGaps(member, saved.bounds, saved.gaps)) &&
      (member.fingerprint !== undefined ? saved.fingerprint === undefined || saved.fingerprint === member.fingerprint || saved.fingerprint === member.legacyFingerprint ||
        component.weighting === 'increment-total' && matchesHistoricalIncrementFingerprint(member, saved.fingerprint) : !saved.owner || saved.owner === member.owner);
  });
}

function proofSubset(component: EventObservationComponent, proof: StoredOverlap, indices: ReadonlyMap<ActivityInterface, number>, equivalent = false): OwnedComponent | undefined {
  const members = proof.members.map(member => indices.get(member.activity));

  const selected = members.filter(index => index !== undefined);

  if (selected.length !== members.length) return;

  return matching(subset(component, selected), proof, equivalent) ? { proof, indices: selected } : undefined;
}

/** Select actual member associations before projecting a related scope. */
function scopedProofs(activities: readonly ActivityInterface[], indexes: readonly ReadonlyMap<ActivityInterface, RelatedProofMember>[], family: string): StoredOverlap[] {
  const candidates = new Map<StoredOverlap, RelatedProofMember[]>();

  for (const activity of activities) for (const index of indexes) {
    const association = index.get(activity);

    if (!association) continue;
    const members = candidates.get(association.proof) ?? [];

    members.push(association);
    candidates.set(association.proof, members);
  }

  // A direct proof keeps its complete membership for validation. A related
  // proof supplies only the scope's actual attached members, in proof order.
  return [...candidates].map(([proof, associations]) => proof.family === family || associations.length === proof.members.length ? proof : { ...proof,
    members: associations.sort((a, b) => a.order - b.order).map(association => association.member), partial: true });
}

function ownedComponents(component: EventObservationComponent, event?: EventInterface, related?: ReadonlyMap<ActivityInterface, RelatedProofMember>): OwnedComponent[] {
  const activities = component.members.map(member => member.activity), proofs = retainedProofs(activities, event, component.family);

  if (related?.size) proofs.push(...scopedProofs(activities, [related], component.family));

  return matchingComponents(component, proofs);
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

/** Identical original support can establish a smaller group after selection.
 * Complete nonnegative increments also permit an established covering member. */
function reducedIntervalProofs(proof: StoredOverlap, singles: readonly StoredOverlap[]): StoredOverlap[] {
  const members = singles.flatMap(single => single.members);
  const groups = new Map<string, StoredOverlap['members']>();
  const increment = proof.weighting === 'increment-total';

  for (const member of members) {
    if (!member.fingerprint) continue;
    const fingerprint = increment ? incrementFingerprintContent(member.fingerprint) : member.fingerprint, group = groups.get(fingerprint) ?? [];

    group.push(increment ? { ...member, coversUnion: true } : member);
    groups.set(fingerprint, group);
  }

  const reduced = (group: StoredOverlap['members'], result: Integral): StoredOverlap => {
    const output: StoredOverlap = { family: proof.family, weighting: proof.weighting, result, members: group };
    output.associationFingerprint = associationFingerprint(output);

    return output;
  };

  if (increment && groups.size > 1 && proof.result && members.some(member => member.coversUnion)) {
    const result = projectIncrementTotal(members.map(member => member.individual!), exactTerms(proof.result).numerator);

    if (result && sameIntegral(result, proof.result)) return [reduced(members, result)];
  }

  return [...groups.values()].flatMap(group => {
    const projection = group.length > 1 ? completeIntervalProjection(proof.weighting, group.map(member => member.individual!)) : undefined;

    return projection ? [reduced(group, projection)] : [];
  });
}

/** Complete measurement identities and their admitted individual projections
 * can establish that removing a repeated contributor leaves the same support. */
function distinctCompleteContributions(weighting: OverlapWeighting, members: readonly StoredOverlap['members'][number][]): number | undefined {
  const groups = new Map<string, Integral>();

  for (const member of members) {
    const { fingerprint, individual } = member;

    if (!fingerprint || !individual || (weighting ? !member.bounds : !fingerprint.startsWith('observations-v2:'))) return;
    const previous = groups.get(fingerprint);
    const projection = previous ? completeIntervalProjection(weighting, [previous, individual]) : individual;

    if (!projection) return;
    groups.set(fingerprint, projection);
  }

  return groups.size;
}

/** A surviving representative of every established effort retains its
 * validated union. For a complete rolling cover, use its current admitted
 * projection if the original projected duplicate has been removed. If all
 * surviving counts are additive, use their current compensated projection. */
function remainingCompleteProof(proof: StoredOverlap): StoredOverlap | undefined {
  const count = proof.completeContributionCount;

  if (!count || !proof.result || proof.members.length === 1 && !proof.members[0].bounds ||
    distinctCompleteContributions(proof.weighting, proof.members) !== count) return;
  let result = proof.result;

  if (count === 1 && proof.weighting) result = completeIntervalProjection(proof.weighting, proof.members.map(member => member.individual!))!;
  else if (proof.weighting === 'rolling-window-fourth-power') {
    const covering = proof.members.filter(member => member.individual!.denominator === result.denominator);

    if (covering.length) {
      covering.sort((a, b) => a.fingerprint!.localeCompare(b.fingerprint!) || a.individual!.numerator - b.individual!.numerator);
      result = covering[0].individual!;
    }
  }

  if (!proof.weighting || proof.weighting === 'rolling-window-fourth-power') {
    const integrals = proof.members.map(member => member.individual!);
    const total = integrals.reduce((sum, integral) => sum + integral.denominator, 0);

    if (total === result.denominator) {
      const combined = combineIntegrals(integrals);

      if (!combined) return;
      result = combined;
    }
  }

  const remaining: StoredOverlap = { ...proof, result, partial: undefined };
  remaining.associationFingerprint = associationFingerprint(remaining);

  return remaining;
}

type MatchedComponent = OwnedComponent & { extensionOf?: StoredOverlap };

/** An attached original can join a validated union only when its entire
 * positioned measurement agrees with an already represented contribution. */
function extendCompleteProofs(component: EventObservationComponent, groups: MatchedComponent[], claimed: Set<number>): void {
  const { weighting } = component;

  if (weighting !== 'measurement-integral' && weighting !== 'rolling-window-fourth-power' || !groups.length || claimed.size === component.members.length) return;
  const originals = new Map<string, number[]>();

  component.members.forEach((member, index) => {
    if (claimed.has(index) || !member.intervals || !member.observedBounds || !member.fingerprint) return;

    const indices = originals.get(member.fingerprint) ?? [];

    indices.push(index);
    originals.set(member.fingerprint, indices);
  });

  for (const group of groups) {
    const { proof } = group;
    const count = proof.result && distinctCompleteContributions(weighting, proof.members);

    if (!count) continue;
    const members = proof.members.slice(), indices = group.indices.slice();
    const admitted = new Map(proof.members.map(member => [member.fingerprint!, member.individual!]));

    for (const [fingerprint, individual] of admitted) for (const index of originals.get(fingerprint) ?? []) {
      if (claimed.has(index)) continue;
      const member = component.members[index];

      if (!completeIntervalProjection(weighting, [individual, member.integral])) continue;
      members.push({ activity: member.activity, basis: member.basis, fingerprint, bounds: member.observedBounds,
        gaps: retainedIntervalGaps(member), individual: member.integral, owner: member.owner });
      indices.push(index);
      claimed.add(index);
    }

    if (members.length === proof.members.length) continue;
    const extended = remainingCompleteProof({ ...proof, members, completeContributionCount: count });

    if (!extended) {
      for (const index of indices.slice(group.indices.length)) claimed.delete(index);
      continue;
    }

    group.extensionOf = proof;
    group.proof = extended;
    group.indices = indices;
  }
}

function matchingComponents(component: EventObservationComponent, proofs: Iterable<StoredOverlap>): MatchedComponent[] {
  const claimed = new Set<number>(), result: MatchedComponent[] = [], fallback: StoredOverlap[] = [], singletons: OwnedComponent[] = [];
  const indices = new Map(component.members.map((member, index) => [member.activity, index]));
  const related = relatedOverlapFamilies(component.family).length > 1;

  const accept = (owned: OwnedComponent | undefined) => {
    if (!owned || owned.indices.some(index => claimed.has(index))) return;
    result.push(owned);

    for (const index of owned.indices) claimed.add(index);
  };

  const consider = (owned: OwnedComponent | undefined) => {
    if (owned && related && owned.indices.length === 1) singletons.push(owned);
    else accept(owned);
  };

  const ordered = related ? [...proofs].sort((a, b) => b.members.length - a.members.length || Number(b.family === component.family) - Number(a.family === component.family)) : proofs;

  for (const proof of ordered) {
    const remaining = proof.partial ? remainingCompleteProof(proof) : proof;
    const owned = remaining && proofSubset(component, remaining, indices, true);

    if (!owned && (proof.partial || proof.members.length > 1)) {
      const singles = boundedMemberProofs(proof.family, proof.members, proof.weighting);

      if (proof.weighting) fallback.push(...reducedIntervalProofs(proof, singles.filter(single => proofSubset(component, single, indices, true))));
      fallback.push(...singles);
    } else consider(owned);
  }

  for (const proof of fallback) consider(proofSubset(component, proof, indices, true));

  // A bounded singleton must not prevent a more complete related proof from
  // using an original that genuinely matches its represented measurements.
  for (const singleton of singletons) if (!hasOriginalSupport(component.members[singleton.indices[0]])) accept(singleton);
  extendCompleteProofs(component, result, claimed);

  for (const singleton of singletons) accept(singleton);

  return result;
}

/** Reconcile only the overlapping eligible contributors for this field.
 * Disjoint contributions retain their original unrounded terms. */
export function reconcileObservationContributions<T extends { activity: ActivityInterface; integral: Integral }>(items: readonly T[], family: string,
  read: (item: T) => EventObservationMember, event?: EventInterface, weighting?: OverlapWeighting, placement?: MeasurementOverlapPlacement,
  resolveComponent?: (component: EventObservationComponent) => Integral[] | null | undefined): Integral[] | null {
  const components = observationComponents(items, family, read, false, event, false, weighting, placement), grouped = new Set<ActivityInterface>();
  const result: Integral[] = [];
  let unresolved = false;

  for (const component of components) {
    const terms = resolveComponent?.(component);

    const reconciled = terms === undefined ? reconcileObservationComponent(component, placement?.inspection?.overlap) : terms;

    if (!reconciled) {
      if (!placement?.inspection) return null;
      unresolved = true;
      continue;
    }

    for (const term of reconciled) result.push(term);

    for (const member of component.members) grouped.add(member.activity);
  }

  return unresolved ? null : result.concat(items.flatMap(item => grouped.has(item.activity) ? [] : [item.integral]));
}

/** Apply the same validated component result for a dependent summary. */
export function reconcileObservationComponent(component: EventObservationComponent, inspect?: EventAggregationInspection['overlap']): Integral[] | null {
  const { weighting } = component;
  let integral: Integral | null | undefined, independent: boolean, repeated = false;

  if (weighting) {
    const resolution = reconcileIntervals(component), saved = component.proof?.result;
    const resolved = weighting === 'increment-total' && resolution.result !== undefined;
    integral = resolution.result === null || resolved ? resolution.result : component.members.some(member => !member.intervals) && saved !== undefined ? saved : resolution.result;
    independent = weighting !== 'increment-total' && resolution.result !== undefined && !resolution.duplicate;
    repeated = resolution.duplicate;
  } else {
    const resolution = reconcile(component), live = resolution.result, saved = component.proof?.result;
    integral = live === undefined || live && saved && agreesWithMaximum(resolution, saved) !== false ? saved : live;
    independent = integral?.denominator === component.members.reduce((total, member) => total + member.integral.denominator, 0);
    repeated = !!integral && !independent;
  }

  if (!integral) {
    inspect?.(component, integral === null ? 'conflict' : 'unresolved', null);

    return null;
  }

  const terms = independent ? component.members.map(member => member.integral) : [integral];
  inspect?.(component, 'resolved', terms, repeated);

  return terms;
}

export function hasRetainedObservationMembers(activities: readonly ActivityInterface[], event?: EventInterface): boolean {
  if (!event) return activities.some(activity => activityEventParents(activity).some(parent => retained.get(parent)?.has(activity)));
  const membership = retained.get(event);

  return !!membership && activities.some(activity => membership.has(activity));
}

export function hasRetainedObservationOverlaps(event: EventInterface): boolean {
  return retained.has(event) && hasRetainedObservationMembers(event.getActivities(), event);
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
    if (members.length === proof.memberCount) complete.push({ ...proof, members });
    else if (proof.weighting || proof.completeContributionCount !== undefined) complete.push({ ...proof, members, partial: true });
    else individual.push(...boundedMemberProofs(proof.family, members, proof.weighting));
  }

  return complete.concat(individual);
}

/** Resolve admission, wire indices and retained contributors in their original
 * order after child serialization. Public event getters can return a new order. */
export function retainedObservationMembership(event: EventInterface) {
  if (!hasRetainedObservationOverlaps(event)) return;
  const activities = event.getActivities();
  const membership = retained.get(event);
  const contributors = new Set(event.getActivities().filter(activity => membership?.has(activity)));

  return { activities, contributors };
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
    const distinct = result && weighting !== 'increment-total' ? distinctCompleteContributions(weighting, members) : undefined;

    const proof = { family, weighting, memberCount: members.length, result, reconciledFingerprint, associationFingerprint: associationFingerprint(evidence),
      ...(distinct !== undefined && distinct < members.length && { completeContributionCount: distinct }) };

    for (const { activity, ...association } of members) {
      // Only a bounded singleton or a repeated complete observation needs
      // its individual projection on the retained weak association.
      if (!association.bounds && proof.completeContributionCount === undefined) delete association.individual;
      attachMember(membership, activity, { proof, association });
    }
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
  const proofs = new Set<StoredOverlap>();
  const seen = new Map<string, Set<ActivityInterface>>();
  const index = indexComponents(components);
  const positions = new Map(components.map(component => [component, new Map(component.members.map((member, index) => [member.activity, index]))]));

  const admitted: ComponentIndex<RelatedProofMember> = new Map();

  const remember = (proof: StoredOverlap) => {
    if (proof.weighting) requireRetainableIntervalTerms(proof.result);

    for (const member of proof.members) if (member.gaps) requireJSONArray(member.gaps, MAX_JSON_STREAM_VALUES);
    proofs.add(proof);
    const members = admitted.get(proof.family) ?? new Map<ActivityInterface, RelatedProofMember>();

    if (proof.result && relatedOverlapFamilies(proof.family).length > 1) proof.completeContributionCount ??= distinctCompleteContributions(proof.weighting, proof.members);
    proof.members.forEach((member, order) => members.set(member.activity, { proof, member, order }));
    admitted.set(proof.family, members);
  };

  if (input !== undefined) {
    requireJSONArray(input, components.reduce((total, component) => total + component.members.length, 0));

    for (const wire of input) {
      requireJSONRecord(wire);
      requireJSONArray(wire.members, activities.length);
      const weighting = wire.weighting;

      if (weighting !== undefined && weighting !== 'measurement-integral' && weighting !== 'increment-total' && weighting !== 'rolling-window-fourth-power' || weighting && (!wire.associationFingerprint || wire.reconciledFingerprint !== undefined))
        invalidIntervalEvidence();

      const fingerprintPattern = weighting === 'increment-total' ? /^intervals-v1:[0-9a-f]{16}(?::(?:0|[1-9]\d{0,15}))?$/ :
        weighting ? /^intervals-v1:[0-9a-f]{16}$/ : /^observations-v[12]:[0-9a-f]{16}$/;

      const members = wire.members.map(member => {
        requireJSONRecord(member);
        requireJSONIndex(member.activity, activities.length);

        if (String(member.basis) !== member.basis || !/^observation-basis-v1:[0-9a-f]{16}$/.test(member.basis) || member.fingerprint !== undefined &&
          (String(member.fingerprint) !== member.fingerprint || !fingerprintPattern.test(member.fingerprint))) throw new RangeError('Invalid native observation contributor');

        const revision = weighting === 'increment-total' && member.fingerprint?.split(':')[2];

        if (revision && !Number.isSafeInteger(Number(revision))) invalidIntervalEvidence();

        if (member.bounds !== undefined) requireJSONRecord(member.bounds);

        const gaps = member.gaps;

        if (gaps !== undefined) {
          if (!weighting || !member.fingerprint || !member.bounds) invalidIntervalEvidence();
          requireJSONArray(gaps, MAX_JSON_STREAM_VALUES);

          for (const gap of gaps) requireJSONRecord(gap);
        }

        if (member.coversUnion !== undefined && (weighting !== 'increment-total' || member.coversUnion !== true || !member.fingerprint || !member.bounds)) throw new RangeError('Invalid native increment contributor');

        return { activity: activities[member.activity], basis: member.basis, fingerprint: member.fingerprint, bounds: member.bounds && { start: member.bounds.start, end: member.bounds.end },
          ...(member.coversUnion && { coversUnion: member.coversUnion }), ...(gaps && { gaps: gaps.map(gap => ({ start: gap.start, end: gap.end })) }) };
      });

      if (wire.reconciledFingerprint !== undefined && (String(wire.reconciledFingerprint) !== wire.reconciledFingerprint || !/^observations-v2:[0-9a-f]{16}$/.test(wire.reconciledFingerprint))) invalidObservationEvidence();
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
        wire.associationFingerprint !== associationFingerprint(proof))) invalidObservationEvidence();

      if (members.length === 1 && (!proof.result || !sameIntegral(component.members[0].integral, proof.result))) invalidObservationEvidence();

      if (weighting) validateIntervalResult(available, proof);
      else validateOverlapResult(available, proof);

      for (const family of relatedOverlapFamilies(proof.family)) {
        const previous = admitted.get(family)?.get(members[0].activity)?.proof;

        if (previous && family !== proof.family && matching(available, previous, true) && (previous.result === null || proof.result === null ? previous.result !== proof.result : !sameIntegral(previous.result, proof.result)))
          throw new RangeError('Conflicting native speed overlap evidence');
      }

      if (component.members.some(member => !hasOriginalSupport(member))) {
        const owners = new Map(component.members.map(member => [member.activity, member]));
        const originals = new Map(available.members.map(member => [member.activity, member]));

        remember({ ...proof, members: members.map(member => ({ ...member, gaps: member.bounds ? retainedIntervalGaps(originals.get(member.activity)!) ?? member.gaps : undefined,
          owner: owners.get(member.activity)?.owner, individual: member.fingerprint ? owners.get(member.activity)?.integral : undefined })),
          result: proof.result && { numerator: proof.result.numerator, denominator: proof.result.denominator, ...(proof.result.exact && { exact: proof.result.exact }) } });
      }
    }
  }

  for (const component of components) {
    if (component.members.length < 2 && !component.retainSingleton || component.members.every(hasOriginalSupport)) continue;
    const available = availableComponent(component, captured);
    const current = new Map(component.members.map(member => [member.activity, member]));

    if (component.weighting) {
      available.members = available.members.map(member => {
        const gaps = retainedIntervalGaps(member);

        return gaps ? { ...member, gaps } : member;
      });
    }

    const indexes = relatedOverlapFamilies(component.family).flatMap(family => {
      const index = admitted.get(family);

      return index ? [index] : [];
    });

    const missing = new Set(available.members.filter(member => !hasOriginalSupport(member)).map(member => member.activity));

    // Complete original scope support can still establish a fresh integral.
    const candidates = scopedProofs(available.members.map(member => member.activity), indexes, component.family)
      .filter(proof => !proof.partial || proof.members.some(member => missing.has(member.activity)));

    const established = matchingComponents(available, candidates);

    for (const { proof, extensionOf } of established) {
      if (!extensionOf || !proof.members.some(member => !hasOriginalSupport(current.get(member.activity)!))) continue;

      if (proof.family === component.family) proofs.delete(extensionOf);
      remember({ ...proof, family: component.family, members: proof.members.map(member => ({ ...member, owner: current.get(member.activity)?.owner })) });
    }

    const associated = new Set(established.flatMap(group => group.proof.members.map(member => member.activity)));

    // Reconcile newly available contributors independently of established
    // subgroups. Their own evidence survives even if the larger event is
    // unresolved. Keep eligible bounds only where an earlier subgroup makes
    // the distinction necessary after selection.
    const unassociated = available.members.flatMap((member, index) => associated.has(member.activity) ? [] : [index]);

    if (!unassociated.length) continue;

    const rememberGroup = (group: EventObservationComponent, resolution = group.weighting ? reconcileIntervals(group) : undefined) => {
      const omitted = group.members.filter(member => !hasOriginalSupport(current.get(member.activity)!));

      if (!omitted.length) return;
      const { result, fingerprint } = resolution ? { ...resolution, fingerprint: undefined } : reconcile(group, true);

      if (group.members.length > 1 && result !== undefined && group.members.some(member => member.fingerprint)) {
        remember({ family: group.family, weighting: group.weighting, result, reconciledFingerprint: fingerprint, members: group.members.map(member => ({ activity: member.activity, basis: member.basis, fingerprint: member.fingerprint,
          bounds: (established.length || group.weighting) && member.fingerprint ? member.observedBounds : undefined, gaps: member.gaps,
          ...(result && resolution?.covering?.has(member.activity) && { coversUnion: true as const }), individual: member.fingerprint ? member.integral : undefined, owner: current.get(member.activity)?.owner })) });
      } else if (established.length || group.weighting) {
        for (const member of omitted) {
          if (!member.fingerprint || !member.observedBounds) continue;
          remember({ family: group.family, weighting: group.weighting, result: member.integral, members: [{ activity: member.activity, basis: member.basis, fingerprint: member.fingerprint, bounds: member.observedBounds, gaps: member.gaps, individual: member.integral, owner: current.get(member.activity)?.owner }] });
        }
      }
    };

    for (const group of supportComponents(subset(available, unassociated), [], true, !!component.weighting || established.length > 0)) {
      if (group.members.every(member => hasOriginalSupport(current.get(member.activity)!))) continue;
      const resolution = group.weighting ? reconcileIntervals(group) : undefined;

      if (resolution && resolution.result === undefined) {
        const measured = group.members.flatMap((member, index) => member.intervals ? [index] : []);

        // An unknown overlapping report cannot erase the independently
        // reconciled originals that remain after removing that report.
        if (measured.length && measured.length < group.members.length) {
          for (const subgroup of supportComponents(subset(group, measured), [], true, true, true)) rememberGroup(subgroup);

          continue;
        }
      }

      rememberGroup(group, resolution);
    }
  }

  retainProofs(event, [...proofs]);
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
      members: proof.members.map(member => ({ basis: member.basis, ...(member.fingerprint && { fingerprint: member.fingerprint }), ...(member.bounds && { bounds: { ...member.bounds } }), ...(member.coversUnion && { coversUnion: member.coversUnion }), ...(member.gaps && { gaps: member.gaps.map(gap => ({ ...gap })) }), activity: indices.get(member.activity)! })) }] : []));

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
