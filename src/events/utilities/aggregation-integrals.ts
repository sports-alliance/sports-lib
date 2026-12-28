import type { NativeAggregationEvidence } from '../../activities/activity-calculation-evidence';
import { addExact, compareExactDecimals, decimalNumber, exactDecimal, millisecondsFromSeconds, scaledExactDecimal, type ExactDecimal } from '../../streams/recording-clock';
import { requireJSONRecord } from '../../streams/recording-json';
import { exactRatioAsNumber, greatestCommonDivisor } from '../../streams/exact-rational';
import { CompensatedSum, exactWeightedTerms, multiplyExact, roundedExactRatio, type IntegralRounding, type VisitExactWeights, type WeightedMean } from './compensated-sum';

type ExactIntegral = NonNullable<NativeAggregationEvidence['exact']>;

const MAX_EXACT_TERM_DIGITS = 960;
const MAX_EXACT_TERM_SCALE = 650;

/** Event overlap may retain an additional common divisor for a clipped
 * guarded pair. Activity-wide measurement integrals remain decimal. */
export type EventExactIntegral = ExactIntegral & { divisor?: string };

function exactTermsFit(exact: EventExactIntegral): boolean {
  return Math.abs(exact.scale) <= MAX_EXACT_TERM_SCALE && exact.numerator.length <= MAX_EXACT_TERM_DIGITS && exact.denominator.length <= MAX_EXACT_TERM_DIGITS &&
    (exact.divisor === undefined || exact.divisor.length <= MAX_EXACT_TERM_DIGITS);
}

export interface Integral {
  numerator: number;
  denominator: number;
  exact?: EventExactIntegral;
}

export interface NativeMeanIntegral {
  integral: Integral;
  weighting: 'measurement-integral' | 'sample-count';
}

function sameDecimal(left: ExactDecimal, right: ExactDecimal): boolean {
  return compareExactDecimals(left, right) === 0;
}

export { decimalNumber } from '../../streams/recording-clock';

/** Sum finite scalar event contributions in their represented decimal units.
 * Safe integer totals take the ordinary path. Only an actually fractional or
 * overflowing integer sum needs the shared exact decimal terms. */
export function sumEventScalars<T>(items: readonly T[], read: (item: T) => number | null): number | undefined {
  let integer = 0, exact: ExactDecimal | undefined;

  for (const item of items) {
    const value = read(item);

    if (value === null) continue;

    if (!Number.isFinite(value)) return;

    if (!exact && Number.isSafeInteger(value) && Number.isSafeInteger(integer + value)) integer += value;
    else exact = addExact(exact ?? exactDecimal(integer), exactDecimal(value));
  }

  return exact ? decimalNumber(exact) : integer;
}

/** A decimal witness is necessary only when a numerical projection loses a represented term. */
export function integralFromExact(numerator: ExactDecimal, denominator: ExactDecimal): Integral | null {
  const value = decimalNumber(numerator), weight = decimalNumber(denominator);

  if (!Number.isFinite(value) || !Number.isFinite(weight) || weight <= 0) return null;
  const result: Integral = { numerator: value, denominator: weight };

  if (!sameDecimal(exactDecimal(value), numerator) || !sameDecimal(exactDecimal(weight), denominator)) {
    const scale = Math.max(numerator.scale, denominator.scale);

    result.exact = { numerator: String(scaledExactDecimal(numerator, scale)), denominator: String(scaledExactDecimal(denominator, scale)), scale };
  }

  return result;
}

/** A whole recording can keep its actual weighted terms. Safe integer clocks
 * and half-integer readings use the existing centered sum without decimal replay. */
export function captureWeightedIntegral(mean: WeightedMean, visit: VisitExactWeights, originalIntegers: boolean): Integral | null {
  const approximate = mean.integral;

  if (!approximate) return null;
  const magnitude = Math.max(...mean.extrema.map(Math.abs));

  if (originalIntegers && Number.isSafeInteger(approximate.denominator) && Number.isSafeInteger(2 * magnitude * approximate.denominator)) return approximate;
  const { total, weight, common } = exactWeightedTerms(visit);

  // Proportional clipping produces a common divisor; recording-wide summaries
  // own whole pairs, so their unscaled measurement weights remain available.
  return common === undefined ? integralFromExact(total, weight) : null;
}

/** Bounded canonical decimal terms must project to the same numerical evidence.
 * Two finite binary64 decimal inputs and a midpoint require at most 649 decimal places. */
export function copyExactIntegral(exact: ExactIntegral, numerator: number | null, denominator: number | null): ExactIntegral {
  requireJSONRecord(exact);
  const { scale, numerator: n, denominator: d } = exact;

  if (!Number.isSafeInteger(scale) || String(n) !== n || String(d) !== d || !exactTermsFit({ numerator: n, denominator: d, scale }) ||
    !/^(?:0|-?[1-9][0-9]*)$/.test(n) || !/^[1-9][0-9]*$/.test(d) ||
    numerator === null || denominator === null || denominator <= 0 || Number(`${n}e${-scale}`) !== numerator || Number(`${d}e${-scale}`) !== denominator)
    throw new RangeError('Invalid native exact aggregation terms');

  return Object.freeze({ numerator: n, denominator: d, scale });
}

export interface IntegralTerms { numerator: ExactDecimal; denominator: ExactDecimal; divisor?: bigint }

export function exactTerms(integral: Integral): IntegralTerms {
  const exact = integral.exact;

  return exact ? { numerator: { coefficient: BigInt(exact.numerator), scale: exact.scale }, denominator: { coefficient: BigInt(exact.denominator), scale: exact.scale },
    ...(exact.divisor !== undefined && { divisor: BigInt(exact.divisor) }) } :
    { numerator: exactDecimal(integral.numerator), denominator: exactDecimal(integral.denominator) };
}

function multiplyCoefficient(value: ExactDecimal, factor: bigint): ExactDecimal {
  return { coefficient: value.coefficient * factor, scale: value.scale };
}

function reduceTerms(terms: IntegralTerms): IntegralTerms {
  if (terms.divisor === undefined) return terms;
  const { numerator, denominator, divisor } = terms;
  const scale = Math.max(numerator.scale, denominator.scale), n = scaledExactDecimal(numerator, scale), d = scaledExactDecimal(denominator, scale);
  const reduction = greatestCommonDivisor(divisor, greatestCommonDivisor(n, d));
  const reduced = divisor / reduction;

  return { numerator: { scale, coefficient: n / reduction }, denominator: { scale, coefficient: d / reduction },
    ...(reduced !== BigInt(1) && { divisor: reduced }) };
}

/** Sum exact terms using a least common multiple of divisors only for genuinely
 * fractional weights. Whole guarded pairs cancel their divisor first. */
export function combineExactTerms(terms: Iterable<IntegralTerms>): IntegralTerms {
  const zero = exactDecimal(0), one = BigInt(1);
  let total: IntegralTerms = { numerator: zero, denominator: zero };

  for (const original of terms) {
    if (total.divisor === undefined && original.divisor === undefined) {
      total = { numerator: addExact(total.numerator, original.numerator), denominator: addExact(total.denominator, original.denominator) };

      continue;
    }

    const item = reduceTerms(original);
    const left = total.divisor ?? one, right = item.divisor ?? one;
    const common = left === right ? left : greatestCommonDivisor(left, right);
    const a = right / common, b = left / common, divisor = left * a;

    total = reduceTerms({ numerator: addExact(multiplyCoefficient(total.numerator, a), multiplyCoefficient(item.numerator, b)),
      denominator: addExact(multiplyCoefficient(total.denominator, a), multiplyCoefficient(item.denominator, b)), ...(divisor !== one && { divisor }) });
  }

  return total;
}

function projectRational(value: ExactDecimal, divisor: bigint): number {
  const scale = Math.max(0, value.scale), coefficient = scaledExactDecimal(value, scale);
  const units = divisor * BigInt(`1${'0'.repeat(scale)}`);

  return coefficient < BigInt(0) ? -exactRatioAsNumber(-coefficient, units) : exactRatioAsNumber(coefficient, units);
}

/** Keep the existing decimal witness whenever the common divisor cancels
 * or has a compact terminating expansion. Otherwise save the reduced ratio. */
export function integralFromTerms(terms: IntegralTerms): Integral | null {
  const reduced = reduceTerms(terms);
  const { numerator, denominator, divisor } = reduced;

  if (divisor === undefined) return integralFromExact(numerator, denominator);
  let remainder = divisor, twos = 0, fives = 0;

  while (remainder % BigInt(2) === BigInt(0)) {
    remainder /= BigInt(2);
    twos++;
  }

  while (remainder % BigInt(5) === BigInt(0)) {
    remainder /= BigInt(5);
    fives++;
  }

  const expansion = Math.max(twos, fives);

  if (remainder === BigInt(1) && Math.max(numerator.scale, denominator.scale) + expansion <= MAX_EXACT_TERM_SCALE) {
    let factor = BigInt(1);

    for (let index = twos; index < expansion; index++) factor *= BigInt(2);

    for (let index = fives; index < expansion; index++) factor *= BigInt(5);

    const decimal = integralFromExact({ coefficient: numerator.coefficient * factor, scale: numerator.scale + expansion },
      { coefficient: denominator.coefficient * factor, scale: denominator.scale + expansion });

    if (!decimal?.exact || exactTermsFit(decimal.exact)) return decimal;
  }

  const value = projectRational(numerator, divisor), weight = projectRational(denominator, divisor);

  if (!Number.isFinite(value) || !Number.isFinite(weight) || weight <= 0) return null;
  const scale = Math.max(numerator.scale, denominator.scale);

  return { numerator: value, denominator: weight, exact: { numerator: String(scaledExactDecimal(numerator, scale)),
    denominator: String(scaledExactDecimal(denominator, scale)), scale, divisor: String(divisor) } };
}

/** A selected event may own a rational term; ordinary activity evidence
 * continues to use the original bounded decimal representation. */
export function copyEventExactIntegral(exact: EventExactIntegral, numerator: number, denominator: number): EventExactIntegral {
  requireJSONRecord(exact);

  if (exact.divisor === undefined) return copyExactIntegral(exact, numerator, denominator);
  const { scale, numerator: n, denominator: d, divisor } = exact;

  if (!Number.isSafeInteger(scale) || String(n) !== n || String(d) !== d || String(divisor) !== divisor || !exactTermsFit(exact) ||
    !/^(?:0|-?[1-9][0-9]*)$/.test(n) || !/^[1-9][0-9]*$/.test(d) || !/^[1-9][0-9]*$/.test(divisor) ||
    divisor === '1') throw new RangeError('Invalid native exact aggregation terms');
  const canonical = integralFromTerms({ numerator: { coefficient: BigInt(n), scale }, denominator: { coefficient: BigInt(d), scale }, divisor: BigInt(divisor) });

  if (!canonical?.exact || canonical.exact.divisor !== divisor || canonical.exact.numerator !== n || canonical.exact.denominator !== d || canonical.exact.scale !== scale ||
    canonical.numerator !== numerator || canonical.denominator !== denominator) throw new RangeError('Invalid native exact aggregation terms');

  return Object.freeze({ numerator: n, denominator: d, scale, divisor });
}

/** Live calculations can resolve a large rational without saving it. A
 * selection that needs the originals cannot emit terms its reader rejects. */
export function requireRetainableIntervalTerms(integral: Integral | null): void {
  if (integral?.exact && !exactTermsFit(integral.exact)) throw new RangeError('Selecting native interval overlap exceeds exact aggregation capacity');
}

export function sameIntegral(left: Integral, right: Integral): boolean {
  if (!left.exact && !right.exact) return left.numerator === right.numerator && left.denominator === right.denominator;

  const a = exactTerms(left), b = exactTerms(right);

  if (a.divisor === undefined && b.divisor === undefined) return sameDecimal(a.numerator, b.numerator) && sameDecimal(a.denominator, b.denominator);
  const leftDivisor = a.divisor ?? BigInt(1), rightDivisor = b.divisor ?? BigInt(1);

  return sameDecimal(multiplyCoefficient(a.numerator, rightDivisor), multiplyCoefficient(b.numerator, leftDivisor)) &&
    sameDecimal(multiplyCoefficient(a.denominator, rightDivisor), multiplyCoefficient(b.denominator, leftDivisor));
}

/** A reported or historical average has only an estimated active-duration denominator. */
export function durationEstimate(value: number, seconds: number | null | undefined, exact = false): Integral | null {
  if (seconds === undefined || seconds === null) return null;
  const denominator = millisecondsFromSeconds(seconds);

  if (exact && seconds > 0) {
    const weight = multiplyExact(exactDecimal(seconds), { coefficient: BigInt(1000), scale: 0 });

    return integralFromExact(multiplyExact(exactDecimal(value), weight), weight);
  }

  return { numerator: value * denominator, denominator };
}

/** A deterministic compensated combination shared by actual and estimated weights. */
export function combineIntegrals(contributions: Integral[]): Integral | null {
  const numerator = new CompensatedSum(), denominator = new CompensatedSum();

  for (const item of contributions.sort((a, b) => a.numerator - b.numerator || a.denominator - b.denominator)) {
    numerator.add(item.numerator);
    denominator.add(item.denominator);
  }

  return denominator.value > 0 && Number.isFinite(numerator.value) && Number.isFinite(denominator.value) ?
    { numerator: numerator.value, denominator: denominator.value } : null;
}

/** Ordinary reported and measured means retain their compensated projection.
 * A clipped retained ratio combines before the single binary64 quotient. */
export function unroundedIntegralMean(contributions: Integral[]): number | null {
  if (!contributions.some(item => item.exact?.divisor !== undefined)) {
    const integral = combineIntegrals(contributions);

    return integral ? integral.numerator / integral.denominator : null;
  }

  const { numerator, denominator } = combineExactTerms(contributions.map(exactTerms));
  const scale = Math.max(numerator.scale, denominator.scale), n = scaledExactDecimal(numerator, scale), d = scaledExactDecimal(denominator, scale);

  return d <= BigInt(0) ? null : n < BigInt(0) ? -exactRatioAsNumber(-n, d) : exactRatioAsNumber(n, d);
}

/** Round the combined rational quotient once, after pooling the actual terms. */
export function roundedIntegralMean(contributions: readonly Integral[], rounding: IntegralRounding = 'nearest'): number | null {
  if (contributions.some(item => item.exact?.divisor !== undefined)) {
    if (contributions.some(item => !Number.isFinite(item.numerator) || !Number.isFinite(item.denominator))) return null;
    const { numerator, denominator } = combineExactTerms(contributions.map(exactTerms));

    return denominator.coefficient > BigInt(0) ? roundedExactRatio(numerator, denominator, rounding) : null;
  }

  let numerator: ExactDecimal = { coefficient: BigInt(0), scale: 0 }, denominator = numerator;

  for (const contribution of contributions) {
    if (!Number.isFinite(contribution.numerator) || !Number.isFinite(contribution.denominator)) return null;
    const terms = exactTerms(contribution);

    numerator = addExact(numerator, terms.numerator);
    denominator = addExact(denominator, terms.denominator);
  }

  return denominator.coefficient > BigInt(0) ? roundedExactRatio(numerator, denominator, rounding) : null;
}

/** Compare a saved mean with the actual represented integral. */
export function matchesIntegralMean(integral: Integral, value: number, rounded: boolean): boolean {
  return rounded ? roundedIntegralMean([integral]) === value :
    integral.numerator / integral.denominator === value || integral.numerator === value * integral.denominator;
}
