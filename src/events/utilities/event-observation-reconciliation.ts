import { addExact, adjacentRecordingNumber, compareExactDecimals, exactDecimal, type ExactDecimal } from '../../streams/recording-clock';
import { requireJSONRecord } from '../../streams/recording-json';
import type { RecordingWindow } from '../../streams/recording-transform';
import { combineIntegrals, sameIntegral, type Integral } from './aggregation-integrals';
import { CapacityFingerprint } from './capacity-fingerprint';
import { CompensatedSum } from './compensated-sum';
import { exactPositionKey, possibleWindows, type EventObservationComponent, type EventObservationMember, type StoredOverlap } from './event-measurement-overlap-support';

/** Closed, coincident observation multisets retain their original multiplicity.
 * Their numerical admission and rounding rules do not manage event ownership. */
export function observationFingerprints(points: NonNullable<EventObservationMember['points']>, offset: ExactDecimal) {
  const legacy = new CapacityFingerprint(), aligned = new CapacityFingerprint();

  for (const point of points.slice().sort((a, b) => a.time - b.time || a.value - b.value)) {
    legacy.add('time', point.time);
    legacy.add('value', point.value);
    aligned.add('time', exactPositionKey(addExact(offset, exactDecimal(point.time))));
    aligned.add('value', point.value);
  }

  return { fingerprint: aligned.digest('observations-v2'), legacyFingerprint: legacy.digest('observations-v1') };
}

/** A larger coincident multiset can establish the multiplicity of a smaller
 * one only when it actually contains all of those readings. */
function contained(values: readonly number[], original: readonly number[]): boolean {
  let index = 0;

  for (const value of original) if (value === values[index]) index++;

  return index === values.length;
}

/** Smallest multiset that could contain every known reading at one position. */
function requiredMultiplicity(readings: readonly number[][]): number {
  const maximum = new Map<number, number>();

  for (const values of readings) {
    let previous: number | undefined, count = 0;

    for (const value of values) {
      count = value === previous ? count + 1 : 1;
      maximum.set(value, Math.max(maximum.get(value) ?? 0, count));
      previous = value;
    }
  }

  return [...maximum.values()].reduce((total, count) => total + count, 0);
}

interface ObservationResolution {
  result: Integral | null | undefined;
  minimum: number;
  maximum: number;
  maximumResult?: Integral | null;
  maximumError?: number;
  fingerprint?: string;
}

/** Outward rounding keeps the calculation of an error bound conservative. */
function outward(value: number, increasing = true): number {
  return Number.isFinite(value) ? adjacentRecordingNumber(value, increasing) : value;
}

/** The binary64 summation bound gamma(n) times the absolute sum also
 * conservatively bounds Neumaier's compensated sum for finite inputs. */
function sumError(count: number, absoluteSum: number): number {
  if (count < 2 || absoluteSum === 0) return 0;
  const roundoff = count * (Number.EPSILON / 2);

  if (!Number.isFinite(absoluteSum) || roundoff >= 0.25) return Infinity;

  return outward(outward(outward(roundoff * absoluteSum) + count * Number.MIN_VALUE) / (1 - roundoff));
}

/** A complete reconciliation adds individual observations. With omitted
 * groups only their already rounded sums remain. Bound their projection,
 * regrouping and the final original sum separately. If no generated bound
 * exists for a detached group's magnitudes, its roundoff is unknowable. */
function regroupingError(count: number, magnitude: number, integers: boolean, missing: readonly EventObservationMember[]): number | undefined {
  let maximum = magnitude;

  for (const member of missing) {
    const singleton = member.integral.denominator === 1;
    const range = member.extrema;
    const bound = singleton ? Math.abs(member.integral.numerator) : range && Math.max(Math.abs(range.minimum), Math.abs(range.maximum));

    if (bound === undefined) return;
    maximum = Math.max(maximum, bound);
    integers &&= singleton && Number.isSafeInteger(member.integral.numerator);
  }

  if (maximum === 0 || integers && Number.isSafeInteger(count * maximum)) return 0;
  const absoluteSum = outward(count * maximum);
  const projectionError = sumError(count, absoluteSum);
  const groupingError = sumError(missing.length + 1, outward(absoluteSum + projectionError));

  const error = outward(outward(2 * projectionError) + groupingError);

  return Number.isFinite(error) ? error : undefined;
}

export function reconcile(component: EventObservationComponent, fingerprint = false): ObservationResolution {
  const placed = component.members.flatMap((member, leg) => (member.points ?? []).map(point => ({
    time: addExact(component.offsets[leg], exactDecimal(point.time)), value: point.value, leg })));

  placed.sort((a, b) => compareExactDecimals(a.time, b.time) || a.leg - b.leg || a.value - b.value);

  const missing = component.members.flatMap((member, leg) => {
    if (member.points) return [];

    return possibleWindows(component, leg).map(window => ({ ...window, count: member.integral.denominator }));
  })
    .sort((a, b) => compareExactDecimals(a.start, b.start));

  // An unlocated count cannot create a conflict when every available point
  // and every other unlocated window is provably outside its possible clock.
  let ambiguous = missing.some((window, index) => index > 0 && compareExactDecimals(window.start, missing[index - 1].end) <= 0);
  let window = 0;

  if (!ambiguous) for (const point of placed) {
    while (window < missing.length && compareExactDecimals(missing[window].end, point.time) < 0) window++;

    if (window < missing.length && compareExactDecimals(missing[window].start, point.time) <= 0) {
      ambiguous = true;
      break;
    }
  }

  const sum = new CompensatedSum();
  const hash = fingerprint && !missing.length ? new CapacityFingerprint() : undefined;
  const offset = component.offsets[0];
  const epoch = hash && addExact(component.members[0].origin, { coefficient: -offset.coefficient, scale: offset.scale });
  let count = 0, requiredWitnesses = 0, confirmedConflict = false, magnitude = 0, integers = true;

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

    if (readings.every(values => contained(values, largest))) {
      const position = epoch && exactPositionKey(addExact(epoch, time));

      for (const value of largest) {
        sum.add(value);

        if (missing.length) {
          magnitude = Math.max(magnitude, Math.abs(value));
          integers &&= Number.isSafeInteger(value);
        }

        hash?.add('time', position);
        hash?.add('value', value);
      }

      count += largest.length;
    } else {
      const required = requiredMultiplicity(readings);

      // Another actual recording could witness an otherwise incompatible
      // multiset, but its possible clock and individual count must allow it.
      if (!confirmedConflict && !missing.some(candidate => candidate.count >= required && compareExactDecimals(candidate.start, time) <= 0 && compareExactDecimals(time, candidate.end) <= 0)) confirmedConflict = true;
      count += required;
      requiredWitnesses += required;
    }

    first = end;
  }

  const omitted = component.members.filter(member => !member.points), missingIntegrals = omitted.map(member => member.integral);
  const minimum = component.members.reduce((largest, member) => Math.max(largest, member.integral.denominator), count);
  const maximum = missingIntegrals.reduce((total, item) => total + item.denominator, count - requiredWitnesses);
  let maximumResult: Integral | null | undefined, maximumError: number | undefined = 0;

  if (!requiredWitnesses) {
    if (count === placed.length) maximumResult = combineIntegrals(component.members.map(member => member.integral));
    else {
      const covering = component.members.filter(member => member.points && member.integral.denominator === count).sort((a, b) => a.integral.numerator - b.integral.numerator)[0];
      const reconciled = covering?.integral ?? (count && Number.isFinite(sum.value) ? { numerator: sum.value, denominator: count } : null);

      maximumResult = reconciled && combineIntegrals([reconciled, ...missingIntegrals]);

      if (omitted.length) maximumError = regroupingError(maximum, magnitude, integers, omitted);
    }
  }

  return { result: confirmedConflict ? null : ambiguous ? undefined : maximumResult, minimum, maximum, maximumResult, maximumError,
    ...(hash && maximumResult && { fingerprint: hash.digest('observations-v2') }) };
}

function withinRoundoff(center: number, value: number, error: number): boolean {
  if (error === 0) return center === value;

  return value >= outward(center - error, false) && value <= outward(center + error);
}

/** An unknown original magnitude cannot establish a numerical disagreement. */
export function agreesWithMaximum(resolution: ObservationResolution, result: Integral): boolean | undefined {
  const { maximumResult, maximumError } = resolution;

  if (!maximumResult || result.denominator !== resolution.maximum) return false;

  if (sameIntegral(maximumResult, result)) return true;

  return maximumError === undefined ? undefined : withinRoundoff(maximumResult.numerator, result.numerator, maximumError);
}

export function validObservedBounds(member: EventObservationMember, bounds?: RecordingWindow, fingerprint?: string): boolean {
  if (!bounds) return true;
  const support = member.support.length ? member.support : [member.recording], contains = (time: number) => support.some(window => time >= window.start && time <= window.end);

  if (!fingerprint || !Number.isFinite(bounds.start) || !Number.isFinite(bounds.end) || bounds.end < bounds.start || bounds.start < member.recording.start || bounds.end > member.recording.end ||
    !contains(bounds.start) || !contains(bounds.end) || member.observedBounds && (bounds.start !== member.observedBounds.start || bounds.end !== member.observedBounds.end)) return false;

  // A single eligible reading is completely determined by its count, value
  // and bound. The original observation fingerprint still verifies it after
  // selection, including older local-clock fingerprints.
  if (member.integral.denominator === 1) {
    if (bounds.start !== bounds.end) return false;
    const original = observationFingerprints([{ time: bounds.start, value: member.integral.numerator }], member.origin);

    return fingerprint === original.fingerprint || fingerprint === original.legacyFingerprint;
  }

  return true;
}

/** If a contributor already covers the claimed union count, every other
 * contributor of that size must contain exactly the same aligned multiset. */
function coveringFingerprintsAgree(component: EventObservationComponent, proof: StoredOverlap, count: number): boolean {
  const saved = new Map(proof.members.map(member => [member.activity, member.fingerprint]));
  const fingerprints = new Map<string, string>();

  if (proof.reconciledFingerprint) fingerprints.set('aligned', proof.reconciledFingerprint);

  const agree = (key: string, fingerprint?: string) => {
    if (!fingerprint) return true;
    const previous = fingerprints.get(key);

    if (previous !== undefined && previous !== fingerprint) return false;
    fingerprints.set(key, fingerprint);

    return true;
  };

  return component.members.every((member, index) => {
    if (member.integral.denominator !== count) return true;
    const fingerprint = saved.get(member.activity);
    const aligned = member.fingerprint ?? (fingerprint?.startsWith('observations-v2:') ? fingerprint : undefined);
    const legacy = member.legacyFingerprint ?? (fingerprint?.startsWith('observations-v1:') ? fingerprint : undefined);

    // Historical local fingerprints are comparable only on the same origin.
    return agree('aligned', aligned) && agree(exactPositionKey(component.offsets[index]), legacy);
  });
}

/** Complete covering multisets have the same actual extrema and total. The
 * original sums of more than two readings can differ through summation order. */
function coveringSumsAgree(covering: readonly EventObservationMember[], result: Integral): boolean {
  if (!covering.some(member => sameIntegral(member.integral, result))) return false;
  const ranges = covering.flatMap(member => member.extrema ? [member.extrema] : []), range = ranges[0];

  if (range && ranges.some(item => item.minimum !== range.minimum || item.maximum !== range.maximum)) return false;

  if (result.denominator <= 2) return covering.every(member => sameIntegral(member.integral, result));

  if (!range) return true;
  const magnitude = Math.max(Math.abs(range.minimum), Math.abs(range.maximum));
  const error = outward(2 * sumError(result.denominator, outward(result.denominator * magnitude)));

  return covering.every(member => withinRoundoff(result.numerator, member.integral.numerator, error));
}

export function validateOverlapResult(component: EventObservationComponent, proof: StoredOverlap): void {
  const resolution = reconcile(component, proof.reconciledFingerprint !== undefined), result = proof.result, live = resolution.result;

  if (proof.reconciledFingerprint !== undefined && (result === null || resolution.fingerprint !== undefined && proof.reconciledFingerprint !== resolution.fingerprint))
    throw new RangeError('Invalid native observation overlap evidence');

  if (result !== null) {
    requireJSONRecord(result);
    const count = result.denominator;
    const covering = component.members.filter(member => member.integral.denominator === count);

    if (!Number.isFinite(result.numerator) || !Number.isSafeInteger(count) || count < resolution.minimum || count > resolution.maximum || result.exact !== undefined ||
      count === resolution.maximum && resolution.maximumResult !== undefined && agreesWithMaximum(resolution, result) === false ||
      covering.length && (!coveringSumsAgree(covering, result) || !coveringFingerprintsAgree(component, proof, count)))
      throw new RangeError('Invalid native observation overlap evidence');
  }

  if (live !== undefined && (live === null || result === null ? live !== result : agreesWithMaximum(resolution, result) === false)) throw new RangeError('Invalid native observation overlap evidence');
}
