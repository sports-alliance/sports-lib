import { DataTimerTime } from '../../data/data.timer-time';
import { ActivityTypes, ActivityTypesHelper } from '../../activities/activity.types';
import { strokeRateSummaryStats, activitySummaryStatSource } from '../../activities/activity.metric-semantics';
import { DynamicDataLoader } from '../../data/data.store';
import { powerBalanceSummaryTypes } from '../../streams/stream.derivation.registry';
import { generatedPowerBalanceSummaryTypes } from './native-power-balance';
import {
  DataEstimatedSustainableDistance,
  DataEstimatedSustainableDistanceMin
} from '../../data/data.estimated-sustainable-distance';
import { DataAbsolutePressure } from '../../data/data.absolute-pressure';
import { DataAbsolutePressureAvg } from '../../data/data.absolute-pressure-avg';
import { DataAbsolutePressureMax } from '../../data/data.absolute-pressure-max';
import { DataAbsolutePressureMin } from '../../data/data.absolute-pressure-min';
import { DataAirPower } from '../../data/data.air-power';
import { DataAirPowerAvg } from '../../data/data.air-power-avg';
import { DataAirPowerMax } from '../../data/data.air-power-max';
import { DataAirPowerMin } from '../../data/data.air-power-min';
import { DataAltitude } from '../../data/data.altitude';
import { DataAltitudeAvg } from '../../data/data.altitude-avg';
import { DataAltitudeMax } from '../../data/data.altitude-max';
import { DataAltitudeMin } from '../../data/data.altitude-min';
import { DataAltitudeSmooth } from '../../data/data.altitude-smooth';
import { DataStartAltitude } from '../../data/data.start-altitude';
import { DataEndAltitude } from '../../data/data.end-altitude';
import { DataAscent } from '../../data/data.ascent';
import { DataDescent } from '../../data/data.descent';
import { DataCadence } from '../../data/data.cadence';
import { DataCadenceAvg } from '../../data/data.cadence-avg';
import { DataCadenceMax } from '../../data/data.cadence-max';
import { DataCadenceMin } from '../../data/data.cadence-min';
import { DataEffortPace } from '../../data/data.effort-pace';
import { DataEffortPaceAvg } from '../../data/data.effort-pace-avg';
import { DataEffortPaceMax } from '../../data/data.effort-pace-max';
import { DataEffortPaceMin } from '../../data/data.effort-pace-min';
import { DataEHPE } from '../../data/data.ehpe';
import { DataEHPEAvg } from '../../data/data.ehpe-avg';
import { DataEHPEMax } from '../../data/data.ehpe-max';
import { DataEHPEMin } from '../../data/data.ehpe-min';
import { DataEVPE } from '../../data/data.evpe';
import { DataEVPEAvg } from '../../data/data.evpe-avg';
import { DataEVPEMax } from '../../data/data.evpe-max';
import { DataEVPEMin } from '../../data/data.evpe-min';
import { DataGrade } from '../../data/data.grade';
import { DataGradeAdjustedSpeed } from '../../data/data.grade-adjusted-speed';
import { DataGradeAdjustedSpeedAvg } from '../../data/data.grade-adjusted-speed-avg';
import { DataGradeAdjustedSpeedMax } from '../../data/data.grade-adjusted-speed-max';
import { DataGradeAdjustedSpeedMin } from '../../data/data.grade-adjusted-speed-min';
import { DataGradeAvg } from '../../data/data.grade-avg';
import { DataGradeMax } from '../../data/data.grade-max';
import { DataGradeMin } from '../../data/data.grade-min';
import { DataGradeSmooth } from '../../data/data.grade-smooth';
import { DataGroundContactTime } from '../../data/data.ground-contact-time';
import { DataGroundContactTimeAvg } from '../../data/data.ground-contact-time-avg';
import { DataGroundContactTimeMax } from '../../data/data.ground-contact-time-max';
import { DataGroundContactTimeMin } from '../../data/data.ground-contact-time-min';
import { DataHeartRate } from '../../data/data.heart-rate';
import { DataHeartRateAvg } from '../../data/data.heart-rate-avg';
import { DataHeartRateMax } from '../../data/data.heart-rate-max';
import { DataHeartRateMin } from '../../data/data.heart-rate-min';
import { DataInterface } from '../../data/data.interface';
import { DataLegStiffness } from '../../data/data.leg-stiffness';
import { DataLegStiffnessAvg } from '../../data/data.leg-stiffness-avg';
import { DataLegStiffnessMax } from '../../data/data.leg-stiffness-max';
import { DataLegStiffnessMin } from '../../data/data.leg-stiffness-min';
import { DataNumberOfSatellites } from '../../data/data.number-of-satellites';
import { DataNumberOfSatellitesAvg } from '../../data/data.number-of-satellites-avg';
import { DataNumberOfSatellitesMax } from '../../data/data.number-of-satellites-max';
import { DataNumberOfSatellitesMin } from '../../data/data.number-of-satellites-min';
import { DataPower } from '../../data/data.power';
import { DataPowerAvg } from '../../data/data.power-avg';
import { DataPowerMax } from '../../data/data.power-max';
import { DataPowerMin } from '../../data/data.power-min';
import {
  DataContactTimeToFlightTimeRatio,
  DataContactTimeToFlightTimeRatioAvg,
  DataContactTimeToFlightTimeRatioMax,
  DataContactTimeToFlightTimeRatioMin,
  DataGroundContactTimePercentage,
  DataGroundContactTimePercentageAvg,
  DataGroundContactTimePercentageMax,
  DataGroundContactTimePercentageMin,
  DataRunningFlightTime,
  DataRunningFlightTimeAvg,
  DataRunningFlightTimeMax,
  DataRunningFlightTimeMin
} from '../../data/data.running-dynamics';
import { DataSatellite5BestSNR } from '../../data/data.satellite-5-best-snr';
import { DataSatellite5BestSNRAvg } from '../../data/data.satellite-5-best-snr-avg';
import { DataSatellite5BestSNRMax } from '../../data/data.satellite-5-best-snr-max';
import { DataSatellite5BestSNRMin } from '../../data/data.satellite-5-best-snr-min';
import { DataSpeed } from '../../data/data.speed';
import { DataSpeedAvg } from '../../data/data.speed-avg';
import { DataSpeedMax } from '../../data/data.speed-max';
import { DataSpeedMin } from '../../data/data.speed-min';
import {
  DataPotentialStamina,
  DataPotentialStaminaAvg,
  DataPotentialStaminaMax,
  DataPotentialStaminaMin,
  DataStamina,
  DataStaminaAvg,
  DataStaminaMax,
  DataStaminaMin
} from '../../data/data.stamina';
import { DataStrokeRate } from '../../data/data.stroke-rate';
import { DataStrokeRateAvg } from '../../data/data.stroke-rate-avg';
import { DataStrokeRateMax } from '../../data/data.stroke-rate-max';
import { DataStrokeRateMin } from '../../data/data.stroke-rate-min';
import { DataTemperature } from '../../data/data.temperature';
import { DataTemperatureAvg } from '../../data/data.temperature-avg';
import { DataTemperatureMax } from '../../data/data.temperature-max';
import { DataTemperatureMin } from '../../data/data.temperature-min';
import { DataVerticalOscillation } from '../../data/data.vertical-oscillation';
import { DataVerticalOscillationAvg } from '../../data/data.vertical-oscillation-avg';
import { DataVerticalOscillationMax } from '../../data/data.vertical-oscillation-max';
import { DataVerticalOscillationMin } from '../../data/data.vertical-oscillation-min';
import { DataVerticalRatio } from '../../data/data.vertical-ratio';
import { DataVerticalRatioAvg } from '../../data/data.vertical-ratio-avg';
import { DataVerticalRatioMax } from '../../data/data.vertical-ratio-max';
import { DataVerticalRatioMin } from '../../data/data.vertical-ratio-min';
import { DataVerticalSpeed } from '../../data/data.vertical-speed';
import { DataVerticalSpeedAvg } from '../../data/data.vertical-speed-avg';
import { DataVerticalSpeedMax } from '../../data/data.vertical-speed-max';
import { DataVerticalSpeedMin } from '../../data/data.vertical-speed-min';
import { retireGeneratedSummaryDependents } from '../../activities/activity-movement-families';
import { generatedStatOwnership, isGeneratedStat, generatedStrokeRateSource, markGeneratedStrokeRateSource, removeGeneratedStat, strokeRateFields, omittedStrokeRateSupport, storeOmittedStrokeRateSupport, type StrokeRateOmissionScope, type OmittedStrokeRateSupport } from '../../stats/generated-stat-ownership';
import { validHorizontalSpeed } from '../../stats/speed-derived-stats';
import { StatsClassInterface } from '../../stats/stats.class.interface';

import type { LapInterface } from '../../laps/lap.interface';
import type { ActivityInterface } from '../../activities/activity.interface';
import type { StreamInterface } from '../../streams/stream.interface';
import { activeRecordingSegments, appliedRecordingWindow, readAppliedTimerSupport, retainedTimerEndpoints, recordingSupportKey, continuousCoverage } from '../../activities/active-recording-timeline';
import { appliedRowRecordingBounds, recordingRowBounds, recordingTimeline, type AppliedRecordingWindow } from '../../activities/activity-recording-timeline';
import type { RecordingWindow, RecordingTransform } from '../../streams/recording-transform';
import { shiftRecordingTime } from '../../streams/recording-clock';
import { hasNativeRecording } from '../../streams/stream-views';
import { measurementSource, nativeTerrainTimings, streamMeasurementTiming } from './native-terrain-overlap';
import { activeObservation, firstObservationAtOrAfter, clipMeasurementWindow } from './native-measurement-support';
import { missingAltitudeSummarySource, type AltitudeSummarySource } from './native-altitude';
import type { NativeMeanIntegral } from './aggregation-integrals';
import { eligibleOriginalValue, eligibleSummaryObservation, nativeEnvironmentalSummary, nativeExtremaWithin, nativeForwardAggregation, nativeIntervalSummary, nativeMeasurementTiming, visitPotentialForwardPointSupport, retainedObservationDependency, type NativeMeasurementTiming } from './native-measurement-timing';

type NumericDataConstructor = { type: string; new (value: number): DataInterface };

interface StreamSummaryAggregatePolicy {
  target: NumericDataConstructor;
  isValueValid?: (value: number) => boolean;
  transform?: (value: number) => number;
}

interface StreamSummaryFamilyPolicy {
  key: string;
  sourceTypes: readonly string[];
  min?: StreamSummaryAggregatePolicy;
  max?: StreamSummaryAggregatePolicy;
  avg?: StreamSummaryAggregatePolicy;
  isActivityTypeEligible?: (activityType: ActivityTypes) => boolean;
  nativeWeighting?: 'forward' | 'midpoint' | 'observations';
  eventObservation?: 'general' | 'sport';
  additionalActivityStats?: readonly NumericDataConstructor[];
}

interface IntervalMean { average: number | null | undefined; roundedAverage?: number | null }

export interface StreamSummaryPolicyContext {
  activityType: ActivityTypes;
  target: StatsClassInterface;
  readStream: (streamType: string) => readonly (number | null)[] | undefined;
  /** Calculation-only interval mean. Undefined keeps recorded sample policy; null is unavailable. */
  readAverage?: (streamType: string) => IntervalMean | undefined;
  attributeStrokeSources?: boolean;
  strokeRecordingEdited?: boolean;
  refreshGeneratedSources?: ReadonlySet<string>;
  strokeMeanSource?: string;
  gradeSummarySource?: string | null;
  omittedStrokeRateInputs?: readonly string[];
}

const isPositive = (value: number) => value > 0;
const isNonNegative = (value: number) => value >= 0;
const isValidGroundContactPercentage = (value: number) => value > 0 && value <= 100;
const excludesTerrainSummary = (activityType: ActivityTypes) =>
  !ActivityTypesHelper.shouldExcludeTerrainSummaryMetrics(activityType);

function family(
  key: string,
  sourceTypes: readonly string[],
  min: NumericDataConstructor,
  max: NumericDataConstructor,
  avg: NumericDataConstructor,
  options: {
    minFilter?: (value: number) => boolean;
    maxFilter?: (value: number) => boolean;
    avgFilter?: (value: number) => boolean;
    avgTransform?: (value: number) => number;
    isActivityTypeEligible?: (activityType: ActivityTypes) => boolean;
    nativeWeighting?: 'forward' | 'midpoint' | 'observations';
    eventObservation?: 'general' | 'sport';
    additionalActivityStats?: readonly NumericDataConstructor[];
  } = {}
): StreamSummaryFamilyPolicy {
  return {
    key,
    sourceTypes,
    min: { target: min, isValueValid: options.minFilter },
    max: { target: max, isValueValid: options.maxFilter },
    avg: { target: avg, isValueValid: options.avgFilter, transform: options.avgTransform },
    isActivityTypeEligible: options.isActivityTypeEligible,
    nativeWeighting: options.nativeWeighting,
    eventObservation: options.eventObservation,
    additionalActivityStats: options.additionalActivityStats
  };
}

/**
 * Explicit registry for canonical stream-derived min/max/average families.
 *
 * This is intentionally internal to Sports Lib. Adding a DataStore relationship does not enroll a new family here;
 * each source must opt in with its calculation and eligibility policies.
 */
export const STREAM_SUMMARY_FAMILY_POLICIES: readonly StreamSummaryFamilyPolicy[] = [
  {
    key: 'estimatedSustainableDistance',
    sourceTypes: [DataEstimatedSustainableDistance.type],
    min: { target: DataEstimatedSustainableDistanceMin, isValueValid: isNonNegative },
    nativeWeighting: 'observations'
  },
  family('altitude', [DataAltitudeSmooth.type, DataAltitude.type], DataAltitudeMin, DataAltitudeMax, DataAltitudeAvg, {
    isActivityTypeEligible: excludesTerrainSummary,
    nativeWeighting: 'observations',
    additionalActivityStats: [DataStartAltitude, DataEndAltitude, DataAscent, DataDescent]
  }),
  family('heart-rate', [DataHeartRate.type], DataHeartRateMin, DataHeartRateMax, DataHeartRateAvg, {
    avgTransform: Math.round
  }),
  family('cadence', [DataCadence.type], DataCadenceMin, DataCadenceMax, DataCadenceAvg, {
    minFilter: isPositive,
    avgFilter: isPositive,
    avgTransform: Math.round,
    nativeWeighting: 'forward'
  }),
  family('stroke-rate', [DataStrokeRate.type], DataStrokeRateMin, DataStrokeRateMax, DataStrokeRateAvg, {
    minFilter: isPositive,
    avgFilter: isPositive,
    avgTransform: Math.round,
    nativeWeighting: 'forward'
  }),
  family('speed', [DataSpeed.type], DataSpeedMin, DataSpeedMax, DataSpeedAvg, { minFilter: validHorizontalSpeed, maxFilter: validHorizontalSpeed, avgFilter: validHorizontalSpeed, nativeWeighting: 'forward' }),
  family('effort-pace', [DataEffortPace.type], DataEffortPaceMin, DataEffortPaceMax, DataEffortPaceAvg, { nativeWeighting: 'observations', eventObservation: 'sport' }),
  family(
    'grade-adjusted-speed',
    [DataGradeAdjustedSpeed.type],
    DataGradeAdjustedSpeedMin,
    DataGradeAdjustedSpeedMax,
    DataGradeAdjustedSpeedAvg,
    { minFilter: validHorizontalSpeed, maxFilter: validHorizontalSpeed, avgFilter: validHorizontalSpeed, nativeWeighting: 'forward' }
  ),
  family('grade', [DataGradeSmooth.type, DataGrade.type], DataGradeMin, DataGradeMax, DataGradeAvg, {
    isActivityTypeEligible: excludesTerrainSummary
  }),
  family('vertical-speed', [DataVerticalSpeed.type], DataVerticalSpeedMin, DataVerticalSpeedMax, DataVerticalSpeedAvg, { nativeWeighting: 'forward' }),
  family('power', [DataPower.type], DataPowerMin, DataPowerMax, DataPowerAvg),
  family('air-power', [DataAirPower.type], DataAirPowerMin, DataAirPowerMax, DataAirPowerAvg, { nativeWeighting: 'observations', eventObservation: 'sport' }),
  family(
    'absolute-pressure',
    [DataAbsolutePressure.type],
    DataAbsolutePressureMin,
    DataAbsolutePressureMax,
    DataAbsolutePressureAvg,
    { nativeWeighting: 'midpoint' }
  ),
  family('evpe', [DataEVPE.type], DataEVPEMin, DataEVPEMax, DataEVPEAvg, { nativeWeighting: 'observations', eventObservation: 'general' }),
  family('ehpe', [DataEHPE.type], DataEHPEMin, DataEHPEMax, DataEHPEAvg, { nativeWeighting: 'observations', eventObservation: 'general' }),
  family(
    'satellite-5-best-snr',
    [DataSatellite5BestSNR.type],
    DataSatellite5BestSNRMin,
    DataSatellite5BestSNRMax,
    DataSatellite5BestSNRAvg,
    { nativeWeighting: 'observations', eventObservation: 'general' }
  ),
  family(
    'number-of-satellites',
    [DataNumberOfSatellites.type],
    DataNumberOfSatellitesMin,
    DataNumberOfSatellitesMax,
    DataNumberOfSatellitesAvg,
    { nativeWeighting: 'observations', eventObservation: 'general' }
  ),
  family('temperature', [DataTemperature.type], DataTemperatureMin, DataTemperatureMax, DataTemperatureAvg, { nativeWeighting: 'midpoint' }),
  family(
    'ground-contact-time',
    [DataGroundContactTime.type],
    DataGroundContactTimeMin,
    DataGroundContactTimeMax,
    DataGroundContactTimeAvg,
    { nativeWeighting: 'observations', eventObservation: 'sport' }
  ),
  family(
    'ground-contact-time-percentage',
    [DataGroundContactTimePercentage.type],
    DataGroundContactTimePercentageMin,
    DataGroundContactTimePercentageMax,
    DataGroundContactTimePercentageAvg,
    {
      minFilter: isValidGroundContactPercentage,
      maxFilter: isValidGroundContactPercentage,
      avgFilter: isValidGroundContactPercentage,
      nativeWeighting: 'observations', eventObservation: 'sport'
    }
  ),
  family(
    'running-flight-time',
    [DataRunningFlightTime.type],
    DataRunningFlightTimeMin,
    DataRunningFlightTimeMax,
    DataRunningFlightTimeAvg,
    { minFilter: isNonNegative, maxFilter: isNonNegative, avgFilter: isNonNegative, nativeWeighting: 'observations', eventObservation: 'sport' }
  ),
  family(
    'contact-time-to-flight-time-ratio',
    [DataContactTimeToFlightTimeRatio.type],
    DataContactTimeToFlightTimeRatioMin,
    DataContactTimeToFlightTimeRatioMax,
    DataContactTimeToFlightTimeRatioAvg,
    { minFilter: isNonNegative, maxFilter: isNonNegative, avgFilter: isNonNegative, nativeWeighting: 'observations', eventObservation: 'sport' }
  ),
  family('leg-stiffness', [DataLegStiffness.type], DataLegStiffnessMin, DataLegStiffnessMax, DataLegStiffnessAvg, { nativeWeighting: 'observations', eventObservation: 'sport' }),
  family(
    'vertical-oscillation',
    [DataVerticalOscillation.type],
    DataVerticalOscillationMin,
    DataVerticalOscillationMax,
    DataVerticalOscillationAvg,
    { nativeWeighting: 'observations', eventObservation: 'sport' }
  ),
  family('vertical-ratio', [DataVerticalRatio.type], DataVerticalRatioMin, DataVerticalRatioMax, DataVerticalRatioAvg, { nativeWeighting: 'observations', eventObservation: 'sport' }),
  family('stamina', [DataStamina.type], DataStaminaMin, DataStaminaMax, DataStaminaAvg, { nativeWeighting: 'observations' }),
  family(
    'potential-stamina',
    [DataPotentialStamina.type],
    DataPotentialStaminaMin,
    DataPotentialStaminaMax,
    DataPotentialStaminaAvg,
    { nativeWeighting: 'observations' }
  )
];

/** Horizontal and grade-adjusted speed already have specialized movement preparation and edit ownership. */
export const SPEED_SUMMARY_POLICIES = STREAM_SUMMARY_FAMILY_POLICIES.filter(policy => policy.sourceTypes.includes(DataSpeed.type) || policy.sourceTypes.includes(DataGradeAdjustedSpeed.type));
const summaryFamilies = STREAM_SUMMARY_FAMILY_POLICIES.filter(policy => !SPEED_SUMMARY_POLICIES.includes(policy));
const nativeSummaryFamilies = summaryFamilies.filter(policy => policy.nativeWeighting);

export const EVENT_OBSERVATION_SUMMARY_POLICIES = STREAM_SUMMARY_FAMILY_POLICIES.filter(policy => policy.eventObservation !== undefined);
export const GRADE_SUMMARY_POLICY = STREAM_SUMMARY_FAMILY_POLICIES.find(policy => policy.sourceTypes.includes(DataGrade.type))!;
export const ALTITUDE_SUMMARY_POLICY = STREAM_SUMMARY_FAMILY_POLICIES.find(policy => policy.sourceTypes.includes(DataAltitude.type))!;
export const NATIVE_MEAN_SUMMARY_POLICIES = STREAM_SUMMARY_FAMILY_POLICIES.filter(policy => policy.nativeWeighting === 'midpoint' || policy.nativeWeighting === 'forward' || policy.eventObservation !== undefined || policy === GRADE_SUMMARY_POLICY || policy === ALTITUDE_SUMMARY_POLICY);
export const ENVIRONMENTAL_SUMMARY_POLICIES = nativeSummaryFamilies.filter(policy => policy.nativeWeighting === 'midpoint');
export const RATE_SUMMARY_POLICIES = nativeSummaryFamilies.filter(policy => policy.nativeWeighting === 'forward');

export function streamSummaryTargets(policy: StreamSummaryFamilyPolicy, includeActivity = true): string[] {
  return [...[policy.min, policy.max, policy.avg].flatMap(field => field ? [field.target.type] : []),
    ...(includeActivity ? policy.additionalActivityStats ?? [] : []).map(field => field.type)];
}

/** Altitude profile results depend on the actual section boundaries when the library filters the heights. */
export const altitudeSummaryTargets = streamSummaryTargets(ALTITUDE_SUMMARY_POLICY);
const lapAltitudeSummaryTargets = streamSummaryTargets(ALTITUDE_SUMMARY_POLICY, false);


/** Ordinary point summaries depend on observation membership, without the
 * neighboring measurements needed by filtered or duration-weighted families. */
export function isOrdinaryObservationSummarySource(type: string): boolean {
  return powerBalanceSummaryTypes.includes(type) || nativeSummaryFamilies.some(policy => policy !== ALTITUDE_SUMMARY_POLICY && policy.nativeWeighting === 'observations' && policy.sourceTypes.includes(type));
}

const gradeSummaryTargets = streamSummaryTargets(GRADE_SUMMARY_POLICY);

export function hasGeneratedGradeSummary(activity: ActivityInterface): boolean {
  return [activity, ...activity.getLaps()].some(target => gradeSummaryTargets.some(type => isGeneratedStat(target, type)));
}

export function gradeSummarySourceChanged(source: string | null | undefined, attached: ReadonlySet<string>, changed: ReadonlySet<string>): boolean {
  const preferred = GRADE_SUMMARY_POLICY.sourceTypes[0];

  if (source === undefined) return false;
  const withdrewUnresolvedRaw = source === null && changed.has(DataGrade.type) && !attached.has(DataGrade.type);

  return withdrewUnresolvedRaw || source !== null && changed.has(source) || source !== preferred && changed.has(preferred) && attached.has(preferred);
}

export function hasGeneratedAltitudeSummary(activity: ActivityInterface): boolean {
  return altitudeSummaryTargets.some(type => isGeneratedStat(activity, type)) ||
    activity.getLaps().some(lap => lapAltitudeSummaryTargets.some(type => isGeneratedStat(lap, type)));
}

export function needsAltitudeProfile(activity: ActivityInterface): boolean {
  const terrain = excludesTerrainSummary(activity.type);

  const activityTargets = altitudeSummaryTargets.filter(type => {
    if (type === DataAscent.type) return !ActivityTypesHelper.shouldExcludeAscent(activity.type);

    if (type === DataDescent.type) return !ActivityTypesHelper.shouldExcludeDescent(activity.type);

    return terrain || !lapAltitudeSummaryTargets.includes(type);
  });

  return activityTargets.some(type => !activity.getStat(type)) || terrain &&
    activity.getLaps().some(lap => +lap.startDate >= +activity.startDate && lapAltitudeSummaryTargets.some(type => !lap.getStat(type)));
}

type NativeSummaryDependencies = Map<ActivityInterface | LapInterface, Map<string, string>>;

export function nativeSummarySourceName(type: string): string {
  return powerBalanceSummaryTypes.includes(type) ? 'power balance' : type;
}

/** A supplied percentage is the sole authority for its generated complement. */
function observedBalanceSummaries(activity: ActivityInterface, changed: ReadonlySet<string>, source?: string): string[] {
  if (source ? changed.has(source) : powerBalanceSummaryTypes.some(type => changed.has(type))) return [];

  return generatedPowerBalanceSummaryTypes(activity);
}

function addSummaryDependencies(dependencies: NativeSummaryDependencies, target: ActivityInterface | LapInterface, fields: readonly string[], sourceType: string): void {
  for (const type of fields) {
    if (!isGeneratedStat(target, type) || generatedStatOwnership(target)?.get(type)?.method) continue;
    let summaries = dependencies.get(target);

    if (!summaries) dependencies.set(target, summaries = new Map());
    summaries.set(type, sourceType);

    for (const unit of Object.keys(DynamicDataLoader.dataTypeUnitGroups[type] ?? {})) {
      if (isGeneratedStat(target, unit)) summaries.set(unit, sourceType);
    }
  }
}

/** Resolve retained sensor-derived summaries with omitted sources. Independent
 * and cycle/lap-derived estimates have their own authority. */
export function detachedNativeSummaries(activity: ActivityInterface, attached: ReadonlySet<string>, changed: ReadonlySet<string>, altitudeSource?: AltitudeSummarySource, balanceSource?: string,
  strokeMeanSource?: string, rows?: readonly LapInterface[], gradeMeanSource?: string | null, unresolvedAltitude = false) {
  const targets = rows ?? [activity, ...activity.getLaps()];
  const retained: NativeSummaryDependencies = new Map();

  // A changed row needs its original measurement even for families whose
  // activity-level timer invalidation is handled by specialized calculations.
  for (const policy of rows ? summaryFamilies : nativeSummaryFamilies) {
    const sources = policy.sourceTypes.includes(DataStrokeRate.type) && ActivityTypesHelper.usesStrokeRate(activity.type) ?
      [...policy.sourceTypes, DataCadence.type] : policy.sourceTypes;

    const omittedAltitude = policy === ALTITUDE_SUMMARY_POLICY ? missingAltitudeSummarySource(altitudeSource, attached) ?? (unresolvedAltitude ? DataAltitudeSmooth.type : undefined) : undefined;

    if (!omittedAltitude && sources.some(type => attached.has(type) || changed.has(type))) continue;

    const sourceType = omittedAltitude ?? (policy === ALTITUDE_SUMMARY_POLICY ? DataAltitude.type : policy.sourceTypes[0]);

    for (const target of targets) addSummaryDependencies(retained, target, streamSummaryTargets(policy, target === activity), sourceType);
  }

  // A retained alternative cannot silently replace an omitted or unknown
  // grade source. Each row keeps its own support when the original is absent.
  if (gradeMeanSource !== undefined && (gradeMeanSource === null || !attached.has(gradeMeanSource)) && !gradeSummarySourceChanged(gradeMeanSource, attached, changed)) {
    const source = gradeMeanSource ?? DataGrade.type;

    for (const target of targets) addSummaryDependencies(retained, target, gradeSummaryTargets, source);
  }

  const balanceInputs = balanceSource ? [balanceSource] : powerBalanceSummaryTypes;

  if (!rows && !balanceInputs.some(type => attached.has(type)))
    addSummaryDependencies(retained, activity, observedBalanceSummaries(activity, changed, balanceSource), balanceInputs[0]);

  const rateEdited = changed.has(DataCadence.type) || changed.has(DataStrokeRate.type);

  const retainRateSource = (source: string) => !changed.has(source) &&
    (!attached.has(source) || rateEdited && !changed.has(DataTimerTime.type));

  if (!rows && strokeMeanSource && retainRateSource(strokeMeanSource)) addSummaryDependencies(retained, activity, [DataStrokeRateAvg.type], strokeMeanSource);

  for (const target of targets) for (const field of strokeRateFields) {
    const source = generatedStrokeRateSource(target, field);

    if (source && retainRateSource(source)) addSummaryDependencies(retained, target, [field], source);
  }

  return retained;
}

/** Determine which generated or currently missing fields may need a source. */
function affectedRateFields(target: StatsClassInterface, changed: ReadonlySet<string> | undefined, timingChanged: boolean): string[] {
  const projected = strokeRateSummaryStats(target);

  return strokeRateFields.filter(field => {
    const stat = projected.get(field);

    if (!stat) return timingChanged || changed?.has(field) === true;

    const source = activitySummaryStatSource(target, field, stat);

    return isGeneratedStat(target, source) && !generatedStatOwnership(target)?.get(source)?.method;
  });
}

function retainedStrokeRateSource(activity: ActivityInterface, target: StatsClassInterface, field: string, strokeMeanSource?: string): string | undefined {
  return generatedStrokeRateSource(target, field) ?? (target === activity && field === DataStrokeRateAvg.type ? strokeMeanSource : undefined);
}

/** A known omitted source remains a dependency while independently supplied
 * fields mask it. Only currently exposed fields can make the summary stale. */
export function hasUnresolvedStrokeRateSummary(activity: ActivityInterface, unresolved: readonly string[], strokeMeanSource?: string): boolean {
  if (!ActivityTypesHelper.usesStrokeRate(activity.type)) return false;
  const preferredOmitted = unresolved.includes(DataStrokeRate.type);

  return [activity, ...activity.getLaps()].some(target => affectedRateFields(target, undefined, true).some(field =>
    preferredOmitted || retainedStrokeRateSource(activity, target, field, strokeMeanSource) !== DataStrokeRate.type));
}

/** Exact row scope for rate eligibility. Reusing the scope after an undo
 * restores the same decision without retaining the omitted observations. */
function strokeRateScope(target: ActivityInterface | LapInterface, activity: ActivityInterface, clock: ReturnType<typeof recordingTimeline>, active: readonly RecordingWindow[], endpoints: ReadonlySet<number>, applied = false) {
  const row = target === activity ? clock : applied ? appliedRowRecordingBounds(activity, target, clock) : recordingRowBounds(activity, target, clock);
  const start = Math.max(clock.start, row.start), end = Math.max(start, Math.min(clock.end, row.end));
  const range = { start, end };
  const points = [...endpoints].filter(point => point >= start && point <= end).sort((a, b) => a - b);
  const sections = recordingSupportKey(continuousCoverage(clipMeasurementWindow(range, active)));
  const surrounding = active.filter(section => section.end > start && section.start < end);

  return { ...range, support: points.length ? `${sections}|${points.join(',')}` : sections, sectionSupport: recordingSupportKey(surrounding), ...(end === clock.end && { terminal: true as const }) };
}

function sameStrokeRateScope(left: StrokeRateOmissionScope, right: StrokeRateOmissionScope): boolean {
  return left.start === right.start && left.end === right.end && left.support === right.support && left.terminal === right.terminal;
}

function sameStrokeRateFieldScope(left: StrokeRateOmissionScope, right: StrokeRateOmissionScope, field: string): boolean {
  return sameStrokeRateScope(left, right) && (left.sectionFields === undefined ? field !== DataStrokeRateAvg.type :
    !left.sectionFields.includes(field) || left.sectionSupport === right.sectionSupport);
}

function omittedRateCouldContribute(proof: OmittedStrokeRateSupport | undefined, scope: StrokeRateOmissionScope | undefined, field: string): boolean {
  return !proof?.scope || !scope || !sameStrokeRateFieldScope(proof.scope, scope, field) || proof.fields.includes(field);
}

interface RateSupportReach { time: number; end: number }

/** Retain only the largest possible end before each anchor, so a row can
 * check the omitted source once without rescanning its original points. */
function appendRateSupportReach(windows: RateSupportReach[], time: number, end: number): void {
  if (end > (windows[windows.length - 1]?.end ?? -Infinity)) windows.push({ time, end });
}

function sectionSensitiveRateFields(scope: StrokeRateOmissionScope, points: readonly RateSupportReach[], positive: readonly RateSupportReach[]): string[] {
  if (scope.start >= scope.end) return [];

  const reaches = (observations: readonly RateSupportReach[], before: number) => {
    const point = observations[firstObservationAtOrAfter(observations, before) - 1];

    return point !== undefined && point.end > scope.start;
  };

  const fields: string[] = [];

  if (reaches(positive, scope.end)) fields.push(DataStrokeRateAvg.type);

  if (reaches(positive, scope.start)) fields.push(DataStrokeRateMin.type);

  if (reaches(points, scope.start)) fields.push(DataStrokeRateMax.type);

  return fields;
}

/** A clipped source can retain an eligibility decision only for a complete
 * row whose shifted active support is still identical. Partial rows retain
 * the omitted source identity with unknown eligibility. */
export function transformOmittedStrokeRateSupport(activity: ActivityInterface, transform: RecordingTransform): void {
  const clock = recordingTimeline(activity), active = activeRecordingSegments(activity), endpoints = retainedTimerEndpoints(activity);
  const shift = (time: number) => shiftRecordingTime(time, transform.shift);

  for (const target of [activity, ...activity.getLaps()]) {
    const proofs = omittedStrokeRateSupport(target);

    if (!proofs?.length) continue;
    const current = strokeRateScope(target, activity, clock, active, endpoints);

    storeOmittedStrokeRateSupport(target, proofs.map(proof => {
      if (proof.legacy) return proof;
      const scope = proof.scope, window = transform.window;

      if (scope && (!window || scope.start >= window.start && scope.end <= window.end)) {
        const prior = readAppliedTimerSupport(scope.support);
        const sections = recordingSupportKey(prior.active.map(section => ({ start: shift(section.start), end: shift(section.end) })));
        const support = prior.endpoints.length ? `${sections}|${prior.endpoints.map(shift).join(',')}` : sections;
        const exact = scope.sectionSupport === undefined ? undefined : readAppliedTimerSupport(scope.sectionSupport).active;
        const sectionSupport = exact && recordingSupportKey(exact.map(section => ({ start: shift(section.start), end: shift(section.end) })));
        const projected = { ...scope, start: shift(scope.start), end: shift(scope.end), support, ...(sectionSupport !== undefined && { sectionSupport }) };

        if (sameStrokeRateScope(projected, current) && (!scope.sectionFields?.length || projected.sectionSupport === current.sectionSupport))
          return { ...proof, scope: { start: current.start, end: current.end, support: current.support, ...(current.terminal && { terminal: true }),
            ...(scope.sectionFields && { sectionFields: scope.sectionFields }), ...(sectionSupport !== undefined && { sectionSupport }) } };
      }

      return { source: proof.source, fields: [] };
    }));
  }
}

/** Retain the omitted input's actual field eligibility, including fields
 * currently covered by a preferred input or an independently supplied value. */
export function recordSelectedStrokeRateFields(activity: ActivityInterface, recordings: readonly StreamInterface[], omitted: readonly string[],
  changed: ReadonlySet<string>, strokeMeanSource?: string, prepared?: ReadonlyMap<string, NativeMeasurementTiming>): void {
  const clock = recordingTimeline(activity), active = activeRecordingSegments(activity), endpoints = retainedTimerEndpoints(activity);
  const policy = RATE_SUMMARY_POLICIES.find(item => item.sourceTypes.includes(DataStrokeRate.type))!;
  const targets = [activity, ...activity.getLaps()];
  const timings = new Map(prepared);
  const inferred = new Map<string, { points: readonly RateSupportReach[]; positive: readonly RateSupportReach[] }>();
  const timingChanged = changed.has(DataTimerTime.type);

  const timingFor = (stream: StreamInterface) => {
    let timing = timings.get(stream.type);

    if (!timing) {
      timing = streamMeasurementTiming(activity, stream, active);
      timings.set(stream.type, timing);
    }

    return timing;
  };

  for (const target of targets) {
    const scope = strokeRateScope(target, activity, clock, active, endpoints, !timingChanged);
    const proofs = [...omittedStrokeRateSupport(target) ?? []].filter(item => !omitted.includes(item.source));

    for (const source of ['Stroke Rate', 'Cadence'] as const) {
      if (!omitted.includes(source)) continue;
      const recording = recordings.find(stream => stream.type === source);

      if (!recording) continue;
      const stable = strokeRateFields.filter(field => retainedStrokeRateSource(activity, target, field, strokeMeanSource) === source && !timingChanged && !changed.has(source));
      const unverified = strokeRateFields.filter(field => !stable.includes(field));
      const values = unverified.length ? rateFieldValues(policy, timingFor(recording), clock, scope, unverified, false) : [];
      const fields = strokeRateFields.filter(field => stable.includes(field) || values.some(item => item.field === field && item.value !== undefined));
      let retained = stable;

      if (source === DataCadence.type && changed.has(DataStrokeRate.type) && stable.length) {
        const preferred = recordings.find(stream => stream.type === DataStrokeRate.type);
        const primary = preferred ? rateFieldValues(policy, timingFor(preferred), clock, scope, stable, false) : [];

        retained = stable.filter(field => !primary.some(item => item.field === field && item.value !== undefined));
      }

      let observations = inferred.get(source);

      if (!observations) {
        const points: RateSupportReach[] = [], positive: RateSupportReach[] = [];

        visitPotentialForwardPointSupport(timingFor(recording), clock, !hasNativeRecording(recording), (start, end, sample) => {
          appendRateSupportReach(points, start, end);

          if (eligibleOriginalValue(sample, policy.avg?.isValueValid)) appendRateSupportReach(positive, start, end);
        });
        observations = { points, positive };
        inferred.set(source, observations);
      }

      const sectionFields = sectionSensitiveRateFields(scope, observations.points, observations.positive);
      const { sectionSupport, ...pointScope } = scope;

      proofs.push({ scope: { ...pointScope, sectionFields, ...(sectionFields.length && { sectionSupport }) }, source, fields, ...(retained.length && { retained }) });
    }

    storeOmittedStrokeRateSupport(target, proofs);
  }
}

interface StrokeRateExposure { field: string; actualField: string; source: 'Stroke Rate' | 'Cadence' }

function exposedOmittedStrokeRateFields(activity: ActivityInterface, target: StatsClassInterface, omitted: readonly string[], changed: ReadonlySet<string>,
  strokeMeanSource: string | undefined, scope: StrokeRateOmissionScope, refreshRows = false): readonly StrokeRateExposure[] {
  const proofs = omittedStrokeRateSupport(target);
  const projected = strokeRateSummaryStats(target);
  const exposed: StrokeRateExposure[] = [];
  const dirty = changed.has(DataTimerTime.type) || changed.has(DataStrokeRate.type) || changed.has(DataCadence.type);

  for (const field of strokeRateFields) {
    const stat = projected.get(field), actualField = stat ? activitySummaryStatSource(target, field, stat) : field;

    if (stat && (!isGeneratedStat(target, actualField) || generatedStatOwnership(target)?.get(actualField)?.method)) continue;
    const retained = stat && actualField !== field ? DataCadence.type : retainedStrokeRateSource(activity, target, field, strokeMeanSource);

    for (const source of ['Stroke Rate', 'Cadence'] as const) {
      if (!omitted.includes(source)) continue;
      const proof = proofs?.find(item => item.source === source);
      const sameScope = proof?.scope && sameStrokeRateFieldScope(proof.scope, scope, field);
      const required = proof?.legacy ? proof.fields.includes(field) : omittedRateCouldContribute(proof, scope, field);

      if (!required) continue;

      if (source === 'Cadence' && retained === DataStrokeRate.type) {
        const rowChanged = proof?.scope && (proof.scope.start !== scope.start || proof.scope.end !== scope.end);

        if (!refreshRows || target === activity || !rowChanged) continue;
      }

      const current = (proof?.legacy || sameScope) && proof?.retained?.includes(field);

      if (current && retained === source && stat) continue;

      // Earlier incomplete witnesses cannot establish a changed or missing
      // field, but an existing untouched generated result retains its ownership.
      if (stat && retained === source && !dirty && !proof) continue;

      if (stat && retained && !dirty && proof?.scope && proof.scope.sectionFields === undefined && sameStrokeRateScope(proof.scope, scope) &&
        (!proof.fields.includes(field) || retained === source && proof.retained?.includes(field))) continue;
      exposed.push({ field, actualField, source });
    }
  }

  return exposed;
}

export function hasExposedOmittedStrokeRateFields(activity: ActivityInterface, omitted: readonly string[], changed: ReadonlySet<string>, strokeMeanSource?: string): boolean {
  if (!ActivityTypesHelper.usesStrokeRate(activity.type)) return false;
  const clock = recordingTimeline(activity), active = activeRecordingSegments(activity), endpoints = retainedTimerEndpoints(activity);

  return [activity, ...activity.getLaps()].some(target => exposedOmittedStrokeRateFields(activity, target, omitted, changed, strokeMeanSource,
    strokeRateScope(target, activity, clock, active, endpoints, true)).length > 0);
}

/** A covered field stays independent. An exposed field needs its actual
 * omitted original unless the surviving preferred recording can replace a
 * cadence fallback. Prepare that recording only once. */
export function requireSelectedStrokeRateFields(activity: ActivityInterface, omitted: readonly string[], changed: ReadonlySet<string>, strokeMeanSource?: string): NativeMeasurementTiming | undefined {
  if (!ActivityTypesHelper.usesStrokeRate(activity.type)) return;
  const clock = recordingTimeline(activity), policy = RATE_SUMMARY_POLICIES.find(item => item.sourceTypes.includes(DataStrokeRate.type))!;
  const active = activeRecordingSegments(activity), endpoints = retainedTimerEndpoints(activity);
  let timing: NativeMeasurementTiming | undefined;

  for (const target of [activity, ...activity.getLaps()]) {
    const scope = strokeRateScope(target, activity, clock, active, endpoints);
    const exposed = exposedOmittedStrokeRateFields(activity, target, omitted, changed, strokeMeanSource, scope, true);

    if (!exposed.length) continue;

    if (exposed.some(field => field.source === 'Stroke Rate')) throw new RangeError('Changing stroke-rate support requires the original Stroke Rate recording');
    const stream = activity.getAllStreams().find(item => item.type === DataStrokeRate.type);

    if (!stream) throw new RangeError('Changing stroke-rate support requires the original Cadence recording');
    timing ??= streamMeasurementTiming(activity, stream, active);
    const available = rateFieldValues(policy, timing, clock, scope, exposed.map(field => field.field), false);

    if (available.some(item => item.value === undefined)) throw new RangeError('Changing stroke-rate support requires the original Cadence recording');

    for (const { actualField } of exposed) removeGeneratedStat(target, actualField);
  }

  return timing;
}

/** A surviving preferred recording can replace an affected fallback field.
 * Retire only that dependency; other fields still require their actual source. */
export function requireCompetingStrokeRateSource(activity: ActivityInterface, omitted: readonly string[], changed: ReadonlySet<string>,
  retained: NativeSummaryDependencies, timingChanged?: (target: ActivityInterface | LapInterface) => boolean, preparedTiming?: NativeMeasurementTiming): void {
  const strokeSport = ActivityTypesHelper.usesStrokeRate(activity.type);
  const preferredOmitted = omitted.includes(DataStrokeRate.type), fallbackOmitted = omitted.includes(DataCadence.type);
  const strokeEdited = changed.has(DataStrokeRate.type), fallbackEdited = fallbackOmitted && changed.has(DataCadence.type);

  if (!strokeEdited && !fallbackEdited && !timingChanged) return;
  const clock = recordingTimeline(activity);
  const stream = fallbackOmitted ? activity.getAllStreams().find(item => item.type === DataStrokeRate.type) : undefined;
  let timing = preparedTiming;
  let active: readonly RecordingWindow[] | undefined, endpoints: ReadonlySet<number> | undefined;
  const policy = RATE_SUMMARY_POLICIES.find(item => item.sourceTypes.includes(DataStrokeRate.type))!;

  for (const target of [activity, ...activity.getLaps()]) {
    const changedTiming = timingChanged?.(target) === true;
    const fields = affectedRateFields(target, changed, changedTiming || fallbackEdited || preferredOmitted && strokeEdited);

    // Earlier selected writers did not establish the eligibility scope of
    // a masked field. Retain uncertainty on a relevant edit until its source
    // is restored; a new scoped witness already makes this decision on read.
    const proofs = omittedStrokeRateSupport(target);

    const uncertain = preferredOmitted && changedTiming && !proofs?.some(item => item.source === DataStrokeRate.type && !item.legacy) ? 'Stroke Rate' :
      fallbackOmitted && (strokeEdited || fallbackEdited || changedTiming) && !proofs?.some(item => item.source === DataCadence.type && !item.legacy) ? 'Cadence' : undefined;

    if (uncertain) {
      const hidden = strokeRateFields.filter(field => !strokeSport || !fields.includes(field));

      if (hidden.length) {
        const existing = proofs?.find(item => item.source === uncertain && item.legacy);

        const others = (proofs ?? []).filter(item => item !== existing).map(item => item.legacy ? { ...item,
          fields: item.fields.filter(field => !hidden.includes(field)), retained: item.retained?.filter(field => !hidden.includes(field)) } : item).filter(item => !item.legacy || item.fields.length);

        const requiredFields = strokeRateFields.filter(field => hidden.includes(field) || existing?.fields.includes(field));
        const retainedFields = existing?.retained?.filter(field => !hidden.includes(field));

        storeOmittedStrokeRateSupport(target, [...others, { source: uncertain, legacy: true, fields: requiredFields, ...(retainedFields?.length && { retained: retainedFields }) }]);
      }
    }

    if (!strokeSport || !fields.length) continue;

    const scope = proofs?.length ? strokeRateScope(target, activity, clock, active ??= activeRecordingSegments(activity), endpoints ??= retainedTimerEndpoints(activity)) : undefined;
    const preferred = proofs?.find(item => item.source === DataStrokeRate.type);

    if (preferredOmitted && (changedTiming || strokeEdited) && fields.some(field => omittedRateCouldContribute(preferred, scope, field)))
      throw new RangeError('Changing stroke-rate support requires the original Stroke Rate recording');

    if (!fallbackOmitted || !strokeEdited && !fallbackEdited && !changedTiming) continue;

    const fallback = proofs?.find(item => item.source === DataCadence.type);
    const affected = fields.filter(field => omittedRateCouldContribute(fallback, scope, field));

    if (!affected.length) continue;

    if (stream) timing ??= streamMeasurementTiming(activity, stream, active ??= activeRecordingSegments(activity));
    const dependencies = retained.get(target);
    const row = target === activity ? clock : recordingRowBounds(activity, target, clock);
    const range = { start: row.start, end: Math.min(row.end, clock.end) };
    const available = timing ? rateFieldValues(policy, timing, clock, range, affected, false) : affected.map(field => ({ field, value: undefined }));

    for (const { field, value } of available) {
      if (value !== undefined) {
        if (dependencies?.get(field) === DataCadence.type) dependencies.delete(field);
      } else if (changedTiming || fallbackEdited || dependencies?.get(field) !== DataCadence.type)
        throw new RangeError('Changing stroke-rate support requires the original Cadence recording');
    }
  }
}

/** Select only summaries whose original point eligibility can change. Omitted
 * inputs cannot prove that a changed endpoint was absent from their recording. */
export function nativePointSummaryDependencies(activity: ActivityInterface, points: readonly number[], changed: ReadonlySet<string>, altitudeSource?: AltitudeSummarySource, generatedSmooth = false, balanceSource?: string, active = activeRecordingSegments(activity)): NativeSummaryDependencies {
  const dependencies: NativeSummaryDependencies = new Map();
  const clock = recordingTimeline(activity);
  // Retained points only confer additional eligibility at a source terminal.
  // An ordinary active observation there needs no retained endpoint proof.
  const affectedPoints = points.filter(time => !activeObservation(time, active, time));

  if (!affectedPoints.length) return dependencies;
  const streams = new Map(activity.getAllStreams().map(stream => [stream.type, stream])), targets = [activity, ...activity.getLaps()];
  const omittedAltitude = missingAltitudeSummarySource(altitudeSource, new Set(streams.keys()));

  for (const policy of nativeSummaryFamilies) {
    const sources = policy === ALTITUDE_SUMMARY_POLICY && altitudeSource === 'supplied-smooth' ? [DataAltitudeSmooth.type] : policy.sourceTypes;

    if (policy.nativeWeighting === 'forward' || sources.some(type => changed.has(type))) continue;

    const sourceType = policy === ALTITUDE_SUMMARY_POLICY && generatedSmooth && streams.has(DataAltitude.type) ? DataAltitude.type :
      sources.find(type => streams.has(type)) ?? (policy === ALTITUDE_SUMMARY_POLICY && altitudeSource !== 'supplied-smooth' ? DataAltitude.type : sources[0]);

    const requiredSource = policy === ALTITUDE_SUMMARY_POLICY && omittedAltitude ? omittedAltitude : sourceType;
    const stream = streams.get(sourceType);
    let affected = affectedPoints;

    if (stream) {
      const endpoint = retainedObservationDependency(measurementSource(stream, policy !== ALTITUDE_SUMMARY_POLICY || !generatedSmooth), active, clock, affectedPoints,
        policy.nativeWeighting === 'observations');

      if (endpoint === undefined) continue;
      affected = [endpoint];
    }

    for (const target of targets) {
      const range = target === activity ? clock : recordingRowBounds(activity, target, clock);

      if (affected.some(time => time >= range.start && (time < range.end || time === range.end && time === clock.end)))
        addSummaryDependencies(dependencies, target, streamSummaryTargets(policy, target === activity), requiredSource);
    }
  }

  const balanceFields = observedBalanceSummaries(activity, changed, balanceSource);

  if (balanceFields.length) {
    const inputs = balanceSource ? [balanceSource] : powerBalanceSummaryTypes;
    const available = inputs.flatMap(type => streams.get(type) ?? []);
    const affectedSource = available.find(stream => retainedObservationDependency(measurementSource(stream), active, clock, affectedPoints, true) !== undefined);

    if (affectedSource || !available.length)
      addSummaryDependencies(dependencies, activity, balanceFields, affectedSource?.type ?? inputs[0]);
  }

  return dependencies;
}

/** Prepare original native summary and terrain timings once for the activity and laps. */
export function nativeSummaryTimings(activity: ActivityInterface, options: { active?: readonly RecordingWindow[]; adjustedActive?: readonly RecordingWindow[] } = {}) {
  const active = options.active ?? activeRecordingSegments(activity);
  const timings = nativeTerrainTimings(activity, { ...options, active });
  const streams = activity.getAllStreams();

  for (const policy of nativeSummaryFamilies) {
    // Altitude has its own prepared observation profile, including library smoothing.
    if (policy === ALTITUDE_SUMMARY_POLICY) continue;
    const stream = streams.find(item => policy.sourceTypes.includes(item.type));

    if (stream) timings.set(stream.type, streamMeasurementTiming(activity, stream, active, policy.nativeWeighting));
  }

  return timings;
}

/** Each eligible original observation contributes once, at its own clock
 * position. Tied observations retain their individual measured values. */
export function nativeObservationSummary(policy: StreamSummaryFamilyPolicy, timing: NativeMeasurementTiming, bounds: RecordingWindow, range: RecordingWindow,
  visit?: (time: number, value: number) => void): NativeStreamSummary {
  let minimum = Infinity, maximum = -Infinity, sum = 0, count = 0;
  const points = timing.observations;

  for (let index = firstObservationAtOrAfter(points, range.start); index < points.length; index++) {
    const point = points[index];

    if (point.time > range.end || point.time === range.end && range.end !== bounds.end) break;

    if (!eligibleSummaryObservation(timing, point, bounds)) continue;
    const value = point.sample.value!;

    if (policy.min && (!policy.min.isValueValid || policy.min.isValueValid(value))) minimum = Math.min(minimum, value);

    if (policy.max && (!policy.max.isValueValid || policy.max.isValueValid(value))) maximum = Math.max(maximum, value);

    if (policy.avg && (!policy.avg.isValueValid || policy.avg.isValueValid(value))) {
      sum += value;
      count++;
      visit?.(point.time, value);
    }
  }

  const aggregation: NativeMeanIntegral | undefined = policy.eventObservation && count && Number.isFinite(sum) ?
    { weighting: 'sample-count', integral: { numerator: sum, denominator: count } } : undefined;

  return { average: count ? sum / count : null, roundedAverage: undefined, extrema: [minimum, maximum].filter(Number.isFinite), aggregation };
}

/** Reproduce an observation integral on the same applied clock used by the summary. */
export function nativeObservationAggregation(activity: ActivityInterface, policy: StreamSummaryFamilyPolicy, stream: StreamInterface,
  active?: readonly RecordingWindow[], endpoints?: ReadonlySet<number>, bounds: RecordingWindow = recordingTimeline(activity), visit?: (time: number, value: number) => void): NativeMeanIntegral | null {
  const timing = nativeMeasurementTiming(activity, measurementSource(stream), active, undefined, 'observations', false, endpoints, bounds);

  return nativeObservationSummary(policy, timing, bounds, bounds, visit).aggregation ?? null;
}

/** Apply the registry's aggregate eligibility to the resolved support. A
 * positive minimum can coexist with an eligible stationary maximum of zero. */
interface NativeStreamSummary {
  average: number | null;
  roundedAverage?: number | null;
  extrema: number[];
  aggregation?: NativeMeanIntegral;
}

function nativeSummaryExtrema(policy: StreamSummaryFamilyPolicy | undefined, timing: NativeMeasurementTiming, bounds: RecordingWindow,
  range: RecordingWindow, eligibleMeanExtrema?: readonly number[]): number[] {
  let extrema = timing.lengthDerived ? nativeIntervalSummary(timing.intervals, range).extrema : nativeExtremaWithin(timing, bounds, range);
  const minimumFilter = policy?.min?.isValueValid;

  if (minimumFilter && extrema.length && !minimumFilter(extrema[0])) {
    const positive = timing.lengthDerived ? (minimumFilter === policy?.avg?.isValueValid ? eligibleMeanExtrema : undefined) ??
      nativeIntervalSummary(timing.intervals, range, minimumFilter).extrema : nativeExtremaWithin(timing, bounds, range, minimumFilter);

    extrema = [...positive.slice(0, 1), extrema[extrema.length - 1]];
  }

  return extrema;
}

interface NativeSummaryOptions {
  nativeMeanSources?: ReadonlySet<string>;
  refreshGeneratedSources?: ReadonlySet<string>;
}

export function nativeSummaries(timings: ReadonlyMap<string, NativeMeasurementTiming>, bounds: RecordingWindow, target: StatsClassInterface, range = bounds,
  { nativeMeanSources, refreshGeneratedSources }: NativeSummaryOptions = {}) {
  return new Map<string, NativeStreamSummary>([...timings].map(([type, timing]) => {
    const policy = STREAM_SUMMARY_FAMILY_POLICIES.find(family => family.sourceTypes.includes(type));

    if (policy?.nativeWeighting === 'observations') return [type, nativeObservationSummary(policy, timing, bounds, range)];

    if (policy?.nativeWeighting === 'midpoint') return [type, nativeEnvironmentalSummary(timing, bounds, range)];
    const rounded = policy?.avg?.transform === Math.round;

    const roundAverage = rounded && (!target.getStat(policy.avg!.target.type) || refreshGeneratedSources?.has(type) && isGeneratedStat(target, policy.avg!.target.type) ||
      type === DataStrokeRate.type && generatedStrokeRateSource(target, DataStrokeRateAvg.type) === DataCadence.type);

    const retainIntegral = !!nativeMeanSources?.has(type) && (policy?.nativeWeighting === 'forward' || policy === GRADE_SUMMARY_POLICY);
    const mean = nativeIntervalSummary(timing.intervals, range, policy?.avg?.isValueValid, roundAverage, retainIntegral);
    const extrema = nativeSummaryExtrema(policy, timing, bounds, range, mean.extrema);

    return [type, { average: mean.average, roundedAverage: mean.roundedAverage, extrema, aggregation: retainIntegral ? nativeForwardAggregation(mean, rounded) : undefined }];
  }));
}

/** Validate attributed rate summaries against the original recordings before narrowing selection. */
export function validateStrokeRateSources(activity: ActivityInterface, priorTimer?: string, priorBounds?: AppliedRecordingWindow, prepared?: Map<string, NativeMeasurementTiming>): void {
  const targets = [activity, ...activity.getLaps()];
  const current = recordingTimeline(activity);
  const bounds = priorTimer === undefined ? current : appliedRecordingWindow(priorTimer, current, priorBounds);
  const dates = 'dateAssociation' in bounds ? bounds.dateAssociation : undefined;
  const support = priorTimer === undefined ? { active: activeRecordingSegments(activity), endpoints: [...retainedTimerEndpoints(activity)] } : readAppliedTimerSupport(priorTimer);
  const endpoints = new Set(support.endpoints);

  for (const source of [DataCadence.type, DataStrokeRate.type]) {
    if (!targets.some(target => strokeRateFields.some(field => generatedStrokeRateSource(target, field) === source))) continue;
    const stream = activity.getAllStreams().find(item => item.type === source);

    if (!stream) continue;

    const policy = RATE_SUMMARY_POLICIES.find(item => item.sourceTypes.includes(source))!;
    const timing = prepared?.get(source) ?? nativeMeasurementTiming(activity, measurementSource(stream), support.active, undefined, 'forward', false, endpoints, bounds);
    prepared?.set(source, timing);

    for (const target of targets) {
      const fields = strokeRateFields.filter(field => generatedStrokeRateSource(target, field) === source);

      if (!fields.length) continue;
      const row = target === activity ? bounds : appliedRowRecordingBounds(activity, target, { ...bounds, originFractionMs: dates?.originFractionMs ?? current.originFractionMs }, dates);
      const range = { start: row.start, end: Math.min(row.end, bounds.end) };

      for (const { field, value } of rateFieldValues(policy, timing, bounds, range, fields, true)) {
        if (target.getStat(field)?.getValue() !== value) throw new RangeError('Native stroke-rate source does not match the original recording support');
      }
    }
  }
}

/** The generation, original-source admission and omitted-source guard all use
 * the same field eligibility and rounding for prepared support. */
function summaryAggregateValue(policy: StreamSummaryAggregatePolicy, aggregate: 'min' | 'max' | 'avg', values: readonly (number | null)[], intervalMean?: IntervalMean): number | undefined {
  const mean = intervalMean?.average;

  if (aggregate === 'avg' && mean !== undefined) {
    if (mean === null || !Number.isFinite(mean) || policy.isValueValid && !policy.isValueValid(mean)) return;
    const rounded = policy.transform === Math.round ? intervalMean?.roundedAverage : undefined;

    return rounded ?? (policy.transform ? policy.transform(mean) : mean);
  }

  const valid = values.filter((value): value is number => value !== null && Number.isFinite(value) && (!policy.isValueValid || policy.isValueValid(value)));

  if (!valid.length) return;
  let value: number;

  if (aggregate === 'min') value = valid.reduce((minimum, current) => Math.min(minimum, current), Infinity);
  else if (aggregate === 'max') value = valid.reduce((maximum, current) => Math.max(maximum, current), -Infinity);
  else value = valid.reduce((sum, current) => sum + current, 0) / valid.length;

  return policy.transform ? policy.transform(value) : value;
}

function rateFieldValues(policy: StreamSummaryFamilyPolicy, timing: NativeMeasurementTiming, bounds: RecordingWindow,
  range: RecordingWindow, fields: readonly string[], roundMean: boolean) {
  const mean = fields.includes(DataStrokeRateAvg.type) ? nativeIntervalSummary(timing.intervals, range, policy.avg?.isValueValid, roundMean) : undefined;
  const extrema = fields.some(field => field !== DataStrokeRateAvg.type) ? nativeSummaryExtrema(policy, timing, bounds, range, mean?.extrema) : [];

  return fields.map(field => {
    let aggregate: 'min' | 'max' | 'avg' = 'avg';

    if (field === DataStrokeRateMin.type) aggregate = 'min';
    else if (field === DataStrokeRateMax.type) aggregate = 'max';

    return { field, value: summaryAggregateValue(policy[aggregate]!, aggregate, extrema, mean) };
  });
}

function deriveAggregate(
  context: StreamSummaryPolicyContext,
  source: string,
  values: readonly (number | null)[],
  policy: StreamSummaryAggregatePolicy | undefined,
  aggregate: 'min' | 'max' | 'avg',
  intervalMean?: IntervalMean
): void {
  if (!policy) return;
  const { target } = context, field = policy.target.type;
  const current = target.getStat(field);
  const attributed = generatedStrokeRateSource(target, field);
  const owner = attributed ?? (field === DataStrokeRateAvg.type ? context.strokeMeanSource : undefined);
  const replaceCadence = source === DataStrokeRate.type && context.strokeRecordingEdited && attributed === DataCadence.type;
  const omittedRate = strokeRateFields.includes(field) && !!context.omittedStrokeRateInputs?.length;

  const refresh = context.refreshGeneratedSources?.has(source) && isGeneratedStat(target, field) && !generatedStatOwnership(target)?.get(field)?.method &&
    (owner === undefined || owner === source) && (!omittedRate || owner !== undefined);

  if (current && !replaceCadence && !refresh) return;
  const value = summaryAggregateValue(policy, aggregate, values, intervalMean);

  if (value === undefined) {
    if (refresh && !omittedRate) {
      removeGeneratedStat(target, field);
      retireGeneratedSummaryDependents(target, field);
    }

    return;
  }

  if (!replaceCadence && current && Object.is(current.getValue(), value)) return;

  if (replaceCadence) removeGeneratedStat(target, field);
  target.addStat(new policy.target(value));

  if (source === DataStrokeRate.type && (context.attributeStrokeSources || replaceCadence)) markGeneratedStrokeRateSource(target, field, 'Stroke Rate');
}

/** Fill missing canonical summaries and refresh generated results from
 * their available original recording during explicit recalculation. */
export function addMissingStreamSummaryStats(context: StreamSummaryPolicyContext): void {
  STREAM_SUMMARY_FAMILY_POLICIES.forEach(policy => {
    if (policy.isActivityTypeEligible && !policy.isActivityTypeEligible(context.activityType)) {
      return;
    }

    if (policy === GRADE_SUMMARY_POLICY && context.gradeSummarySource === null) return;
    const sources = policy === GRADE_SUMMARY_POLICY && context.gradeSummarySource ? [context.gradeSummarySource] : policy.sourceTypes;
    let values: readonly (number | null)[] | undefined;
    let selectedType: string | undefined;

    for (const type of sources) {
      values = context.readStream(type);
      if (values !== undefined) {
        selectedType = type;
        break;
      }
    }

    if (!values || selectedType === undefined) return;

    deriveAggregate(context, selectedType, values, policy.min, 'min');
    deriveAggregate(context, selectedType, values, policy.max, 'max');
    deriveAggregate(context, selectedType, values, policy.avg, 'avg', context.readAverage?.(selectedType));
  });
}
