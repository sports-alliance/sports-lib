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

/** Center the weighted sum on an observed value, so a constant mean stays
 * exact even when the supported durations have fractional representations. */
export class WeightedMean {
  private reference?: number;
  private readonly weights = new CompensatedSum();
  private readonly deviations = new CompensatedSum();

  add(value: number, weight: number): void {
    this.reference ??= value;
    this.weights.add(weight);
    this.deviations.add((value - this.reference) * weight);
  }

  get value(): number | null {
    const weight = this.weights.value;

    return this.reference !== undefined && weight > 0 ? this.reference + this.deviations.value / weight : null;
  }
}
