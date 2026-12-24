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

/** Resolve an uncertain integer rounding boundary using the represented
 * decimal values and durations. Round only the final rational quotient. */
function exactRoundedMean(visit: VisitWeights): number {
  const zero = BigInt(0), one = BigInt(1), two = BigInt(2);
  let weight: ExactDecimal = { coefficient: zero, scale: 0 }, total = weight;

  visit((value, duration) => {
    const v = exactDecimal(value), w = exactDecimal(duration);
    weight = addExact(weight, w);
    total = addExact(total, { coefficient: v.coefficient * w.coefficient, scale: v.scale + w.scale });
  });
  const scale = Math.max(total.scale, weight.scale);
  const numerator = scaledExactDecimal(total, scale), denominator = scaledExactDecimal(weight, scale);
  const rounded = numerator * two + denominator, divisor = denominator * two;
  const quotient = rounded / divisor;
  const result = rounded < zero && rounded % divisor !== zero ? quotient - one : quotient;

  return result === zero && numerator < zero ? -0 : Number(result);
}

/** Center the weighted sum on an observed value, so a constant mean stays
 * exact even when the supported durations have fractional representations. */
export class WeightedMean {
  private reference?: number;
  private readonly weights = new CompensatedSum();
  private readonly deviations = new CompensatedSum();
  private minimum = Infinity;
  private maximum = -Infinity;
  private count = 0;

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

    return this.reference !== undefined && weight > 0 ? this.reference + this.deviations.value / weight : null;
  }

  /** The error bound only selects a calculation path. It covers the ordinary
   * accumulation of the centered products and weights, including subnormal
   * arithmetic. Values near the boundary are decided by exact arithmetic. */
  rounded(visit: VisitWeights): number | null {
    const mean = this.value;

    if (mean === null) return null;

    if (this.minimum === this.maximum) return Math.round(this.minimum);
    const magnitude = Math.max(Math.abs(this.minimum), Math.abs(this.maximum));
    const error = 8 * Number.EPSILON * magnitude * (this.count + 1) + 8 * Number.MIN_VALUE * this.count / this.weights.value;
    const distance = Math.abs(mean - Math.floor(mean) - 0.5);

    return distance > error ? Math.round(mean) : exactRoundedMean(visit);
  }
}
