import type { NativeAggregationEvidence } from '../../activities/activity-calculation-evidence';
import { addExact, compareExactDecimals, exactDecimal, millisecondsFromSeconds, scaledExactDecimal, type ExactDecimal } from '../../streams/recording-clock';
import { requireJSONRecord } from '../../streams/recording-json';
import { CompensatedSum, exactWeightedTerms, multiplyExact, roundedExactRatio, type IntegralRounding, type VisitExactWeights, type WeightedMean } from './compensated-sum';

type ExactIntegral = NonNullable<NativeAggregationEvidence['exact']>;

export interface Integral {
  numerator: number;
  denominator: number;
  exact?: ExactIntegral;
}

export interface NativeMeanIntegral {
  integral: Integral;
  weighting: 'measurement-integral' | 'sample-count';
}

function sameDecimal(left: ExactDecimal, right: ExactDecimal): boolean {
  return compareExactDecimals(left, right) === 0;
}

export function decimalNumber(value: ExactDecimal): number {
  return Number(`${value.coefficient}e${-value.scale}`);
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

  if (!Number.isSafeInteger(scale) || Math.abs(scale) > 650 || String(n) !== n || String(d) !== d || n.length > 960 || d.length > 960 ||
    !/^(?:0|-?[1-9][0-9]*)$/.test(n) || !/^[1-9][0-9]*$/.test(d) ||
    numerator === null || denominator === null || denominator <= 0 || Number(`${n}e${-scale}`) !== numerator || Number(`${d}e${-scale}`) !== denominator)
    throw new RangeError('Invalid native exact aggregation terms');

  return Object.freeze({ numerator: n, denominator: d, scale });
}

export function exactTerms(integral: Integral): { numerator: ExactDecimal; denominator: ExactDecimal } {
  const exact = integral.exact;

  return exact ? { numerator: { coefficient: BigInt(exact.numerator), scale: exact.scale }, denominator: { coefficient: BigInt(exact.denominator), scale: exact.scale } } :
    { numerator: exactDecimal(integral.numerator), denominator: exactDecimal(integral.denominator) };
}

export function sameIntegral(left: Integral, right: Integral): boolean {
  if (!left.exact && !right.exact) return left.numerator === right.numerator && left.denominator === right.denominator;

  const a = exactTerms(left), b = exactTerms(right);

  return sameDecimal(a.numerator, b.numerator) && sameDecimal(a.denominator, b.denominator);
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

/** Round the combined rational quotient once, after pooling the actual terms. */
export function roundedIntegralMean(contributions: readonly Integral[], rounding: IntegralRounding = 'nearest'): number | null {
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
