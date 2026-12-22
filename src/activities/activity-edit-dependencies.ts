import { DynamicDataLoader } from '../data/data.store';
import { getStreamDerivationRules } from '../streams/stream.derivation.registry';
import { STREAM_SUMMARY_FAMILY_POLICIES } from '../events/utilities/stream-summary-policies';
import { gradeAdjustedOutputTypes, movementFamilies, movementSummaryFields } from './activity-movement-families';
import { DataPower } from '../data/data.power';
import { DataPowerNormalized } from '../data/data.power-normalized';
import { DataPowerCurve } from '../data/data.power-curve';
import { DataPowerWork } from '../data/data.power-work';
import { DataPowerIntensityFactor } from '../data/data.power-intensity-factor';
import { DataPowerWattsPerKg } from '../data/data.power-watts-per-kg';
import { DataFTP } from '../data/data.ftp';
import { DataSpeed } from '../data/data.speed';
import { DataMovingTime } from '../data/data.moving-time';
import { DataDuration } from '../data/data.duration';
import { DataTimerTime } from '../data/data.timer-time';
import { DataElapsedTime } from '../data/data.elapsed-time';
import { DataPause } from '../data/data.pause';
import { DataAltitude } from '../data/data.altitude';
import { DataAltitudeSmooth } from '../data/data.altitude-smooth';
import { DataGrade } from '../data/data.grade';
import { DataGradeSmooth } from '../data/data.grade-smooth';
import { DataGradeAdjustedSpeed } from '../data/data.grade-adjusted-speed';
import { DataVerticalSpeed } from '../data/data.vertical-speed';
import { DataStartAltitude } from '../data/data.start-altitude';
import { DataEndAltitude } from '../data/data.end-altitude';
import { DataAscent } from '../data/data.ascent';
import { DataDescent } from '../data/data.descent';
import { DataLatitudeDegrees } from '../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../data/data.longitude-degrees';
import { DataStartPosition } from '../data/data.start-position';
import { DataEndPosition } from '../data/data.end-position';
import { DataIBI } from '../data/data.ibi';
import { DataHeartRate } from '../data/data.heart-rate';
import { DataBatteryCharge } from '../data/data.battery-charge';
import { DataBatteryConsumption } from '../data/data.battery-consumption';
import { DataBatteryLifeEstimation } from '../data/data.battery-life-estimation';
import { DataDistance } from '../data/data.distance';
import { DataActiveLap } from '../data/data-active-lap';
import { DataSWOLF25m } from '../data/data.swolf-25m';
import { DataSWOLF50m } from '../data/data.swolf-50m';
import { DataCadence } from '../data/data.cadence';
import { DataStrokeRate } from '../data/data.stroke-rate';
import { DataTotalCycles } from '../data/data-total-cycles';
import { DataStrokeRateAvg } from '../data/data.stroke-rate-avg';
import { DataGNSSDistance } from '../data/data.gnss-distance';
import { DataActivityTypes } from '../data/data.activity-types';
import { DataDeviceNames } from '../data/data.device-names';
import { DataTrainingStressScore } from '../data/data.training-stress-score';
import { DataTrainingStressScoreMethod } from '../data/data.training-stress-score-method';
import { DataDurabilityEvidence } from '../data/data.durability-evidence';
import { DataThreeDimensionalStrainEvidence } from '../data/data.three-dimensional-strain-evidence';

const powerDerivedStats = [DataPowerCurve.type, DataPowerWork.type, DataPowerNormalized.type, DataFTP.type, DataPowerIntensityFactor.type, DataPowerWattsPerKg.type, DataThreeDimensionalStrainEvidence.type];
const scoringStats = [DataTrainingStressScore.type, DataTrainingStressScoreMethod.type, DataDurabilityEvidence.type];

// Track established summary, unit and stream derivations. More complex calculated
// evidence is conservatively invalidated until the native calculation engine owns it.
const extraRules = [
  { sources: [DataPower.type], targets: powerDerivedStats },
  { sources: [DataPower.type, DataHeartRate.type, DataSpeed.type, DataAltitude.type, DataDistance.type], targets: scoringStats },
  { sources: [DataTimerTime.type], targets: [...powerDerivedStats, ...scoringStats, DataMovingTime.type, DataPause.type, DataDistance.type, DataGNSSDistance.type, DataSpeed.type] },
  { sources: [DataSpeed.type], targets: [DataMovingTime.type, DataPause.type] },
  { sources: [DataSpeed.type, DataDistance.type], targets: [DataActiveLap.type, DataSWOLF25m.type, DataSWOLF50m.type] },
  { sources: [DataCadence.type, DataStrokeRate.type, DataStrokeRateAvg.type], targets: [DataSWOLF25m.type, DataSWOLF50m.type] },
  { sources: [DataTotalCycles.type, DataTimerTime.type], targets: [DataStrokeRateAvg.type] },
  { sources: [DataAltitude.type, DataAltitudeSmooth.type], targets: [DataAscent.type, DataDescent.type, DataStartAltitude.type, DataEndAltitude.type] },
  { sources: [DataLatitudeDegrees.type, DataLongitudeDegrees.type], targets: [DataStartPosition.type, DataEndPosition.type] },
  { sources: [DataBatteryCharge.type], targets: [DataBatteryConsumption.type, DataBatteryLifeEstimation.type] },
  { sources: [DataIBI.type], targets: [DataHeartRate.type] }
];

const standardRules = [
    ...getStreamDerivationRules().map(rule => ({ sources: [...rule.requiresAll ?? [], ...rule.requiresOneOf ?? [], ...rule.importDependencies ?? []], targets: [rule.provides] })),
    ...STREAM_SUMMARY_FAMILY_POLICIES.map(family => ({ sources: [...family.sourceTypes, DataTimerTime.type], targets: [family.min, family.max, family.avg].flatMap(policy => policy ? [policy.target.type] : []) })),
    ...movementFamilies.map(family => ({ sources: [family], targets: movementSummaryFields(family) })),
    { sources: [DataGradeAdjustedSpeed.type], targets: [...gradeAdjustedOutputTypes()] },
    ...extraRules
  ];

export function affectedStreamAndStatTypes(changes: ReadonlySet<string>, runningPace = false) {
  const result = new Set(changes);
  const graph = [...standardRules, ...Object.entries(DynamicDataLoader.dataTypeUnitGroups).map(([source, units]) => ({ sources: [source], targets: Object.keys(units) }))];
  let prior: number;

  if (runningPace) graph.push({ sources: [DataGrade.type, DataGradeSmooth.type, DataVerticalSpeed.type], targets: scoringStats });

  do {
    prior = result.size;

    for (const rule of graph) if (rule.sources.some(type => result.has(type))) {
      for (const type of rule.targets) result.add(type);
    }
  } while (result.size !== prior);

  return { types: result, known: new Set(graph.flatMap(rule => rule.targets)) };
}

export function isAffectedGeneratedStat(type: string, affected: ReturnType<typeof affectedStreamAndStatTypes>): boolean {
  if ([DataDuration.type, DataTimerTime.type, DataElapsedTime.type, DataActivityTypes.type, DataDeviceNames.type].includes(type)) return false;

  if (affected.types.has(type)) return true;

  if (type.startsWith('R-R ')) return affected.types.has(DataIBI.type);

  return !affected.known.has(type);
}
