import { addExact, exactDecimal, millisecondsFromSeconds, shiftRecordingTime, type ExactDecimal } from '../../../streams/recording-clock';
import { CompensatedSum } from '../compensated-sum';
import { TrainingStressScoreMethod } from '../../../data/data.training-stress-score-method';
import type { DataEvent } from '../../../data/data.event';
import { calculateNormalizedPower } from '../normalized-power';
import type { TrainingStressScoreHrAlgorithm } from './tss-evaluation';

export interface TssSample {
  duration: number;
  power?: number | null;
  speed?: number | null;
  verticalSpeed?: number | null;
  grade?: number | null;
  hr?: number | null;
}

export interface TssInput {
  totalDurationWithoutPauses: number;
  functionalThresholdPower?: number;
  normalizedPower?: number;
  /** Legacy name: this is threshold speed in metres/second, not seconds per distance. */
  functionalThresholdPace?: number;
  lactateThresholdHR?: number;
  maxHeartRate?: number;
  restingHeartRate?: number;
  swimSpeed?: number;
  thresholdSwimSpeed?: number;
  metScore?: number;
  thresholdMet?: number;
  gender?: string;
  samples: TssSample[];
  /** Explicit timer boundaries on the sample clock; used by rolling pace calculation. */
  timerEvents?: DataEvent[];
}

export interface TssCalculationResult {
  calculationMethod:
    | typeof TrainingStressScoreMethod.POWER
    | typeof TrainingStressScoreMethod.HR
    | typeof TrainingStressScoreMethod.PACE
    | typeof TrainingStressScoreMethod.SWIM_PACE
    | typeof TrainingStressScoreMethod.MET;
  trainingStressScore: number;
  intensityFactor?: number;
  normalizedPower?: number;
  averageGradeAdjustedPace?: number;
  hrAlgorithm?: TrainingStressScoreHrAlgorithm;
}

const BANISTER_A = 0.64;
const BANISTER_K_MALE_OR_UNKNOWN = 1.92;
const BANISTER_K_FEMALE = 1.67;
const DEFAULT_MET_THRESHOLD = 10;

/** Equal-energy flat running speed for a supported grade, using the existing Minetti cost clamp. */
export function gradedRunningSpeed(speed: number, grade: number): number {
  if (speed === 0) return 0;
  const slope = Math.min(0.45, Math.max(-0.45, grade));

  const cost = 155.4 * Math.pow(slope, 5) - 30.4 * Math.pow(slope, 4) - 43.3 * Math.pow(slope, 3) +
    46.3 * Math.pow(slope, 2) + 19.5 * slope + 3.6;

  return Number.isFinite(cost) && cost > 0 ? speed * cost / 3.6 : NaN;
}

export class TssCalculator {
  private static readonly TSS_MIN = 0;
  private static readonly TSS_MAX = 9999;

  public static estimateMetScore(energyConsumption: number, userWeight: number, totalDurationWithoutPauses: number): number {
    if (![energyConsumption, userWeight, totalDurationWithoutPauses].every(value => Number.isFinite(value) && value > 0)) {
      return 0;
    }
    return (3600 * energyConsumption) / (userWeight * totalDurationWithoutPauses);
  }

  public static calculatePowerTss(input: TssInput): TssCalculationResult | null {
    const functionalThresholdPower = this.positive(input.functionalThresholdPower);
    const normalizedPower = input.normalizedPower === 0 ? 0 : this.positive(input.normalizedPower);
    const totalDurationWithoutPauses = this.positive(input.totalDurationWithoutPauses);
    if (functionalThresholdPower === null || normalizedPower === null || totalDurationWithoutPauses === null) {
      return null;
    }

    try {
      const intensityFactor = normalizedPower / functionalThresholdPower;
      const tss =
        (100 * totalDurationWithoutPauses * normalizedPower * intensityFactor) / (functionalThresholdPower * 3600);

      return this.applyRangeCheck({
        calculationMethod: TrainingStressScoreMethod.POWER,
        trainingStressScore: tss,
        intensityFactor,
        normalizedPower
      });
    } catch {
      return null;
    }
  }

  public static calculatePaceTss(input: TssInput): TssCalculationResult | null {
    const thresholdSpeed = this.positive(input.functionalThresholdPace);
    const durationSeconds = this.positive(input.totalDurationWithoutPauses);
    if (thresholdSpeed === null || durationSeconds === null) {
      return null;
    }

    const samples = input.samples.slice().sort((left, right) => left.duration - right.duration);
    const adjustedSpeed = samples.map(sample => {
      const speed = sample.speed;

      if (speed === undefined || speed === null || !Number.isFinite(speed) || speed < 0) return NaN;
      // A recorded stationary second remains zero even when grade is unavailable.
      if (speed === 0) return 0;
      const grade = this.resolveSampleGrade(sample, speed);

      if (grade === null) return NaN;

      return gradedRunningSpeed(speed, grade);
    });
    // Pace uses the same fourth-power normalization on the one-second grid as NP:
    // retain zeroes, require complete windows and restart at gaps or timer pauses.
    const normalizedGradedSpeed = calculateNormalizedPower(adjustedSpeed,
      samples.map(sample => sample.duration), input.timerEvents);

    return this.calculateNormalizedPaceTss(normalizedGradedSpeed, thresholdSpeed, durationSeconds);
  }

  /** @internal Apply the same range and physiological score to the native rolling result. */
  static calculateNormalizedPaceTss(normalizedGradedSpeed: number | null, thresholdSpeed: number, durationSeconds: number): TssCalculationResult | null {
    if (normalizedGradedSpeed === null || !Number.isFinite(normalizedGradedSpeed) || normalizedGradedSpeed < 0 ||
      this.positive(thresholdSpeed) === null || this.positive(durationSeconds) === null) return null;

    const intensityFactor = normalizedGradedSpeed / thresholdSpeed;
    return this.applyRangeCheck({
      calculationMethod: TrainingStressScoreMethod.PACE,
      trainingStressScore: 100 * (durationSeconds / 3600) * Math.pow(intensityFactor, 2),
      intensityFactor,
      averageGradeAdjustedPace: normalizedGradedSpeed
    });
  }

  public static calculateHrTss(input: TssInput): TssCalculationResult | null {
    if (this.positive(input.totalDurationWithoutPauses) === null) return null;
    const maxHeartRate = this.positive(input.maxHeartRate);
    const restingHeartRate = this.positive(input.restingHeartRate);
    const threshold = this.positive(input.lactateThresholdHR);
    if (maxHeartRate === null || restingHeartRate === null || threshold === null ||
        !(restingHeartRate < threshold && threshold < maxHeartRate)) {
      return null;
    }
    const samples = input.samples
      .filter(sample => Number.isFinite(sample.duration) && sample.duration >= 0)
      .sort((left, right) => left.duration - right.duration);
    if (!samples.length) {
      return null;
    }
    return this.calculateBanisterHrTss(samples, maxHeartRate, restingHeartRate, threshold, input.gender);
  }

  public static calculateSwimTss(input: TssInput): TssCalculationResult | null {
    const swimSpeed = this.positive(input.swimSpeed);
    const thresholdSwimSpeed = this.positive(input.thresholdSwimSpeed);
    const duration = this.positive(input.totalDurationWithoutPauses);
    if (swimSpeed === null || thresholdSwimSpeed === null || duration === null) {
      return null;
    }

    try {
      const intensityFactor = swimSpeed / thresholdSwimSpeed;
      const tss = 100 * (duration / 3600) * Math.pow(intensityFactor, 3);

      return this.applyRangeCheck({
        calculationMethod: TrainingStressScoreMethod.SWIM_PACE,
        trainingStressScore: tss,
        intensityFactor
      });
    } catch {
      return null;
    }
  }

  /** Existing sports-lib threshold bands, integrated only over observed HR intervals.
   * Sport eligibility and file-calibration validation belong to the activity evaluator.
   * Exactly 100% of threshold earns 100 TSS/hour; other exact boundaries retain the lower band.
   * No rest/max or threshold is inferred.
   */
  public static calculateThresholdHrTss(input: TssInput): TssCalculationResult | null {
    const threshold = this.positive(input.lactateThresholdHR);
    if (threshold === null || this.positive(input.totalDurationWithoutPauses) === null) return null;
    const limits = [0, 0.27, 0.54, 0.82, 0.855, 0.89, 0.94, 1, 1.03, 1.06];
    const rates = [20, 30, 40, 50, 60, 70, 80, 100, 120, 140];
    const samples = input.samples.filter(sample => Number.isFinite(sample.duration) && sample.duration >= 0)
      .sort((left, right) => left.duration - right.duration);

    const weightedMs = this.accumulateHeartRateMilliseconds(samples, sample => {
      let band = 0;
      const hr = sample.hr as number;
      for (let index = 1; index < limits.length; index++) {
        if (hr > limits[index] * threshold || (limits[index] === 1 && hr === threshold)) band = index;
      }

      return rates[band];
    }, true);

    return this.applyRangeCheck({ calculationMethod: TrainingStressScoreMethod.HR,
      trainingStressScore: weightedMs / 3600000, hrAlgorithm: 'THRESHOLD' });
  }

  public static calculateMetTss(input: TssInput): TssCalculationResult | null {
    const metScore = this.positive(input.metScore);
    const duration = this.positive(input.totalDurationWithoutPauses);
    const thresholdMet = this.positive(input.thresholdMet) ?? DEFAULT_MET_THRESHOLD;
    if (metScore === null || duration === null || thresholdMet <= 0) {
      return null;
    }

    try {
      const intensityFactor = metScore / thresholdMet;
      const tss = 100 * (duration / 3600) * Math.pow(intensityFactor, 2);

      return this.applyRangeCheck({
        calculationMethod: TrainingStressScoreMethod.MET,
        trainingStressScore: tss,
        intensityFactor
      });
    } catch {
      return null;
    }
  }

  private static calculateBanisterHrTss(
    samples: TssSample[],
    maxHeartRate: number,
    restingHeartRate: number | null,
    lactateThresholdHR: number,
    gender?: string
  ): TssCalculationResult | null {
    if (restingHeartRate === null || maxHeartRate <= restingHeartRate) {
      return null;
    }

    const k = this.isFemale(gender) ? BANISTER_K_FEMALE : BANISTER_K_MALE_OR_UNKNOWN;
    const thresholdDhr = (lactateThresholdHR - restingHeartRate) / (maxHeartRate - restingHeartRate);
    const thresholdLoad = thresholdDhr * BANISTER_A * Math.exp(k * thresholdDhr);

    if (!Number.isFinite(thresholdLoad) || thresholdLoad <= 0) return null;

    // Normalize the existing per-minute Banister load before integrating duration.
    // Equal threshold loads cancel exactly regardless of how time is partitioned.
    const weightedMs = this.accumulateHeartRateMilliseconds(samples, sample => {
      const hr = sample.hr as number;
      const dHrr = this.clamp((hr - restingHeartRate) / (maxHeartRate - restingHeartRate), 0, 1);

      return (dHrr * BANISTER_A * Math.exp(k * dHrr)) / thresholdLoad;
    });

    return this.applyRangeCheck({
      calculationMethod: TrainingStressScoreMethod.HR,
      hrAlgorithm: 'BANISTER',
      trainingStressScore: weightedMs * 100 / 3600000
    });
  }

  /** Integrate existing load weights in the recording millisecond unit.
   * Adjacent equal weights share one elapsed span. Integer threshold rates
   * also admit exact decimal products when the source clock is fractional. */
  private static accumulateHeartRateMilliseconds(samples: TssSample[], weightForSample: (sample: TssSample) => number, integerWeights = false): number {
    let previousDuration: number | null = null;
    let start = 0, end = 0, weight: number | undefined;
    let covered = false;
    const sum = new CompensatedSum();
    let exact: ExactDecimal | undefined;

    const flush = () => {
      if (weight === undefined) return;

      if (!integerWeights) sum.add(weight * millisecondsFromSeconds(shiftRecordingTime(end, -start)));
      else {
        const left = start * 1000, right = end * 1000;
        const product = (right - left) * weight;

        if (!exact && Number.isSafeInteger(left) && Number.isSafeInteger(right) && left / 1000 === start && right / 1000 === end &&
          Number.isSafeInteger(product) && Number.isSafeInteger(sum.value + product)) sum.add(product);
        else {
          const from = exactDecimal(start), to = exactDecimal(end);
          const span = addExact(to, { coefficient: -from.coefficient, scale: from.scale });

          exact = addExact(exact ?? exactDecimal(sum.value), { coefficient: span.coefficient * BigInt(weight), scale: span.scale - 3 });
        }
      }

      weight = undefined;
    };

    for (const sample of samples) {
      // Explicit invalidity interrupts both interval ownership and accumulation.
      if (!Number.isFinite(sample.hr) || (sample.hr as number) <= 0) {
        flush();
        previousDuration = null;

        continue;
      }

      const left = previousDuration;
      previousDuration = sample.duration;

      if (left === null || sample.duration <= left) continue;
      const next = weightForSample(sample);

      if (!Number.isFinite(next) || next < 0) continue;

      if (weight !== next || left !== end) {
        flush();
        start = left;
        weight = next;
      }

      end = sample.duration;
      covered = true;
    }

    flush();

    // Fully observed resting-HR intervals legitimately sum to zero.
    if (!covered) return NaN;

    return exact ? Number(`${exact.coefficient}e${-exact.scale}`) : sum.value;
  }

  private static resolveSampleGrade(sample: TssSample, speed: number): number | null {
    if (Number.isFinite(sample.grade)) {
      return sample.grade as number;
    }

    if (Number.isFinite(sample.verticalSpeed) && speed > 0) {
      return (sample.verticalSpeed as number) / speed;
    }

    return null;
  }

  private static isFemale(gender?: string): boolean {
    if (!gender) {
      return false;
    }

    const normalized = gender.trim().toLowerCase();
    return normalized === 'f' || normalized === 'female' || normalized === 'woman';
  }

  private static applyRangeCheck(result: TssCalculationResult): TssCalculationResult | null {
    if (
      !Number.isFinite(result.trainingStressScore) ||
      result.trainingStressScore < this.TSS_MIN ||
      result.trainingStressScore > this.TSS_MAX
    ) {
      return null;
    }
    return result;
  }

  private static positive(value: number | null | undefined): number | null {
    return Number.isFinite(value) && (value as number) > 0 ? (value as number) : null;
  }

  private static clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
  }
}
