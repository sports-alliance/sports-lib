import type { ActivityInterface } from '../../activities/activity.interface';
import { activityEventParents } from '../../activities/activity-editing';
import { sharedWeakMap } from '../../streams/recording-edits';
import { addExact, compareExactDecimals, exactDecimal, type ExactDecimal } from '../../streams/recording-clock';
import { requireJSONArray, requireJSONIndex, requireJSONRecord } from '../../streams/recording-json';
import type { RecordingWindow } from '../../streams/recording-transform';
import type { EventInterface } from '../event.interface';
import type { EventObservationOverlapJSON } from '../event.json.interface';
import { combineIntegrals, sameIntegral, type Integral } from './aggregation-integrals';
import { CapacityFingerprint } from './capacity-fingerprint';
import { CompensatedSum } from './compensated-sum';
import { overlappingEventLegs } from './event-recording-timing';

export interface EventObservationMember {
  activity: ActivityInterface;
  integral: Integral;
  basis: string;
  owner: object | undefined;
  support: readonly RecordingWindow[];
  fingerprint?: string;
  points?: readonly { time: number; value: number }[];
}

interface ObservationAssociation {
  basis: string;
  fingerprint?: string;
}

interface StoredOverlap {
  family: string;
  members: (ObservationAssociation & { activity: ActivityInterface; owner?: object })[];
  result: Integral | null;
}

export interface EventObservationComponent {
  family: string;
  members: EventObservationMember[];
  offsets: ExactDecimal[];
  windows: { start: ExactDecimal; end: ExactDecimal }[];
}

type ComponentIndex<T> = Map<string, Map<ActivityInterface, T>>;

const retained = sharedWeakMap<EventInterface, ComponentIndex<StoredOverlap>>('event-observation-overlap');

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
  read: (item: T) => EventObservationMember, applied = false): EventObservationComponent[] {
  const byActivity = new Map(items.map(item => [item.activity, item]));

  return overlappingEventLegs(items.map(item => item.activity), true, applied).flatMap(group => supportComponents({ family,
    members: group.map(leg => read(byActivity.get(leg.activity)!)), offsets: group.map(leg => leg.offset), windows: group.map(leg => leg.elapsed) }));
}

function possibleWindows(component: EventObservationComponent, leg: number) {
  const support = component.members[leg].support, offset = component.offsets[leg];

  // An original source can terminate at an active endpoint. A closed window
  // therefore bounds possible observations even when its exact source is omitted.
  return support.length ? support.map(window => ({ start: addExact(offset, exactDecimal(window.start)), end: addExact(offset, exactDecimal(window.end)) })) : [component.windows[leg]];
}

/** Each leg owns one indivisible count. Connect only intersecting possible
 * observation windows, including all sections of a leg that joins components. */
function supportComponents(component: EventObservationComponent): EventObservationComponent[] {
  const windows = component.members.flatMap((_, leg) => possibleWindows(component, leg).map(window => ({ ...window, leg })))
    .sort((a, b) => compareExactDecimals(a.start, b.start));

  const parents = component.members.map((_, index) => index);

  const root = (leg: number): number => {
    while (parents[leg] !== leg) {
      parents[leg] = parents[parents[leg]];
      leg = parents[leg];
    }

    return leg;
  };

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

  return [...groups.values()].flatMap(indices => indices.length > 1 ? [{ family: component.family,
    members: indices.map(index => component.members[index]), offsets: indices.map(index => component.offsets[index]), windows: indices.map(index => component.windows[index]) }] : []);
}

export function observationFingerprint(points: NonNullable<EventObservationMember['points']>): string {
  const hash = new CapacityFingerprint();

  for (const point of points.slice().sort((a, b) => a.time - b.time || a.value - b.value)) {
    hash.add('time', point.time);
    hash.add('value', point.value);
  }

  return hash.digest('observations-v1');
}

/** A larger coincident multiset can establish the multiplicity of a smaller
 * one only when it actually contains all of those readings. */
function contained(values: readonly number[], original: readonly number[]): boolean {
  let index = 0;

  for (const value of original) if (value === values[index]) index++;

  return index === values.length;
}

function reconcile(component: EventObservationComponent): Integral | null | undefined {
  const placed = component.members.flatMap((member, leg) => (member.points ?? []).map(point => ({
    time: addExact(component.offsets[leg], exactDecimal(point.time)), value: point.value, leg })));

  placed.sort((a, b) => compareExactDecimals(a.time, b.time) || a.leg - b.leg || a.value - b.value);

  const missing = component.members.flatMap((member, leg) => {
    if (member.points) return [];

    return possibleWindows(component, leg);
  })
    .sort((a, b) => compareExactDecimals(a.start, b.start));

  // An unlocated count cannot create a conflict when every available point
  // and every other unlocated window is provably outside its possible clock.
  if (missing.some((window, index) => index > 0 && compareExactDecimals(window.start, missing[index - 1].end) <= 0)) return undefined;
  let window = 0;

  for (const point of placed) {
    while (window < missing.length && compareExactDecimals(missing[window].end, point.time) < 0) window++;

    if (window < missing.length && compareExactDecimals(missing[window].start, point.time) <= 0) return undefined;
  }

  const sum = new CompensatedSum();
  let count = 0;

  for (let first = 0; first < placed.length;) {
    const time = placed[first].time, byLeg = new Map<number, number[]>();
    let end = first;

    while (end < placed.length && compareExactDecimals(placed[end].time, time) === 0) {
      const { leg, value } = placed[end++];
      const values = byLeg.get(leg) ?? [];

      values.push(value);
      byLeg.set(leg, values);
    }

    const readings = [...byLeg.values()].sort((a, b) => b.length - a.length);
    const largest = readings[0];

    if (!readings.every(values => contained(values, largest))) return null;

    for (const value of largest) sum.add(value);
    count += largest.length;
    first = end;
  }

  if (count === placed.length) return combineIntegrals(component.members.map(member => member.integral));
  const covering = component.members.filter(member => member.points && member.integral.denominator === count).sort((a, b) => a.integral.numerator - b.integral.numerator)[0];
  const reconciled = covering?.integral ?? (count && Number.isFinite(sum.value) ? { numerator: sum.value, denominator: count } : null);

  return reconciled && combineIntegrals([reconciled, ...component.members.filter(member => !member.points).map(member => member.integral)]);
}

function matching(component: EventObservationComponent, proof: StoredOverlap): boolean {
  if (proof.family !== component.family || proof.members.length !== component.members.length) return false;
  const members = new Map(proof.members.map(member => [member.activity, member]));

  return component.members.every(member => {
    const saved = members.get(member.activity);

    return !!saved && saved.basis === member.basis && (member.fingerprint !== undefined ? saved.fingerprint === undefined || saved.fingerprint === member.fingerprint : !saved.owner || saved.owner === member.owner);
  });
}

function storedResult(component: EventObservationComponent): StoredOverlap | undefined {
  for (const event of activityEventParents(component.members[0].activity)) {
    const proof = retained.get(event)?.get(component.family)?.get(component.members[0].activity);

    if (proof && matching(component, proof)) return proof;
  }
}

/** Counted observations alone require this reconciliation. Disjoint fields and
 * independent timer estimates retain their existing accumulation rules. */
export function reconcileObservationContributions<T extends { activity: ActivityInterface; integral: Integral }>(items: readonly T[], family: string,
  read: (item: T) => EventObservationMember): Integral[] | null {
  const components = observationComponents(items, family, read), grouped = new Set<ActivityInterface>();
  const result: Integral[] = [];

  for (const component of components) {
    const live = reconcile(component), integral = live === undefined ? storedResult(component)?.result : live;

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
  return !!retained.get(event)?.size;
}

function availableComponent(component: EventObservationComponent, captured: ReadonlyMap<ActivityInterface, ReadonlyMap<string, EventObservationMember>>): EventObservationComponent {
  return { ...component, members: component.members.map(member => {
    const original = captured.get(member.activity)?.get(component.family);

    return !member.points && original?.basis === member.basis ? original : member;
  }) };
}

function validateOverlapResult(component: EventObservationComponent, result: Integral | null): void {
  const live = reconcile(component);

  if (result !== null) {
    requireJSONRecord(result);
    const count = result.denominator, combined = combineIntegrals(component.members.map(member => member.integral));
    const covering = component.members.filter(member => member.integral.denominator === count);

    if (!combined || !Number.isFinite(result.numerator) || !Number.isSafeInteger(count) || count > combined.denominator ||
      component.members.some(member => member.integral.denominator > count) || result.exact !== undefined ||
      combined.denominator === count && !sameIntegral(combined, result) || covering.length && !covering.some(member => sameIntegral(member.integral, result)))
      throw new RangeError('Invalid native observation overlap evidence');
  }

  if (live !== undefined && (live === null || result === null ? live !== result : !sameIntegral(live, result))) throw new RangeError('Invalid native observation overlap evidence');
}

/** Validate incoming associations against the actual contributor objects and
 * any still available observations before accepting detached evidence. */
export function restoreObservationOverlaps(event: EventInterface, activities: readonly ActivityInterface[], components: readonly EventObservationComponent[],
  captured: ReadonlyMap<ActivityInterface, ReadonlyMap<string, EventObservationMember>>, input?: readonly EventObservationOverlapJSON[]): void {
  const proofs: StoredOverlap[] = [];
  const seen = new Set<EventObservationComponent>();
  const index = indexComponents(components);

  if (input !== undefined) {
    requireJSONArray(input, components.length);

    for (const wire of input) {
      requireJSONRecord(wire);
      requireJSONArray(wire.members, activities.length);

      const members = wire.members.map(member => {
        requireJSONRecord(member);
        requireJSONIndex(member.activity, activities.length);

        if (String(member.basis) !== member.basis || !/^observation-basis-v1:[0-9a-f]{16}$/.test(member.basis) || member.fingerprint !== undefined &&
          (String(member.fingerprint) !== member.fingerprint || !/^observations-v1:[0-9a-f]{16}$/.test(member.fingerprint))) throw new RangeError('Invalid native observation contributor');

        return { activity: activities[member.activity], basis: member.basis, fingerprint: member.fingerprint };
      });

      const proof: StoredOverlap = { family: wire.family, members, result: wire.result };
      const component = index.get(wire.family)?.get(members[0]?.activity);

      if (!component || !members.some(member => member.fingerprint) || !matching(component, proof) || new Set(members.map(member => member.activity)).size !== members.length || seen.has(component))
        throw new RangeError('Invalid native observation overlap association');
      seen.add(component);
      const available = availableComponent(component, captured);

      if (!matching(available, proof)) throw new RangeError('Invalid native observation overlap association');
      validateOverlapResult(available, wire.result);

      if (component.members.some(member => !member.points)) {
        const owners = new Map(component.members.map(member => [member.activity, member.owner]));

        proofs.push({ ...proof, members: members.map(member => ({ ...member, owner: owners.get(member.activity) })),
          result: wire.result && { numerator: wire.result.numerator, denominator: wire.result.denominator } });
      }
    }
  }

  for (const component of components) {
    if (component.members.every(member => member.points) || seen.has(component)) continue;
    const available = availableComponent(component, captured), members = available.members;
    const result = reconcile(available);

    if (result === undefined || !members.some(member => member.fingerprint)) continue;
    proofs.push({ family: component.family, result, members: members.map((member, index) => ({ activity: member.activity, basis: member.basis, fingerprint: member.fingerprint, owner: component.members[index].owner })) });
  }

  if (proofs.length) retained.set(event, indexComponents(proofs));
}

export function serializeObservationOverlaps(event: EventInterface, activities: readonly ActivityInterface[], components: readonly EventObservationComponent[]): EventObservationOverlapJSON[] | undefined {
  const proofs = retained.get(event), indices = new Map(activities.map((activity, index) => [activity, index]));

  const result = components.flatMap(component => {
    const proof = proofs?.get(component.family)?.get(component.members[0].activity);

    return proof && component.members.some(member => !member.points) && matching(component, proof) ?
      [{ family: proof.family, result: proof.result && { ...proof.result }, members: proof.members.map(member => ({ basis: member.basis, ...(member.fingerprint && { fingerprint: member.fingerprint }), activity: indices.get(member.activity)! })) }] : [];
  });

  return result?.length ? result : undefined;
}
