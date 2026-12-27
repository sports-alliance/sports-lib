import { addExact, adjacentRecordingNumber, compareExactDecimals, exactDecimal, type ExactDecimal } from '../../streams/recording-clock';
import type { RecordingWindow } from '../../streams/recording-transform';
import { exactTerms, integralFromExact, sameIntegral, type Integral } from './aggregation-integrals';
import { multiplyExact } from './compensated-sum';
import { CapacityFingerprint } from './capacity-fingerprint';
import { boundedMeasurementWindows, exactPositionKey, possibleWindows, validMeasurementBounds, type EventMeasurementInterval, type EventObservationComponent, type EventObservationMember, type StoredOverlap } from './event-measurement-overlap-support';

/** Fingerprint actual eligible interval placement, independent of sample IDs. */
export function intervalFingerprint(intervals: readonly EventMeasurementInterval[], origin: ExactDecimal): string {
  const hash = new CapacityFingerprint();

  for (const interval of intervals) {
    hash.add('start', exactPositionKey(addExact(origin, exactDecimal(interval.start))));
    hash.add('end', exactPositionKey(addExact(origin, exactDecimal(interval.end))));
    hash.add('value', interval.value);
  }

  return hash.digest('intervals-v1');
}

export function validIntervalBounds(member: EventObservationMember, bounds?: RecordingWindow, fingerprint?: string): boolean {
  return bounds === undefined || bounds.end > bounds.start && validMeasurementBounds(member, bounds, fingerprint) && boundedMeasurementWindows(member, bounds, false).length > 0;
}

interface IntervalBoundary { time: ExactDecimal; value: number | undefined; opening: boolean }

interface IntervalResolution {
  result: Integral | null | undefined;
  duplicate: boolean;
}

/** Sweep half-open eligible support. Equal held values may share a segment;
 * neither an equal mean nor an unlocated estimate can establish equivalence. */
export function reconcileIntervals(component: EventObservationComponent, proof = component.proof): IntervalResolution {
  const boundaries: IntervalBoundary[] = [], missing: Integral[] = [];
  const savedBounds = proof && new Map(proof.members.map(member => [member.activity, member.bounds]));

  const append = (start: ExactDecimal, end: ExactDecimal, value?: number) => {
    if (compareExactDecimals(start, end) >= 0) return;
    boundaries.push({ time: start, value, opening: true }, { time: end, value, opening: false });
  };

  component.members.forEach((member, leg) => {
    if (!member.intervals) {
      missing.push(member.integral);

      for (const window of possibleWindows(component, leg, savedBounds?.get(member.activity))) append(window.start, window.end);

      return;
    }

    const offset = component.offsets[leg];

    for (const interval of member.intervals) append(addExact(offset, exactDecimal(interval.start)), addExact(offset, exactDecimal(interval.end)), interval.value);
  });
  boundaries.sort((a, b) => compareExactDecimals(a.time, b.time) || Number(a.opening) - Number(b.opening));

  const active = new Map<number, number>();
  let unknown = 0, duplicate = false, ambiguous = false, previous = boundaries[0]?.time;
  let total = exactDecimal(0), weight = total;

  for (const boundary of boundaries) {
    if (previous && compareExactDecimals(previous, boundary.time) < 0) {
      if (active.size > 1) return { result: null, duplicate };

      if (unknown > 1 || unknown && active.size) ambiguous = true;

      if (active.size) {
        const [value, count] = active.entries().next().value!;
        const duration = addExact(boundary.time, { coefficient: -previous.coefficient, scale: previous.scale });

        duplicate ||= count > 1;
        total = addExact(total, multiplyExact(exactDecimal(value), duration));
        weight = addExact(weight, duration);
      }
    }

    const delta = boundary.opening ? 1 : -1;

    if (boundary.value === undefined) unknown += delta;
    else {
      const count = (active.get(boundary.value) ?? 0) + delta;

      if (count) active.set(boundary.value, count);
      else active.delete(boundary.value);
    }

    previous = boundary.time;
  }

  if (ambiguous) return { result: undefined, duplicate };

  if (!duplicate) {
    total = exactDecimal(0);
    weight = total;
  }

  for (const integral of duplicate ? missing : component.members.map(member => member.integral)) {
    const terms = exactTerms(integral);
    total = addExact(total, terms.numerator);
    weight = addExact(weight, terms.denominator);
  }

  return { result: integralFromExact(total, weight), duplicate };
}

/** New interval evidence is bound to the captured result and contributors.
 * Where all originals remain, the same sweep must reproduce its terms. */
export function validateIntervalResult(component: EventObservationComponent, proof: StoredOverlap): void {
  const result = proof.result, live = reconcileIntervals(component, proof).result;
  const complete = component.members.every(member => member.intervals !== undefined);

  if (result !== null) {
    if (!Number.isFinite(result.numerator) || !Number.isFinite(result.denominator) || result.denominator <= 0) throw new RangeError('Invalid native interval overlap evidence');
    // An omitted integral may contain a projected rather than an exact
    // duration. Bound each projection outward before comparing union limits.
    const durationBound = (integral: Integral, upper: boolean) => integral.exact ? exactTerms(integral).denominator : exactDecimal(adjacentRecordingNumber(integral.denominator, upper));
    let maximum = exactDecimal(0);
    const lower = durationBound(result, false), upper = durationBound(result, true);

    for (const member of component.members) {
      if (compareExactDecimals(upper, durationBound(member.integral, false)) < 0) throw new RangeError('Invalid native interval overlap evidence');
      maximum = addExact(maximum, durationBound(member.integral, true));
    }

    if (compareExactDecimals(lower, maximum) > 0) throw new RangeError('Invalid native interval overlap evidence');
  }

  const conflictDisagrees = live !== undefined && (live === null || result === null) && live !== result;
  const exactDisagrees = complete && (live === undefined || live && result && !sameIntegral(live, result));

  if (conflictDisagrees || exactDisagrees) throw new RangeError('Invalid native interval overlap evidence');
}
