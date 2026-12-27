import { addExact, adjacentRecordingNumber, compareExactDecimals, exactDecimal, scaledExactDecimal, type ExactDecimal } from '../../streams/recording-clock';
import { greatestCommonDivisor } from '../../streams/exact-rational';
import type { RecordingWindow } from '../../streams/recording-transform';
import { combineExactTerms, exactTerms, integralFromTerms, sameIntegral, type Integral, type IntegralTerms } from './aggregation-integrals';
import { CompensatedSum, multiplyExact } from './compensated-sum';
import { CapacityFingerprint } from './capacity-fingerprint';
import { boundedMeasurementWindows, exactPositionKey, possibleWindows, validMeasurementBounds, type EventMeasurementInterval, type EventObservationComponent, type EventObservationMember, type StoredOverlap } from './event-measurement-overlap-support';

/** A nonconstant symmetric pair owns its original aligned endpoints. A
 * constant pair can agree with a held value on subdivided support. */
function intervalModel(interval: EventMeasurementInterval, origin: ExactDecimal) {
  if (interval.increment) {
    const start = addExact(origin, exactDecimal(interval.start)), end = addExact(origin, exactDecimal(interval.end));
    const key = JSON.stringify([exactPositionKey(start), exactPositionKey(end), exactPositionKey(interval.increment)]);

    return { key, value: interval.value, exactValue: interval.increment, incrementEnd: end, ratio: undefined };
  }

  const pair = interval.pair;
  let ratio: { numerator: bigint; denominator: bigint } | undefined, exactValue: ExactDecimal | undefined;

  if (pair && pair.weight !== pair.span) {
    const commonScale = Math.max(pair.weight.scale, pair.span.scale);
    const n = scaledExactDecimal(pair.weight, commonScale), d = scaledExactDecimal(pair.span, commonScale);

    if (n !== d) {
      const common = greatestCommonDivisor(n, d);

      ratio = { numerator: n / common, denominator: d / common };
    }
  }

  if (pair?.exactMidpoint) {
    const sum = addExact(exactDecimal(pair.left), exactDecimal(pair.right));

    exactValue = { coefficient: sum.coefficient * BigInt(5), scale: sum.scale + 1 };
  }

  const endpoints = pair && pair.left !== pair.right ? [exactPositionKey(addExact(origin, exactDecimal(pair.start))),
    exactPositionKey(addExact(origin, exactDecimal(pair.end))), pair.left, pair.right] : undefined;

  const weighting = ratio ? `${ratio.numerator}/${ratio.denominator}` : 1;
  const key = endpoints || weighting !== 1 ? JSON.stringify([interval.value, weighting, endpoints]) : interval.value;

  return { key, value: interval.value, exactValue, ratio, incrementEnd: undefined };
}

/** Fingerprint actual eligible interval placement, independent of sample IDs. */
export function intervalFingerprint(intervals: readonly EventMeasurementInterval[], origin: ExactDecimal, revision?: number): string {
  const hash = new CapacityFingerprint();

  if (revision !== undefined) hash.add('revision', revision);

  for (const interval of intervals) {
    hash.add('start', exactPositionKey(addExact(origin, exactDecimal(interval.start))));
    hash.add('end', exactPositionKey(addExact(origin, exactDecimal(interval.end))));
    hash.add('value', interval.value);

    if (interval.increment) hash.add('increment', exactPositionKey(interval.increment));

    if (interval.pair) {
      const { key } = intervalModel(interval, origin);

      if (key !== interval.value) hash.add('pair', key);
    }
  }

  return hash.digest('intervals-v1');
}

export function validIntervalBounds(member: EventObservationMember, bounds?: RecordingWindow, fingerprint?: string): boolean {
  return bounds === undefined || bounds.end > bounds.start && validMeasurementBounds(member, bounds, fingerprint) && boundedMeasurementWindows(member, bounds, false).length > 0;
}

type IntervalModel = ReturnType<typeof intervalModel>;

interface IntervalBoundary { time: ExactDecimal; model: IntervalModel | undefined; opening: boolean }

interface IntervalResolution {
  result: Integral | null | undefined;
  duplicate: boolean;
}

/** Sweep half-open eligible support. Equal held values may share a segment;
 * neither an equal mean nor an unlocated estimate can establish equivalence. */
export function reconcileIntervals(component: EventObservationComponent, proof = component.proof): IntervalResolution {
  const boundaries: IntervalBoundary[] = [], missing: Integral[] = [];
  const savedBounds = proof && new Map(proof.members.map(member => [member.activity, member.bounds]));

  const append = (start: ExactDecimal, end: ExactDecimal, model?: IntervalModel) => {
    if (compareExactDecimals(start, end) >= 0) return;
    boundaries.push({ time: start, model, opening: true }, { time: end, model, opening: false });
  };

  component.members.forEach((member, leg) => {
    if (!member.intervals) {
      missing.push(member.integral);

      for (const window of possibleWindows(component, leg, savedBounds?.get(member.activity))) append(window.start, window.end);

      return;
    }

    const offset = component.offsets[leg];

    for (const interval of member.intervals) append(addExact(offset, exactDecimal(interval.start)), addExact(offset, exactDecimal(interval.end)), intervalModel(interval, offset));
  });
  boundaries.sort((a, b) => compareExactDecimals(a.time, b.time) || Number(a.opening) - Number(b.opening));

  const active = new Map<number | string, { model: IntervalModel; count: number }>();
  let rational: Map<number | string, { model: IntervalModel; duration: ExactDecimal }> | undefined;
  let unknown = 0, duplicate = false, ambiguous = false, previous = boundaries[0]?.time;
  let total = exactDecimal(0), weight = total;
  const increments = component.weighting === 'increment-total' ? new CompensatedSum() : undefined;

  for (const boundary of boundaries) {
    if (previous && compareExactDecimals(previous, boundary.time) < 0) {
      if (active.size > 1) return { result: null, duplicate };

      if (unknown > 1 || unknown && active.size) ambiguous = true;

      if (active.size) {
        const { model, count } = active.values().next().value!;
        const duration = addExact(boundary.time, { coefficient: -previous.coefficient, scale: previous.scale });

        duplicate ||= count > 1;

        if (model.incrementEnd) {
          if (compareExactDecimals(boundary.time, model.incrementEnd) === 0) increments?.add(model.value);
        } else if (model.ratio) {
          rational ??= new Map();
          const previous = rational.get(model.key);

          rational.set(model.key, { model, duration: previous ? addExact(previous.duration, duration) : duration });
        } else {
          total = addExact(total, multiplyExact(model.exactValue ?? exactDecimal(model.value), duration));
          weight = addExact(weight, duration);
        }
      }
    }

    const delta = boundary.opening ? 1 : -1;

    if (!boundary.model) unknown += delta;
    else {
      const { model } = boundary;
      const existing = active.get(model.key), count = (existing?.count ?? 0) + delta;
      // Equivalent exact counter increments can project slightly differently
      // at different numeric origins. Retain the greater original projection
      // to avoid reducing either contributor's established distance.
      const representative = model.incrementEnd && existing && existing.model.value > model.value ? existing.model : model;

      if (count) active.set(model.key, { model: representative, count });
      else active.delete(model.key);
    }

    previous = boundary.time;
  }

  if (ambiguous) return { result: undefined, duplicate };

  if (increments) {
    const combined = duplicate ? increments : new CompensatedSum();

    for (const integral of duplicate ? missing : component.members.map(member => member.integral)) combined.add(integral.numerator);
    const numerator = combined.value;

    return { result: Number.isFinite(numerator) ? { numerator, denominator: 1 } : null, duplicate };
  }

  const terms: IntegralTerms[] = [];

  if (duplicate) {
    terms.push({ numerator: total, denominator: weight });

    for (const { model, duration } of rational?.values() ?? []) {
      const { numerator, denominator } = model.ratio!;
      const supported = { coefficient: duration.coefficient * numerator, scale: duration.scale };

      terms.push({ numerator: multiplyExact(model.exactValue ?? exactDecimal(model.value), supported), denominator: supported, divisor: denominator });
    }
  }

  for (const integral of duplicate ? missing : component.members.map(member => member.integral)) terms.push(exactTerms(integral));

  return { result: integralFromTerms(combineExactTerms(terms)), duplicate };
}

/** New interval evidence is bound to the captured result and contributors.
 * Where all originals remain, the same sweep must reproduce its terms. */
export function validateIntervalResult(component: EventObservationComponent, proof: StoredOverlap): void {
  const result = proof.result, live = reconcileIntervals(component, proof).result;
  const complete = component.members.every(member => member.intervals !== undefined);

  if (result !== null) {
    if (!Number.isFinite(result.numerator) || !Number.isFinite(result.denominator) || result.denominator <= 0) throw new RangeError('Invalid native interval overlap evidence');

    if (component.weighting === 'increment-total') {
      if (result.denominator !== 1 || result.numerator < 0 || result.exact !== undefined) throw new RangeError('Invalid native increment overlap evidence');
      let maximum: ExactDecimal | undefined = exactDecimal(0);
      const lower = exactDecimal(adjacentRecordingNumber(result.numerator, false));

      for (const member of component.members) {
        const distance = member.integral.numerator, upper = adjacentRecordingNumber(distance, true);

        if (result.numerator < adjacentRecordingNumber(distance, false)) throw new RangeError('Invalid native increment overlap evidence');
        maximum = maximum && Number.isFinite(upper) ? addExact(maximum, exactDecimal(upper)) : undefined;
      }

      if (maximum && compareExactDecimals(lower, maximum) > 0) throw new RangeError('Invalid native increment overlap evidence');
    } else {
      // An omitted integral may contain a projected rather than an exact
      // duration. Bound each projection outward before comparing union limits.
      const durationBound = (integral: Integral, upper: boolean) => integral.exact ? exactTerms(integral).denominator : exactDecimal(adjacentRecordingNumber(integral.denominator, upper));
      let maximum = exactDecimal(0);
      const lower = durationBound(result, false), upper = durationBound(result, true), divisor = result.exact?.divisor ? BigInt(result.exact.divisor) : BigInt(1);
      const onResultScale = (value: ExactDecimal): ExactDecimal => ({ coefficient: value.coefficient * divisor, scale: value.scale });

      for (const member of component.members) {
        if (compareExactDecimals(upper, onResultScale(durationBound(member.integral, false))) < 0) throw new RangeError('Invalid native interval overlap evidence');
        maximum = addExact(maximum, durationBound(member.integral, true));
      }

      if (compareExactDecimals(lower, onResultScale(maximum)) > 0) throw new RangeError('Invalid native interval overlap evidence');
    }
  }

  const conflictDisagrees = live !== undefined && (live === null || result === null) && live !== result;
  const exactDisagrees = complete && (live === undefined || live && result && !sameIntegral(live, result));

  if (conflictDisagrees || exactDisagrees) throw new RangeError('Invalid native interval overlap evidence');
}
