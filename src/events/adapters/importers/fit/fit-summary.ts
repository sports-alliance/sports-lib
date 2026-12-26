import { getFitSummaryPowerBalance } from './fit-power-balance';
import { DataPowerBalanceLeft } from '../../../../data/data.power-balance-left';
import { DataPowerBalanceRight } from '../../../../data/data.power-balance-right';
import { rejectedPoolTiming } from './fit-pool-timing';
import { TIMER_ELAPSED_ROUNDING_TOLERANCE_SECONDS } from '../../../../duration/timing-validity';
import { DataTrainingStressScoreMethod, TrainingStressScoreMethod } from '../../../../data/data.training-stress-score-method';
import { ActivityTypes, ActivityTypesHelper, ActivityTypesMoving } from '../../../../activities/activity.types';
import { DataDuration } from '../../../../data/data.duration';
import { DataElapsedTime } from '../../../../data/data.elapsed-time';
import { DataEnergy } from '../../../../data/data.energy';
import { ActivityInterface } from '../../../../activities/activity.interface';
import { DataDistance } from '../../../../data/data.distance';
import { DataPause } from '../../../../data/data.pause';
import { DataIntensity } from '../../../../data/data.intensity';
import { DataInterface } from '../../../../data/data.interface';
import { DataCadenceAvg } from '../../../../data/data.cadence-avg';
import { DataPowerAvg } from '../../../../data/data.power-avg';
import { DataSpeedAvg } from '../../../../data/data.speed-avg';
import { DataCadenceMax } from '../../../../data/data.cadence-max';
import { DataPowerMax } from '../../../../data/data.power-max';
import { DataAscent } from '../../../../data/data.ascent';
import { DataDescent } from '../../../../data/data.descent';
import { DataHeartRateAvg } from '../../../../data/data.heart-rate-avg';
import { DataHeartRateMax } from '../../../../data/data.heart-rate-max';
import { DataSpeedMax } from '../../../../data/data.speed-max';
import { DataHeartRateMin } from '../../../../data/data.heart-rate-min';
import { DataPowerMin } from '../../../../data/data.power-min';
import { DataAerobicTrainingEffect } from '../../../../data/data-aerobic-training-effect';
import { convertSpeedToPace, convertSpeedToSwimPace, isNumber, isNumberOrString } from '../../../utilities/helpers';
import { DataRecoveryTime } from '../../../../data/data.recovery-time';
import { DataPeakEPOC } from '../../../../data/data.peak-epoc';
import { DataFeeling } from '../../../../data/data.feeling';
import { DataTemperatureMax } from '../../../../data/data.temperature-max';
import { DataTemperatureMin } from '../../../../data/data.temperature-min';
import { DataTemperatureAvg } from '../../../../data/data.temperature-avg';
import { DataSpeedMin } from '../../../../data/data.speed-min';
import { DataCadenceMin } from '../../../../data/data.cadence-min';
import { DataSWOLF25m } from '../../../../data/data.swolf-25m';
import { DataDescription } from '../../../../data/data.description';
import { DataVO2Max } from '../../../../data/data.vo2-max';
import { DataMovingTime } from '../../../../data/data.moving-time';
import { ActivityUtilities } from '../../../utilities/activity.utilities';
import { DataTimerTime } from '../../../../data/data.timer-time';
import { DataTotalCycles } from '../../../../data/data-total-cycles';
import { DataPoolLength } from '../../../../data/data.pool-length';
import { DataActiveLengths } from '../../../../data/data-active-lengths';
import { DataActiveLap } from '../../../../data/data-active-lap';
import { DataSWOLF50m } from '../../../../data/data.swolf-50m';
import { DataPowerTorqueEffectivenessLeft } from '../../../../data/data.power-torque-effectiveness-left';
import { DataPowerTorqueEffectivenessRight } from '../../../../data/data.power-torque-effectiveness-right';
import { DataPowerPedalSmoothnessLeft } from '../../../../data/data.power-pedal-smoothness-left';
import { DataPowerPedalSmoothnessRight } from '../../../../data/data.power-pedal-smoothness-right';
import { DataFTP } from '../../../../data/data.ftp';
import { DataPowerNormalized } from '../../../../data/data.power-normalized';
import { DataPowerIntensityFactor } from '../../../../data/data.power-intensity-factor';
import { DataTrainingStressScore } from '../../../../data/data.training-stress-score';
import { DataPowerWork } from '../../../../data/data.power-work';
import { DataCyclingStandingTime } from '../../../../data/data.cycling-standing-time';
import { DataCyclingSeatedTime } from '../../../../data/data.cycling-seated-time';
import { DataGroundContactTimeAvg } from '../../../../data/data.ground-contact-time-avg';
import { DataGroundContactTimeBalanceLeft } from '../../../../data/data-ground-contact-time-balance-left';
import { DataGroundContactTimeBalanceRight } from '../../../../data/data-ground-contact-time-balance-right';
import { DataGroundContactTimePercentageAvg } from '../../../../data/data.running-dynamics';
import { DataDepthMax } from '../../../../data/data.depth-max';
import { DataMetabolicCalories } from '../../../../data/data.metabolic-calories';
import { DataDepthAvg } from '../../../../data/data.dive';
import { DataEffortPaceAvg } from '../../../../data/data.effort-pace-avg';
import { DataAvgStrokeDistance } from '../../../../data/data.avg-stroke-distance';
import { DataAvgStrokeCount } from '../../../../data/data.avg-stroke-count';
import { DataVerticalOscillationAvg } from '../../../../data/data.vertical-oscillation-avg';
import { DataVerticalRatioAvg } from '../../../../data/data.vertical-ratio-avg';
import { DataAvgStrideLength } from '../../../../data/data.avg-stride-length';
import { DataAnaerobicTrainingEffect } from '../../../../data/data-anaerobic-training-effect';
import { DataAvgRespirationRate } from '../../../../data/data.avg-respiration-rate';
import { DataMaxRespirationRate } from '../../../../data/data.max-respiration-rate';
import { DataMinRespirationRate } from '../../../../data/data.min-respiration-rate';
import { DataJumpCount } from '../../../../data/data.jump-count';
import { DataTotalGrit } from '../../../../data/data.total-grit';
import { DataTotalFlow } from '../../../../data/data.total-flow';
import { DataAvgFlow } from '../../../../data/data.avg-flow';
import { DataEstSweatLoss } from '../../../../data/data.est-sweat-loss';
import { DataPrimaryBenefit } from '../../../../data/data.primary-benefit';
import { DataSportProfileName } from '../../../../data/data.sport-profile-name';
import { DataTrainingLoadPeak } from '../../../../data/data.training-load-peak';
import { DataAvgVAM } from '../../../../data/data.avg-vam';
import { DataEndPosition } from '../../../../data/data.end-position';
import { DataStartPosition } from '../../../../data/data.start-position';
import { DataAvgGrit } from '../../../../data/data.avg-grit';
import { DataGradeAvg } from '../../../../data/data.grade-avg';
import { DataGradeMin } from '../../../../data/data.grade-min';
import { DataGradeMax } from '../../../../data/data.grade-max';
import {
  DataBeginningPotentialStamina,
  DataEndingPotentialStamina,
  DataStaminaMin
} from '../../../../data/data.stamina';
import {
  DataJumpDistanceAvg,
  DataJumpDistanceMax,
  DataJumpDistanceMin,
  DataJumpHangTimeAvg,
  DataJumpHangTimeMax,
  DataJumpHangTimeMin,
  DataJumpHeightAvg,
  DataJumpHeightMax,
  DataJumpHeightMin,
  DataJumpRotationsAvg,
  DataJumpRotationsMax,
  DataJumpRotationsMin,
  DataJumpScoreAvg,
  DataJumpScoreMax,
  DataJumpScoreMin,
  DataJumpSpeedAvg,
  DataJumpSpeedMax,
  DataJumpSpeedMin
} from '../../../../data/data.jump-stats';

export { TIMER_ELAPSED_ROUNDING_TOLERANCE_SECONDS } from '../../../../duration/timing-validity';

const MIN_VALID_VO2_MAX = 10;
const MAX_VALID_VO2_MAX = 100;

export function getNumericValue(value: number | string | null | undefined): number | null {
  if (!isNumberOrString(value)) {
    return null;
  }

  const numericValue = Number(value);

  if (!Number.isFinite(numericValue)) {
    return null;
  }

  return numericValue;
}

/**
 * For some unknown reasons... the fit provided total_timer_time & total_elapsed_time could be inverted..
 * Just swap them if that's the case
 */
export function swapTimesIfRequired(object: any): void {
  if (
    isNumber(object.total_timer_time) &&
    isNumber(object.total_elapsed_time) &&
    object.total_elapsed_time < object.total_timer_time
  ) {
    const timeDelta = object.total_timer_time - object.total_elapsed_time;

    // Small inversions are usually a rounding artifact from vendor exporters.
    // Keep semantics consistent (timer <= elapsed) by clamping without swapping.
    if (timeDelta <= TIMER_ELAPSED_ROUNDING_TOLERANCE_SECONDS) {
      object.total_timer_time = object.total_elapsed_time;

      return;
    }

    const realTimerTime = object.total_elapsed_time;
    const realElapsedTime = object.total_timer_time;
    object.total_timer_time = realTimerTime;
    object.total_elapsed_time = realElapsedTime;
  }
}

export function getPositiveNumericValue(value: number | string | null | undefined): number | null {
  if (!isNumberOrString(value)) {
    return null;
  }

  const numericValue = Number(value);

  if (!Number.isFinite(numericValue) || numericValue <= 0) {
    return null;
  }

  return numericValue;
}

export function getPoolLengthMeters(object: any): number | null {
  const poolLength = getNumericValue(object?.pool_length);

  if (poolLength === null) {
    return null;
  }

  // FIT stores pool_length in meters; pool_length_unit controls display only.
  return poolLength;
}

export function getValidVO2MaxValue(value: number | string | null | undefined): number | null {
  const numericValue = getPositiveNumericValue(value);

  if (numericValue === null || numericValue <= MIN_VALID_VO2_MAX || numericValue > MAX_VALID_VO2_MAX) {
    return null;
  }

  return numericValue;
}

// @todo move this to a mapper
export function getFitStatsFromObject(object: any, activity: ActivityInterface, isLap: boolean): DataInterface[] {
  const stats: DataInterface[] = [];
  const shouldExcludeTerrainSummaryMetrics = ActivityTypesHelper.shouldExcludeTerrainSummaryMetrics(activity.type);

  // For some unknown reasons... the fit provided total_timer_time & total_elapsed_time could be inverted..
  // Just invert fields if that's the case
  swapTimesIfRequired(object);

  // TOTAL ELAPSED TIME on Object (activity, lap...)
  let elapsedTime = 0;

  if (isNumber(object.total_elapsed_time)) {
    elapsedTime = object.total_elapsed_time;
  } else if ((object.timestamp - object.start_time) / 1000) {
    elapsedTime = (object.timestamp - object.start_time) / 1000;
  }

  // 0 should be not included aha it's not legit to have a 0 for total timer time
  // And that typically is a device error we should look at the samples
  // Since start and end date are inclusive for sample size eg at time [0] there can be a value
  if (!elapsedTime) {
    elapsedTime = ActivityUtilities.getDataLength(activity.startDate, activity.endDate) - 1;
  }

  const roundedElapsedTime = Math.round(elapsedTime * 100) / 100;
  stats.push(new DataElapsedTime(roundedElapsedTime));

  // TOTAL TIMER TIME on Object (activity, lap...)
  let timerTime = 0;

  if (isNumber(object.total_timer_time)) {
    timerTime = object.total_timer_time;
  }

  // If timer time is unknown then assign elapsedTime value
  if (!timerTime) {
    timerTime = elapsedTime;
  }

  const roundedTimerTime = Math.round(timerTime * 100) / 100;
  stats.push(new DataDuration(roundedTimerTime));
  stats.push(new DataTimerTime(roundedTimerTime));

  // Moving TIME on Object (activity, lap...)
  let movingTime = isNumber(object.total_moving_time) ? object.total_moving_time : 0;

  if (!movingTime) {
    if (object.lengths && object.lengths.length > 0) {
      object.lengths.forEach((lengthVal: any) => {
        if (lengthVal.length_type === 'active') {
          movingTime += lengthVal[rejectedPoolTiming]?.timerTime !== undefined ? NaN : lengthVal.total_timer_time;
        }
      });
    } else if (object.records && object.records.length > 0) {
      const speedThreshold = ActivityTypesMoving.getSpeedThreshold(activity.type);
      object.records.forEach((record: any, index: number) => {
        if ((record.speed || record.enhanced_speed) > speedThreshold) {
          const previousRecordTime =
            object.records[index - 1]?.timestamp || object.start_time || object.records[0].timestamp;

          movingTime += (record.timestamp.getTime() - previousRecordTime.getTime()) / 1000;
        }
      });
    }
  }

  if (isLap) {
    // In case we moved (distance > 0) & moving time is invalid, then set it to timer time value
    if (object.total_distance > 0 && (!movingTime || movingTime > timerTime)) {
      movingTime = timerTime;
    }
  }

  // Append moving stat only if moving time has been detected
  // We need that to compute total global moving time later
  if (movingTime > 0) {
    stats.push(new DataMovingTime(Math.round(movingTime * 100) / 100));
  }

  // Pause TIME on Object (activity, lap...)
  const pause = elapsedTime > timerTime ? Math.round((elapsedTime - timerTime) * 100) / 100 : 0;
  stats.push(new DataPause(pause));

  const getStatValue = (obj: any, keys: string[]): any => {
    for (const key of keys) {
      if (isNumberOrString(obj[key])) {
        return obj[key];
      }
    }

    return null;
  };

  const avgSpeed = getStatValue(object, ['enhanced_avg_speed', 'EnhancedAvgSpeed', 'avg_speed', 'AvgSpeed']);
  const totalDistance = getStatValue(object, ['total_distance', 'TotalDistance']);

  // Assign is active lap status
  stats.push(new DataActiveLap(!!(totalDistance || avgSpeed)));

  // Missing lap distance leaves native movement free to establish a summary.
  // An explicitly reported zero remains independently authoritative.
  if (totalDistance !== null) stats.push(new DataDistance(totalDistance));

  // Heart Rate
  if (isNumberOrString(object.avg_heart_rate)) {
    stats.push(new DataHeartRateAvg(object.avg_heart_rate));
  }

  if (isNumberOrString(object.min_heart_rate)) {
    stats.push(new DataHeartRateMin(object.min_heart_rate));
  }

  if (isNumberOrString(object.max_heart_rate)) {
    stats.push(new DataHeartRateMax(object.max_heart_rate));
  }

  // Cadence
  const cyclingVO2Max = getValidVO2MaxValue(object.vo2_max_cycling);

  if (cyclingVO2Max !== null) {
    stats.push(new DataVO2Max(cyclingVO2Max));
  }

  if (isNumberOrString(object.avg_cadence)) {
    stats.push(new DataCadenceAvg(object.avg_cadence));
  }

  if (isNumberOrString(object.min_cadence)) {
    stats.push(new DataCadenceMin(object.min_cadence));
  }

  if (isNumberOrString(object.max_cadence)) {
    stats.push(new DataCadenceMax(object.max_cadence));
  }

  // Summary balance uses hundredths; record balance remains an independent stream.
  const balance = getFitSummaryPowerBalance(object);

  if (balance) {
    stats.push(new DataPowerBalanceLeft(balance.left), new DataPowerBalanceRight(balance.right));
  }

  // Power
  if (isNumberOrString(object.avg_power)) {
    stats.push(new DataPowerAvg(object.avg_power));
  }
  // Grit & Flow

  if (isNumberOrString(object.total_flow)) {
    stats.push(new DataTotalFlow(object.total_flow));
  }

  if (isNumberOrString(object.avg_grit)) {
    stats.push(new DataAvgGrit(object.avg_grit));
  }

  if (isNumberOrString(object.avg_flow)) {
    stats.push(new DataAvgFlow(object.avg_flow));
  }

  if (isNumberOrString(object.min_power)) {
    stats.push(new DataPowerMin(object.min_power));
  }

  if (isNumberOrString(object.max_power)) {
    stats.push(new DataPowerMax(object.max_power));
  }

  if (Number.isFinite(object.normalized_power)) {
    stats.push(new DataPowerNormalized(object.normalized_power));
  }

  if (Number.isFinite(object.intensity_factor)) {
    stats.push(new DataPowerIntensityFactor(object.intensity_factor));
  }

  if (isNumberOrString(object.intensity)) {
    stats.push(new DataIntensity(object.intensity));
  }

  if (Number.isFinite(object.training_stress_score) && object.training_stress_score >= 0) {
    stats.push(new DataTrainingStressScore(object.training_stress_score));
    stats.push(new DataTrainingStressScoreMethod(TrainingStressScoreMethod.IMPORTED));
  }

  if (Number.isFinite(object.total_work)) {
    stats.push(new DataPowerWork(Math.round(object.total_work / 1000)));
  }

  if (!isLap && isNumberOrString(object.threshold_power)) {
    const importedFTP = Number(object.threshold_power);

    if (Number.isFinite(importedFTP) && importedFTP > 0) {
      stats.push(new DataFTP(importedFTP));
    }
  }

  if (Number.isFinite(object.avg_left_torque_effectiveness)) {
    stats.push(new DataPowerTorqueEffectivenessLeft(object.avg_left_torque_effectiveness));
  }

  if (Number.isFinite(object.avg_right_torque_effectiveness)) {
    stats.push(new DataPowerTorqueEffectivenessRight(object.avg_right_torque_effectiveness));
  }

  if (Number.isFinite(object.avg_left_pedal_smoothness)) {
    stats.push(new DataPowerPedalSmoothnessLeft(object.avg_left_pedal_smoothness));
  }

  if (Number.isFinite(object.avg_right_pedal_smoothness)) {
    stats.push(new DataPowerPedalSmoothnessRight(object.avg_right_pedal_smoothness));
  }

  // Speed
  if (avgSpeed !== null) {
    stats.push(new DataSpeedAvg(avgSpeed));
  }

  const minSpeed = getStatValue(object, ['enhanced_min_speed', 'EnhancedMinSpeed', 'min_speed', 'MinSpeed']);

  if (minSpeed !== null) {
    stats.push(new DataSpeedMin(minSpeed));
  }

  const maxSpeed = getStatValue(object, ['enhanced_max_speed', 'EnhancedMaxSpeed', 'max_speed', 'MaxSpeed']);

  if (maxSpeed !== null) {
    stats.push(new DataSpeedMax(maxSpeed));
  }

  const avgEffortSpeed = getStatValue(object, ['Effort Pace', 'effort_pace']);

  if (avgEffortSpeed !== null && avgEffortSpeed > 0) {
    const avgEffortPace = convertSpeedToPace(avgEffortSpeed);

    if (Number.isFinite(avgEffortPace)) {
      stats.push(new DataEffortPaceAvg(avgEffortPace));
    }
  }

  // Temperature
  if (isNumberOrString(object.avg_temperature)) {
    stats.push(new DataTemperatureAvg(object.avg_temperature));
  }

  if (isNumberOrString(object.min_temperature)) {
    stats.push(new DataTemperatureMin(object.min_temperature));
  }

  if (isNumberOrString(object.max_temperature)) {
    stats.push(new DataTemperatureMax(object.max_temperature));
  }

  // Ascent
  const ascent = getStatValue(object, ['total_ascent', 'TotalAscent']);

  if (ascent !== null && !shouldExcludeTerrainSummaryMetrics) {
    stats.push(new DataAscent(ascent));
  }

  // Descent
  const descent = getStatValue(object, ['total_descent', 'TotalDescent']);

  if (descent !== null && !shouldExcludeTerrainSummaryMetrics) {
    stats.push(new DataDescent(descent));
  }

  if (isNumberOrString(object.max_depth)) {
    stats.push(new DataDepthMax(object.max_depth));
  }

  if (isNumberOrString(object.avg_depth)) {
    stats.push(new DataDepthAvg(object.avg_depth));
  }

  // Calories
  if (isNumberOrString(object.total_calories)) {
    stats.push(new DataEnergy(object.total_calories));
  }

  if (isNumberOrString(object.metabolic_calories)) {
    stats.push(new DataMetabolicCalories(object.metabolic_calories));
  }

  // Total training effect = Aerobic training effect
  if (isNumberOrString(object.total_training_effect)) {
    stats.push(new DataAerobicTrainingEffect(object.total_training_effect));
  }

  // Total training anaerobic effect
  if (isNumberOrString(object.total_anaerobic_training_effect)) {
    stats.push(new DataAnaerobicTrainingEffect(object.total_anaerobic_training_effect));
  } else if (isNumberOrString(object.total_anaerobic_effect)) {
    stats.push(new DataAnaerobicTrainingEffect(object.total_anaerobic_effect));
  }

  // Vo2Max
  const estimatedVO2Max = getValidVO2MaxValue(object.estimated_vo2_max);

  if (estimatedVO2Max !== null) {
    stats.push(new DataVO2Max(estimatedVO2Max));
  }

  // Peak Epoc
  if (isNumberOrString(object.peak_epoc)) {
    stats.push(new DataPeakEPOC(object.peak_epoc));
  }

  // Recovery time
  const recoveryTime = getPositiveNumericValue(object.recovery_time);

  if (recoveryTime !== null) {
    stats.push(new DataRecoveryTime(recoveryTime));
  }

  // Feeling
  if (isNumberOrString(object.feeling)) {
    stats.push(new DataFeeling(object.feeling));
  }

  // Pool length
  const poolLength = getPoolLengthMeters(object);

  if (poolLength !== null) {
    stats.push(new DataPoolLength(poolLength));
  }

  // Average SWOLF in 25m and 50m pool
  if (
    (activity.type === ActivityTypes.Swimming || activity.type === ActivityTypes.OpenWaterSwimming) &&
    (isNumberOrString(object.avg_speed) || isNumberOrString(object.enhanced_avg_speed)) &&
    isNumberOrString(object.avg_cadence)
  ) {
    const avgPace100m = convertSpeedToSwimPace(object.avg_speed || object.enhanced_avg_speed);

    if (Number.isFinite(avgPace100m) && Number.isFinite(object.avg_cadence)) {
      const avgCadence = object.avg_cadence;

      const swolf25m = ActivityUtilities.computeSwimSwolf(avgPace100m, avgCadence, 25);
      stats.push(new DataSWOLF25m(swolf25m));

      const swolf50m = ActivityUtilities.computeSwimSwolf(avgPace100m, avgCadence, 50);
      stats.push(new DataSWOLF50m(swolf50m));
    }
  }

  if (isNumberOrString(object.avg_stroke_distance)) {
    stats.push(new DataAvgStrokeDistance(object.avg_stroke_distance));
  }

  if (isNumberOrString(object.avg_stroke_count)) {
    stats.push(new DataAvgStrokeCount(object.avg_stroke_count));
  }

  // Active lengths
  if (isNumberOrString(object.num_active_lengths)) {
    stats.push(new DataActiveLengths(object.num_active_lengths));
  }

  // Total cycle
  if (isNumberOrString(object.total_cycles)) {
    stats.push(new DataTotalCycles(object.total_cycles));
  }

  // Description
  if (isNumberOrString(object.description)) {
    stats.push(new DataDescription(object.description));
  }

  // Cycling dynamics
  if (Number.isFinite(object.time_standing)) {
    const standingTime = Math.round(object.time_standing);
    stats.push(new DataCyclingStandingTime(standingTime));

    const seatedTime = Math.round(timerTime - standingTime);
    stats.push(new DataCyclingSeatedTime(seatedTime));
  }

  // Running dynamics
  if (isNumberOrString(object.avg_stance_time)) {
    stats.push(new DataGroundContactTimeAvg(object.avg_stance_time));
  }

  const averageGroundContactTimePercentage = getPositiveNumericValue(object.avg_stance_time_percent);

  if (averageGroundContactTimePercentage !== null && averageGroundContactTimePercentage <= 100) {
    stats.push(new DataGroundContactTimePercentageAvg(averageGroundContactTimePercentage));
  }

  const averageGroundContactTimeBalanceLeft = getPositiveNumericValue(object.avg_stance_time_balance);

  if (averageGroundContactTimeBalanceLeft !== null && averageGroundContactTimeBalanceLeft <= 100) {
    stats.push(new DataGroundContactTimeBalanceLeft(averageGroundContactTimeBalanceLeft));
    stats.push(
      new DataGroundContactTimeBalanceRight(Math.round((100 - averageGroundContactTimeBalanceLeft) * 100) / 100)
    );
  }

  if (isNumberOrString(object.avg_vertical_oscillation)) {
    stats.push(new DataVerticalOscillationAvg(object.avg_vertical_oscillation));
  }

  if (isNumberOrString(object.avg_vertical_ratio)) {
    stats.push(new DataVerticalRatioAvg(object.avg_vertical_ratio));
  }

  // Grade summary from session stats (if available)
  if (!shouldExcludeTerrainSummaryMetrics && isNumberOrString(object.avg_grade)) {
    stats.push(new DataGradeAvg(object.avg_grade));
  }

  if (!shouldExcludeTerrainSummaryMetrics && isNumberOrString(object.max_pos_grade)) {
    stats.push(new DataGradeMax(object.max_pos_grade));
  }

  if (!shouldExcludeTerrainSummaryMetrics && isNumberOrString(object.max_neg_grade)) {
    stats.push(new DataGradeMin(object.max_neg_grade));
  }

  if (isNumberOrString(object.beginning_potential_stamina)) {
    stats.push(new DataBeginningPotentialStamina(object.beginning_potential_stamina));
  }

  if (isNumberOrString(object.ending_potential_stamina)) {
    stats.push(new DataEndingPotentialStamina(object.ending_potential_stamina));
  }

  if (isNumberOrString(object.min_stamina)) {
    stats.push(new DataStaminaMin(object.min_stamina));
  }

  if (Number.isFinite(object.avg_step_length)) {
    const avgStrideLengthMeters = object.avg_step_length / 1000;
    stats.push(new DataAvgStrideLength(Math.round(avgStrideLengthMeters * 100) / 100));
  }

  // Respiration Rate
  if (isNumberOrString(object.avg_respiration_rate) || isNumberOrString(object.enhanced_avg_respiration_rate)) {
    stats.push(new DataAvgRespirationRate(object.enhanced_avg_respiration_rate ?? object.avg_respiration_rate));
  }

  if (isNumberOrString(object.max_respiration_rate) || isNumberOrString(object.enhanced_max_respiration_rate)) {
    stats.push(new DataMaxRespirationRate(object.enhanced_max_respiration_rate ?? object.max_respiration_rate));
  }

  if (isNumberOrString(object.min_respiration_rate) || isNumberOrString(object.enhanced_min_respiration_rate)) {
    stats.push(new DataMinRespirationRate(object.enhanced_min_respiration_rate ?? object.min_respiration_rate));
  }

  // Total Grit
  if (isNumberOrString(object.total_grit)) {
    stats.push(new DataTotalGrit(object.total_grit));
  }

  // Avg Flow
  if (isNumberOrString(object.avg_flow)) {
    stats.push(new DataAvgFlow(object.avg_flow));
  }

  // Est Sweat Loss
  if (isNumberOrString(object.est_sweat_loss)) {
    stats.push(new DataEstSweatLoss(object.est_sweat_loss));
  }

  // Primary Benefit
  if (isNumberOrString(object.primary_benefit)) {
    stats.push(new DataPrimaryBenefit(object.primary_benefit));
  }

  // Sport Profile Name
  if (object.sport_profile_name) {
    stats.push(new DataSportProfileName(object.sport_profile_name));
  }

  // Jump Count
  if (isNumberOrString(object.jump_count)) {
    stats.push(new DataJumpCount(object.jump_count));
  }

  // Training Load Peak
  if (isNumberOrString(object.training_load_peak)) {
    stats.push(new DataTrainingLoadPeak(object.training_load_peak));
  }

  // Positions
  if (isNumber(object.start_position_lat) && isNumber(object.start_position_long)) {
    stats.push(
      new DataStartPosition({
        latitudeDegrees: object.start_position_lat,
        longitudeDegrees: object.start_position_long
      })
    );
  }

  if (isNumber(object.end_position_lat) && isNumber(object.end_position_long)) {
    stats.push(
      new DataEndPosition({
        latitudeDegrees: object.end_position_lat,
        longitudeDegrees: object.end_position_long
      })
    );
  }

  // Avg VAM
  if (isNumberOrString(object.avg_vam)) {
    // The FIT profile defines avg_vam in m/s. Sports Lib exposes Average VAM in
    // m/h, so convert the parsed source unit to the public metric unit.
    stats.push(new DataAvgVAM(Number(object.avg_vam) * 60 * 60));
  }

  // Jump Statistics
  if (object.jumps && object.jumps.length > 0) {
    const jumps = object.jumps;

    const createJumpAggregate = () => ({
      sum: 0,
      min: Number.MAX_VALUE,
      max: -Number.MAX_VALUE,
      count: 0
    });

    const accumulateJumpValue = (
      aggregate: { sum: number; min: number; max: number; count: number },
      value: number | null | undefined
    ) => {
      if (value !== null && value !== undefined && Number.isFinite(value)) {
        aggregate.sum += value;
        aggregate.min = Math.min(aggregate.min, value);
        aggregate.max = Math.max(aggregate.max, value);
        aggregate.count += 1;
      }
    };

    const hangTimeAggregate = createJumpAggregate();
    const distanceAggregate = createJumpAggregate();
    const speedAggregate = createJumpAggregate();
    const rotationsAggregate = createJumpAggregate();
    const scoreAggregate = createJumpAggregate();
    const heightAggregate = createJumpAggregate();

    jumps.forEach((j: any) => {
      accumulateJumpValue(hangTimeAggregate, j.hang_time);
      accumulateJumpValue(distanceAggregate, j.distance);
      accumulateJumpValue(speedAggregate, j.speed);
      accumulateJumpValue(rotationsAggregate, j.rotations);
      accumulateJumpValue(scoreAggregate, j.score);
      accumulateJumpValue(heightAggregate, j.height);
    });

    if (hangTimeAggregate.count > 0) {
      stats.push(new DataJumpHangTimeMin(hangTimeAggregate.min));
      stats.push(new DataJumpHangTimeMax(hangTimeAggregate.max));
      stats.push(new DataJumpHangTimeAvg(hangTimeAggregate.sum / hangTimeAggregate.count));
    }

    if (distanceAggregate.count > 0) {
      stats.push(new DataJumpDistanceMin(distanceAggregate.min));
      stats.push(new DataJumpDistanceMax(distanceAggregate.max));
      stats.push(new DataJumpDistanceAvg(distanceAggregate.sum / distanceAggregate.count));
    }

    if (speedAggregate.count > 0) {
      stats.push(new DataJumpSpeedMin(speedAggregate.min));
      stats.push(new DataJumpSpeedMax(speedAggregate.max));
      stats.push(new DataJumpSpeedAvg(speedAggregate.sum / speedAggregate.count));
    }

    if (rotationsAggregate.count > 0) {
      stats.push(new DataJumpRotationsMin(rotationsAggregate.min));
      stats.push(new DataJumpRotationsMax(rotationsAggregate.max));
      stats.push(new DataJumpRotationsAvg(rotationsAggregate.sum / rotationsAggregate.count));
    }

    if (scoreAggregate.count > 0) {
      stats.push(new DataJumpScoreMin(scoreAggregate.min));
      stats.push(new DataJumpScoreMax(scoreAggregate.max));
      stats.push(new DataJumpScoreAvg(scoreAggregate.sum / scoreAggregate.count));
    }

    if (heightAggregate.count > 0) {
      stats.push(new DataJumpHeightMin(heightAggregate.min));
      stats.push(new DataJumpHeightMax(heightAggregate.max));
      stats.push(new DataJumpHeightAvg(heightAggregate.sum / heightAggregate.count));
    }
  }

  const validity = object[rejectedPoolTiming];

  if (validity) {
    const unavailable = new Set<string>([DataPause.type]);

    if (validity.elapsedTime !== undefined) unavailable.add(DataElapsedTime.type);

    if (validity.timerTime !== undefined) {
      unavailable.add(DataDuration.type);
      unavailable.add(DataTimerTime.type);
      unavailable.add(DataMovingTime.type);
    }

    return stats.filter(stat => !unavailable.has(stat.getType()));
  }

  return stats;
}
