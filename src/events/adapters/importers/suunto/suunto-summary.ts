import { DataSpeed } from '../../../../data/data.speed';
import { IntensityZones } from '../../../../intensity-zones/intensity-zones';
import { ImporterSuuntoActivityIds } from './importer.suunto.activity.ids';
import type { ActivityInterface } from '../../../../activities/activity.interface';
import type { DataInterface } from '../../../../data/data.interface';
import { DataDuration } from '../../../../data/data.duration';
import { DataElapsedTime } from '../../../../data/data.elapsed-time';
import { DataAltitudeMax } from '../../../../data/data.altitude-max';
import { DataDistance } from '../../../../data/data.distance';
import { DataAscentTime } from '../../../../data/data.ascent-time';
import { DataDescentTime } from '../../../../data/data.descent-time';
import { DataDescent } from '../../../../data/data.descent';
import { DataAscent } from '../../../../data/data.ascent';
import { DataEPOC } from '../../../../data/data.epoc';
import { DataEnergy } from '../../../../data/data.energy';
import { DataFeeling } from '../../../../data/data.feeling';
import { DataRecoveryTime } from '../../../../data/data.recovery-time';
import { DataVO2Max } from '../../../../data/data.vo2-max';
import { DataPause } from '../../../../data/data.pause';
import { DataHeartRateAvg } from '../../../../data/data.heart-rate-avg';
import { DataHeartRateMax } from '../../../../data/data.heart-rate-max';
import { DataHeartRateMin } from '../../../../data/data.heart-rate-min';
import { DataCadenceAvg } from '../../../../data/data.cadence-avg';
import { DataCadenceMax } from '../../../../data/data.cadence-max';
import { DataCadenceMin } from '../../../../data/data.cadence-min';
import { DataPowerAvg } from '../../../../data/data.power-avg';
import { DataPowerMax } from '../../../../data/data.power-max';
import { DataPowerMin } from '../../../../data/data.power-min';
import { DataSpeedAvg } from '../../../../data/data.speed-avg';
import { DataSpeedMax } from '../../../../data/data.speed-max';
import { DataSpeedMin } from '../../../../data/data.speed-min';
import { DataTemperatureAvg } from '../../../../data/data.temperature-avg';
import { DataTemperatureMax } from '../../../../data/data.temperature-max';
import { DataTemperatureMin } from '../../../../data/data.temperature-min';
import { DataVerticalSpeedAvg } from '../../../../data/data.vertical-speed-avg';
import { DataVerticalSpeedMax } from '../../../../data/data.vertical-speed-max';
import { DataVerticalSpeedMin } from '../../../../data/data.vertical-speed-min';
import { DataAltitudeAvg } from '../../../../data/data.altitude-avg';
import { DataAltitudeMin } from '../../../../data/data.altitude-min';
import { ActivityTypes } from '../../../../activities/activity.types';
import { DataPaceAvg } from '../../../../data/data.pace-avg';
import { DataPaceMax } from '../../../../data/data.pace-max';
import { DataPaceMin } from '../../../../data/data.pace-min';
import { DataTimerTime } from '../../../../data/data.timer-time';
import { convertSpeedToPace, isNumber, isNumberOrString } from '../../../utilities/helpers';
import { DataSteps } from '../../../../data/data.steps';
import { DataPoolLength } from '../../../../data/data.pool-length';
import { DataDeviceLocation } from '../../../../data/data.device-location';
import { DataAerobicTrainingEffect } from '../../../../data/data-aerobic-training-effect';
import { DataHeartRateZoneOneDuration } from '../../../../data/data.heart-rate-zone-one-duration';
import { DataHeartRateZoneTwoDuration } from '../../../../data/data.heart-rate-zone-two-duration';
import { DataHeartRateZoneThreeDuration } from '../../../../data/data.heart-rate-zone-three-duration';
import { DataHeartRateZoneFourDuration } from '../../../../data/data.heart-rate-zone-four-duration';
import { DataHeartRateZoneFiveDuration } from '../../../../data/data.heart-rate-zone-five-duration';
import { DataPowerZoneOneDuration } from '../../../../data/data.power-zone-one-duration';
import { DataPowerZoneTwoDuration } from '../../../../data/data.power-zone-two-duration';
import { DataPowerZoneThreeDuration } from '../../../../data/data.power-zone-three-duration';
import { DataPowerZoneFourDuration } from '../../../../data/data.power-zone-four-duration';
import { DataPowerZoneFiveDuration } from '../../../../data/data.power-zone-five-duration';
import { DataSpeedZoneOneDuration } from '../../../../data/data.speed-zone-one-duration';
import { DataSpeedZoneTwoDuration } from '../../../../data/data.speed-zone-two-duration';
import { DataSpeedZoneThreeDuration } from '../../../../data/data.speed-zone-three-duration';
import { DataSpeedZoneFourDuration } from '../../../../data/data.speed-zone-four-duration';
import { DataSpeedZoneFiveDuration } from '../../../../data/data.speed-zone-five-duration';
import { DataGroundContactTimeAvg } from '../../../../data/data.ground-contact-time-avg';
import { DataGroundContactTimeMax } from '../../../../data/data.ground-contact-time-max';
import { DataGroundContactTimeMin } from '../../../../data/data.ground-contact-time-min';
import { DataGroundContactTimeBalanceLeft } from '../../../../data/data-ground-contact-time-balance-left';
import { DataGroundContactTimeBalanceRight } from '../../../../data/data-ground-contact-time-balance-right';
import { DataContactTimeToFlightTimeRatioAvg, DataContactTimeToFlightTimeRatioMax, DataContactTimeToFlightTimeRatioMin, DataRunningFlightTimeAvg, DataRunningFlightTimeMax, DataRunningFlightTimeMin } from '../../../../data/data.running-dynamics';
import { DataVerticalOscillationAvg } from '../../../../data/data.vertical-oscillation-avg';
import { DataVerticalOscillationMax } from '../../../../data/data.vertical-oscillation-max';
import { DataVerticalOscillationMin } from '../../../../data/data.vertical-oscillation-min';
import { DataFitnessAge } from '../../../../data/data.fitness-age';
import { DataMaxHRSetting } from '../../../../data/data.max-hr-setting';
import { DataStamina, DataStaminaMin } from '../../../../data/data.stamina';
import { DataDepthMax } from '../../../../data/data.depth-max';
import { DataEstimatedSustainableDistance, DataEstimatedSustainableDistanceMin } from '../../../../data/data.estimated-sustainable-distance';
import { SuuntoSettingsMapper, SuuntoIntensityZonesMapper } from './suunto-source-mappings';
import type { SuuntoJSONValue, SuuntoJSONRecord } from './suunto-source-values';
import { isJSONRecord } from './suunto-source-values';

function getNonnegativeNumber(value: SuuntoJSONValue | undefined): number | undefined {
  if (!isNumberOrString(value) || !String(value).trim()) return undefined;
  const numeric = Number(value);

  return Number.isFinite(numeric) && numeric >= 0 ? numeric : undefined;
}

export function setIntensityZones(
  activity: ActivityInterface,
  header: any,
  window: any,
  singleActivity: boolean,
  singleSport: boolean
) {
  // SAFETY: Numeric Suunto sport identifiers resolve through the existing enum; unknown identifiers remain unmatched.
  const localSportMatches =
    window?.ActivityId === undefined ||
    ActivityTypes[ImporterSuuntoActivityIds[window.ActivityId] as keyof typeof ActivityTypes] === activity.type;

  const durationTypes = [
    [
      DataHeartRateZoneOneDuration,
      DataHeartRateZoneTwoDuration,
      DataHeartRateZoneThreeDuration,
      DataHeartRateZoneFourDuration,
      DataHeartRateZoneFiveDuration
    ],
    [
      DataPowerZoneOneDuration,
      DataPowerZoneTwoDuration,
      DataPowerZoneThreeDuration,
      DataPowerZoneFourDuration,
      DataPowerZoneFiveDuration
    ],
    [
      DataSpeedZoneOneDuration,
      DataSpeedZoneTwoDuration,
      DataSpeedZoneThreeDuration,
      DataSpeedZoneFourDuration,
      DataSpeedZoneFiveDuration
    ]
  ];

  SuuntoIntensityZonesMapper.forEach((mapping, mappingIndex) => {
    const parent = header?.[mapping.sampleField];
    const local = window?.[mapping.sampleField];

    if (!parent && !local) return;
    const zones = new IntensityZones(mapping.dataType);

    for (let index = 1; index <= 5; index++) {
      const durationKey = `Zone${index}Duration`;
      // A parent total is applicable only to a single leg. Partial local zone data
      // must not cause the same parent durations to be copied onto every leg.

      const duration = getNonnegativeNumber(
        local?.[durationKey] ?? (singleActivity ? parent?.[durationKey] : undefined)
      );

      if (duration !== undefined) {
        // SAFETY: Index is bounded to the five supported zone duration properties.
        zones[`zone${index}Duration` as `zone${1 | 2 | 3 | 4 | 5}Duration`] = duration;
        activity.addStat(new durationTypes[mappingIndex][index - 1](duration));
      }

      const limitKey = `Zone${index}LowerLimit`;
      // Keep durations and thresholds separate: a workout-level speed limit has
      // no verified sport scope in a mixed workout. Do not copy it into leg JSON,
      // where regeneration would otherwise turn it into a swimming/running threshold.
      const parentLimit = mapping.dataType !== DataSpeed.type || singleSport ? parent?.[limitKey] : undefined;
      const limit = getNonnegativeNumber((localSportMatches ? local?.[limitKey] : undefined) ?? parentLimit);

      if (limit !== undefined) {
        // SAFETY: The same bounded zone index selects the corresponding lower limit.
        zones[`zone${index}LowerLimit` as `zone${1 | 2 | 3 | 4 | 5}LowerLimit`] = mapping.convertSampleValue(limit);
      }
    }

    activity.intensityZones.push(zones);
  });
}

export function getSettings(create: (type: string, value: any) => DataInterface, settings: any) {
  const stats: DataInterface[] = [];
  SuuntoSettingsMapper.forEach(settingsMapping => {
    if (settingsMapping.getValue(settings) !== null && settingsMapping.getValue(settings) !== undefined) {
      stats.push(
        create(settingsMapping.dataType, settingsMapping.getValue(settings))
      );
    }
  });

  return stats;
}

function getSummaryObject(object: SuuntoJSONValue | undefined, fieldName: string): SuuntoJSONRecord | null {
  if (!isJSONRecord(object)) return null;
  const sourceValue = object[fieldName];
  const summaryValue = Array.isArray(sourceValue) ? sourceValue[0] : sourceValue;

  return isJSONRecord(summaryValue) ? summaryValue : null;
}

function getPositiveFiniteSummaryValue(summary: SuuntoJSONRecord, fieldName: string): number | null {
  const value = getFiniteSummaryValue(summary, fieldName);

  return value !== null && value > 0 ? value : null;
}

function getFiniteSummaryValue(summary: SuuntoJSONRecord, fieldName: string): number | null {
  const value = summary[fieldName];

  return isNumber(value) && Number.isFinite(value) ? Number(value) : null;
}

function getPercentageSummaryValue(summary: SuuntoJSONRecord, fieldName: string): number | null {
  const value = getFiniteSummaryValue(summary, fieldName);

  return value !== null && value >= 0 && value <= 100 ? value : null;
}

// @todo convert this to a mapping as well
export function getStats(object: any): DataInterface[] {
  const stats = [];

  if (isNumber(object.Distance)) {
    stats.push(new DataDistance(object.Distance));
  }

  if (isNumberOrString(object.AscentTime)) {
    stats.push(new DataAscentTime(object.AscentTime));
  }

  if (isNumberOrString(object.DescentTime)) {
    stats.push(new DataDescentTime(object.DescentTime));
  }

  if (isNumberOrString(object.Ascent)) {
    stats.push(new DataAscent(object.Ascent));
  }

  if (isNumberOrString(object.Descent)) {
    stats.push(new DataDescent(object.Descent));
  }

  if (isNumberOrString(object.StepCount)) {
    stats.push(new DataSteps(object.StepCount));
  }

  if (isNumberOrString(object.MAXVO2)) {
    stats.push(new DataVO2Max(object.MAXVO2));
  }

  if (isNumberOrString(object.PoolLength)) {
    stats.push(new DataPoolLength(object.PoolLength));
  }

  if (isNumberOrString(object.DeviceLocation)) {
    stats.push(new DataDeviceLocation(object.DeviceLocation));
  }

  if (isNumberOrString(object.EPOC)) {
    stats.push(new DataEPOC(object.EPOC));
  }

  if (isNumberOrString(object.Energy)) {
    stats.push(new DataEnergy((object.Energy * 0.239) / 1000));
  }

  if (isNumberOrString(object.Feeling)) {
    stats.push(new DataFeeling(object.Feeling));
  }

  if (isNumberOrString(object.PeakTrainingEffect)) {
    stats.push(new DataAerobicTrainingEffect(object.PeakTrainingEffect));
  }

  if (isNumberOrString(object.RecoveryTime)) {
    stats.push(new DataRecoveryTime(object.RecoveryTime));
  }

  if (isNumberOrString(object.MAXVO2)) {
    stats.push(new DataVO2Max(object.MAXVO2));
  }

  const totalDuration = isNumberOrString(object.Duration) ? Number(object.Duration) : null;
  const pauseDuration = isNumberOrString(object.PauseDuration) ? Number(object.PauseDuration) : 0;

  const activeDuration =
    totalDuration !== null && Number.isFinite(totalDuration) ? Math.max(totalDuration - pauseDuration, 0) : null;

  stats.push(new DataPause(pauseDuration));

  if (totalDuration !== null && Number.isFinite(totalDuration)) {
    stats.push(new DataElapsedTime(totalDuration));
  }

  if (activeDuration !== null) {
    stats.push(new DataDuration(activeDuration));
    stats.push(new DataTimerTime(activeDuration));
  }

  // double case
  if (Array.isArray(object.Altitude)) {
    if (isNumber(object.Altitude[0].Avg)) {
      stats.push(new DataAltitudeAvg(object.Altitude[0].Avg));
    }

    if (isNumber(object.Altitude[0].Max)) {
      stats.push(new DataAltitudeMax(object.Altitude[0].Max));
    }

    if (isNumber(object.Altitude[0].Min)) {
      stats.push(new DataAltitudeMin(object.Altitude[0].Min));
    }
  } else if (object.Altitude) {
    if (isNumber(object.Altitude.Max)) {
      stats.push(new DataAltitudeMax(object.Altitude.Max));
    }

    if (isNumber(object.Altitude.Min)) {
      stats.push(new DataAltitudeMin(object.Altitude.Min));
    }
  }

  if (Array.isArray(object.HR)) {
    if (isNumber(object.HR[0].Avg)) {
      stats.push(new DataHeartRateAvg(object.HR[0].Avg * 60));
    }

    if (isNumber(object.HR[0].Max)) {
      stats.push(new DataHeartRateMax(object.HR[0].Max * 60));
    }

    if (isNumber(object.HR[0].Min)) {
      stats.push(new DataHeartRateMin(object.HR[0].Min * 60));
    }
  }

  if (Array.isArray(object.Cadence)) {
    if (isNumber(object.Cadence[0].Avg)) {
      stats.push(new DataCadenceAvg(object.Cadence[0].Avg * 60));
    }

    if (isNumber(object.Cadence[0].Max)) {
      stats.push(new DataCadenceMax(object.Cadence[0].Max * 60));
    }

    if (isNumber(object.Cadence[0].Min)) {
      stats.push(new DataCadenceMin(object.Cadence[0].Min * 60));
    }
  }

  if (Array.isArray(object.Power)) {
    if (isNumber(object.Power[0].Avg)) {
      stats.push(new DataPowerAvg(object.Power[0].Avg));
    }

    if (isNumber(object.Power[0].Max)) {
      stats.push(new DataPowerMax(object.Power[0].Max));
    }

    if (isNumber(object.Power[0].Min)) {
      stats.push(new DataPowerMin(object.Power[0].Min));
    }
  }

  if (Array.isArray(object.Speed)) {
    if (isNumber(object.Speed[0].Avg)) {
      stats.push(new DataSpeedAvg(object.Speed[0].Avg));
      stats.push(new DataPaceAvg(convertSpeedToPace(object.Speed[0].Avg)));
    }

    if (isNumber(object.Speed[0].Max)) {
      stats.push(new DataSpeedMax(object.Speed[0].Max));
      stats.push(new DataPaceMax(convertSpeedToPace(object.Speed[0].Max)));
    }

    if (isNumber(object.Speed[0].Min)) {
      stats.push(new DataSpeedMin(object.Speed[0].Min));
      stats.push(new DataPaceMin(convertSpeedToPace(object.Speed[0].Min)));
    }
  }

  const temperature = getSummaryObject(object, 'Temperature');

  if (temperature) {
    // Suunto reports Kelvin. Zero is its unavailable placeholder, whereas
    // 273.15 K is a genuine independently reported zero Celsius.
    const average = getPositiveFiniteSummaryValue(temperature, 'Avg');
    const maximum = getPositiveFiniteSummaryValue(temperature, 'Max');
    const minimum = getPositiveFiniteSummaryValue(temperature, 'Min');

    if (average !== null) stats.push(new DataTemperatureAvg(average - 273.15));

    if (maximum !== null) stats.push(new DataTemperatureMax(maximum - 273.15));

    if (minimum !== null) stats.push(new DataTemperatureMin(minimum - 273.15));
  }

  if (Object.prototype.hasOwnProperty.call(object, 'VerticalSpeed')) {
    // Double action here
    if (Array.isArray(object.VerticalSpeed)) {
      if (isNumber(object.VerticalSpeed[0].Avg)) {
        stats.push(new DataVerticalSpeedAvg(object.VerticalSpeed[0].Avg));
      }

      if (isNumber(object.VerticalSpeed[0].Max)) {
        stats.push(new DataVerticalSpeedMax(object.VerticalSpeed[0].Max));
      }

      if (isNumber(object.VerticalSpeed[0].Min)) {
        stats.push(new DataVerticalSpeedMin(object.VerticalSpeed[0].Min));
      }
    } else {
      if (isNumber(object.VerticalSpeed)) {
        stats.push(new DataVerticalSpeedAvg(object.VerticalSpeed));
      }
    }
  }

  // Ground Contact Time (Running Dynamics)
  const groundContactTimeSummary = getSummaryObject(object, 'GroundContactTime');

  if (groundContactTimeSummary) {
    const averageGroundContactTime = getFiniteSummaryValue(groundContactTimeSummary, 'Avg');

    if (averageGroundContactTime !== null) {
      stats.push(new DataGroundContactTimeAvg(averageGroundContactTime * 1000)); // Convert s to ms
    }

    const maximumGroundContactTime = getFiniteSummaryValue(groundContactTimeSummary, 'Max');

    if (maximumGroundContactTime !== null) {
      stats.push(new DataGroundContactTimeMax(maximumGroundContactTime * 1000));
    }

    const minimumGroundContactTime = getFiniteSummaryValue(groundContactTimeSummary, 'Min');

    if (minimumGroundContactTime !== null) {
      stats.push(new DataGroundContactTimeMin(minimumGroundContactTime * 1000));
    }
  }

  const leftGroundContactBalanceSummary = getSummaryObject(object, 'LeftGroundContactBalance');

  const averageLeftGroundContactBalance = leftGroundContactBalanceSummary
    ? getPercentageSummaryValue(leftGroundContactBalanceSummary, 'Avg')
    : null;

  if (averageLeftGroundContactBalance !== null) {
    stats.push(new DataGroundContactTimeBalanceLeft(averageLeftGroundContactBalance));
  }

  const rightGroundContactBalanceSummary = getSummaryObject(object, 'RightGroundContactBalance');

  const averageRightGroundContactBalance = rightGroundContactBalanceSummary
    ? getPercentageSummaryValue(rightGroundContactBalanceSummary, 'Avg')
    : null;

  if (averageRightGroundContactBalance !== null) {
    stats.push(new DataGroundContactTimeBalanceRight(averageRightGroundContactBalance));
  }

  const runningFlightTimeSummary = getSummaryObject(object, 'FlightTime');

  if (runningFlightTimeSummary) {
    const averageFlightTime = getPositiveFiniteSummaryValue(runningFlightTimeSummary, 'Avg');

    if (averageFlightTime !== null) {
      stats.push(new DataRunningFlightTimeAvg(averageFlightTime * 1000)); // Convert s to ms
    }

    const maximumFlightTime = getPositiveFiniteSummaryValue(runningFlightTimeSummary, 'Max');

    if (maximumFlightTime !== null) {
      stats.push(new DataRunningFlightTimeMax(maximumFlightTime * 1000));
    }

    const minimumFlightTime = getPositiveFiniteSummaryValue(runningFlightTimeSummary, 'Min');

    if (minimumFlightTime !== null) {
      stats.push(new DataRunningFlightTimeMin(minimumFlightTime * 1000));
    }
  }

  const contactTimeToFlightTimeRatioSummary = getSummaryObject(object, 'ContactTimeRatio');

  if (contactTimeToFlightTimeRatioSummary) {
    const averageContactTimeRatio = getPositiveFiniteSummaryValue(contactTimeToFlightTimeRatioSummary, 'Avg');

    if (averageContactTimeRatio !== null) {
      stats.push(new DataContactTimeToFlightTimeRatioAvg(averageContactTimeRatio));
    }

    const maximumContactTimeRatio = getPositiveFiniteSummaryValue(contactTimeToFlightTimeRatioSummary, 'Max');

    if (maximumContactTimeRatio !== null) {
      stats.push(new DataContactTimeToFlightTimeRatioMax(maximumContactTimeRatio));
    }

    const minimumContactTimeRatio = getPositiveFiniteSummaryValue(contactTimeToFlightTimeRatioSummary, 'Min');

    if (minimumContactTimeRatio !== null) {
      stats.push(new DataContactTimeToFlightTimeRatioMin(minimumContactTimeRatio));
    }
  }

  // Vertical Oscillation (Running Dynamics)
  const verticalOscillationSummary = getSummaryObject(object, 'VerticalOscillation');

  if (verticalOscillationSummary) {
    const averageVerticalOscillation = getFiniteSummaryValue(verticalOscillationSummary, 'Avg');

    if (averageVerticalOscillation !== null) {
      stats.push(new DataVerticalOscillationAvg(averageVerticalOscillation * 1000)); // Convert m to mm
    }

    const maximumVerticalOscillation = getFiniteSummaryValue(verticalOscillationSummary, 'Max');

    if (maximumVerticalOscillation !== null) {
      stats.push(new DataVerticalOscillationMax(maximumVerticalOscillation * 1000));
    }

    const minimumVerticalOscillation = getFiniteSummaryValue(verticalOscillationSummary, 'Min');

    if (minimumVerticalOscillation !== null) {
      stats.push(new DataVerticalOscillationMin(minimumVerticalOscillation * 1000));
    }
  }

  // Fitness Age
  if (isNumber(object.FitnessAge)) {
    stats.push(new DataFitnessAge(object.FitnessAge));
  }

  // Personal MaxHR
  if (object.Personal && isNumber(object.Personal.MaxHR)) {
    stats.push(new DataMaxHRSetting(object.Personal.MaxHR * 60)); // Convert from Hz to bpm
  }

  const endurance = getSummaryObject(object, 'Endurance');

  if (endurance) {
    const current = getPercentageSummaryValue(endurance, 'Cur');
    const minimum = getPercentageSummaryValue(endurance, 'Min');

    if (current !== null) stats.push(new DataStamina(current));

    if (minimum !== null) stats.push(new DataStaminaMin(minimum));
  }
  // EnduranceDistance is in metres (maintainer confirmation in issue #158).
  // Cur is the end-of-scope estimate, not necessarily the final sampled observation.
  // EnduranceValid is undocumented; it must not erase populated observations.

  const sustainableDistance = getSummaryObject(object, 'EnduranceDistance');

  if (sustainableDistance) {
    const current = getFiniteSummaryValue(sustainableDistance, 'Cur');
    const minimum = getFiniteSummaryValue(sustainableDistance, 'Min');

    if (current !== null && current >= 0) stats.push(new DataEstimatedSustainableDistance(current));

    if (minimum !== null && minimum >= 0) stats.push(new DataEstimatedSustainableDistanceMin(minimum));
  }

  // Depth (Diving)
  if (Object.prototype.hasOwnProperty.call(object, 'Depth')) {
    if (Array.isArray(object.Depth)) {
      if (isNumber(object.Depth[0].Max) && object.Depth[0].Max > 0) {
        stats.push(new DataDepthMax(object.Depth[0].Max));
      }
    } else if (isNumber(object.Depth.Max) && object.Depth.Max > 0) {
      stats.push(new DataDepthMax(object.Depth.Max));
    }
  }

  return stats;
}
