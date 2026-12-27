import { addExact, exactDecimal, scaledExactDecimal, type ExactDecimal } from '../../streams/recording-clock';

/** Neumaier compensated summation retains small contributions beside a large sum. */
export class CompensatedSum {
  private total = 0;
  private correction = 0;

  add(value: number): void {
    const next = this.total + value;
    this.correction += Math.abs(this.total) >= Math.abs(value) ? (this.total - next) + value : (value - next) + this.total;
    this.total = next;
  }

  get value(): number {
    return this.total + this.correction;
  }
}

type VisitWeights = (add: (value: number, weight: number) => void) => void;

export type AddExactWeight = (value: ExactDecimal, weight: ExactDecimal, divisor?: ExactDecimal) => void;

export type VisitExactWeights = (add: AddExactWeight) => void;

export function multiplyExact(left: ExactDecimal, right: ExactDecimal): ExactDecimal {
  return { coefficient: left.coefficient * right.coefficient, scale: left.scale + right.scale };
}

/** Accumulate exact weighted terms, with a common divisor only for proportionally clipped weights. */
export function exactWeightedTerms(visit: VisitExactWeights) {
  let weight: ExactDecimal = { coefficient: BigInt(0), scale: 0 }, total = weight;

  // Only clipped guarded pairs require a fractional weight. Keep a common
  // denominator for those terms, which cancels in the final weighted mean.
  let common: ExactDecimal | undefined;
  visit((value, duration, divisor) => {
    const scaled = common ? multiplyExact(duration, common) : duration;

    if (divisor) {
      weight = multiplyExact(weight, divisor);
      total = multiplyExact(total, divisor);
      common = common ? multiplyExact(common, divisor) : divisor;
    }

    weight = addExact(weight, scaled);
    total = addExact(total, multiplyExact(value, scaled));
  });

  return { total, weight, common };
}

/** Resolve an uncertain integer rounding boundary using the represented
 * decimal values and durations. Round only the final rational quotient. */
function exactRoundedMean(visit: VisitExactWeights): number {
  const { total, weight } = exactWeightedTerms(visit);

  return roundedExactRatio(total, weight);
}

export type IntegralRounding = 'nearest' | 'ceiling';

/** Round a ratio of exact decimal terms with Math.round's tie direction or Math.ceil. */
export function roundedExactRatio(total: ExactDecimal, weight: ExactDecimal, rounding: IntegralRounding = 'nearest'): number {
  const zero = BigInt(0), one = BigInt(1), two = BigInt(2);
  const scale = Math.max(total.scale, weight.scale);
  const numerator = scaledExactDecimal(total, scale), denominator = scaledExactDecimal(weight, scale);

  if (rounding === 'ceiling') {
    const quotient = numerator / denominator;
    const result = numerator > zero && numerator % denominator !== zero ? quotient + one : quotient;

    return result === zero && numerator < zero ? -0 : Number(result);
  }

  const rounded = numerator * two + denominator, divisor = denominator * two;
  const quotient = rounded / divisor;
  const result = rounded < zero && rounded % divisor !== zero ? quotient - one : quotient;

  return result === zero && numerator < zero ? -0 : Number(result);
}

/** Center the weighted sum on an observed or fixed reference value. Constant
 * means remain exact even when the supported durations are fractional. */
export class WeightedMean {
  private reference?: number;
  private readonly weights = new CompensatedSum();
  private readonly deviations = new CompensatedSum();
  private minimum = Infinity;
  private maximum = -Infinity;
  private count = 0;

  constructor(reference?: number) {
    this.reference = reference;
  }

  add(value: number, weight: number): void {
    this.reference ??= value;
    this.minimum = Math.min(this.minimum, value);
    this.maximum = Math.max(this.maximum, value);
    this.count++;
    this.weights.add(weight);
    this.deviations.add((value - this.reference) * weight);
  }

  get extrema(): number[] {
    return this.count ? [this.minimum, this.maximum] : [];
  }

  get value(): number | null {
    const weight = this.weights.value;

    if (this.reference === undefined || !(weight > 0)) return null;

    return this.minimum === this.maximum && this.reference !== this.minimum ? this.minimum : this.reference + this.deviations.value / weight;
  }

  /** Retain the unrounded centered numerator and its actual accumulated weight. */
  get integral(): { numerator: number; denominator: number } | null {
    const denominator = this.weights.value;

    return this.reference !== undefined && denominator > 0 ? { numerator: this.reference * denominator + this.deviations.value, denominator } : null;
  }

  /** The error bound only selects a calculation path. It covers the ordinary
   * accumulation of the centered products and weights, including subnormal
   * arithmetic. Values near the boundary are decided by exact arithmetic. */
  rounded(visit: VisitWeights): number | null {
    return this.roundedExact(add => visit((value, weight) => add(exactDecimal(value), exactDecimal(weight))), true);
  }

  /** Replay original operands when the approximate terms themselves contain
   * arithmetic, such as a midpoint or proportional overlap. When the input
   * values are original, a constant series needs no replay of its weights.
   * Endpoint scale bounds cancellation in the approximate duration and, for
   * guarded pairs, both subtractions used in the proportional weight. */
  roundedExact(visit: VisitExactWeights, exactValues = false, endpointScale = 0): number | null {
    const mean = this.value;

    if (mean === null) return null;

    if (exactValues && this.minimum === this.maximum) return Math.round(this.minimum);
    const magnitude = Math.max(Math.abs(this.minimum), Math.abs(this.maximum)), weight = this.weights.value;
    const error = 8 * Number.EPSILON * magnitude * (this.count + 1) + 8 * Number.MIN_VALUE * this.count / weight;
    // Bound a clock subtraction by the scale of its two original endpoints.
    // For guarded weights the period is no greater than the approximate
    // elapsed time, so the two subtraction errors bound the ratio's error.
    const weightError = 16 * Number.EPSILON * endpointScale * this.count;
    const lowerWeight = weight - weightError;
    // The total absolute weight error shifts the mean by at most the value
    // range times that error, divided by a lower bound for exact weight.
    const clockError = lowerWeight > 0 ? (this.maximum - this.minimum) * weightError / lowerWeight : Infinity;
    const distance = Math.abs(mean - Math.floor(mean) - 0.5);

    return distance > error + clockError ? Math.round(mean) : exactRoundedMean(visit);
  }
}
