import { addExact, adjacentRecordingNumber, compareExactDecimals, decimalNumber, exactDecimal, scaledExactDecimal, type ExactDecimal } from '../../streams/recording-clock';
import { greatestCommonDivisor } from '../../streams/exact-rational';
import type { RecordingWindow } from '../../streams/recording-transform';
import { combineExactTerms, combineIntegrals, exactTerms, integralFromTerms, sameIntegral, type Integral, type IntegralTerms } from './aggregation-integrals';
import { multiplyExact } from './compensated-sum';
import { CapacityFingerprint } from './capacity-fingerprint';
import { invalidIntervalEvidence, boundedMeasurementWindows, exactPositionKey, possibleWindows, supportComponents, validMeasurementBounds, type EventMeasurementInterval, type EventObservationComponent, type EventObservationMember, type StoredOverlap, type OverlapWeighting } from './event-measurement-overlap-support';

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

  const key = interval.sourceValue !== undefined ? JSON.stringify([interval.value, interval.sourceValue]) :
    endpoints || weighting !== 1 ? JSON.stringify([interval.value, weighting, endpoints]) : interval.value;

  return { key, value: interval.value, exactValue, ratio, incrementEnd: undefined };
}

function hashInterval(hash: CapacityFingerprint, interval: EventMeasurementInterval, origin: ExactDecimal, modelKey?: ReturnType<typeof intervalModel>['key'], end = interval.end): void {
  hash.add('start', exactPositionKey(addExact(origin, exactDecimal(interval.start))));
  hash.add('end', exactPositionKey(addExact(origin, exactDecimal(end))));
  hash.add('value', interval.value);

  if (interval.increment) hash.add('increment', exactPositionKey(interval.increment));

  if (interval.sourceValue !== undefined) hash.add('source', interval.sourceValue);

  if (interval.pair) {
    const key = modelKey ?? intervalModel(interval, origin).key;

    if (key !== interval.value) hash.add('pair', key);
  }
}

/** Fingerprint actual eligible interval placement, independent of sample IDs. */
export function intervalFingerprint(intervals: readonly EventMeasurementInterval[], origin: ExactDecimal, revision?: number): string {
  const hash = new CapacityFingerprint();

  if (revision !== undefined) hash.add('revision', revision);

  for (const interval of intervals) hashInterval(hash, interval, origin);

  return hash.digest('intervals-v1');
}

/** Exact held values and constant pairs with equal effective weighting can
 * share their complete positioned support across different sample layouts.
 * A real boundary and all nonconstant pair models retain their identity. */
export function measurementIntervalFingerprints(intervals: readonly EventMeasurementInterval[], origin: ExactDecimal): Pick<EventObservationMember, 'fingerprint' | 'legacyFingerprint'> {
  const hash = new CapacityFingerprint();
  let previous: EventMeasurementInterval | undefined, previousKey: ReturnType<typeof intervalModel>['key'] | undefined, end = 0, changed = false;

  for (const interval of intervals) {
    const key = intervalModel(interval, origin).key;
    const contiguous = !!previous && end === interval.start;
    const boundary = contiguous && (previous?.run !== interval.run || interval.breakBefore);

    if (previous && contiguous && !boundary && previousKey === key) {
      end = interval.end;
      changed = true;
      continue;
    }

    if (previous) hashInterval(hash, previous, origin, previousKey, end);

    if (boundary) {
      hash.add('break', exactPositionKey(addExact(origin, exactDecimal(interval.start))));
      changed = true;
    }

    previous = interval;
    previousKey = key;
    end = interval.end;
  }

  if (previous) hashInterval(hash, previous, origin, previousKey, end);
  const fingerprint = hash.digest('intervals-v1');

  return { fingerprint, ...(changed && { legacyFingerprint: intervalFingerprint(intervals, origin) }) };
}

export function locatedIntervalMember(member: Omit<EventObservationMember, 'basis'>, hash: CapacityFingerprint, revision?: number): EventObservationMember {
  const { intervals, origin, reportedSupport } = member;

  if (reportedSupport) hash.add('prior-reported', JSON.stringify(reportedSupport.map(window => [exactPositionKey(window.start), exactPositionKey(window.end)])));

  const fingerprint = member.fingerprint ?? (intervals && intervalFingerprint(intervals, origin));

  return { ...member, basis: hash.digest('observation-basis-v1'),
    ...(intervals && { observedBounds: { start: intervals[0].start, end: intervals[intervals.length - 1].end }, fingerprint: revision === undefined ? fingerprint : `${fingerprint}:${revision}` }) };
}

/** Complete increment identity compares only actual positioned values. The
 * revision suffix still associates each individual proof with its owner. */
export function incrementFingerprintContent(fingerprint: string): string {
  const [kind, content] = fingerprint.split(':');

  return `${kind}:${content}`;
}

/** Older increment fingerprints included the revision in the digest. Only
 * attached original intervals can establish that historical association. */
export function matchesHistoricalIncrementFingerprint(member: EventObservationMember, saved: string): boolean {
  const revision = member.fingerprint?.split(':')[2];

  return revision !== undefined && saved === incrementFingerprintContent(saved) && !!member.intervals &&
    saved === intervalFingerprint(member.intervals, member.origin, Number(revision));
}

export function validIntervalBounds(member: EventObservationMember, bounds?: RecordingWindow, fingerprint?: string): boolean {
  return bounds === undefined || bounds.end > bounds.start && validMeasurementBounds(member, bounds, fingerprint) && boundedMeasurementWindows(member, bounds, false).length > 0;
}

type IntervalModel = ReturnType<typeof intervalModel>;

interface IntervalBoundary { time: ExactDecimal; model: IntervalModel | undefined; opening: boolean }

interface IntervalResolution {
  result: Integral | null | undefined;
  duplicate: boolean;
  covering?: Set<EventObservationMember['activity']>;
}

function incrementBounds(integrals: readonly Integral[]) {
  let minimum = 0, maximum = exactDecimal(0);

  for (const integral of integrals) {
    minimum = Math.max(minimum, integral.numerator);
    maximum = addExact(maximum, exactDecimal(integral.numerator));
  }

  return { minimum: exactDecimal(minimum), maximum };
}

export function projectIncrementTotal(integrals: readonly Integral[], canonical?: ExactDecimal): Integral | null {
  const { minimum, maximum } = incrementBounds(integrals);
  let total = canonical ?? maximum;

  // Preserve the established nonnegative contributor bounds after projection.
  if (compareExactDecimals(total, minimum) < 0) total = minimum;

  if (compareExactDecimals(total, maximum) > 0) total = maximum;

  return integralFromTerms({ numerator: total, denominator: exactDecimal(1) });
}

/** A complete positioned fingerprint identifies equivalent measured support,
 * including original rolling windows where applicable. Equal supported weights
 * can have different binary64 projections; keep one established child projection. */
export function completeIntervalProjection(weighting: OverlapWeighting, integrals: readonly Integral[]): Integral | undefined {
  const first = integrals[0];

  if (!first || integrals.every(integral => sameIntegral(first, integral))) return first;

  if (weighting !== 'measurement-integral' && weighting !== 'rolling-window-fourth-power' ||
    integrals.some(integral => integral.exact !== undefined || !Number.isFinite(integral.numerator) || !Number.isFinite(integral.denominator) || integral.denominator <= 0 ||
      weighting === 'rolling-window-fourth-power' && integral.denominator !== first.denominator)) return;

  // Complete positioned measurement identities include the effective interval
  // weights. Their numeric projections may differ after subdivision, including
  // the duration itself. Prefer the largest admitted duration, then the lowest
  // admitted numerator; keep the two terms from the same original contributor.
  return integrals.reduce((chosen, integral) => integral.denominator > chosen.denominator ||
    integral.denominator === chosen.denominator && integral.numerator < chosen.numerator ? integral : chosen);
}

/** Sweep half-open eligible support. Equal held values may share a segment;
 * neither an equal mean nor an unlocated estimate can establish equivalence. */
export function reconcileIntervals(component: EventObservationComponent, proof = component.proof): IntervalResolution {
  const first = component.members[0];

  // Preserve the exact live sweep when original layouts have different
  // projected durations. With the same duration, differently projected
  // complete copies retain one admitted contributor across selection.
  if ((component.weighting === 'measurement-integral' || component.weighting === 'rolling-window-fourth-power') && component.members.length > 1 &&
    first.intervals && first.fingerprint && component.members.every(member => member.intervals && member.fingerprint === first.fingerprint)) {
    const integrals = component.members.map(member => member.integral), projection = completeIntervalProjection(component.weighting, integrals);
    const sameLayout = component.members.every(member => (member.legacyFingerprint ?? member.fingerprint) === (first.legacyFingerprint ?? first.fingerprint));

    if (projection && integrals.every(integral => integral.denominator === first.integral.denominator) &&
      (sameLayout || integrals.some(integral => !sameIntegral(integral, projection)))) return { result: projection, duplicate: true };
  }

  // Retention may need a broader joint association to preserve a known gap.
  // Numerical distance accumulation still partitions actual positive support.
  if (component.weighting === 'increment-total' && component.members.length > 1) {
    const groups = supportComponents({ ...component, proof }, [], true, true, true);

    if (groups.length > 1) {
      let total = exactDecimal(0), duplicate = false, unresolved = false;

      for (const group of groups) {
        const part = reconcileIntervalGroup(group, proof);

        duplicate ||= part.duplicate;

        if (part.result === null) return { result: null, duplicate };

        if (part.result === undefined) unresolved = true;
        else total = addExact(total, exactTerms(part.result).numerator);
      }

      return { result: unresolved ? undefined : integralFromTerms({ numerator: total, denominator: exactDecimal(1) }), duplicate };
    }
  }

  return reconcileIntervalGroup(component, proof);
}

/** Actual rolling windows own their original start and end. The preceding
 * sweep has already established that overlapping measured power agrees. */
function reconcileRollingWindows(component: EventObservationComponent): IntervalResolution {
  const unique = new Map<string, number>(), missing: Integral[] = [];
  let duplicate = false;
  const members = component.members.slice().sort((a, b) => (a.fingerprint ?? '').localeCompare(b.fingerprint ?? '') || a.integral.numerator - b.integral.numerator);

  for (const member of members) {
    if (!member.rolling) {
      missing.push(member.integral);
      continue;
    }

    for (const window of member.rolling) {
      const key = `${exactPositionKey(addExact(member.origin, exactDecimal(window.start)))}:${exactPositionKey(addExact(member.origin, exactDecimal(window.end)))}`;

      if (unique.has(key)) duplicate = true;
      else unique.set(key, window.fourthPower);
    }
  }

  if (!duplicate) return { result: combineIntegrals(component.members.map(member => member.integral)), duplicate };
  const covering = members.find(member => member.rolling?.length === unique.size);
  const contributions = covering ? [covering.integral] : [...unique.values()].map(numerator => ({ numerator, denominator: 1 }));

  return { result: combineIntegrals(contributions.concat(missing)), duplicate };
}

function reconcileIntervalGroup(component: EventObservationComponent, proof?: StoredOverlap): IntervalResolution {
  const boundaries: IntervalBoundary[] = [], missing: Integral[] = [];
  const saved = proof && new Map(proof.members.map(member => [member.activity, member]));
  const increments = component.weighting === 'increment-total' ? new Map<string, Integral>() : undefined;
  const rolling = component.weighting === 'rolling-window-fourth-power';
  const individual: Integral[] = [];
  let copies = false;

  const append = (start: ExactDecimal, end: ExactDecimal, model?: IntervalModel) => {
    if (compareExactDecimals(start, end) >= 0) return;
    boundaries.push({ time: start, model, opening: true }, { time: end, model, opening: false });
  };

  component.members.forEach((member, leg) => {
    if (increments && member.intervals && member.fingerprint) {
      const fingerprint = incrementFingerprintContent(member.fingerprint), earlier = increments.get(fingerprint);

      if (earlier && sameIntegral(earlier, member.integral)) {
        copies = true;

        return;
      }

      increments.set(fingerprint, member.integral);
    }

    if (increments) individual.push(member.integral);

    if (!member.intervals) {
      missing.push(member.integral);

      const evidence = saved?.get(member.activity);

      for (const window of possibleWindows(component, leg, evidence?.bounds, false, evidence?.gaps)) append(window.start, window.end);

      return;
    }

    const offset = component.offsets[leg];

    for (const interval of member.intervals) append(addExact(offset, exactDecimal(interval.start)), addExact(offset, exactDecimal(interval.end)), intervalModel(interval, offset));
  });
  boundaries.sort((a, b) => compareExactDecimals(a.time, b.time) || Number(a.opening) - Number(b.opening));

  const active = new Map<number | string, { model: IntervalModel; count: number }>();
  let rational: Map<number | string, { model: IntervalModel; duration: ExactDecimal }> | undefined;
  let unknown = 0, uniqueIncrements = 0, duplicate = false, ambiguous = false, previous = boundaries[0]?.time;
  let total = exactDecimal(0), weight = total;

  for (const boundary of boundaries) {
    if (previous && compareExactDecimals(previous, boundary.time) < 0) {
      if (active.size > 1) return { result: null, duplicate };

      if (unknown > 1 || unknown && active.size) ambiguous = true;

      if (active.size && !rolling) {
        const { model, count } = active.values().next().value!;
        duplicate ||= count > 1;

        if (model.incrementEnd) {
          if (compareExactDecimals(boundary.time, model.incrementEnd) === 0) {
            total = addExact(total, model.exactValue!);
            uniqueIncrements++;
          }
        } else {
          const duration = addExact(boundary.time, { coefficient: -previous.coefficient, scale: previous.scale });

          if (model.ratio) {
            rational ??= new Map();
            const previous = rational.get(model.key);

            rational.set(model.key, { model, duration: previous ? addExact(previous.duration, duration) : duration });
          } else {
            total = addExact(total, multiplyExact(model.exactValue ?? exactDecimal(model.value), duration));
            weight = addExact(weight, duration);
          }
        }
      }
    }

    const delta = boundary.opening ? 1 : -1;

    if (!boundary.model) unknown += delta;
    else {
      const { model } = boundary;
      const count = (active.get(model.key)?.count ?? 0) + delta;

      if (count) active.set(model.key, { model, count });
      else active.delete(model.key);
    }

    previous = boundary.time;
  }

  if (ambiguous) return { result: undefined, duplicate };

  if (rolling) return reconcileRollingWindows(component);

  if (increments) {
    if (duplicate) for (const integral of missing) total = addExact(total, exactDecimal(integral.numerator));
    const result = projectIncrementTotal(individual, duplicate ? total : undefined);
    // A clamped projection can depend on a contributor that is later removed.
    const ownsCanonicalUnion = !duplicate || result && compareExactDecimals(exactTerms(result).numerator, total) === 0;
    const covering = !missing.length && ownsCanonicalUnion ? new Set(component.members.flatMap(member => member.intervals?.length === uniqueIncrements ? [member.activity] : [])) : undefined;

    return { result, duplicate: duplicate || copies, covering };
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
  const result = proof.result, resolution = reconcileIntervals(component, proof), live = resolution.result;
  const complete = component.members.every(member => member.intervals !== undefined);

  if (result !== null) {
    if (!Number.isFinite(result.numerator) || !Number.isFinite(result.denominator) || result.denominator <= 0) invalidIntervalEvidence();

    if (component.weighting === 'rolling-window-fourth-power') {
      const counts = component.members.map(member => member.integral.denominator);

      const maximum = counts.reduce((total, count) => total + count, 0);
      const covering = component.members.filter(member => member.integral.denominator === result.denominator);
      const maximumResult = result.denominator === maximum ? combineIntegrals(component.members.map(member => member.integral)) : undefined;

      if (!Number.isSafeInteger(result.denominator) || counts.some(count => count > result.denominator) || result.denominator > maximum || result.numerator < 0 || result.exact !== undefined ||
        result.denominator === maximum && (!maximumResult || !sameIntegral(maximumResult, result)) ||
        covering.length && !covering.some(member => sameIntegral(member.integral, result))) invalidIntervalEvidence();
    } else if (component.weighting === 'increment-total') {
      const terms = exactTerms(result), { minimum, maximum } = incrementBounds(component.members.map(member => member.integral));

      if (result.denominator !== 1 || result.numerator < 0 || terms.divisor !== undefined || compareExactDecimals(terms.denominator, exactDecimal(1)) !== 0 ||
        result.numerator < decimalNumber(minimum) || result.numerator > decimalNumber(maximum) || result.exact &&
          (compareExactDecimals(terms.numerator, minimum) < 0 || compareExactDecimals(terms.numerator, maximum) > 0)) throw new RangeError('Invalid native increment overlap evidence');
    } else {
      // An omitted integral may contain a projected rather than an exact
      // duration. Bound each projection outward before comparing union limits.
      const durationBound = (integral: Integral, upper: boolean) => integral.exact ? exactTerms(integral).denominator : exactDecimal(adjacentRecordingNumber(integral.denominator, upper));
      let maximum = exactDecimal(0);
      const lower = durationBound(result, false), upper = durationBound(result, true), divisor = result.exact?.divisor ? BigInt(result.exact.divisor) : BigInt(1);
      const onResultScale = (value: ExactDecimal): ExactDecimal => ({ coefficient: value.coefficient * divisor, scale: value.scale });

      for (const member of component.members) {
        if (compareExactDecimals(upper, onResultScale(durationBound(member.integral, false))) < 0) invalidIntervalEvidence();
        maximum = addExact(maximum, durationBound(member.integral, true));
      }

      if (compareExactDecimals(lower, onResultScale(maximum)) > 0) invalidIntervalEvidence();
    }
  }

  if (proof.members.some(member => member.coversUnion && (!result || complete && !resolution.covering?.has(member.activity))))
    throw new RangeError('Invalid native increment overlap evidence');

  const conflictDisagrees = live !== undefined && (live === null || result === null) && live !== result;

  const resolvedIncrement = component.weighting === 'increment-total' && live !== undefined;
  const resolvedRolling = component.weighting === 'rolling-window-fourth-power' && live !== undefined;

  const exactDisagrees = (complete || resolvedIncrement || resolvedRolling) && (live === undefined || live && result && !sameIntegral(live, result) &&
    !(resolvedIncrement && !result.exact && live.numerator === result.numerator));

  if (conflictDisagrees || exactDisagrees) invalidIntervalEvidence();
}
