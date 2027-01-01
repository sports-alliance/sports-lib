import type { EventInterface } from '../event.interface';
import { compatibilityGridLength } from '../../activities/activity-recording-timeline';
import { cropActivity } from '../../activities/activity-lifecycle';
import { recordingDateRange, recordingRowBounds, recordingTimeline } from '../../activities/activity-recording-timeline';
import { exactDecimal, secondsFromMilliseconds, shiftRecordingTime } from '../../streams/recording-clock';
import { multiplyExact, roundedExactRatio } from './compensated-sum';
import { addGeneratedStat, generatedStatOwnership, generatedTrainingStressStatus, importedTrainingStressScore, isGeneratedStat, markGeneratedTrainingStressStatus, removeGeneratedStat, generatedStrokeRateSource, strokeRateFields } from '../../stats/generated-stat-ownership';
import { importedSourceEvidence } from './imported-source-evidence';
import type { NativeSample, NativeTimingEvidence } from '../../streams/native-stream';
import { importedSensorFillClock, retainPreparedSensorFillTimes, withImportedSensorFillTimes } from './imported-sensor-fill-times';
import { activitySensorFillGrid } from '../../activities/activity-time-grid';
import { measurementValues, measurementPositions, measurementSamplesByDuration, withOwnedBoundaryStreams } from '../../activities/activity-stream-data';
import { fillTCXRecordingSegments, tcxSegmentOwners } from './tcx-recording-support';
import { powerIntervals, powerCoverageWithin, powerExtremaWithin, type PowerIntervals } from './power-intervals';
import { aggregateEventPower, powerZoneDurationTypes, derivedPowerWattsPerKg, refreshRelativePowerSummary, recordPowerMeanEvidence, recordNormalizedPowerEvidence } from './power-aggregation';
import type { PowerCoverage } from '../../activities/power-coverage';
import { DataEvent } from '../../data/data.event';
import { DataStartEvent } from '../../data/data.start-event';
import { DataStopEvent } from '../../data/data.stop-event';
import { DataStopAllEvent } from '../../data/data.stop-all-event';
import { captureHeartRateCoverageBeforeFill, retainHeartRateCoverageAfterFill, legacyHeartRateScoringSamples } from './tss/hr-observation-coverage';
import { normalizeIntervals, unblockedRollingTails, type RollingTailWindow } from './normalized-intervals';
import { estimatedFtpFromValue, nativeCurveCalculation, nativeCurveEfforts } from './native-power-curve';
import { storeGeneratedPowerCapacity, storeGeneratedAggregation, normalizeStrokeRateSummaries, strokeMeanRecording, gradeSummarySourceForCalculation, recordGradeSummarySource } from '../../activities/activity-calculation-evidence';
import { heartRateRecording, nativeHeartRateStream, heartRateSummary, heartRateScoringSamples, type HeartRateRecording } from './native-heart-rate';
import type { EventAggregationInspection, EventAggregationReason } from './event-aggregation-inspection';
import { sumEventScalars } from './aggregation-integrals';
import { completeNonnegativeTotal, eventClockSummary, eventMovementTiming, hasUncertainTotal, heldEventMovementTotal, overlappingEventLegs, type EventTotalSupport } from './event-recording-timing';
import { aggregateEventEnvironment, aggregateEventGrade, aggregateEventAltitude, aggregateEventHeartRate, aggregateEventObservations, aggregateEventRatings, aggregateEventRates, aggregateEventSpeed, eligibleEventSummaryStat, singleEventSummaryStat, recordNativeMeanEvidence, recordHeartRateMeanEvidence, recordAltitudeMeanEvidence, positiveDistanceContribution, reconcileEventDistance } from './measurement-aggregation';
import { hydrateSummaryOnlySpeed, nativeLapMovingSeconds, nativeSpeedRecording, nativeSpeedSummary, prepareNativeLapMovingSeconds, supportedActivityMovingTime, type NativeSpeedRecording } from './native-speed';
import { generateNativeMovement, prepareNativeMovement, type NativeMovementGeneration, nativeGeographicDistance, nativePositionEndpoints, nativeCumulativeDistance, nativeDistanceRecording } from './native-movement';
import { nativeDistanceWithin, type NativeDistanceRecording } from './native-movement-intervals';
import { defaultTimerSeconds, generatedActivityPause, hasTimingReconstruction, reconstructedActiveDuration, resolvedScoringDuration, resolvedScoringTiming, type ScoringDuration } from './tss/scoring-duration';
import { completeScoringCoverage, meetsCoverageRequirement } from './tss/coverage-comparison';
import { activeRecordingDurationMs, activeRecordingSegments, inheritedTimerStops } from '../../activities/active-recording-timeline';
import { movingTimeLimit } from './lap-moving-time';
import { recordedPoolHeartRate } from '../../streams/recorded-pool-heart-rate';
import { fileHeartRateCalibration, fileFunctionalThresholdPower, fileActiveDuration, isValidTrainingStressScoreHrCalibration, trainingStressScoreEvaluations, TrainingStressScoreEvaluations, TrainingStressScoreEvaluation, TrainingStressScorePreference, TrainingStressScoreReason, type TrainingStressScoreCalibration } from './tss/tss-evaluation';
import { ActivityInterface } from '../../activities/activity.interface';
import { DataHeartRate } from '../../data/data.heart-rate';
import { DataMaxHRSetting } from '../../data/data.max-hr-setting';
import { DataCadence } from '../../data/data.cadence';
import { DataSpeed } from '../../data/data.speed';
import { DataWeight } from '../../data/data.weight';
import { DataGender } from '../../data/data.gender';
import {
  DataVerticalSpeed,
  DataVerticalSpeedFeetPerHour,
  DataVerticalSpeedFeetPerMinute,
  DataVerticalSpeedFeetPerSecond,
  DataVerticalSpeedKilometerPerHour,
  DataVerticalSpeedMetersPerHour,
  DataVerticalSpeedMetersPerMinute,
  DataVerticalSpeedMilesPerHour
} from '../../data/data.vertical-speed';
import { DataAltitude } from '../../data/data.altitude';
import { DataPower } from '../../data/data.power';
import { DataAltitudeMax } from '../../data/data.altitude-max';
import { DataAltitudeMin } from '../../data/data.altitude-min';
import { DataAltitudeAvg } from '../../data/data.altitude-avg';
import { DataHeartRateMax } from '../../data/data.heart-rate-max';
import { DataHeartRateMin } from '../../data/data.heart-rate-min';
import { DataHeartRateAvg } from '../../data/data.heart-rate-avg';
import { DataStrokeRate } from '../../data/data.stroke-rate';
import { DataStrokeRateAvg } from '../../data/data.stroke-rate-avg';
import {
  DataSpeedMax,
  DataSpeedMaxFeetPerMinute,
  DataSpeedMaxFeetPerSecond,
  DataSpeedMaxKilometersPerHour,
  DataSpeedMaxKnots,
  DataSpeedMaxMetersPerMinute,
  DataSpeedMaxMilesPerHour
} from '../../data/data.speed-max';
import {
  DataSpeedMinFeetPerMinute,
  DataSpeedMinFeetPerSecond,
  DataSpeedMinKilometersPerHour,
  DataSpeedMinKnots,
  DataSpeedMinMetersPerMinute,
  DataSpeedMinMilesPerHour
} from '../../data/data.speed-min';
import {
  DataSpeedAvg,
  DataSpeedAvgFeetPerMinute,
  DataSpeedAvgFeetPerSecond,
  DataSpeedAvgKilometersPerHour,
  DataSpeedAvgKnots,
  DataSpeedAvgMetersPerMinute,
  DataSpeedAvgMilesPerHour
} from '../../data/data.speed-avg';
import {
  DataVerticalSpeedMax,
  DataVerticalSpeedMaxFeetPerHour,
  DataVerticalSpeedMaxFeetPerMinute,
  DataVerticalSpeedMaxFeetPerSecond,
  DataVerticalSpeedMaxKilometerPerHour,
  DataVerticalSpeedMaxMetersPerHour,
  DataVerticalSpeedMaxMetersPerMinute,
  DataVerticalSpeedMaxMilesPerHour
} from '../../data/data.vertical-speed-max';
import {
  DataVerticalSpeedMin,
  DataVerticalSpeedMinFeetPerHour,
  DataVerticalSpeedMinFeetPerMinute,
  DataVerticalSpeedMinFeetPerSecond,
  DataVerticalSpeedMinKilometerPerHour,
  DataVerticalSpeedMinMetersPerHour,
  DataVerticalSpeedMinMetersPerMinute,
  DataVerticalSpeedMinMilesPerHour
} from '../../data/data.vertical-speed-min';
import {
  DataVerticalSpeedAvg,
  DataVerticalSpeedAvgFeetPerHour,
  DataVerticalSpeedAvgFeetPerMinute,
  DataVerticalSpeedAvgFeetPerSecond,
  DataVerticalSpeedAvgKilometerPerHour,
  DataVerticalSpeedAvgMetersPerHour,
  DataVerticalSpeedAvgMetersPerMinute,
  DataVerticalSpeedAvgMilesPerHour
} from '../../data/data.vertical-speed-avg';
import { DataPowerMax } from '../../data/data.power-max';
import { DataPowerMin } from '../../data/data.power-min';
import { DataPowerAvg } from '../../data/data.power-avg';
import { DataDistance } from '../../data/data.distance';
import { DataDuration } from '../../data/data.duration';
import { DataPause } from '../../data/data.pause';
import { DataAscent } from '../../data/data.ascent';
import { DataDescent } from '../../data/data.descent';
import { GeoLibAdapter } from '../../geodesy/adapters/geolib.adapter';
import { DataPaceMaxMinutesPerMile } from '../../data/data.pace-max';
import { DataPace } from '../../data/data.pace';
import { DataPaceMinMinutesPerMile } from '../../data/data.pace-min';
import { DataPaceAvgMinutesPerMile } from '../../data/data.pace-avg';
import { DataEffortPaceAvgMinutesPerMile } from '../../data/data.effort-pace-avg';
import { DataEffortPaceMinMinutesPerMile } from '../../data/data.effort-pace-min';
import { DataEffortPaceMaxMinutesPerMile } from '../../data/data.effort-pace-max';
import { DataBatteryCharge } from '../../data/data.battery-charge';
import { DataBatteryConsumption } from '../../data/data.battery-consumption';
import { DataBatteryLifeEstimation } from '../../data/data.battery-life-estimation';
import { DataPositionInterface } from '../../data/data.position.interface';
import { DataLatitudeDegrees } from '../../data/data.latitude-degrees';
import { Stream } from '../../streams/stream';
import { recordedGrid, unfilledGrid, filteredGrid, cloneRecording, isNativeStream, isInternalStream, isRawIBI, nativeIBI, hasNativeRecording, writeLegacyGrid, legacyIntervalSupport } from '../../streams/stream-views';
import {
  convertSpeedToSpeedInFeetPerHour,
  convertSpeedToSpeedInFeetPerMinute,
  convertSpeedToSpeedInFeetPerSecond,
  convertSpeedToSpeedInKilometersPerHour,
  convertSpeedToSpeedInMetersPerHour,
  convertSpeedToSpeedInMetersPerMinute,
  convertSpeedToSpeedInMilesPerHour,
  convertSpeedToSwimPace,
  convertSwimPaceToSpeed,
  isNumber,
  isNumberOrString,
  standardDeviation
} from './helpers';
import { DataLongitudeDegrees } from '../../data/data.longitude-degrees';
import { StreamInterface } from '../../streams/stream.interface';
import { canDeriveStreamType, getStreamDerivationRule, powerBalanceSides } from '../../streams/stream.derivation.registry';
import { DataEnergy } from '../../data/data.energy';
import { DataStartAltitude } from '../../data/data.start-altitude';
import { DataEndAltitude } from '../../data/data.end-altitude';
import { DataSwimPaceMaxMinutesPer100Yard } from '../../data/data.swim-pace-max';
import { DataSwimPace } from '../../data/data.swim-pace';
import { DataSwimPaceMinMinutesPer100Yard } from '../../data/data.swim-pace-min';
import { DataSwimPaceAvgMinutesPer100Yard } from '../../data/data.swim-pace-avg';
import { DataPowerWattsPerKg } from '../../data/data.power-watts-per-kg';
import { DataCriticalPower } from '../../data/data.critical-power';
import { DataWPrime } from '../../data/data.w-prime';
import { DataFTP } from '../../data/data.ftp';
import { DataPowerBalanceLeft } from '../../data/data.power-balance-left';
import { DataPowerBalanceRight } from '../../data/data.power-balance-right';
import { DataInterface } from '../../data/data.interface';
import { DataGNSSDistance } from '../../data/data.gnss-distance';
import { DataHeartRateZoneOneDuration } from '../../data/data.heart-rate-zone-one-duration';
import { DataHeartRateZoneTwoDuration } from '../../data/data.heart-rate-zone-two-duration';
import { DataHeartRateZoneThreeDuration } from '../../data/data.heart-rate-zone-three-duration';
import { DataHeartRateZoneFourDuration } from '../../data/data.heart-rate-zone-four-duration';
import { DataHeartRateZoneFiveDuration } from '../../data/data.heart-rate-zone-five-duration';
import { DataSpeedZoneOneDuration } from '../../data/data.speed-zone-one-duration';
import { DataSpeedZoneTwoDuration } from '../../data/data.speed-zone-two-duration';
import { DataSpeedZoneThreeDuration } from '../../data/data.speed-zone-three-duration';
import { DataSpeedZoneFourDuration } from '../../data/data.speed-zone-four-duration';
import { DataSpeedZoneFiveDuration } from '../../data/data.speed-zone-five-duration';
import { DataIBI } from '../../data/data.ibi';
import { IBIStream } from '../../streams/ibi-stream';
import { addMissingRRStats } from './activity-rr';
import { DataGroundContactTimeBalanceLeft } from '../../data/data-ground-contact-time-balance-left';
import { DataGroundContactTimeBalanceRight } from '../../data/data-ground-contact-time-balance-right';
import {
  DataImpactLoadingRateBalanceLeft,
  DataImpactLoadingRateBalanceRight,
  DataLegSpringStiffnessBalanceLeft,
  DataLegSpringStiffnessBalanceRight,
  DataVerticalOscillationBalanceLeft,
  DataVerticalOscillationBalanceRight
} from '../../data/data.running-dynamics-balance';
import { DataStanceTimeBalanceLeft } from '../../data/data-stance-time-balance-left';
import { DataStanceTimeBalanceRight } from '../../data/data-stance-time-balance-right';

import { DynamicDataLoader } from '../../data/data.store';
import { DataStartPosition } from '../../data/data.start-position';
import { DataEndPosition } from '../../data/data.end-position';
import {
  DataGradeAdjustedSpeedAvgFeetPerMinute,
  DataGradeAdjustedSpeedAvgFeetPerSecond,
  DataGradeAdjustedSpeedAvgKilometersPerHour,
  DataGradeAdjustedSpeedAvgKnots,
  DataGradeAdjustedSpeedAvgMetersPerMinute,
  DataGradeAdjustedSpeedAvgMilesPerHour
} from '../../data/data.grade-adjusted-speed-avg';
import {
  DataGradeAdjustedPaceAvgMinutesPerMile
} from '../../data/data.grade-adjusted-pace-avg';
import { DataGradeAdjustedSpeed } from '../../data/data.grade-adjusted-speed';
import { DataGradeAdjustedPace } from '../../data/data.grade-adjusted-pace';
import {
  DataGradeAdjustedSpeedMaxFeetPerMinute,
  DataGradeAdjustedSpeedMaxFeetPerSecond,
  DataGradeAdjustedSpeedMaxKilometersPerHour,
  DataGradeAdjustedSpeedMaxKnots,
  DataGradeAdjustedSpeedMaxMetersPerMinute,
  DataGradeAdjustedSpeedMaxMilesPerHour
} from '../../data/data.grade-adjusted-speed-max';
import {
  DataGradeAdjustedSpeedMinFeetPerMinute,
  DataGradeAdjustedSpeedMinFeetPerSecond,
  DataGradeAdjustedSpeedMinKilometersPerHour,
  DataGradeAdjustedSpeedMinKnots,
  DataGradeAdjustedSpeedMinMetersPerMinute,
  DataGradeAdjustedSpeedMinMilesPerHour
} from '../../data/data.grade-adjusted-speed-min';
import {
  DataGradeAdjustedPaceMaxMinutesPerMile
} from '../../data/data.grade-adjusted-pace-max';
import {
  DataGradeAdjustedPaceMinMinutesPerMile
} from '../../data/data.grade-adjusted-pace-min';
import { DataGrade } from '../../data/data.grade';
import { DataGradeMin } from '../../data/data.grade-min';
import { DataGradeMax } from '../../data/data.grade-max';
import { DataGradeAvg } from '../../data/data.grade-avg';
import {
  type ActivityTypeGroup,
  ActivityTypeGroups,
  ActivityTypes,
  ActivityTypesHelper
} from '../../activities/activity.types';
import { type ActivityParsingTssOverridesOptions, type GeographicSmoothing } from '../../activities/activity-parsing-options';
import { DataMovingTime } from '../../data/data.moving-time';
import { StatsClassInterface } from '../../stats/stats.class.interface';
import { hydrateSummaryUnits, lapStrokeRateFallback, retireGeneratedSummaryDependents } from '../../activities/activity-movement-families';
import { createEventSpeedDerivedStat, hydrateMissingSpeedDerivedStats, SPEED_DERIVED_STAT_TYPES } from '../../stats/speed-derived-stats';
import { DataTimerTime } from '../../data/data.timer-time';
import { DataElapsedTime } from '../../data/data.elapsed-time';
import { DataNumber } from '../../data/data.number';
import { DataAltitudeSmooth } from '../../data/data.altitude-smooth';
import { DataGradeSmooth } from '../../data/data.grade-smooth';
import { DataSWOLF25m } from '../../data/data.swolf-25m';
import { DataActiveLap } from '../../data/data-active-lap';
import { DataTotalCycles } from '../../data/data-total-cycles';
import { DataSWOLF50m } from '../../data/data.swolf-50m';
import { trackActivityGeneration, finishActivityCalculation, prepareGeographicCalculation, prepareTimerCalculation, hasStaleCalculations, withCalculationPreparation, refreshEditedSuuntoHeartRate, isEditingRecalculation, refreshesGeneratedSummaries, isActivityEditPending, requireActivityCalculationBoundary, retireGeneratedMovementOutputs, recordAltitudeSummarySource, unavailableAltitudeSummarySource, movementSupportChanged, refreshAttachedLapMovingTime, pendingUnitConversions, refreshPendingUnitConversions } from '../../activities/activity-editing';
import { hasPendingScoringEvaluation, hasPendingStoredScore, recordScoringEvaluation, pendingPacePolicy, recordPaceCalibration, recordPacePolicy, detachedTrainingStressMethod } from '../../activities/activity-calculation-scoring';
import { recordTimerCalculation, recordTimerEvaluationSupport, hasPendingTimerSupport, pendingAggregationSupport } from '../../activities/activity-calculation-timing';
import { recordGeographicCalculation, hasGeneratedGradeAdjustedOutput, currentGradeAdjustmentSource, recordGradeAdjustmentSource } from '../../activities/activity-movement-ownership';
import { recordRollingTails } from '../../activities/activity-rolling-evidence';
import { hasPendingRecordingChange, isGeneratedActivityStream } from '../../activities/activity-calculation-state';
import { normalizeActivityMetricSemanticsForActivity, recordPowerBalanceSource, currentPowerBalanceSource, requirePendingPowerBalanceInputs, hasCompetingStrokeRateInputs, omittedStrokeRateInputs } from '../../activities/activity-stream-metric-semantics';
import { activitySummaryStats, competingRateRecordings, normalizeStrokeRateStats } from '../../activities/activity.metric-semantics';
import { addMissingStreamSummaryStats, nativeSummaries, nativeSummaryTimings, needsAltitudeProfile, type StreamSummaryPolicyContext } from './stream-summary-policies';
import { altitudeSummaryWithin, nativeAltitudeProfile, type NativeAltitudeProfile } from './native-altitude';

import type { GeneratedGradeTiming } from './generated-grade-timing';
import { gradeAdjustedSpeedEligible, nativeGradeFromDistance, nativeTerrainInputs, terrainGradeEnabled } from './native-terrain';
import { awaitsUnitConversion, createActivityUnitStreams, isDetachedSparseAdjustedPaceConversion } from './activity-unit-streams';
import { nativeRunningPaceCandidate, nativeRunningPaceThreshold } from './native-running-pace-score';
import type { ScoringCalibrationAvailability, ScoringDiagnosticPreparation, ScoringEvaluationSource } from './activity-scoring-diagnostics';
import type { ActivityRecordingJSON } from '../../activities/activity.json.interface';
import type { NativeMeasurementTiming } from './native-measurement-timing';
import { gradeSummaryRecording, historicalGradeSummaryRecording, nativeAdjustedSpeedFromGrade, type NativeAdjustmentPreparation } from './native-terrain-overlap';
import { firstBalanceReading, generatedPowerBalanceSummaryTypes, powerBalanceAverage, powerBalanceTiming, powerSideStream } from './native-power-balance';
import { DataPowerIntensityFactor } from '../../data/data.power-intensity-factor';
import { DataPowerNormalized } from '../../data/data.power-normalized';
import { DataTrainingStressScore } from '../../data/data.training-stress-score';
import {
  DataTrainingStressScoreMethod,
  TrainingStressScoreMethod,
  type TrainingStressScoreMethodType
} from '../../data/data.training-stress-score-method';
import { DataPowerWork } from '../../data/data.power-work';
import {
  speedFromDistance,
  gradeFromDistance,
  adjustedSpeedFromGrade,
  intervalAverage,
  intervalValues,
  smoothTerrainAltitude
} from './distance-intervals';
import { DataVO2Max } from '../../data/data.vo2-max';
import { DataTotalGrit } from '../../data/data.total-grit';
import { DataTotalFlow } from '../../data/data.total-flow';
import { DataJumpCount } from '../../data/data.jump-count';
import { DataJumpEvent } from '../../data/data.jump-event';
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
} from '../../data/data.jump-stats';
import { DataPowerCurve, DataPowerCurvePoint } from '../../data/data.power-curve';
import {
  DataDurabilityEvidence,
  type DurabilityEvidenceValue,
  normalizeDurabilityEvidenceValue
} from '../../data/data.durability-evidence';
import { DataThreeDimensionalStrainEvidence } from '../../data/data.three-dimensional-strain-evidence';
import { TssCalculator, type TssCalculationResult } from './tss/tss-calculator';
import { supportsCalculatedTrainingStressScore, supportsRunningPaceTrainingStressScore } from './tss/tss-eligibility';
import {
  analyzeActivityDurability,
  calculateActivityDurabilitySourceFingerprint,
  hasActivityDurabilitySourceData
} from './activity-durability';

// @ts-ignore
import KalmanFilter from 'kalmanjs';

/* Configure filtering values */
// Fix abnormal streams
const SPEED_STREAM_STD_DEV_THRESHOLD_DEFAULT = 25 / 3.6; // Kph to mps
const SPEED_STREAM_STD_DEV_THRESHOLD_MAP = new Map<ActivityTypeGroup, number>([
  [ActivityTypeGroups.RunningGroup, 15 / 3.6], // kph to m/s
  [ActivityTypeGroups.CyclingGroup, 27 / 3.6], // kph to m/s
  [ActivityTypeGroups.MountainBikingGroup, 27 / 3.6], // kph to m/s
  [ActivityTypeGroups.SwimmingGroup, 5 / 3.6] // kph to m/s
]);

interface ChartStreamPreparation {
  readonly excludeGnss: boolean;
}

interface NativeStreamGeneration extends NativeMovementGeneration {
  readonly adjustmentPreparation?: NativeAdjustmentPreparation;
}

interface TssCandidate {
  result: TssCalculationResult | null;
  reason: TrainingStressScoreReason | null;
  paceEvidence?: { windows: readonly RollingTailWindow[]; inputs: readonly string[] };
}

interface ScoringInspection {
  source: ScoringEvaluationSource;
  prepared?: ScoringDiagnosticPreparation;
}

// Assigned once when ActivityUtilities is initialized. Event context is passed directly by each call.
let summarizeEvent: (event: EventInterface, activities?: ActivityInterface[], inspection?: EventAggregationInspection) => DataInterface[];
let prepareChartStreams: (activity: ActivityInterface, chart: ChartStreamPreparation) => void;

let inspectScore: (activity: ActivityInterface, prepared?: ScoringDiagnosticPreparation) => {
  evaluations: TrainingStressScoreEvaluations;
  source: ScoringEvaluationSource;
  calibration: ScoringCalibrationAvailability;
  computedPower: boolean;
  minimumPowerCoveragePercent: number;
};

export const eventZoneDurationTypes = [
  DataHeartRateZoneOneDuration.type,
  DataHeartRateZoneTwoDuration.type,
  DataHeartRateZoneThreeDuration.type,
  DataHeartRateZoneFourDuration.type,
  DataHeartRateZoneFiveDuration.type,
  ...powerZoneDurationTypes,
  DataSpeedZoneOneDuration.type,
  DataSpeedZoneTwoDuration.type,
  DataSpeedZoneThreeDuration.type,
  DataSpeedZoneFourDuration.type,
  DataSpeedZoneFiveDuration.type
];

export class ActivityUtilities {
  static {
    summarizeEvent = (event, activities, inspection) => ActivityUtilities.summarizeActivities(activities ?? event.getActivities(), event, inspection);
    inspectScore = (activity, prepared) => ActivityUtilities.inspectTrainingStressScore(activity, prepared);
    prepareChartStreams = (activity, chart) => ActivityUtilities.withActivityGeneration(activity, () => {
      ActivityUtilities.prepareStreamsForActivityCalculation(activity, chart);
    });
  }

  /** Original import evidence for a metric without an independent usable stream, or for a suppressed alias. */
  public static getImportedSourceEvidence(activity: ActivityInterface, type: string): Readonly<{ samples: readonly NativeSample[]; timing: NativeTimingEvidence | undefined }> | undefined {
    return importedSourceEvidence(activity, type);
  }

  private static invalidateCalculatedPower(activity: ActivityInterface) {
    // Stream removal and support edits have their own invalidation. A refresh
    // without the original recording cannot replace a retained power summary.
    const hasPower = activity.getAllStreams().some(stream => stream.type === DataPower.type);
    const canRefreshFactor = hasPower || this.resolveFunctionalThresholdPower(activity) !== null && this.getFiniteStatValue(activity, DataPowerNormalized.type) !== null;

    return { normalizedPower: hasPower && removeGeneratedStat(activity, DataPowerNormalized.type),
      intensityFactor: canRefreshFactor && removeGeneratedStat(activity, DataPowerIntensityFactor.type) };
  }

  private static setCalculatedNormalizedPower(activity: ActivityInterface, value: number): void {
    addGeneratedStat(activity, new DataPowerNormalized(value));
  }

  private static isCalculatedNormalizedPower(activity: ActivityInterface): boolean {
    return isGeneratedStat(activity, DataPowerNormalized.type);
  }

  /** Measures observed active power support from unfiltered samples without changing streams or persisted statistics.
   * Native intervals preserve independent measurement timing and active boundaries. Missing watts remain unknown; recorded zeroes count as coverage.
   * Observed work is partial when coverageRatio is below one, not an estimate of missing work.
   */
  public static getPowerCoverage(activity: ActivityInterface): PowerCoverage {
    return powerIntervals(activity).coverage;
  }

  private static geoLibAdapter = new GeoLibAdapter();
  private static readonly MINIMUM_COMPUTED_POWER_TSS_COVERAGE_PERCENT = 80;
  private static readonly FTP_DURATION_SECONDS = 1200;
  private static readonly INTENSITY_FACTOR_DECIMALS = 3;
  private static readonly TRAINING_STRESS_SCORE_DECIMALS = 1;
  private static readonly jumpStatFamilies: Array<{
    key: string;
    minType: string;
    maxType: string;
    avgType: string;
    createMin: (value: number) => DataInterface;
    createMax: (value: number) => DataInterface;
    createAvg: (value: number) => DataInterface;
    getEventValue: (jumpEvent: DataJumpEvent) => number | undefined;
  }> = [
    {
      key: 'hang_time',
      minType: DataJumpHangTimeMin.type,
      maxType: DataJumpHangTimeMax.type,
      avgType: DataJumpHangTimeAvg.type,
      createMin: (value: number) => new DataJumpHangTimeMin(value),
      createMax: (value: number) => new DataJumpHangTimeMax(value),
      createAvg: (value: number) => new DataJumpHangTimeAvg(value),
      getEventValue: (jumpEvent: DataJumpEvent) => jumpEvent.jumpData?.hang_time?.getValue()
    },
    {
      key: 'distance',
      minType: DataJumpDistanceMin.type,
      maxType: DataJumpDistanceMax.type,
      avgType: DataJumpDistanceAvg.type,
      createMin: (value: number) => new DataJumpDistanceMin(value),
      createMax: (value: number) => new DataJumpDistanceMax(value),
      createAvg: (value: number) => new DataJumpDistanceAvg(value),
      getEventValue: (jumpEvent: DataJumpEvent) => jumpEvent.jumpData?.distance?.getValue()
    },
    {
      key: 'speed',
      minType: DataJumpSpeedMin.type,
      maxType: DataJumpSpeedMax.type,
      avgType: DataJumpSpeedAvg.type,
      createMin: (value: number) => new DataJumpSpeedMin(value),
      createMax: (value: number) => new DataJumpSpeedMax(value),
      createAvg: (value: number) => new DataJumpSpeedAvg(value),
      getEventValue: (jumpEvent: DataJumpEvent) => jumpEvent.jumpData?.speed?.getValue()
    },
    {
      key: 'rotations',
      minType: DataJumpRotationsMin.type,
      maxType: DataJumpRotationsMax.type,
      avgType: DataJumpRotationsAvg.type,
      createMin: (value: number) => new DataJumpRotationsMin(value),
      createMax: (value: number) => new DataJumpRotationsMax(value),
      createAvg: (value: number) => new DataJumpRotationsAvg(value),
      getEventValue: (jumpEvent: DataJumpEvent) => jumpEvent.jumpData?.rotations?.getValue()
    },
    {
      key: 'score',
      minType: DataJumpScoreMin.type,
      maxType: DataJumpScoreMax.type,
      avgType: DataJumpScoreAvg.type,
      createMin: (value: number) => new DataJumpScoreMin(value),
      createMax: (value: number) => new DataJumpScoreMax(value),
      createAvg: (value: number) => new DataJumpScoreAvg(value),
      getEventValue: (jumpEvent: DataJumpEvent) => jumpEvent.jumpData?.score?.getValue()
    },
    {
      key: 'height',
      minType: DataJumpHeightMin.type,
      maxType: DataJumpHeightMax.type,
      avgType: DataJumpHeightAvg.type,
      createMin: (value: number) => new DataJumpHeightMin(value),
      createMax: (value: number) => new DataJumpHeightMax(value),
      createAvg: (value: number) => new DataJumpHeightAvg(value),
      getEventValue: (jumpEvent: DataJumpEvent) => jumpEvent.jumpData?.height?.getValue()
    }
  ];

  /**
   * Provide average from laps a given stat type
   */
  public static getDataTypeAvgFromLaps(
    activity: ActivityInterface,
    statType: string,
    filterOver?: number
  ): number | null {
    const data = <number[]>activity
      .getLaps()
      .map(lap => (<DataNumber>lap.getStat(statType))?.getValue())
      .filter(d => Number.isFinite(d) && (Number.isFinite(filterOver) ? d > <number>filterOver : true));

    if (data.length > 0) {
      return this.getAverage(data);
    }

    return null;
  }

  /**
   * Provide average of a given stream type
   */
  public static getDataTypeAvg(
    activity: ActivityInterface,
    streamType: string,
    startDate?: Date,
    endDate?: Date,
    filterOver?: number
  ): number {
    if (startDate === undefined && endDate === undefined) {
      const data = filteredGrid(activity.getStream(streamType));
      const shouldFilterOver = Number.isFinite(filterOver);
      let sum = 0;
      let count = 0;

      for (const value of data) {
        if (Number.isFinite(value) && (!shouldFilterOver || (value as number) > (filterOver as number))) {
          sum += value as number;
          count++;
        }
      }

      return sum / count;
    }

    const data = measurementValues(activity, streamType, startDate, endDate).filter(
      streamData => Number.isFinite(streamData) && (filterOver === undefined || !Number.isFinite(filterOver) || streamData > filterOver)
    );
    return this.getAverage(data);
  }

  public static round(value: number, decimals = 0) {
    const decimalsFactor = Math.pow(10, decimals);
    return Math.round(value * decimalsFactor) / decimalsFactor;
  }

  private static addLeftRightBalanceStatsFromStreams(
    activity: ActivityInterface,
    LeftDataClass: { type: string; new (value: number): DataInterface },
    RightDataClass: { type: string; new (value: number): DataInterface },
    readAverage: (streamType: string) => number | undefined = streamType => this.getDataTypeAvg(activity, streamType),
    refreshComplement = false
  ): string | undefined {
    const leftStat = activity.getStat<number>(LeftDataClass.type);
    const rightStat = activity.getStat<number>(RightDataClass.type);
    const leftStatValue = leftStat?.getValue();
    const rightStatValue = rightStat?.getValue();
    if (leftStat && rightStat) {
      if (refreshComplement && leftStatValue !== undefined && rightStatValue !== undefined && Number.isFinite(leftStatValue) && Number.isFinite(rightStatValue)) {
        const leftGenerated = isGeneratedStat(activity, LeftDataClass.type), rightGenerated = isGeneratedStat(activity, RightDataClass.type);

        if (!leftGenerated && rightGenerated && rightStatValue !== this.round(100 - leftStatValue, 2))
          activity.addStat(new RightDataClass(this.round(100 - leftStatValue, 2)));

        if (leftGenerated && !rightGenerated && leftStatValue !== this.round(100 - rightStatValue, 2))
          activity.addStat(new LeftDataClass(this.round(100 - rightStatValue, 2)));
      }

      return;
    }

    if (leftStat && !rightStat && typeof leftStatValue === 'number') {
      activity.addStat(new RightDataClass(this.round(100 - leftStatValue, 2)));
      return;
    }

    if (rightStat && !leftStat && typeof rightStatValue === 'number') {
      activity.addStat(new LeftDataClass(this.round(100 - rightStatValue, 2)));
      return;
    }

    const reading = firstBalanceReading([LeftDataClass.type, RightDataClass.type], type =>
      activity.hasStreamData(type) ? readAverage(type) : undefined);

    if (!reading) return undefined;
    const [Primary, Complement] = reading.type === LeftDataClass.type ? [LeftDataClass, RightDataClass] : [RightDataClass, LeftDataClass];
    const average = this.round(reading.average, 2);
    activity.addStat(new Primary(average));
    activity.addStat(new Complement(this.round(100 - average, 2)));

    return reading.type;
  }

  public static getAverage(data: number[]): number {
    return this.getSum(data) / data.length;
  }

  public static getSum(data: number[]): number {
    return data.reduce((sumbuff: number, value: number) => {
      sumbuff += value;
      return sumbuff;
    }, 0);
  }

  public static getDataTypeMax(
    activity: ActivityInterface,
    streamType: string,
    startDate?: Date,
    endDate?: Date
  ): number {
    return this.getActivityDataTypeMinOrMax(activity, streamType, true, startDate, endDate);
  }

  public static getDataTypeMin(
    activity: ActivityInterface,
    streamType: string,
    startDate?: Date,
    endDate?: Date,
    filterOver?: number
  ): number {
    return this.getActivityDataTypeMinOrMax(activity, streamType, false, startDate, endDate, filterOver);
  }

  public static getDataTypeMinToMaxDifference(
    activity: ActivityInterface,
    streamType: string,
    startDate?: Date,
    endDate?: Date
  ): number {
    return (
      this.getDataTypeMax(activity, streamType, startDate, endDate) -
      this.getDataTypeMin(activity, streamType, startDate, endDate)
    );
  }

  public static getDataTypeFirst(
    activity: ActivityInterface,
    streamType: string,
    startDate?: Date,
    endDate?: Date
  ): number {
    if (startDate === undefined && endDate === undefined) {
      const data = filteredGrid(activity.getStream(streamType));

      for (const value of data) {
        if (isNumber(value)) {
          return value as number;
        }
      }
      return undefined as unknown as number;
    }

    const data = measurementValues(activity, streamType, startDate, endDate);

    return data[0];
  }

  public static getDataTypeLast(
    activity: ActivityInterface,
    streamType: string,
    startDate?: Date,
    endDate?: Date
  ): number {
    if (startDate === undefined && endDate === undefined) {
      const data = filteredGrid(activity.getStream(streamType));

      for (let index = data.length - 1; index >= 0; index--) {
        const value = data[index];
        if (isNumber(value)) {
          return value as number;
        }
      }
      return undefined as unknown as number;
    }

    const data = measurementValues(activity, streamType, startDate, endDate);

    return data[data.length - 1];
  }

  public static cropDistance(
    startDistance: number,
    endDistance: number,
    activity: ActivityInterface
  ): ActivityInterface {
    // Short to do the search just in case
    let startDistanceDate: Date | undefined; // Does not sound right
    let endDistanceDate: Date | undefined;

    // debugger;
    filteredGrid(activity.getStream(DataDistance.type)).forEach((distanceFromData, index) => {
      // Find the index with greater dinstnce and convert it to time
      if (startDistance && !startDistanceDate && distanceFromData && distanceFromData >= startDistance) {
        startDistanceDate = new Date(activity.startDate.getTime() + index * 1000);
        return;
      }
      // Same for end
      if (endDistance && !endDistanceDate && distanceFromData && distanceFromData >= endDistance) {
        endDistanceDate = new Date(activity.startDate.getTime() + index * 1000);
        return;
      }
    });

    if (!startDistanceDate && !endDistanceDate) {
      return activity;
    }

    activity = this.cropTime(activity, startDistanceDate, endDistanceDate);

    // Remove because it is invalid, you cannot just offset the distance as a stream I think
    const distanceStream = activity.getAllStreams().find(s => DataDistance.type === s.type);
    if (distanceStream) {
      activity.removeStream(distanceStream);
    }
    const gnssDistanceStream = activity.getAllStreams().find(s => DataGNSSDistance.type === s.type);
    if (gnssDistanceStream) {
      activity.removeStream(gnssDistanceStream);
    }
    return activity;
  }

  /**
   * Crops inclusively within the original activity, rebasing events and preserving the initial timer state.
   * A fractional start advances to the first retained one-second sample. Invalid/empty ranges throw before mutation.
   * Raw IBI uses beat timestamps; overlapping boundary intervals retain coverage evidence and rebased end times.
   * Independent historical summaries remain available; callers refresh invalidated generated summaries.
   * @param activity
   * @param startDate
   * @param endDate
   */
  public static cropTime(activity: ActivityInterface, startDate?: Date, endDate?: Date): ActivityInterface {
    if (!startDate && !endDate) return activity;
    // Streams use one-second slots relative to the original start. Keep the first
    // retained sample on that clock instead of moving it to a fractional requested start.
    const requestedStart = Math.max(+(startDate || activity.startDate), +activity.startDate);
    const croppedStart = new Date(
      +activity.startDate + Math.ceil((requestedStart - +activity.startDate) / 1000) * 1000
    );
    const croppedEnd = new Date(Math.min(+(endDate || activity.endDate), +activity.endDate));
    if (!Number.isFinite(+croppedStart) || !Number.isFinite(+croppedEnd) || +croppedStart > +croppedEnd) {
      throw new RangeError('Crop must retain at least one timestamp within the activity');
    }

    const clock = recordingTimeline(activity);
    const origin = +croppedStart - +activity.startDate;
    const end = +croppedEnd === +activity.endDate ? clock.end : Math.min(clock.end, +croppedEnd - +activity.startDate);

    if (origin === 0 && end === clock.end) return activity;
    cropActivity(activity, { start: origin, end }, false);

    return activity;
  }

  /** Activity chart reads can opt into display-only shared boundary values. */
  public static getStreamDataTypesBasedOnDataType(
    streamToBaseOn: StreamInterface,
    streams: StreamInterface[],
    includeBoundaryDisplay = false
  ): { [type: string]: number | null }[] {
    const read = (stream: StreamInterface) => includeBoundaryDisplay ? stream.getData() : filteredGrid(stream);
    const streamData = streams.map(stream => ({ type: stream.type, values: read(stream) }));

    return read(streamToBaseOn).reduce((accu: { [type: string]: number | null }[], streamDataItem, index) => {
      if (!isNumberOrString(streamDataItem)) {
        return accu;
      }
      const dataItem: { [type: string]: number | null } = {
        [streamToBaseOn.type]: streamDataItem
      };

      streamData.forEach(stream => {
        dataItem[stream.type] = stream.values[index];
      });
      accu.push(dataItem);
      return accu;
    }, []);
  }

  public static getStreamDataTypesBasedOnTime(
    startDate: Date,
    endDate: Date,
    streams: StreamInterface[],
    includeBoundaryDisplay = false
  ): { [type: number]: { [type: string]: number | null } } {
    const streamDataBasedOnTime: { [type: number]: { [type: string]: number | null } } = {};
    const read = (stream: StreamInterface) => includeBoundaryDisplay ? stream.getData() : filteredGrid(stream);
    const streamData = streams.map(stream => ({ type: stream.type, values: read(stream) }));

    for (let i = 0; i < this.getDataLength(startDate, endDate); i++) {
      // Perhaps this can be optimized with a search function
      streamData.forEach(stream => {
        if (isNumber(stream.values[i])) {
          streamDataBasedOnTime[startDate.getTime() + i * 1000] =
            streamDataBasedOnTime[startDate.getTime() + i * 1000] || {};
          streamDataBasedOnTime[startDate.getTime() + i * 1000][stream.type] = stream.values[i];
        }
      });
    }
    return streamDataBasedOnTime;
  }

  public static getDataLength(startDate: Date, endDate: Date): number {
    return compatibilityGridLength(startDate, endDate);
  }

  private static createJumpAggregate(): { min: number; max: number; sum: number; count: number } {
    return {
      min: Infinity,
      max: -Infinity,
      sum: 0,
      count: 0
    };
  }

  private static getJumpEvents(activity: ActivityInterface): DataJumpEvent[] {
    const maybeGetAllEvents = (activity as ActivityInterface & { getAllEvents?: () => unknown[] }).getAllEvents;
    if (typeof maybeGetAllEvents !== 'function') {
      return [];
    }

    return maybeGetAllEvents
      .call(activity)
      .filter((event: unknown) => {
        if (!event || typeof (event as { getType?: () => string }).getType !== 'function') {
          return false;
        }
        if (event instanceof DataJumpEvent) {
          return true;
        }
        const typedEvent = event as { getType: () => string; jumpData?: unknown };
        return typedEvent.getType() === DataJumpEvent.type && typedEvent.jumpData !== undefined;
      })
      .map(event => event as DataJumpEvent);
  }

  private static getFiniteStatValue(activity: ActivityInterface, statType: string): number | null {
    const stat = activity.getStat(statType);
    if (!stat) {
      return null;
    }
    const value = stat.getValue();
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  }

  private static getJumpAggregatesFromEvents(
    jumpEvents: DataJumpEvent[]
  ): Map<string, { min: number; max: number; sum: number; count: number }> {
    const aggregates = new Map<string, { min: number; max: number; sum: number; count: number }>(
      this.jumpStatFamilies.map(family => [family.key, this.createJumpAggregate()])
    );

    jumpEvents.forEach(jumpEvent => {
      this.jumpStatFamilies.forEach(family => {
        const value = family.getEventValue(jumpEvent);
        if (typeof value === 'number' && Number.isFinite(value)) {
          const aggregate = aggregates.get(family.key)!;
          aggregate.min = Math.min(aggregate.min, value);
          aggregate.max = Math.max(aggregate.max, value);
          aggregate.sum += value;
          aggregate.count += 1;
        }
      });
    });

    return aggregates;
  }

  private static addMissingJumpStatsFromEvents(activity: ActivityInterface): void {
    const jumpEvents = this.getJumpEvents(activity);
    if (!jumpEvents.length) {
      return;
    }

    const aggregates = this.getJumpAggregatesFromEvents(jumpEvents);

    this.jumpStatFamilies.forEach(family => {
      const aggregate = aggregates.get(family.key)!;
      if (aggregate.count <= 0) {
        return;
      }

      if (!activity.getStat(family.minType)) {
        activity.addStat(family.createMin(aggregate.min));
      }
      if (!activity.getStat(family.maxType)) {
        activity.addStat(family.createMax(aggregate.max));
      }
      if (!activity.getStat(family.avgType)) {
        activity.addStat(family.createAvg(aggregate.sum / aggregate.count));
      }
    });
  }

  private static getSummaryJumpStatsForActivities(activities: ActivityInterface[]): DataInterface[] {
    const summaryAggregates = new Map<string, { min: number; max: number; sum: number; count: number }>(
      this.jumpStatFamilies.map(family => [family.key, this.createJumpAggregate()])
    );

    activities.forEach(activity => {
      const jumpEvents = this.getJumpEvents(activity);

      if (jumpEvents.length > 0) {
        const eventAggregates = this.getJumpAggregatesFromEvents(jumpEvents);
        this.jumpStatFamilies.forEach(family => {
          const eventAggregate = eventAggregates.get(family.key)!;
          if (eventAggregate.count <= 0) {
            return;
          }

          const summaryAggregate = summaryAggregates.get(family.key)!;
          summaryAggregate.min = Math.min(summaryAggregate.min, eventAggregate.min);
          summaryAggregate.max = Math.max(summaryAggregate.max, eventAggregate.max);
          summaryAggregate.sum += eventAggregate.sum;
          summaryAggregate.count += eventAggregate.count;
        });
        return;
      }

      const jumpCount = this.getFiniteStatValue(activity, DataJumpCount.type);
      this.jumpStatFamilies.forEach(family => {
        const summaryAggregate = summaryAggregates.get(family.key)!;

        const minValue = this.getFiniteStatValue(activity, family.minType);
        if (minValue !== null) {
          summaryAggregate.min = Math.min(summaryAggregate.min, minValue);
        }

        const maxValue = this.getFiniteStatValue(activity, family.maxType);
        if (maxValue !== null) {
          summaryAggregate.max = Math.max(summaryAggregate.max, maxValue);
        }

        const avgValue = this.getFiniteStatValue(activity, family.avgType);
        if (avgValue !== null) {
          const weight = jumpCount !== null ? Math.max(0, jumpCount) : 1;
          summaryAggregate.sum += avgValue * weight;
          summaryAggregate.count += weight;
        }
      });
    });

    const stats: DataInterface[] = [];

    this.jumpStatFamilies.forEach(family => {
      const aggregate = summaryAggregates.get(family.key)!;

      if (aggregate.min !== Infinity) {
        stats.push(family.createMin(aggregate.min));
      }
      if (aggregate.max !== -Infinity) {
        stats.push(family.createMax(aggregate.max));
      }
      if (aggregate.count > 0) {
        stats.push(family.createAvg(aggregate.sum / aggregate.count));
      }
    });

    return stats;
  }

  /**
   * Fills missing activity streams and summary stats, then derives canonical min/max/average and
   * speed-derived pace summaries for existing laps. Lap stream windows are half-open so an exact
   * shared boundary belongs to the next lap; a terminal lap includes the activity endpoint.
   * Power summaries and paired left/right calculations use original samples, ignoring attached stream filters.
   * Lap power extrema also include a leading partial reading when it supports active time inside the lap.
   * Calculated interval streams instead use wholly contained intervals for averages and extrema.
   * Laps beginning before this activity retain source summaries without deriving from partial leg streams.
   * Explicit stats are preserved except terrain summaries excluded for locally scoped Diving laps/activities
   * and calculated TSS excluded for Motorized, Adaptive Mobility, and Video Gaming activities.
   * Those activities retain valid nonnegative source-imported TSS, including legacy scores without a method.
   */
  public static generateMissingStreamsAndStatsForActivity(activity: ActivityInterface): void {
    this.withActivityGeneration(activity, () => this.generateMissingStreamsAndStatsForActivityInternal(activity));
  }

  private static withActivityGeneration(activity: ActivityInterface, work: () => void): void {
    requireActivityCalculationBoundary(activity);
    let timerSupport: string | undefined;
    withCalculationPreparation(activity, () => {
      refreshEditedSuuntoHeartRate(activity);

      return withImportedSensorFillTimes(activity, () => withOwnedBoundaryStreams(activity, () =>
        trackActivityGeneration(activity, work, () => {
          timerSupport = prepareTimerCalculation(activity);
          requirePendingPowerBalanceInputs(activity);
          normalizeActivityMetricSemanticsForActivity(activity);
        })));
    });
    finishActivityCalculation(activity, timerSupport);
  }

  private static prepareStreamsForActivityCalculation(activity: ActivityInterface, chart?: ChartStreamPreparation) {
    if (!isEditingRecalculation(activity) || hasPendingRecordingChange(activity, DataPower.type) || hasPendingRecordingChange(activity, DataTimerTime.type)) this.invalidateCalculatedPower(activity);
    const geographicPolicy = prepareGeographicCalculation(activity);

    const refreshCounterDistance = refreshesGeneratedSummaries(activity) && activity.getAllStreams().some(stream => stream.type === DataDistance.type &&
      hasNativeRecording(stream) && !isGeneratedActivityStream(activity, stream.type));

    const needsDistance = (target: StatsClassInterface) => !target.getStat(DataDistance.type) || refreshCounterDistance && isGeneratedStat(target, DataDistance.type);
    const needDistance = needsDistance(activity) || activity.getLaps().some(needsDistance);
    const hadSmoothAltitude = activity.hasStreamData(DataAltitudeSmooth.type), hasAltitude = activity.hasStreamData(DataAltitude.type);
    const unavailableAltitude = unavailableAltitudeSummarySource(activity);
    const needAltitude = !unavailableAltitude && (hadSmoothAltitude || hasAltitude) && needsAltitudeProfile(activity);

    const generatedSmoothAltitude = isGeneratedActivityStream(activity, DataAltitudeSmooth.type) ||
      !hadSmoothAltitude && hasAltitude && !!activity.parseOptions?.streams?.smooth?.altitudeSmooth;

    const generatedMovement = this.generateMissingStreamsInternal(activity, needDistance, geographicPolicy, needAltitude && generatedSmoothAltitude, chart);

    this.fixAbnormalStreamData(activity);

    return { geographicPolicy, refreshCounterDistance, needDistance, unavailableAltitude, needAltitude, generatedSmoothAltitude, generatedMovement };
  }

  private static generateMissingStreamsAndStatsForActivityInternal(activity: ActivityInterface): void {
    const { geographicPolicy, refreshCounterDistance, needDistance, unavailableAltitude, needAltitude, generatedSmoothAltitude, generatedMovement } =
      this.prepareStreamsForActivityCalculation(activity);

    const power = activity.hasStreamData(DataPower.type) ? powerIntervals(activity) : null;
    const terrainProfiles = [DataAltitude.type, DataAltitudeSmooth.type, DataGrade.type, DataGradeSmooth.type];

    const refreshGeneratedSources = refreshesGeneratedSummaries(activity) ? new Set(activity.getAllStreams()
      .filter(stream => !isGeneratedActivityStream(activity, stream.type) && !terrainProfiles.includes(stream.type)).map(stream => stream.type)) :
      generatedMovement.requalifiedTypes?.length ? new Set<string>() : undefined;

    for (const type of generatedMovement.requalifiedTypes ?? []) refreshGeneratedSources?.add(type);

    const refreshHeartRate = refreshGeneratedSources?.has(DataHeartRate.type);

    const needsHeartRateMean = (target: StatsClassInterface) => !target.getStat(DataHeartRateAvg.type) || refreshHeartRate && isGeneratedStat(target, DataHeartRateAvg.type);
    const needHeartRateAverage = needsHeartRateMean(activity) || activity.getLaps().some(needsHeartRateMean);
    const heart = heartRateRecording(activity, needHeartRateAverage, power?.active);
    const active = power?.active ?? heart?.active;
    const speed = nativeSpeedRecording(activity, active, undefined, generatedMovement.adjustmentPreparation);
    const distance = generatedMovement.distance ?? (needDistance ? nativeDistanceRecording(activity, active, speed) : null);

    if (needDistance && !generatedMovement.retainedTypes.has(DataDistance.type) && !activity.hasStreamData(DataDistance.type) && distance?.geographic && distance.steps.length)
      recordGeographicCalculation(activity, geographicPolicy, [DataDistance.type]);
    const clock = recordingTimeline(activity);
    const adjustedWithoutRate = generatedMovement.rateSupported === false && isGeneratedActivityStream(activity, DataGradeAdjustedSpeed.type);
    const timings = nativeSummaryTimings(activity, { active, adjustedActive: adjustedWithoutRate ? [] : undefined, adjustmentPreparation: generatedMovement.adjustmentPreparation });
    const altitude = needAltitude ? nativeAltitudeProfile(activity, generatedSmoothAltitude, generatedMovement.distance, active) : undefined;
    const nativeMeanSources = new Set(activity.getAllStreams().filter(hasNativeRecording).map(stream => stream.type));
    const activityNative = nativeSummaries(timings, clock, activity, clock, { nativeMeanSources, refreshGeneratedSources });
    const competingRates = hasCompetingStrokeRateInputs(activity) || competingRateRecordings(activity);
    const gradeSource = gradeSummarySourceForCalculation(activity);

    const rateSources = {
      gradeSummarySource: gradeSource,
      attributeStrokeSources: competingRates || timings.has(DataStrokeRate.type) && (strokeMeanRecording(activity) === DataCadence.type ||
        [activity, ...activity.getLaps()].some(target => strokeRateFields.some(field => generatedStrokeRateSource(target, field) !== undefined))),
      strokeRecordingEdited: hasPendingRecordingChange(activity, DataStrokeRate.type) || hasPendingRecordingChange(activity, DataTimerTime.type),
      refreshGeneratedSources, omittedStrokeRateInputs: omittedStrokeRateInputs(activity), movement: generatedMovement
    };

    if (altitude) {
      recordAltitudeSummarySource(activity, altitude.summarySource);
      activityNative.set(altitude.type, altitudeSummaryWithin(altitude, clock));
    } else if (unavailableAltitude) activityNative.set(DataAltitudeSmooth.type, { average: null, extrema: [], roundedAverage: undefined });

    this.generateMissingStatsForActivity(activity, power, heart, speed, distance, activityNative, rateSources, altitude);
    hydrateMissingSpeedDerivedStats(activity, true);
    const lapMoving = speed ? prepareNativeLapMovingSeconds(activity, speed, true) : undefined;

    activity.getLaps().forEach(lap => {
      const activityStart = activity.startDate.getTime();
      const activityEnd = activity.endDate.getTime();
      const lapStart = lap.startDate.getTime();
      const lapEnd = lap.endDate.getTime();

      const elapsed = lap.getStat<number>(DataElapsedTime.type)?.getValue(), timer = lap.getTimer()?.getValue();

      const pause = elapsed !== undefined && timer !== undefined && Number.isFinite(elapsed) && Number.isFinite(timer) && timer >= 0 && elapsed >= timer ?
        shiftRecordingTime(elapsed, -timer) : undefined;

      this.refreshGeneratedPause(lap, pause);

      // A lap beginning before its ending leg may span sports. This leg's
      // streams cannot supply a whole-lap average. Keep terminal clipping
      // unchanged for laps that start locally but have a later source end.
      if (lapStart < activityStart) {
        hydrateMissingSpeedDerivedStats(lap, true);
        hydrateSummaryUnits(lap);

        return;
      }
      const includesActivityEndpoint = lapEnd >= activityEnd;
      const startIndex = Math.max(0, Math.ceil((lapStart - activityStart) / 1000));
      const endIndex = Math.max(
        0,
        includesActivityEndpoint
          ? activity.getDateIndex(activity.endDate) + 1
          : Math.ceil((lapEnd - activityStart) / 1000)
      );

      const bounds = recordingRowBounds(activity, lap, clock);
      const nativeRange = { start: bounds.start, end: Math.min(bounds.end, clock.end) };
      const lapPower = power && nativeRange.start >= clock.start ? powerCoverageWithin(power, nativeRange) : null;
      const lapHeart = heart && nativeRange.start >= clock.start ? heartRateSummary(heart, nativeRange, needsHeartRateMean(lap)) : null;
      const lapSpeed = speed && nativeRange.start >= clock.start ? nativeSpeedSummary(speed, nativeRange) : null;
      const lapNative = nativeSummaries(timings, clock, lap, nativeRange, { refreshGeneratedSources });

      if (altitude) lapNative.set(altitude.type, altitudeSummaryWithin(altitude, clock, nativeRange));
      else if (unavailableAltitude) lapNative.set(DataAltitudeSmooth.type, { average: null, extrema: [], roundedAverage: undefined });

      addMissingStreamSummaryStats({
        activityType: activity.type,
        target: lap,
        ...rateSources,
        readAverage: streamType => {
          if (streamType === DataPower.type) return { average: lapPower?.observedAveragePowerWatts ?? null };

          if (streamType === DataHeartRate.type && heart) return lapHeart ?? { average: null };

          if (streamType === DataSpeed.type && speed) return lapSpeed ?? { average: null };

          if (lapNative.has(streamType)) return lapNative.get(streamType)!;
          const stream = activity.getAllStreams().find(item => item.type === streamType);

          return stream ? { average: intervalAverage(stream, (lapStart - activityStart) / 1000,
            (Math.min(lapEnd, activityEnd) - activityStart) / 1000) } : undefined;
        },
        readStream: streamType => {
          if (lapNative.has(streamType)) return lapNative.get(streamType)!.extrema;

          if (!activity.hasStreamData(streamType)) {
            return undefined;
          }
          const stream = activity.getStream(streamType);

          if (streamType === DataPower.type) return power && lapPower ? powerExtremaWithin(power, nativeRange) : undefined;

          if (streamType === DataHeartRate.type && heart) return lapHeart?.extrema ?? [];

          if (streamType === DataSpeed.type && speed) return lapSpeed?.extrema ?? [];

          return intervalValues(stream, (lapStart - activityStart) / 1000, (Math.min(lapEnd, activityEnd) - activityStart) / 1000)
            ?? filteredGrid(stream).slice(startIndex, endIndex);
        }
      });

      if (ActivityTypesHelper.usesStrokeRate(activity.type)) normalizeStrokeRateStats(lap, { retainCadenceRecording: true, competingNativeRates: competingRates });

      if (distance && (!lap.getStat(DataDistance.type) || refreshCounterDistance && distance.sourceInterval && isGeneratedStat(lap, DataDistance.type))) {
        const value = nativeDistanceWithin(distance, nativeRange);

        if (value !== null) this.publishNativeDistance(lap, value);
      }

      // A rejected source timer leaves the lap active duration unresolved.
      // Its bounded containment window cannot establish a moving duration.
      if (!lap.getStat(DataMovingTime.type) && speed) {
        const moving = lapMoving ? lapMoving.get(lap) ?? null : nativeLapMovingSeconds(activity, speed, lap, nativeRange, true);

        if (moving !== null) lap.addStat(new DataMovingTime(moving));
      }

      hydrateMissingSpeedDerivedStats(lap, true);
      hydrateSummaryUnits(lap);

      if (activity.type === ActivityTypes.Swimming || activity.type === ActivityTypes.OpenWaterSwimming) {
        const distance = lap.getStat<number>(DataDistance.type)?.getValue();
        const average = lap.getStat<number>(DataSpeedAvg.type)?.getValue();
        const maximum = lap.getStat<number>(DataSpeedMax.type)?.getValue();

        if (!lap.getStat(DataActiveLap.type) && [distance, average, maximum].some(value => value !== undefined))
          lap.addStat(new DataActiveLap((distance ?? 0) > 0 || (average ?? 0) > 0 || (maximum ?? 0) > 0));

        if (lap.getStat(DataActiveLap.type)?.getValue()) {
          const otherRate = lapStrokeRateFallback(lap);
          const cycles = lap.getStat<number>(DataTotalCycles.type)?.getValue();

          if (this.needsStrokeRateEstimate(lap, 'cycles')) {
            const rate = !otherRate && cycles && cycles > 0 && Number.isFinite(cycles) && timer && timer > 0 && Number.isFinite(timer) ?
              roundedExactRatio(multiplyExact(exactDecimal(cycles), exactDecimal(60)), exactDecimal(timer)) : undefined;

            this.refreshStrokeRateEstimate(lap, 'cycles', rate);
          }

          this.hydrateSwolf(lap, average, (lap.getStat<number>(DataStrokeRateAvg.type) ?? otherRate)?.getValue());
        }
      }
    });

    recordGradeSummarySource(activity, gradeSource);

    if ((activity.type === ActivityTypes.Swimming || activity.type === ActivityTypes.OpenWaterSwimming) && activity.getLaps().length && this.needsStrokeRateEstimate(activity, 'laps')) {
      const rates = activity.getLaps().map(lap => lap.getStat<number>(DataStrokeRateAvg.type)?.getValue()).filter((value): value is number => value !== undefined && value > 0);
      const rate = rates.length ? Math.round(this.getAverage(rates)) : undefined;

      this.refreshStrokeRateEstimate(activity, 'laps', rate);
      this.hydrateSwolf(activity, activity.getStat<number>(DataSpeedAvg.type)?.getValue(), rate);
    }

    const existingDurability = activity.getStat<DurabilityEvidenceValue>(DataDurabilityEvidence.type)?.getValue();
    const canonicalExistingDurability = normalizeDurabilityEvidenceValue(existingDurability);
    const hasSourceData = canonicalExistingDurability ? hasActivityDurabilitySourceData(activity) : false;
    const canReuseExistingDurability =
      fileActiveDuration.get(activity) !== null &&
      !!canonicalExistingDurability &&
      (!hasSourceData ||
        canonicalExistingDurability.sourceFingerprint === calculateActivityDurabilitySourceFingerprint(activity));
    const existingIsCanonical =
      !!canonicalExistingDurability &&
      JSON.stringify(existingDurability) === JSON.stringify(canonicalExistingDurability);

    if (!canReuseExistingDurability) {
      activity.removeStat(DataDurabilityEvidence.type);
      const durability = analyzeActivityDurability(activity, { includeTimeline: false }).summary;
      if (durability) {
        activity.addStat(new DataDurabilityEvidence(durability));
      }
    } else if (!existingIsCanonical) {
      activity.removeStat(DataDurabilityEvidence.type);
      activity.addStat(new DataDurabilityEvidence(canonicalExistingDurability));
    }

    this.generateMissingUnitStatsForActivity(activity, speed); // Perhaps this needs to happen on user level so needs to go out of here
  }

  public static fixAbnormalStreamData(activity: ActivityInterface): void {
    // Check if fix abnormal speed option has been enable and if we have stream data and position data (e.g. do not fix for swim pool activities)
    if (
      activity.parseOptions?.streams?.fixAbnormal?.speed &&
      activity.hasStreamData(DataSpeed.type) &&
      activity.hasStreamData(DataLatitudeDegrees.type) &&
      activity.hasStreamData(DataLongitudeDegrees.type)
    ) {
      // Check for speed data dispersion using standard deviation
      const speedStdDev = standardDeviation(measurementValues(activity, DataSpeed.type));

      // Get speed standard deviation threshold at which we will attempt to fix the stream
      const stdDevThreshold =
        SPEED_STREAM_STD_DEV_THRESHOLD_MAP.get(ActivityTypesHelper.getActivityGroupForActivityType(activity.type)) ||
        SPEED_STREAM_STD_DEV_THRESHOLD_DEFAULT;

      if (speedStdDev > stdDevThreshold) {
        // Fix/Predict speed stream through Kalman filtering
        this.shapeStream(DataSpeed.type, activity, squashedSpeedData => {
          // Grade stream
          const SPEED_KALMAN_SMOOTHING = {
            R: 0.01, // Speed model calculation is something stable
            Q: speedStdDev * 2 // We intend to get a measurement error which can be under and over std dev (explaining the double factor)
          };

          // Apply kalman filter
          const kf = new KalmanFilter(SPEED_KALMAN_SMOOTHING);
          return squashedSpeedData.map(v => (v === null ? null : kf.filter(v)));
        });
      }
    }
  }

  public static generateMissingStreams(activity: ActivityInterface): void {
    trackActivityGeneration(activity, () => withImportedSensorFillTimes(activity, () => withOwnedBoundaryStreams(activity, () => this.generateMissingStreamsInternal(activity))));
  }

  private static generateMissingStreamsInternal(activity: ActivityInterface, needDistance = false, geographicPolicy = prepareGeographicCalculation(activity),
    captureAltitudeSections = false, chart?: ChartStreamPreparation): NativeStreamGeneration {
    const pendingUnits = pendingUnitConversions(activity);
    // Compute missing streams and share the selected displacement calculation.
    const movement = this.generateMissingStreamsForActivityInternal(activity, needDistance, geographicPolicy, captureAltitudeSections, chart);

    // Always include derived base streams (like Pace), but conditionally include unit variants
    const includeUnitVariants = !activity.parseOptions || activity.parseOptions.generateUnitStreams;

    const streams = activity.getAllStreams();

    const units = this.createUnitStreamsFromStreams(streams, activity.type, undefined, {
      includeDerivedTypes: true, // Always include derived base types (Pace etc)
      includeUnitVariants
    });
    // A selected-out sparse pace parent cannot be reconstructed from a
    // competing adjusted speed. Pending real parent edits still regenerate.

    const detachedPace = streams.some(stream => isGeneratedActivityStream(activity, stream.type) &&
      !awaitsUnitConversion(stream) && isDetachedSparseAdjustedPaceConversion(stream, streams));

    if (detachedPace) {
      const excluded = new Set([DataGradeAdjustedPace.type, ...Object.keys(DynamicDataLoader.dataTypeUnitGroups[DataGradeAdjustedPace.type])]);

      activity.addStreams(units.filter(stream => !excluded.has(stream.type)));
    } else activity.addStreams(units);
    refreshPendingUnitConversions(activity, pendingUnits);

    return movement;
  }

  /** Aggregates child summaries; distance and timer/elapsed/moving totals require finite nonnegative values on every leg.
   * Intersecting leg clocks use established native interval unions, with independent eligibility per field.
   * Compatible non-overlapping native power and W/kg use supported measurement integrals; reported leg means
   * use valid timer estimates. Contradictory timing prevents a power mean. Native normalized power combines valid rolling-window evidence. Reported-only and mixed
   * normalized power use one value per leg. Absent watts do not contribute zeros.
   * Horizontal speed uses supported measurement integrals or valid summary estimates; eligible pace fields
   * derive from the corresponding sport-scoped speed, with stationary zero retained.
   */
  public static getSummaryStatsForActivities(activities: ActivityInterface[]): DataInterface[] {
    return ActivityUtilities.summarizeActivities.call(this, activities);
  }

  private static summarizeActivities(activities: ActivityInterface[], event?: EventInterface, inspection?: EventAggregationInspection): DataInterface[] {
    const stats: DataInterface[] = [];
    const childSummaries = new Map(activities.map(activity => [activity, activitySummaryStats(activity, activity.type)]));
    const pending = new Map<ActivityInterface, ReturnType<typeof pendingAggregationSupport>>();

    const readPending = (activity: ActivityInterface) => {
      let support = pending.get(activity);

      if (!support) {
        support = pendingAggregationSupport(activity);
        pending.set(activity, support);
      }

      return support;
    };

    if (activities.length === 1) {
      const child = activities[0];

      const single: DataInterface[] = [];
      const timing = eventMovementTiming(child, readPending);
      const pendingScore = hasPendingStoredScore(child);

      for (const stat of childSummaries.get(child)!.values()) {
        const type = stat.getType();

        if (type === DataDurabilityEvidence.type || type === DataThreeDimensionalStrainEvidence.type || !eligibleEventSummaryStat(child, type) ||
          heldEventMovementTotal(child, type, readPending)) continue;

        if (pendingScore && (type === DataTrainingStressScore.type || type === DataTrainingStressScoreMethod.type)) continue;

        if (type === DataPause.type) {
          const pause = timing.pause;

          if (pause !== undefined) single.push(pause === stat.getValue() ? stat : new DataPause(pause));
          continue;
        }

        if (type === DataMovingTime.type) {
          const moving = timing.moving;

          if (moving !== undefined) single.push(moving === stat.getValue() ? stat : new DataMovingTime(moving));
          continue;
        }

        const projected = singleEventSummaryStat(child, stat);

        if (projected) single.push(projected);
      }

      for (const type of SPEED_DERIVED_STAT_TYPES) {
        if (child.getStat(type)) continue;
        const pace = createEventSpeedDerivedStat(child, type, [child.type]);

        if (pace) single.push(pace);
      }

      if (isGeneratedStat(child, DataPowerWattsPerKg.type)) {
        const index = single.findIndex(stat => stat.getType() === DataPowerWattsPerKg.type);
        const value = derivedPowerWattsPerKg(child);

        if (index >= 0 && value === undefined) single.splice(index, 1);
        else if (index >= 0 && value !== undefined && single[index].getValue() !== value) single[index] = new DataPowerWattsPerKg(value);
      }

      return single;
    }

    const terrainSummaryActivities = activities.filter(
      activity => !ActivityTypesHelper.shouldExcludeTerrainSummaryMetrics(activity.type)
    );

    const { clocks, totalSupport } = eventClockSummary(activities, readPending);

    if (clocks.duration !== undefined) stats.push(new DataDuration(clocks.duration));

    if (clocks.timer !== undefined) stats.push(new DataTimerTime(clocks.timer));

    if (clocks.elapsed !== undefined) stats.push(new DataElapsedTime(clocks.elapsed));

    if (clocks.pause !== undefined) stats.push(new DataPause(clocks.pause));

    const measurementPlacement = { groups: overlappingEventLegs(activities, true), readPending, reportedWindows: totalSupport?.reportedWindows, priorReported: totalSupport?.priorReported,
      unplaced: totalSupport?.unplaced.length ? new Set(totalSupport.unplaced.map(index => activities[index])) : undefined, ...(inspection && { inspection }) };

    // A missing leg distance cannot establish a total for the whole event.
    const distanceValues = activities.map(activity => heldEventMovementTotal(activity, DataDistance.type, readPending) ? undefined : activity.getDistance()?.getValue());
    let distance = completeNonnegativeTotal(distanceValues);

    const reconcileDistance = distance !== undefined && hasUncertainTotal(totalSupport, activity => activity.getDistance()?.getValue());

    if (reconcileDistance) distance = reconcileEventDistance(activities, event, measurementPlacement);

    if (distance !== undefined) stats.push(new DataDistance(distance));

    if (inspection) {
      const reasons = new Set<EventAggregationReason>();

      const available = new Set(activities.filter((activity, index) => {
        const value = distanceValues[index];

        if (value !== undefined && Number.isFinite(value) && value >= 0) return true;
        reasons.add(heldEventMovementTotal(activity, DataDistance.type, readPending) ? 'pending-support' : 'missing-support');

        return false;
      }));

      const inspectDistance = reconcileDistance || hasUncertainTotal(totalSupport, activity => available.has(activity) ? activity.getDistance()?.getValue() : undefined);

      if (inspectDistance && !reconcileDistance) reconcileEventDistance([...available], event, measurementPlacement);

      if (inspectDistance && [...available].some(activity => measurementPlacement.unplaced?.has(activity) && positiveDistanceContribution(activity.getDistance()?.getValue()))) reasons.add('unplaced-support');
      inspection.field(DataDistance.type, distance ?? null, [inspectDistance ? 'increment-total' : 'sum'], null, available.size, activities.length - available.size, [...reasons]);

      for (const [type, value] of [[DataDuration.type, clocks.duration], [DataTimerTime.type, clocks.timer], [DataElapsedTime.type, clocks.elapsed], [DataPause.type, clocks.pause], [DataMovingTime.type, clocks.moving]] as const) {
        inspection.field(type, value ?? null, ['clock-total'], null, value === undefined ? null : activities.length, value === undefined ? null : 0);
      }
    }

    const sumReported = (legs: readonly ActivityInterface[], type: string) => {
      let reason: EventAggregationReason | undefined, value: number | undefined;

      if (legs.some(activity => heldEventMovementTotal(activity, type, readPending))) reason = 'pending-support';
      else {
        const eligible = totalSupport ? new Set(legs) : undefined;

        if (hasUncertainTotal(totalSupport, activity => eligible?.has(activity) ? activity.getStat<number>(type)?.getValue() : undefined)) reason = 'unresolved-overlap';
        else value = sumEventScalars(legs, activity => {
          const stat = activity.getStat<number>(type);

          return stat ? stat.getValue() : null;
        }) ?? legs.reduce((sum, activity) => {
          const stat = activity.getStat<number>(type);

          return stat ? sum + stat.getValue() : sum;
        }, 0);
      }

      if (inspection) inspection.field(type, value ?? null, ['sum'], null, legs.filter(activity => !!activity.getStat(type)).length, null, reason ? [reason] : undefined);

      return value;
    };

    if (terrainSummaryActivities.length) for (const Stat of [DataAscent, DataDescent]) {
      const value = sumReported(terrainSummaryActivities, Stat.type);

      if (value !== undefined) stats.push(new Stat(value));
    }

    const energy = sumReported(activities, DataEnergy.type);

    if (energy !== undefined) stats.push(new DataEnergy(energy));

    const heartRate = aggregateEventHeartRate(activities, event, measurementPlacement);

    if (heartRate.mean !== null) stats.push(new DataHeartRateAvg(heartRate.mean));

    const power = aggregateEventPower(activities, totalSupport, event, measurementPlacement);

    if (power.mean !== null) stats.push(new DataPowerAvg(power.mean));

    if (power.relative !== null) stats.push(new DataPowerWattsPerKg(power.relative));

    if (power.normalized) stats.push(new DataPowerNormalized(power.normalized.value));


    stats.push(...aggregateEventRates(activities, childSummaries, event, measurementPlacement));

    stats.push(...aggregateEventSpeed(activities, childSummaries, event, measurementPlacement));

    stats.push(...aggregateEventEnvironment(activities, event, measurementPlacement));
    stats.push(...aggregateEventObservations(activities, childSummaries, event, measurementPlacement));
    stats.push(...aggregateEventRatings(activities, measurementPlacement));

    const averageGrade = aggregateEventGrade(terrainSummaryActivities, childSummaries, event, measurementPlacement);

    if (averageGrade !== null) stats.push(new DataGradeAvg(averageGrade));

    const averageAltitude = aggregateEventAltitude(terrainSummaryActivities, childSummaries, event, measurementPlacement);

    if (averageAltitude !== null) stats.push(new DataAltitudeAvg(averageAltitude));

    if (inspection) {
      if (clocks.moving !== undefined) stats.push(new DataMovingTime(clocks.moving));
      stats.push(...this.aggregateIntensityZoneStats(activities, power.zones, totalSupport, inspection));

      return stats;
    }

    // Max VO2 Max
    let maxVO2Max = 0;
    activities.forEach(activity => {
      const activityVO2Max = activity.getStat<number>(DataVO2Max.type);

      if (activityVO2Max) {
        maxVO2Max = Math.max(maxVO2Max, activityVO2Max.getValue());
      }
    });

    if (maxVO2Max) {
      stats.push(new DataVO2Max(maxVO2Max));
    }

    if (clocks.moving !== undefined) stats.push(new DataMovingTime(clocks.moving));

    // Sum Total Grit
    let totalGrit = 0;
    activities.forEach(activity => {
      const activityTotalGrit = activity.getStat<number>(DataTotalGrit.type);

      if (activityTotalGrit) {
        totalGrit += activityTotalGrit.getValue();
      }
    });

    if (totalGrit) {
      stats.push(new DataTotalGrit(totalGrit));
    }

    // Sum Total Flow
    let totalFlow = 0;
    activities.forEach(activity => {
      const activityTotalFlow = activity.getStat<number>(DataTotalFlow.type);

      if (activityTotalFlow) {
        totalFlow += activityTotalFlow.getValue();
      }
    });

    if (totalFlow) {
      stats.push(new DataTotalFlow(totalFlow));
    }

    // Sum Jump Count
    let jumpCount = 0;
    activities.forEach(activity => {
      const activityJumpCount = activity.getStat<number>(DataJumpCount.type);

      if (activityJumpCount) {
        jumpCount += activityJumpCount.getValue();
      }
    });

    if (jumpCount) {
      stats.push(new DataJumpCount(jumpCount));
    }

    this.getSummaryJumpStatsForActivities(activities).forEach(stat => stats.push(stat));

    if (heartRate.maximum !== null) stats.push(new DataHeartRateMax(heartRate.maximum));

    if (heartRate.minimum !== null) stats.push(new DataHeartRateMin(heartRate.minimum));

    if (power.maximum !== null) stats.push(new DataPowerMax(power.maximum));

    if (power.minimum !== null) stats.push(new DataPowerMin(power.minimum));

    // Max Altitude
    let maxAltitude = -Infinity;
    terrainSummaryActivities.forEach(activity => {
      const activityMaxAltitude = activity.getStat<number>(DataAltitudeMax.type);

      if (activityMaxAltitude) maxAltitude = Math.max(maxAltitude, activityMaxAltitude.getValue());
    });

    if (maxAltitude !== -Infinity) {
      stats.push(new DataAltitudeMax(maxAltitude));
    }

    // Min Altitude
    let minAltitude = Infinity;
    terrainSummaryActivities.forEach(activity => {
      const activityMinAltitude = activity.getStat<number>(DataAltitudeMin.type);

      if (activityMinAltitude) minAltitude = Math.min(minAltitude, activityMinAltitude.getValue());
    });

    if (minAltitude !== Infinity) {
      stats.push(new DataAltitudeMin(minAltitude));
    }

    // Max Grade
    let maxGrade = -Infinity;
    terrainSummaryActivities.forEach(activity => {
      const activityMaxGrade = activity.getStat<number>(DataGradeMax.type);

      if (activityMaxGrade) {
        maxGrade = Math.max(maxGrade, activityMaxGrade.getValue());
      }
    });

    if (maxGrade !== -Infinity) {
      stats.push(new DataGradeMax(maxGrade));
    }

    // Min Grade
    let minGrade = Infinity;
    terrainSummaryActivities.forEach(activity => {
      const activityMinGrade = activity.getStat<number>(DataGradeMin.type);

      if (activityMinGrade) {
        minGrade = Math.min(minGrade, activityMinGrade.getValue());
      }
    });

    if (minGrade !== Infinity) {
      stats.push(new DataGradeMin(minGrade));
    }

    stats.push(...this.aggregateIntensityZoneStats(activities, power.zones, totalSupport));

    // Add start and end position
    // This expects the to be sorted
    const activitiesWithStartPosition = activities.filter(activity => activity.getStat(DataStartPosition.type));
    const activitiesWithEndPosition = activities.filter(activity => activity.getStat(DataEndPosition.type));
    if (activitiesWithStartPosition && activitiesWithStartPosition.length) {
      const startPositionStat = <DataStartPosition>activitiesWithStartPosition[0].getStat(DataStartPosition.type);
      stats.push(new DataStartPosition(startPositionStat.getValue()));
    }
    if (activitiesWithEndPosition && activitiesWithEndPosition.length) {
      const endPositionStat = <DataEndPosition>(
        activitiesWithEndPosition[activitiesWithEndPosition.length - 1].getStat(DataEndPosition.type)
      );
      stats.push(new DataEndPosition(endPositionStat.getValue()));
    }
    // debugger;
    return stats;
  }

  /**
   * Calculate mean maximal power at exact positions within uninterrupted supported native intervals.
   * The original-observation curve safeguard and active boundaries apply before selecting efforts.
   * @param activity The activity to analyze
   * @param durations Array of durations in seconds. If not provided, a "Best-in-Class" high-granularity set is used.
   */
  public static calculateMeanMaxPower(activity: ActivityInterface, durations?: number[]): DataPowerCurve {
    if (!activity.hasStreamData(DataPower.type)) return new DataPowerCurve([]);

    return this.powerCurveFromIntervals(activity, powerIntervals(activity), durations).curve;
  }

  private static powerCurveFromIntervals(activity: ActivityInterface, analysis: PowerIntervals, durations?: number[]) {
    // Default "Best-in-Class" granularity if no durations provided
    if (!durations || durations.length === 0) {
      durations = [
        // High Resolution Sprint (1s - 10s)
        1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
        // Sprint Transition (12s - 50s)
        12, 15, 18, 20, 25, 30, 35, 40, 45, 50,
        // Anaerobic Capacity (1m - 4m)
        60, 75, 90, 120, 150, 180, 210, 240,
        // VO2 Max (5m - 10m)
        300, 360, 420, 480, 540, 600,
        // Threshold & Endurance (12m - 5h)
        720, 900, 1200, 1500, 1800, 2400, 3600, 5400, 7200, 10800, 14400, 18000
      ];
    }

    const curvePoints: DataPowerCurvePoint[] = [];
    let ftpWatts: number | null = null;

    // Get user weight for W/kg calculation
    const weightStat = activity.getStat(DataWeight.type);
    const weight = weightStat ? <number>weightStat.getValue() : null;

    // Sort durations to ensure consistent processing order, though not strictly necessary
    const sortedDurations = [...durations].sort((a, b) => a - b);

    const calculated = nativeCurveCalculation(analysis.timing, sortedDurations);

    for (const effort of calculated.efforts) {
      const duration = effort.durationSeconds, maxAvgPower = effort.powerWatts;

      const point: DataPowerCurvePoint = {
        duration: new DataDuration(duration),
        power: new DataPower(maxAvgPower)
      };

      if (weight && weight > 0) {
        // Calculate W/kg, round to 2 decimal places for cleanliness
        const wKg = Math.round((maxAvgPower / weight) * 100) / 100;
        point.wattsPerKg = new DataPowerWattsPerKg(wKg);
      }

      curvePoints.push(point);

      if (effort.estimatedFtpWatts !== undefined) ftpWatts = effort.estimatedFtpWatts;
    }

    return { curve: new DataPowerCurve(curvePoints), ftpWatts, shortAnchors: calculated.shortAnchors };
  }

  private static estimateFtpWatts(activity: ActivityInterface, power: PowerIntervals | null): number | null {
    let twentyMinutePower: number | undefined;
    const isValidPower = (value: number | undefined): value is number =>
      typeof value === 'number' && Number.isFinite(value) && value > 0;
    const curveStat = activity.getStat(DataPowerCurve.type);

    if (curveStat && curveStat.getValue()) {
      const points = <DataPowerCurvePoint[]>(<unknown>curveStat.getValue());
      const point = points.find(p => p.duration.getValue() === this.FTP_DURATION_SECONDS);
      if (point) {
        twentyMinutePower = point.power.getValue();
      }
    }

    if (power && (!isValidPower(twentyMinutePower) || isGeneratedStat(activity, DataPowerCurve.type))) {
      const estimated = nativeCurveEfforts(power.timing, [this.FTP_DURATION_SECONDS])[0]?.estimatedFtpWatts;

      return estimated ?? null;
    }

    return isValidPower(twentyMinutePower) ? estimatedFtpFromValue(twentyMinutePower) : null;
  }

  private static calculatePowerIntensityFactor(activity: ActivityInterface, power?: PowerIntervals | null): DataPowerIntensityFactor | null {
    const normalizedPower = this.resolveNormalizedPower(activity, true, power);
    const ftp = this.resolveFunctionalThresholdPower(activity);

    if (normalizedPower === null || ftp === null) {
      return null;
    }

    // IF may be generated even when imported TSS bypasses calculated TSS selection.
    // Keep its displayed denominator consistent with the calibration actually used.
    this.persistCalibratedFunctionalThresholdPower(activity);

    return new DataPowerIntensityFactor(this.round(normalizedPower / ftp, this.INTENSITY_FACTOR_DECIMALS));
  }

  private static toPositiveFiniteNumber(value: number | null | undefined): number | null {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
  }

  private static getTssOverrideValue(
    activity: ActivityInterface,
    key: keyof ActivityParsingTssOverridesOptions
  ): number | null {
    return this.toPositiveFiniteNumber(activity.parseOptions?.tss?.overrides?.[key]);
  }

  private static getZoneFiveLowerLimit(activity: ActivityInterface, zoneType: string): number | null {
    const zone = activity.intensityZones.find(intensityZone => intensityZone.type === zoneType);
    return this.toPositiveFiniteNumber(zone?.zone5LowerLimit);
  }

  private static getStreamSamplesByDuration(
    activity: ActivityInterface,
    streamType: string, inspect = false
  ): Array<{ duration: number; value: number }> {
    if (!this.hasScoringStream(activity, streamType, inspect)) {
      return [];
    }

    return measurementSamplesByDuration(activity, streamType);
  }

  /** Inspection uses attached original recordings without initializing a display grid. */
  private static hasScoringStream(activity: ActivityInterface, type: string, inspect: boolean): boolean {
    return inspect ? activity.getAllStreams().some(stream => stream.type === type) : activity.hasStreamData(type);
  }

  private static resolveNormalizedPower(activity: ActivityInterface, persist = true, power?: PowerIntervals | null, inspect = false): number | null {
    const existing = this.getFiniteStatValue(activity, DataPowerNormalized.type);

    if (existing !== null && (existing > 0 || existing === 0 && this.isCalculatedNormalizedPower(activity))) return existing;

    if (!this.hasScoringStream(activity, DataPower.type, inspect)) return null;
    const analysis = power ?? powerIntervals(activity, undefined, undefined, inspect ? { readOnly: true } : undefined);
    const normalization = normalizeIntervals(analysis.timing.intervals, analysis.timerStops), computed = normalization.value;

    if (computed === null || !Number.isFinite(computed)) return null;

    if (persist) {
      this.setCalculatedNormalizedPower(activity, computed);
      recordNormalizedPowerEvidence(activity, analysis, normalization);
      const inherited = normalization.tailWindows ? inheritedTimerStops(analysis.timing.sourceTiming, analysis.bounds).sort((a, b) => a - b) : [];

      recordRollingTails(activity, 'power', normalization.tailWindows ? unblockedRollingTails(normalization.tailWindows, inherited) : []);
    }

    return computed;
  }

  private static resolveFunctionalThresholdPower(activity: ActivityInterface): number | null {
    const override = this.getTssOverrideValue(activity, 'functionalThresholdPower');
    if (override !== null) {
      return override;
    }

    return this.toPositiveFiniteNumber(fileFunctionalThresholdPower.get(activity));
  }

  private static persistCalibratedFunctionalThresholdPower(activity: ActivityInterface): void {
    const calibratedFtp = this.resolveFunctionalThresholdPower(activity);
    if (calibratedFtp === null) {
      return;
    }

    const currentFtp = this.toPositiveFiniteNumber(this.getFiniteStatValue(activity, DataFTP.type));

    if (currentFtp !== calibratedFtp && (!isEditingRecalculation(activity) || !activity.getStat(DataFTP.type))) {
      activity.addStat(new DataFTP(calibratedFtp));
    }
  }

  private static resolveLactateThresholdHr(activity: ActivityInterface): number | null {
    const override = this.getTssOverrideValue(activity, 'lactateThresholdHR');
    if (override !== null) {
      return override;
    }
    return fileHeartRateCalibration.get(activity)?.lactateThresholdHR ?? null;
  }

  private static resolveMaxHeartRate(activity: ActivityInterface): number | null {
    const override = this.getTssOverrideValue(activity, 'maxHeartRate');
    if (override !== null) {
      return override;
    }

    const setting = this.toPositiveFiniteNumber(this.getFiniteStatValue(activity, DataMaxHRSetting.type));
    if (setting !== null) {
      return setting;
    }

    return fileHeartRateCalibration.get(activity)?.maxHeartRate ?? null;
  }

  private static resolveRestingHeartRate(activity: ActivityInterface): number | null {
    return this.getTssOverrideValue(activity, 'restingHeartRate') ?? fileHeartRateCalibration.get(activity)?.restingHeartRate ?? null;
  }

  private static resolveGender(activity: ActivityInterface): string | undefined {
    const value = activity.getStat(DataGender.type)?.getValue();
    return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
  }

  private static resolveFunctionalThresholdPace(activity: ActivityInterface): number | null {
    return nativeRunningPaceThreshold(activity);
  }

  private static resolveSwimSpeed(activity: ActivityInterface, nativeAverage?: number | null, inspect = false): number | null {
    const averageSpeed = this.toPositiveFiniteNumber(this.getFiniteStatValue(activity, DataSpeedAvg.type));

    if (averageSpeed !== null && !isGeneratedStat(activity, DataSpeedAvg.type)) return averageSpeed;

    if (nativeAverage !== undefined) return this.toPositiveFiniteNumber(nativeAverage);
    const swim = nativeSpeedRecording(activity);

    if (swim) return this.toPositiveFiniteNumber(nativeSpeedSummary(swim).average);

    if (averageSpeed !== null) return averageSpeed;

    const speedSamples = this.getStreamSamplesByDuration(activity, DataSpeed.type, inspect);

    if (!speedSamples.length) {
      return null;
    }

    const averageFromStream = speedSamples.reduce((sum, sample) => sum + sample.value, 0) / speedSamples.length;
    return this.toPositiveFiniteNumber(averageFromStream);
  }

  private static resolveThresholdSwimSpeed(activity: ActivityInterface): number | null {
    const thresholdOverride = this.getTssOverrideValue(activity, 'thresholdSwimSpeed');
    if (thresholdOverride !== null) {
      return thresholdOverride;
    }

    const legacyOverride = this.getTssOverrideValue(activity, 'refSwimSpeed');
    if (legacyOverride !== null) {
      return legacyOverride;
    }

    const fromSwimPaceZones = this.getZoneFiveLowerLimit(activity, DataSwimPace.type);
    if (fromSwimPaceZones !== null) {
      const convertedSpeed = this.toPositiveFiniteNumber(convertSwimPaceToSpeed(fromSwimPaceZones));
      if (convertedSpeed !== null) {
        return convertedSpeed;
      }
    }

    const fromSpeedZones = this.getZoneFiveLowerLimit(activity, DataSpeed.type);
    if (fromSpeedZones !== null) {
      return fromSpeedZones;
    }

    // Workout speed is not an independent threshold: using it here forces IF=1.
    return null;
  }

  private static resolveMetThreshold(activity: ActivityInterface): number {
    return this.getTssOverrideValue(activity, 'thresholdMet') ?? 10;
  }

  private static calculatedTssCandidate(result: TssCalculationResult | null): TssCandidate {
    return { result, reason: result === null ? 'calculation-unavailable' : null };
  }

  private static usesComputedNormalizedPower(activity: ActivityInterface): boolean {
    return this.toPositiveFiniteNumber(this.getFiniteStatValue(activity, DataPowerNormalized.type)) === null || this.isCalculatedNormalizedPower(activity);
  }

  private static calculatePowerTss(activity: ActivityInterface,
    ftp = this.resolveFunctionalThresholdPower(activity), persist = true, power?: PowerIntervals | null, inspect = false): TssCandidate & { estimated?: boolean; powerCoverage?: NonNullable<ActivityRecordingJSON['trainingStressScoreStatus']>['powerCoverage'] } {
    if (ftp === null) {
      return { result: null, reason: 'missing-power-inputs' };
    }

    const computed = this.usesComputedNormalizedPower(activity);
    const inspection = inspect ? { readOnly: true } : undefined;
    const analysis = computed ? power ?? (this.hasScoringStream(activity, DataPower.type, inspect) ? powerIntervals(activity, undefined, undefined, inspection) : null) : null;
    const normalizedPower = this.resolveNormalizedPower(activity, persist, analysis, inspect);

    if (normalizedPower === null) return { result: null, reason: 'missing-power-inputs' };
    const supported = computed ? analysis ?? powerIntervals(activity, undefined, undefined, inspection) : null;
    const scoring = supported ? resolvedScoringTiming(activity, supported.timing.activeDurationMs) : { seconds: resolvedScoringDuration(activity) };

    if (!(scoring.seconds > 0)) return { result: null, reason: 'missing-power-inputs' };

    if (supported && !meetsCoverageRequirement(supported.coveredDurationMs, supported.timing.activeDurationMs,
      scoring, this.MINIMUM_COMPUTED_POWER_TSS_COVERAGE_PERCENT)) return { result: null, reason: 'calculation-unavailable' };
    const estimated = !!supported && !meetsCoverageRequirement(supported.coveredDurationMs, supported.timing.activeDurationMs, scoring, 100);

    const candidate = this.calculatedTssCandidate(TssCalculator.calculatePowerTss({
      totalDurationWithoutPauses: scoring.seconds,
      functionalThresholdPower: ftp,
      normalizedPower,
      samples: []
    }));

    return { ...candidate, estimated, ...(candidate.result && !estimated && { powerCoverage: computed ? 'supported-measurement' : 'reported-normalized-power' }) };
  }

  private static getHrTssSamples(activity: ActivityInterface, heart?: HeartRateRecording | null, inspect = false): Array<{ duration: number; hr: number }> {
    const recording = heart === undefined && nativeHeartRateStream(activity) ? heartRateRecording(activity, false) : heart;

    if (recording?.native) return heartRateScoringSamples(recording);

    return legacyHeartRateScoringSamples(activity, inspect);
  }

  private static calculateHrTss(activity: ActivityInterface, durationSeconds: number,
    samples: Array<{ duration: number; hr: number }>, calibration?: TrainingStressScoreCalibration): TssCalculationResult | null {
    const maxHeartRate = calibration?.maxHeartRate ?? this.resolveMaxHeartRate(activity);
    if (maxHeartRate === null) {
      return null;
    }

    const lactateThresholdHR = calibration?.lactateThresholdHR ?? this.resolveLactateThresholdHr(activity);
    const restingHeartRate = calibration?.restingHeartRate ?? this.resolveRestingHeartRate(activity);
    const gender = this.resolveGender(activity);

    if (!samples.length) {
      return null;
    }

    return TssCalculator.calculateHrTss({
      totalDurationWithoutPauses: durationSeconds,
      lactateThresholdHR: lactateThresholdHR ?? undefined,
      maxHeartRate,
      restingHeartRate: restingHeartRate ?? undefined,
      gender,
      samples
    });
  }

  private static calculatePaceTss(activity: ActivityInterface,
    functionalThresholdPace = this.resolveFunctionalThresholdPace(activity), speedTiming?: NativeMeasurementTiming, inspect = false): TssCandidate {
    if (functionalThresholdPace === null) return { result: null, reason: 'missing-pace-inputs' };

    return nativeRunningPaceCandidate(activity, functionalThresholdPace, speedTiming, inspect);
  }

  private static calculateSwimPaceTss(activity: ActivityInterface, thresholdSwimSpeed: number | null, nativeAverage?: number | null, durationSeconds?: number, inspect = false): TssCandidate {
    if (thresholdSwimSpeed === null) {
      return { result: null, reason: 'missing-swim-threshold' };
    }

    const swimSpeed = this.resolveSwimSpeed(activity, nativeAverage, inspect);
    durationSeconds ??= resolvedScoringDuration(activity);

    if (swimSpeed === null || !(durationSeconds > 0)) {
      return { result: null, reason: 'missing-pace-inputs' };
    }

    return this.calculatedTssCandidate(TssCalculator.calculateSwimTss({
      totalDurationWithoutPauses: durationSeconds,
      swimSpeed,
      thresholdSwimSpeed,
      samples: []
    }));
  }

  private static calculateMetTss(activity: ActivityInterface, durationSeconds: number, bodyMassKg?: number): TssCandidate {
    if (durationSeconds <= 0) {
      return { result: null, reason: 'missing-met-inputs' };
    }

    let metScore = this.getTssOverrideValue(activity, 'metScore');
    if (metScore === null) {
      const energy = this.toPositiveFiniteNumber(this.getFiniteStatValue(activity, DataEnergy.type));
      const weight = this.toPositiveFiniteNumber(this.getFiniteStatValue(activity, DataWeight.type))
        ?? this.toPositiveFiniteNumber(bodyMassKg);
      if (energy === null || weight === null) {
        return { result: null, reason: 'missing-met-inputs' };
      }
      metScore = this.toPositiveFiniteNumber(TssCalculator.estimateMetScore(energy, weight, durationSeconds));
    }
    if (metScore === null) {
      return { result: null, reason: 'calculation-unavailable' };
    }

    return this.calculatedTssCandidate(TssCalculator.calculateMetTss({
      totalDurationWithoutPauses: durationSeconds,
      metScore,
      thresholdMet: this.resolveMetThreshold(activity),
      samples: []
    }));
  }

  private static supportsPaceTss(activity: ActivityInterface): boolean {
    return supportsRunningPaceTrainingStressScore(activity.type);
  }

  /**
   * Compute all requested policies once from currently available parsed inputs.
   * Explicit recalculation replaces the cached evaluation; known calculated scores
   * are never promoted to imported scores. Results contain no raw HR calibration.
   * Swimming Automatic prefers independent swim pace, then HR and MET, and excludes calculated power.
   * Other sports prefer usable power over HR, including walking and hiking.
   * Every sport eligible for calculated load can use threshold-HR when resting or maximum HR is missing.
   * Swimming without an independent threshold skips swim pace, even when heuristic
   * fallbacks are enabled, and reports `missing-swim-threshold` when needed.
   * HR integration excludes explicit timer pauses and invalid readings, and requires observed interval coverage.
   * Explicit reevaluation refreshes calculated NP; device-supplied NP and cached getter results retain priority.
   * Computed normalized power requires complete windows of recorded observations; importer padding adds no coverage.
   * Running pace uses grade cost, full eligible duration and complete rolling windows retaining recorded zeros.
   * Missing input reasons describe unresolved prerequisites. Once those inputs resolve, a calculator
   * rejection reports `calculation-unavailable`, including unusable rolling coverage or existing range checks.
   */
  public static evaluateTrainingStressScore(activity: ActivityInterface): TrainingStressScoreEvaluations {
    const timerSupport = prepareTimerCalculation(activity);
    const { evaluations } = this.evaluateTrainingStressScoreFromCurrentInputs(activity, 'refresh');
    recordTimerCalculation(activity, timerSupport);

    return evaluations;
  }

  /** Resolve the independent HR tuple and the available threshold fallback together. */
  private static resolveHrScoringCalibration(activity: ActivityInterface, eligible: boolean, calibration?: TrainingStressScoreCalibration) {
    const fileCalibration = fileHeartRateCalibration.get(activity);
    const overrides = activity.parseOptions?.tss?.overrides;
    const calibrationKeys = ['maxHeartRate', 'restingHeartRate', 'lactateThresholdHR'] as const;
    const hasCalibrationOverride = calibrationKeys.some(key => overrides?.[key] !== undefined);
    const validOverrides = calibrationKeys.every(key => overrides?.[key] === undefined ||
      this.toPositiveFiniteNumber(overrides[key]) !== null);
    const completeOverride = validOverrides && calibrationKeys.every(key => overrides?.[key] !== undefined);
    const max = this.resolveMaxHeartRate(activity);
    const rest = this.resolveRestingHeartRate(activity);
    const threshold = this.resolveLactateThresholdHr(activity);
    // Invalid explicit overrides must not silently fall back to file values for
    // either HR algorithm. Only a complete valid override can replace rejected file calibration.
    let hrReason: TrainingStressScoreReason | null = !validOverrides ? 'invalid-hr-calibration'
      : !completeOverride && fileCalibration?.reason ? fileCalibration.reason
        : max === null || rest === null || threshold === null ? 'missing-hr-calibration'
          : !(0 < rest && rest < threshold && threshold < max) ? 'invalid-hr-calibration' : null;
    const partialCalibrationValid = validOverrides && (!fileCalibration?.reason || completeOverride) &&
      threshold !== null && threshold > 0 && (max === null || threshold < max) && (rest === null || rest < threshold);
    let fallbackThreshold: number | null = null;
    if (eligible && (max === null || rest === null)) {
      if (partialCalibrationValid) fallbackThreshold = threshold;
      else if (!hasCalibrationOverride) fallbackThreshold = fileCalibration?.thresholdFallbackHR ?? null;
    }
    // Keep one coherent tuple. Consumer rest/max never complete a partial file tuple,
    // and merely supplying them does not change the legacy formula selection.
    const fileBanister = !hrReason && fallbackThreshold === null
      ? { restingHeartRate: rest!, lactateThresholdHR: threshold!, maxHeartRate: max! } : undefined;
    const thresholdHR = fallbackThreshold ?? fileBanister?.lactateThresholdHR ?? (eligible ? calibration?.lactateThresholdHR : undefined) ?? null;
    const requestedAlgorithm = calibration?.hrAlgorithm;
    const banister = fileBanister ?? (eligible && requestedAlgorithm && calibration && isValidTrainingStressScoreHrCalibration(calibration)
      ? calibration : undefined);
    const hasHrCalibration = !!banister || thresholdHR !== null;
    if (hasHrCalibration) hrReason = null;

    return { hrReason, hasHrCalibration, fileBanister, thresholdHR, requestedAlgorithm, banister };
  }

  private static evaluateTrainingStressScoreFromCurrentInputs(activity: ActivityInterface, mode: 'generate' | 'refresh' | 'read' | 'inspect',
    calibration?: TrainingStressScoreCalibration, powerIntervalsForActivity?: PowerIntervals | null, heart?: HeartRateRecording | null, nativeSwimAverage?: number | null, support?: { speedTiming?: NativeMeasurementTiming; movement?: Pick<NativeMovementGeneration, 'retainedTypes' | 'rateSupported'> }) {
    const inspect = mode === 'inspect', publish = !inspect && !calibration;

    const walking = [
      ActivityTypes.Walking,
      ActivityTypes.IndoorWalking,
      ActivityTypes.NordicWalking,
      ActivityTypes.SpeedWalking,
      ActivityTypes.Hiking,
      ActivityTypes.Trekking
    ].includes(activity.type);

    const imported = this.importedTrainingStressScoreEvaluations(activity);

    if (imported) {
      if (publish) {
        recordScoringEvaluation(activity, undefined, mode === 'generate' ? null : undefined);
        trainingStressScoreEvaluations.set(activity, imported);
      }

      return { evaluations: imported, paceEvidence: undefined };
    }

    if (mode === 'refresh') {
      const invalidated = this.invalidateCalculatedPower(activity);
      // These remain useful activity statistics even when this sport or its
      // calibration is ineligible for power TSS. Refresh only removed outputs.

      const refreshNp = invalidated.normalizedPower || hasPendingRecordingChange(activity, DataPowerNormalized.type) && !activity.getStat(DataPowerNormalized.type);
      const refreshIf = invalidated.intensityFactor || hasPendingRecordingChange(activity, DataPowerIntensityFactor.type) && !activity.getStat(DataPowerIntensityFactor.type);

      if ((refreshNp || refreshIf) && activity.hasStreamData(DataPower.type)) powerIntervalsForActivity ??= powerIntervals(activity);

      if (refreshNp) this.resolveNormalizedPower(activity, true, powerIntervalsForActivity);

      if (refreshIf) {
        const factor = this.calculatePowerIntensityFactor(activity, powerIntervalsForActivity);

        if (factor) addGeneratedStat(activity, factor);
      }
    }

    const eligible = supportsCalculatedTrainingStressScore(activity.type);
    const swimming = ActivityTypesHelper.getActivityGroupForActivityType(activity.type) === ActivityTypeGroups.SwimmingGroup;
    const hrCalibration = this.resolveHrScoringCalibration(activity, eligible, calibration);
    const { hasHrCalibration, fileBanister, thresholdHR, requestedAlgorithm, banister } = hrCalibration;
    let hrReason: TrainingStressScoreReason | null = hrCalibration.hrReason;
    const hrSamples = hasHrCalibration ? this.getHrTssSamples(activity, heart, inspect) : [];

    if (!hrReason && !hrSamples.length) hrReason = 'missing-hr-samples';

    const persistNormalizedPower = !inspect && (mode !== 'read' || !calibration && !activity.getStat(DataPowerNormalized.type));

    const retainedMethod = !calibration && eligible ? detachedTrainingStressMethod(activity, support?.movement, inspect) : undefined;

    const powerCandidate = eligible && !swimming && retainedMethod !== TrainingStressScoreMethod.POWER ? this.calculatePowerTss(activity,
      this.resolveFunctionalThresholdPower(activity) ?? calibration?.functionalThresholdPower ?? null, persistNormalizedPower, powerIntervalsForActivity, inspect) : null;

    const retained: TssCalculationResult | undefined = retainedMethod ? { calculationMethod: retainedMethod, trainingStressScore: activity.getStat<number>(DataTrainingStressScore.type)!.getValue() } : undefined;
    const power = !swimming && retained?.calculationMethod === TrainingStressScoreMethod.POWER ? retained : powerCandidate?.result ?? null;
    let scoring: ScoringDuration | undefined;

    // These candidates share the current scoring duration. Native rolling
    // candidates still compare coverage on their own prepared recording clock.
    const scoringTiming = () => scoring ??= resolvedScoringTiming(activity);

    const calculateHr = (algorithm: 'BANISTER' | 'THRESHOLD'): TssCalculationResult | null => {
      if (!eligible || hrReason) return null;

      return algorithm === 'BANISTER' ? banister ? this.calculateHrTss(activity, scoringTiming().seconds, hrSamples, banister) : null
        : thresholdHR === null ? null : TssCalculator.calculateThresholdHrTss({
          totalDurationWithoutPauses: scoringTiming().seconds,
          lactateThresholdHR: thresholdHR, samples: hrSamples });
    };
    const primaryAlgorithm = requestedAlgorithm ?? (fileBanister ? 'BANISTER' : 'THRESHOLD');
    let hr = calculateHr(primaryAlgorithm);
    // An explicit choice may fall back to the other usable HR formula before the sport's ordinary methods.
    const formulaFallback = !!requestedAlgorithm && !hr;
    if (formulaFallback) hr = calculateHr(primaryAlgorithm === 'BANISTER' ? 'THRESHOLD' : 'BANISTER');
    const hrFormulaReasons: TrainingStressScoreReason[] = formulaFallback ? ['requested-hr-algorithm-unavailable'] : [];

    if (retained?.calculationMethod === TrainingStressScoreMethod.HR) hr = retained;
    // Both pace preferences need a candidate even when power or HR wins Automatic.
    // Missing thresholds return before traversing speed/grade samples.
    const running = this.supportsPaceTss(activity);
    const needsPace = eligible && !walking && (swimming || running);
    const swimThreshold = needsPace && swimming
      ? this.resolveThresholdSwimSpeed(activity) ?? calibration?.thresholdSwimSpeed ?? null : null;

    const paceCandidate = needsPace && retainedMethod !== TrainingStressScoreMethod.PACE ? swimming
      ? this.calculateSwimPaceTss(activity, swimThreshold, nativeSwimAverage, scoringTiming().seconds, inspect) : running ? this.calculatePaceTss(activity,
        this.resolveFunctionalThresholdPace(activity) ?? calibration?.thresholdRunningSpeed ?? null, support?.speedTiming, inspect) : null : null;

    const pace = running && retained?.calculationMethod === TrainingStressScoreMethod.PACE ? retained : paceCandidate?.result ?? null;
    const metCandidate = eligible ? this.calculateMetTss(activity, scoringTiming().seconds, calibration?.bodyMassKg) : null;
    const met = metCandidate?.result ?? null;
    const automatic = swimming ? pace ?? hr ?? met : power ?? hr ?? pace ?? met;
    const automaticReasons: TrainingStressScoreReason[] = [];
    if (!eligible) automaticReasons.push('unsupported-sport');
    else if (swimming) {
      if (!pace) automaticReasons.push(paceCandidate?.reason ?? 'missing-swim-threshold');
      if (!pace && !hr) automaticReasons.push(hrReason ?? 'calculation-unavailable');
      if (!automatic) automaticReasons.push(metCandidate?.reason ?? 'missing-met-inputs');
    } else {
      if (!power) automaticReasons.push(powerCandidate?.reason ?? 'missing-power-inputs');
      if (!power && !hr) automaticReasons.push(hrReason ?? 'calculation-unavailable');
      if (!power && !hr && !walking && !pace &&
        this.supportsPaceTss(activity)) {
        automaticReasons.push(paceCandidate?.reason ?? 'missing-pace-inputs');
      }
      if (!automatic) automaticReasons.push(metCandidate?.reason ?? 'missing-met-inputs');
    }

    const estimatedPower = powerCandidate?.estimated ?? false;

    const resolve = (preference: TrainingStressScorePreference): TrainingStressScoreEvaluation => {
      const preferred = preference === 'HR' ? hr : preference === 'MET' ? met
        : preference === 'SWIM_PACE' ? swimming ? pace : null
          : preference === 'RUNNING_PACE' ? running ? pace : null : automatic;
      const result = preferred ?? automatic;
      const reasons = preference === 'AUTOMATIC' ? automaticReasons : preferred ? [] :
        [...new Set<TrainingStressScoreReason>([
          preference === 'HR' ? hrReason ?? 'calculation-unavailable'
            : preference === 'SWIM_PACE' ? swimming ? paceCandidate?.reason ?? 'calculation-unavailable' : 'unsupported-sport'
              : preference === 'RUNNING_PACE' ? running ? paceCandidate?.reason ?? 'missing-pace-inputs' : 'unsupported-sport'
              : metCandidate?.reason ?? 'missing-met-inputs', ...automaticReasons
        ])];

      if (result && result === retained) {
        const reason: TrainingStressScoreReason = result.calculationMethod === TrainingStressScoreMethod.POWER ? 'missing-power-inputs' :
          result.calculationMethod === TrainingStressScoreMethod.HR ? 'missing-hr-samples' : 'missing-pace-inputs';

        const known = generatedTrainingStressStatus(activity);

        const evaluation: TrainingStressScoreEvaluation = { preference, score: result.trainingStressScore, method: result.calculationMethod,
          estimated: known?.estimated ?? false, provenance: 'calculated', reasons: [...new Set([...reasons, reason])] };

        if (known?.method === TrainingStressScoreMethod.HR) evaluation.hrAlgorithm = known.estimated ? 'THRESHOLD' : 'BANISTER';

        return evaluation;
      }

      return { preference, score: result ? this.round(result.trainingStressScore, this.TRAINING_STRESS_SCORE_DECIMALS) : null,
        method: result?.calculationMethod ?? null,
        ...(result?.hrAlgorithm ? { hrAlgorithm: result.hrAlgorithm } : {}),
        estimated: result?.calculationMethod === TrainingStressScoreMethod.MET || result?.hrAlgorithm === 'THRESHOLD' ||
          (result?.calculationMethod === TrainingStressScoreMethod.POWER && estimatedPower),
        provenance: result ? 'calculated' : null,
        reasons: [...new Set<TrainingStressScoreReason>([...reasons,
          ...(result?.hrAlgorithm || preference === 'HR' || !automatic ? hrFormulaReasons : []),
          ...(result?.hrAlgorithm === 'THRESHOLD' ? ['threshold-hr-fallback' as const] : [])])] };
    };
    const result: TrainingStressScoreEvaluations = { version: 1,
      automatic: resolve('AUTOMATIC'), hr: resolve('HR'), met: resolve('MET'), swimPace: resolve('SWIM_PACE'),
      runningPace: resolve('RUNNING_PACE') };

    if (publish) {
      if (automatic !== retained && automatic?.calculationMethod === TrainingStressScoreMethod.POWER) {
        if (mode !== 'read') this.persistCalibratedFunctionalThresholdPower(activity);
        this.updatePowerOutputsFromPowerTss(activity, automatic, mode === 'read');
      }

      recordPacePolicy(activity);
      const duration = scoringTiming();

      recordScoringEvaluation(activity, duration, mode === 'generate' ? result.automatic.provenance === 'calculated' ? duration : null : undefined);
      trainingStressScoreEvaluations.set(activity, result);
    }

    return { evaluations: result, retainedScore: !!retained && automatic === retained,
      powerCoverage: automatic && automatic === powerCandidate?.result ? powerCandidate.powerCoverage : undefined,
      paceEvidence: automatic !== retained && automatic?.calculationMethod === TrainingStressScoreMethod.PACE ? paceCandidate?.paceEvidence : undefined };
  }

  /** Independent imported scores can be read without committing any calculation state. */
  private static importedTrainingStressScoreEvaluations(activity: ActivityInterface, cached?: TrainingStressScoreEvaluations | null): TrainingStressScoreEvaluations | undefined {
    const score = importedTrainingStressScore(activity);

    if (score === undefined) return undefined;

    if (cached?.automatic.provenance === 'imported' && cached.automatic.score === score) return cached;

    const imported = (preference: TrainingStressScorePreference): TrainingStressScoreEvaluation => ({
      preference, score, method: TrainingStressScoreMethod.IMPORTED, estimated: false, provenance: 'imported', reasons: ['imported-score']
    });

    return { version: 1, automatic: imported('AUTOMATIC'), hr: imported('HR'), met: imported('MET'), swimPace: imported('SWIM_PACE'), runningPace: imported('RUNNING_PACE') };
  }

  private static unavailableTrainingStressScoreEvaluations(activity: ActivityInterface): TrainingStressScoreEvaluations {
    const imported = this.importedTrainingStressScoreEvaluations(activity);

    if (imported) return imported;
    const unavailable = (preference: TrainingStressScorePreference): TrainingStressScoreEvaluation => ({ preference, score: null, method: null, estimated: false, provenance: null, reasons: ['calculation-unavailable'] });

    return { version: 1, automatic: unavailable('AUTOMATIC'), hr: unavailable('HR'), met: unavailable('MET'), swimPace: unavailable('SWIM_PACE'), runningPace: unavailable('RUNNING_PACE') };
  }

  /** A pending timer change cannot reuse a committed score or normalized
   * power from its previous support. Keep the cache available for an undo. */
  private static pendingTimerEvaluation(activity: ActivityInterface): TrainingStressScoreEvaluations | undefined {
    return hasPendingTimerSupport(activity) || hasPendingScoringEvaluation(activity) ? this.unavailableTrainingStressScoreEvaluations(activity) : undefined;
  }

  /** Read cached parse-time evaluations. Power requires independent file FTP or an explicit override;
   * per-activity FTP estimates and JSON-restored FTP stats are not calibration. */
  public static getTrainingStressScoreEvaluations(activity: ActivityInterface): TrainingStressScoreEvaluations {
    const utilities = this ?? ActivityUtilities;

    return utilities.readTrainingStressScoreEvaluations(activity);
  }

  /** A diagnostic follows the same cache and pending-state decisions without publication. */
  private static readTrainingStressScoreEvaluations(activity: ActivityInterface, inspection?: ScoringInspection): TrainingStressScoreEvaluations {
    const cached = trainingStressScoreEvaluations.get(activity);
    const editing = isActivityEditPending(activity);
    const imported = this.importedTrainingStressScoreEvaluations(activity, cached);

    if (imported) {
      // Current imported authority supplies this view without retiring a prior
      // evaluation. Actual summary and input edits govern its lifetime.
      if (inspection) inspection.source = 'imported';
      else if (!editing && imported !== cached && (!cached || cached.automatic.provenance === 'imported')) {
        recordScoringEvaluation(activity);
        trainingStressScoreEvaluations.set(activity, imported);
      }

      return imported;
    }

    if (cached && cached.automatic.provenance !== 'imported' && (editing || !pendingPacePolicy(activity))) {
      const pending = !editing ? this.pendingTimerEvaluation(activity) : undefined;

      if (inspection) inspection.source = pending ? 'unavailable' : 'cached';

      return pending ?? cached;
    }

    if (editing || hasStaleCalculations(activity)) {
      if (inspection) inspection.source = 'unavailable';

      return this.unavailableTrainingStressScoreEvaluations(activity);
    }

    if (inspection) {
      inspection.source = 'current';

      return this.evaluateTrainingStressScoreFromCurrentInputs(activity, 'inspect', undefined, inspection.prepared?.power, undefined, undefined, inspection.prepared).evaluations;
    }

    // A first evaluation may populate missing power outputs. The shared
    // evaluator keeps every retained statistic and never refreshes it here.
    const { evaluations } = this.evaluateTrainingStressScoreFromCurrentInputs(activity, 'read');
    recordTimerEvaluationSupport(activity);

    return evaluations;
  }

  private static inspectTrainingStressScore(activity: ActivityInterface, prepared?: ScoringDiagnosticPreparation) {
    const inspection: ScoringInspection = { source: 'unavailable', prepared };
    const evaluations = this.readTrainingStressScoreEvaluations(activity, inspection);
    const eligible = supportsCalculatedTrainingStressScore(activity.type);
    const swimming = ActivityTypesHelper.getActivityGroupForActivityType(activity.type) === ActivityTypeGroups.SwimmingGroup;
    const power = eligible && !swimming, running = eligible && this.supportsPaceTss(activity), swim = eligible && swimming;
    const hr = this.resolveHrScoringCalibration(activity, eligible);

    const calibration: ScoringCalibrationAvailability = {
      powerThreshold: power ? this.resolveFunctionalThresholdPower(activity) !== null : null,
      thresholdHeartRate: eligible ? hr.thresholdHR !== null : null,
      banisterHeartRate: eligible ? !!hr.banister : null,
      heartRateReason: eligible ? hr.hrReason : null,
      runningThreshold: running ? this.resolveFunctionalThresholdPace(activity) !== null : null,
      swimThreshold: swim ? this.resolveThresholdSwimSpeed(activity) !== null : null,
      metBodyMass: eligible ? this.toPositiveFiniteNumber(this.getFiniteStatValue(activity, DataWeight.type)) !== null : null,
      metThresholdOverride: eligible ? this.getTssOverrideValue(activity, 'thresholdMet') !== null : null
    };

    return { evaluations, source: inspection.source, calibration, computedPower: power && this.usesComputedNormalizedPower(activity),
      minimumPowerCoveragePercent: this.MINIMUM_COMPUTED_POWER_TSS_COVERAGE_PERCENT };
  }

  /** Evaluate independent consumer calibration without changing recorded statistics,
   * parse options, streams or cached file-only evaluations. Imported scores always win;
   * valid file calibration precedes consumer inputs. LTHR alone uses the threshold-HR
   * estimate unless Banister is explicitly requested with a complete consumer tuple.
   * Explicit HR formula selection prefers valid applicable file calibration without mixing sources.
   * Initialize ordinary evaluations first while parsed inputs
   * are available. Missing inputs retain the sport's ordinary fallback order.
   */
  public static evaluateTrainingStressScoreWithCalibration(
    activity: ActivityInterface, calibration: TrainingStressScoreCalibration,
  ): TrainingStressScoreEvaluations {
    if (Object.entries(calibration).some(([key, value]) => value !== undefined && (key === 'hrAlgorithm'
      ? value !== 'BANISTER' && value !== 'THRESHOLD'
      : typeof value !== 'number' || !Number.isFinite(value) || value <= 0))) {
      throw new Error('Training stress calibration requires positive finite canonical values.');
    }

    const utilities = this ?? ActivityUtilities;
    const cached = trainingStressScoreEvaluations.get(activity);

    if (cached === undefined) throw new Error('Initialize Training stress evaluations before applying calibration.');
    // Most consumers have no saved fallbacks. Reuse their file-only result rather
    // than traversing HR/power samples a second time for the same inputs.

    const imported = utilities.importedTrainingStressScoreEvaluations(activity, cached);

    if (imported) return imported;
    const pending = utilities.pendingTimerEvaluation(activity);

    if (pending) return pending;

    if (cached && cached.automatic.provenance !== 'imported' && !pendingPacePolicy(activity) && Object.values(calibration).every(value => value === undefined)) return cached;

    return utilities.evaluateTrainingStressScoreFromCurrentInputs(activity, 'read', calibration).evaluations;
  }

  /** Evaluate a consumer's independent CSS (metres/second) using cached parse-time
   * candidates. Does not change activity statistics, parse options or cached evaluations.
   * Call the ordinary getter first, while parsed inputs are available, to initialize its cache.
   * Swimming Automatic and explicit swim pace prefer CSS, then calibrated HR and MET; power is ineligible.
   */
  public static evaluateTrainingStressScoreWithSwimThreshold(
    activity: ActivityInterface, thresholdSwimSpeed: number,
  ): TrainingStressScoreEvaluations {
    if (!Number.isFinite(thresholdSwimSpeed) || thresholdSwimSpeed <= 0 ||
      ActivityTypesHelper.getActivityGroupForActivityType(activity.type) !== ActivityTypeGroups.SwimmingGroup) {
      throw new Error('CSS requires a swimming activity and a positive finite speed in metres/second.');
    }

    const utilities = this ?? ActivityUtilities;
    const previous = trainingStressScoreEvaluations.get(activity);

    if (previous === undefined) throw new Error('Initialize Training stress evaluations before applying CSS.');
    const imported = utilities.importedTrainingStressScoreEvaluations(activity, previous);

    if (imported) return imported;
    const pending = utilities.pendingTimerEvaluation(activity);

    if (pending) return pending;
    const cached = previous && previous.automatic.provenance !== 'imported' ? previous : utilities.evaluateTrainingStressScoreFromCurrentInputs(activity, 'read', {}).evaluations;

    const candidate = utilities.calculateSwimPaceTss(activity, thresholdSwimSpeed);

    const pace: TrainingStressScoreEvaluation | null = candidate.result ? {
      preference: 'SWIM_PACE', score: utilities.round(candidate.result.trainingStressScore, utilities.TRAINING_STRESS_SCORE_DECIMALS),
      method: TrainingStressScoreMethod.SWIM_PACE, estimated: false, provenance: 'calculated', reasons: [],
    } : null;
    const hr = cached.hr.method === TrainingStressScoreMethod.HR ? cached.hr : null;
    const met = cached.met.method === TrainingStressScoreMethod.MET ? cached.met : null;
    const reasons: TrainingStressScoreReason[] = [];
    if (!pace) reasons.push(candidate.reason ?? 'calculation-unavailable');
    if (!pace && !hr) reasons.push(cached.hr.reasons[0] ?? 'calculation-unavailable');
    if (!pace && !hr && !met) reasons.push(cached.met.reasons[0] ?? 'missing-met-inputs');
    const automatic: TrainingStressScoreEvaluation = {
      ...(pace ?? hr ?? met ?? { score: null, method: null, estimated: false, provenance: null }),
      preference: 'AUTOMATIC', reasons: [...new Set([...reasons, ...(hr && !pace ? hr.reasons : [])])],
    };
    const preferred = (preference: TrainingStressScorePreference, result: TrainingStressScoreEvaluation | null,
      reason: TrainingStressScoreReason): TrainingStressScoreEvaluation => result
      ? { ...result, preference }
      : { ...automatic, preference, reasons: [...new Set([reason, ...automatic.reasons])] };
    return { version: 1, automatic,
      hr: preferred('HR', hr, cached.hr.reasons[0] ?? 'calculation-unavailable'),
      met: preferred('MET', met, cached.met.reasons[0] ?? 'missing-met-inputs'),
      swimPace: preferred('SWIM_PACE', pace, candidate.reason ?? 'calculation-unavailable') };
  }

  private static updatePowerOutputsFromPowerTss(
    activity: ActivityInterface,
    powerTss: Pick<TssCalculationResult, 'normalizedPower' | 'intensityFactor'>,
    missingOnly: boolean
  ): void {
    if (Number.isFinite(powerTss.normalizedPower) && !activity.getStat(DataPowerNormalized.type)) {
      this.setCalculatedNormalizedPower(activity, powerTss.normalizedPower as number);
    }

    const missingFactor = !activity.getStat(DataPowerIntensityFactor.type);

    const canWriteFactor = missingOnly ? missingFactor && activity.getStat(DataPowerNormalized.type)?.getValue() === powerTss.normalizedPower :
      missingFactor || isGeneratedStat(activity, DataPowerIntensityFactor.type);

    if (Number.isFinite(powerTss.intensityFactor) && canWriteFactor) {
      addGeneratedStat(activity, new DataPowerIntensityFactor(this.round(Number(powerTss.intensityFactor), this.INTENSITY_FACTOR_DECIMALS)));
    }
  }

  private static setTrainingStressScoreMethod(
    activity: ActivityInterface,
    method: TrainingStressScoreMethodType
  ): void {
    activity.addStat(new DataTrainingStressScoreMethod(method));
  }

  private static generateTrainingStressScore(activity: ActivityInterface, power: PowerIntervals | null, heart: HeartRateRecording | null, nativeSwimAverage?: number | null,
    support?: { speedTiming?: NativeMeasurementTiming; movement?: Pick<NativeMovementGeneration, 'retainedTypes' | 'rateSupported'> }): void {
    // A cached disposal read may describe the former recording. Reevaluate the
    // current inputs on generation; the evaluator preserves independent scores.
    const { evaluations, paceEvidence, retainedScore, powerCoverage } = this.evaluateTrainingStressScoreFromCurrentInputs(activity, 'generate', undefined, power, heart, nativeSwimAverage, support);
    const result = evaluations.automatic;

    if (retainedScore) {
      if (result.method === TrainingStressScoreMethod.PACE) recordPaceCalibration(activity);

      return;
    }
    // A failed recalculation must remove a previous calculated result, including its method.
    if (result.score === null || result.method === null) {
      activity.removeStat(DataTrainingStressScore.type);
      activity.removeStat(DataTrainingStressScoreMethod.type);
      return;
    }

    if (result.provenance !== 'imported' || !activity.getStat(DataTrainingStressScore.type)) activity.addStat(new DataTrainingStressScore(result.score));

    if (activity.getStat(DataTrainingStressScoreMethod.type)?.getValue() !== result.method) this.setTrainingStressScoreMethod(activity, result.method);

    if (result.provenance === 'calculated' && (result.method === TrainingStressScoreMethod.POWER || result.method === TrainingStressScoreMethod.HR && result.hrAlgorithm !== undefined))
      markGeneratedTrainingStressStatus(activity, { version: 1, method: result.method, score: result.score, estimated: result.estimated, hrAlgorithm: result.hrAlgorithm, powerCoverage });

    if (paceEvidence) {
      recordRollingTails(activity, 'pace', paceEvidence.windows, paceEvidence.inputs);
      recordPaceCalibration(activity);
    }
  }

  /**
   * Calculate Critical Power (CP) and W' (Anaerobic Work Capacity)
   * using the Monod & Scherrer 2-parameter model (Power vs 1/Time).
   *
   * @deprecated A single activity curve is not sufficient evidence of current
   * athlete capacity. Use `fitThreeDimensionalCapacityModel` with a dated,
   * same-activity-type history instead.
   * @param activity
   */
  public static calculateCriticalPowerAndWPrime(
    activity: StatsClassInterface
  ): { cp: DataCriticalPower; wPrime: DataWPrime } | null {
    const curveStat = activity.getStat(DataPowerCurve.type);
    if (!curveStat || !curveStat.getValue()) {
      return null;
    }

    const points = <DataPowerCurvePoint[]>(<unknown>curveStat.getValue());

    // Filter for durations between 3 minutes (180s) and 20 minutes (1200s)
    // This range is standard to avoid anaerobic dominance (<3m) and aerobic drift/fatigue (>20m)
    const dataset = points.filter(p => {
      const d = p.duration.getValue();
      return d >= 180 && d <= 1200;
    });

    if (dataset.length < 2) {
      return null; // Not enough data points
    }

    // Linear Regression: y = mx + c
    // y = Power
    // x = 1 / time
    // m = W' (Slope)
    // c = CP (Intercept)

    let sumX = 0;
    let sumY = 0;
    let sumXY = 0;
    let sumXX = 0;
    const n = dataset.length;

    dataset.forEach(p => {
      const t = p.duration.getValue();
      const P = p.power.getValue();

      const x = 1 / t;
      const y = P;

      sumX += x;
      sumY += y;
      sumXY += x * y;
      sumXX += x * x;
    });

    const slope = (n * sumXY - sumX * sumY) / (n * sumXX - sumX * sumX);
    const intercept = (sumY - slope * sumX) / n;

    // Validate results - CP and W' must be positive
    if (intercept <= 0 || slope <= 0) {
      return null;
    }

    return {
      cp: new DataCriticalPower(Math.round(intercept)),
      wPrime: new DataWPrime(Math.round(slope)) // W' is in Joules
    };
  }

  public static getIntensityZonesStatsAggregated(statClassInstances: StatsClassInterface[]): DataInterface[] {
    return ActivityUtilities.aggregateIntensityZoneStats(statClassInstances);
  }

  private static aggregateIntensityZoneStats(statClassInstances: StatsClassInterface[], scopedPower?: ReadonlyMap<string, number | undefined>,
    totalSupport?: EventTotalSupport, inspection?: EventAggregationInspection): DataInterface[] {
    return eventZoneDurationTypes.reduce((statsArray: DataInterface[], zone) => {
      const legacySum = () => statClassInstances.reduce((duration: number | null, statClassInstance) => {
        const durationStat = statClassInstance.getStat<number>(zone);

        if (durationStat) {
          duration = duration || 0;
          duration += durationStat.getValue();
        }

        return duration;
      }, null);

      let zoneDuration: number | null | undefined, contributors = 0;
      const power = scopedPower?.has(zone);

      if (power) zoneDuration = scopedPower?.get(zone);
      else if (scopedPower) {
        const exact = sumEventScalars(statClassInstances, statClassInstance => {
          const durationStat = statClassInstance.getStat<number>(zone);

          if (!durationStat) return null;
          contributors++;

          return durationStat.getValue();
        });

        zoneDuration = exact === undefined ? legacySum() : contributors ? exact : null;

        if (exact === undefined && inspection) contributors = statClassInstances.filter(instance => !!instance.getStat(zone)).length;
      } else zoneDuration = legacySum();

      const overlap = isNumber(zoneDuration) && !power && hasUncertainTotal(totalSupport, activity => activity.getStat<number>(zone)?.getValue());
      const resolved = isNumber(zoneDuration) && !overlap;

      if (inspection && !power) {
        const reason: EventAggregationReason | undefined = overlap ? 'unresolved-overlap' : !contributors ? 'missing-support' : !resolved ? 'unresolved-input' : undefined;

        inspection.field(zone, resolved ? zoneDuration ?? null : null, ['sum'], null, contributors, null, reason ? [reason] : undefined);
      }

      if (resolved) statsArray.push(DynamicDataLoader.getDataInstanceFromDataType(zone, zoneDuration));

      return statsArray;
    }, []);
  }

  public static getActivityDataTypeGain(
    activity: ActivityInterface,
    streamType: string,
    starDate?: Date,
    endDate?: Date,
    minDiff?: number
  ): number | null {
    return this.getActivityDataTypeGainOrLoss(activity, streamType, true, starDate, endDate, minDiff);
  }

  public static getActivityDataTypeLoss(
    activity: ActivityInterface,
    streamType: string,
    starDate?: Date,
    endDate?: Date,
    minDiff?: number
  ): number | null {
    return this.getActivityDataTypeGainOrLoss(activity, streamType, false, starDate, endDate, minDiff);
  }

  public static getGainOrLoss(data: number[], gain: boolean, minDiff = 2): number | null {
    let gainOrLoss = 0;

    if (!data?.length) {
      return null;
    }

    data.reduce((previousValue: number, nextValue: number) => {
      // For gain
      if (gain) {
        // Increase the gain if eligible first check to be greater plus diff  [200, 300, 400, 100, 101, 102]
        if (previousValue + minDiff <= nextValue) {
          gainOrLoss += nextValue - previousValue;
          return nextValue;
        }
        // if not eligible check if smaller without the diff and if yes do not register it and send it back as the last to check against
        if (previousValue < nextValue) {
          return previousValue;
        }
        return nextValue;
      }

      // For Loss
      if (previousValue - minDiff >= nextValue) {
        gainOrLoss += previousValue - nextValue;
        return nextValue;
      }
      // if not eligible check if smaller without the diff and if yes do not register it and send it back as the last to check against
      if (previousValue > nextValue) {
        return previousValue;
      }
      return nextValue;
    }, data[0]);
    return gainOrLoss;
  }

  public static getMax(data: number[]): number {
    return data.reduce((previousValue, currentValue) => Math.max(previousValue, currentValue), -Infinity);
  }

  public static getMin(data: number[]): number {
    return data.reduce((previousValue, currentValue) => Math.min(previousValue, currentValue), Infinity);
  }

  /** Geographic distance over original paired observations. Native movement
   * respects exact timer and recording boundaries and is accumulated unrounded. */
  public static calculateTotalDistanceForActivity(
    activity: ActivityInterface,
    startDate?: Date,
    endDate?: Date
  ): number {
    const range = recordingDateRange(activity, startDate, endDate);

    const native = nativeGeographicDistance(activity, range);

    return native ?? this.geoLibAdapter.getDistance(
      measurementPositions(activity, startDate, endDate).filter((position): position is DataPositionInterface => position !== null)
    );
  }

  /** Generate requested derived streams and registered unit variants. */
  public static createUnitStreamsFromStreams(
    streams: StreamInterface[],
    activityType: ActivityTypes,
    unitStreamTypes?: string[],
    options: { includeDerivedTypes?: boolean; includeUnitVariants?: boolean } = {
      includeDerivedTypes: true,
      includeUnitVariants: true
    }
  ): StreamInterface[] {
    return createActivityUnitStreams(streams, activityType, unitStreamTypes, options);
  }

  /**
   * Generates eligible missing streams. Distance gaps remain null; calculated rates use
   * paired observations within active timer segments and retain their interval evidence.
   * @param activity
   */
  public static generateMissingStreamsForActivity(activity: ActivityInterface): ActivityInterface {
    return trackActivityGeneration(activity, () => withImportedSensorFillTimes(activity, () => withOwnedBoundaryStreams(activity, () => {
      this.generateMissingStreamsForActivityInternal(activity);

      return activity;
    })));
  }

  private static generateMissingStreamsForActivityInternal(activity: ActivityInterface, needDistance = false, geographicPolicy: GeographicSmoothing = prepareGeographicCalculation(activity),
    captureAltitudeSections = false, chart?: ChartStreamPreparation): NativeStreamGeneration {
    const gradeEnabled = terrainGradeEnabled(activity), hasGrade = activity.hasStreamData(DataGrade.type);
    const suppliedGrade = hasGrade && !isGeneratedActivityStream(activity, DataGrade.type);
    const generatedSmoothGrade = isGeneratedActivityStream(activity, DataGradeSmooth.type);
    const existing = activity.getAllStreams();
    const timerChanged = movementSupportChanged(activity), explicitRefresh = refreshesGeneratedSummaries(activity);

    const generatedAltitudeSmooth = isGeneratedActivityStream(activity, DataAltitudeSmooth.type);
    const hasAdjusted = activity.hasStreamData(DataGradeAdjustedSpeed.type);
    const suppliedAdjustment = hasAdjusted && !isGeneratedActivityStream(activity, DataGradeAdjustedSpeed.type);
    const adjustmentSource = suppliedAdjustment ? undefined : currentGradeAdjustmentSource(activity);
    const retainedAdjustment = !suppliedAdjustment && (adjustmentSource !== undefined || hasGeneratedGradeAdjustedOutput(activity));
    const priorInputs = retainedAdjustment ? existing.filter(stream => stream.type === DataSpeed.type || stream.type === DataGradeSmooth.type) : undefined;
    const priorGrade = priorInputs?.find(stream => stream.type === DataGradeSmooth.type);

    // Supplied smooth grade stays authoritative. A retained terrain adjustment
    // needs its actual speed before a replacement of the earlier terrain grid.
    const terrainAdjustment = adjustmentSource === 'terrain' || adjustmentSource === undefined && !!priorGrade && generatedSmoothGrade;
    const suppliedGradeInput = !!priorGrade && !generatedSmoothGrade;
    const missingGeneratedGrade = adjustmentSource === 'terrain' && !priorGrade;
    const reconsiderTerrain = explicitRefresh || missingGeneratedGrade;

    const generatedGrades = gradeEnabled && !suppliedGrade && (timerChanged || reconsiderTerrain) ? existing.filter(stream =>
      (stream.type === DataGrade.type || stream.type === DataGradeSmooth.type) && isGeneratedActivityStream(activity, stream.type)) : [];

    // On unchanged support, newly calculated terrain cannot replace a
    // detached independent grade. Receiving-window reconciliation keeps its
    // established separate support decision.
    const detachedSuppliedGrade = gradeAdjustedSpeedEligible(activity) && adjustmentSource === 'supplied' && !suppliedGradeInput && !timerChanged;
    const movementPreparation = prepareNativeMovement(activity);
    const retainedMovement = movementPreparation.retained;

    const attachedTerrainAdjustment = terrainAdjustment && movementPreparation.speedAvailable;
    const attachedAdjustmentInputs = !retainedAdjustment || !retainedMovement.has(DataSpeed.type) && (suppliedGradeInput || attachedTerrainAdjustment);

    const timerTerrain = timerChanged && generatedGrades.some(hasNativeRecording);
    const historicalTerrain = reconsiderTerrain && attachedAdjustmentInputs && generatedGrades.some(stream => !hasNativeRecording(stream));
    const detachedTerrain = reconsiderTerrain && retainedMovement.has(DataDistance.type);
    const candidateTerrain = gradeEnabled && !detachedTerrain && (!hasGrade || timerTerrain || historicalTerrain) ? nativeTerrainInputs(activity, generatedAltitudeSmooth) : undefined;

    // A generated smoothing grid without its raw measurements cannot recover
    // the original altitude; a native smoothing clone still contains them.
    const requalifiedTerrain = historicalTerrain && !!candidateTerrain &&
      (!generatedAltitudeSmooth || existing.some(stream => stream.type === DataAltitude.type) || hasNativeRecording(candidateTerrain.source));

    const refreshTerrain = timerTerrain || requalifiedTerrain;
    const terrain = !hasGrade || refreshTerrain ? candidateTerrain : undefined;
    const gradeRequested = gradeEnabled && !detachedTerrain && (!hasGrade || refreshTerrain && !!terrain);

    // Legacy terrain must use the original height view before global display
    // smoothing. A supplied smooth stream already owns its height values.
    let gradeAltitude: readonly (number | null)[] = [], smoothGradeAltitude = false;

    if (gradeRequested && !terrain) {
      const streams = activity.getAllStreams();
      const smooth = streams.find(stream => stream.type === DataAltitudeSmooth.type);
      const raw = streams.find(stream => stream.type === DataAltitude.type);
      const supplied = smooth && !generatedAltitudeSmooth;
      const source = supplied ? smooth : raw ?? smooth;

      if (source) {
        gradeAltitude = (generatedAltitudeSmooth && source === smooth ? recordedGrid(source) : unfilledGrid(source)).slice();
        smoothGradeAltitude = !supplied && (generatedAltitudeSmooth || !!activity.parseOptions?.streams?.smooth?.altitudeSmooth);
      }
    }

    // Create derived primitive streams which will be needed for others streams & stats computations
    this.createDerivedStreams(activity);

    // Fill supported non-distance display streams.
    this.addMissingDataToStreams(activity);

    const movement = generateNativeMovement(activity, needDistance || captureAltitudeSections || !!terrain && !terrain.legacyDistance, geographicPolicy,
      captureAltitudeSections, movementPreparation, chart?.excludeGnss);

    const coordinates = activity.hasStreamData(DataLatitudeDegrees.type) && activity.hasStreamData(DataLongitudeDegrees.type);
    const recordedDistance = activity.hasStreamData(DataDistance.type) ? activity.getStream(DataDistance.type) : undefined;

    if (coordinates && !movement.geography && (!recordedDistance || !activity.hasStreamData(DataGNSSDistance.type))) {
      const streamData: (number | null)[] = Array(ActivityUtilities.getDataLength(activity.startDate, activity.endDate)).fill(null);
      let distance = 0;
      measurementPositions(activity)
        .reduce((prevPosition: DataPositionInterface | null, position: DataPositionInterface | null, index: number) => {
          if (!position) {
            return prevPosition;
          }
          if (prevPosition && position) {
            distance += this.geoLibAdapter.getDistance([prevPosition, position]);
          }
          streamData[index] = this.round(distance, 2);
          return position;
        }, null);

      if (!recordedDistance) {
        activity.addStream(new Stream(DataDistance.type, streamData));
      }

      if (!activity.hasStreamData(DataGNSSDistance.type)) {
        activity.addStream(new Stream(DataGNSSDistance.type, streamData));
      }

    }

    if (coordinates && !movement.speed && !activity.hasStreamData(DataSpeed.type) && activity.hasStreamData(DataDistance.type)) {
      const distance = filteredGrid(activity.getStream(DataDistance.type));
      const projectionEnd = +activity.endDate - +activity.startDate + 1;
      const owners = (recordedDistance && tcxSegmentOwners(recordedDistance, distance.length, projectionEnd)) ?? tcxSegmentOwners(activity.getStream(DataLatitudeDegrees.type), distance.length, projectionEnd);
      activity.addStream(speedFromDistance(activity, distance, owners));
    }

    // Reassess attached generated grade on the actual movement path. An
    // empty result is conclusive when those original terrain inputs survived.
    let reassessedGrade = false, producedSmoothGrade = false;
    let generatedTiming: GeneratedGradeTiming | undefined;
    let requalifiedTypes = movement.requalifiedTypes?.slice();

    if (gradeRequested && this.canGenerateDerivedStream(activity, DataGrade.type)) {
      const smoothGrade = !detachedSuppliedGrade && !!activity.parseOptions?.streams?.smooth?.gradeSmooth &&
        (!activity.hasStreamData(DataGradeSmooth.type) || refreshTerrain && generatedSmoothGrade);

      const distanceStream = activity.getStream(DataDistance.type);

      if (terrain) {
        const refreshedTerrain = terrain.legacyDistance && movement.requalifiedTypes?.includes(DataDistance.type) ? { ...terrain, legacyDistance: undefined } : terrain;
        const distance = refreshedTerrain.legacyDistance ? null : movement.distance ?? nativeDistanceRecording(activity);

        const grades = nativeGradeFromDistance(activity, refreshedTerrain, distance, smoothGrade, !!chart,
          chart ? timing => { generatedTiming = timing; } : undefined);

        if (refreshTerrain) for (const grade of grades) if (isGeneratedActivityStream(activity, grade.type)) activity.removeStream(grade.type);
        activity.addStreams(grades);
        reassessedGrade = smoothGrade;

        if (requalifiedTerrain) {
          requalifiedTypes ??= [];
          requalifiedTypes.push(...grades.map(grade => grade.type));
        }
      } else {
        activity.addStreams(gradeFromDistance(activity, filteredGrid(distanceStream), gradeAltitude, smoothGrade, { smoothAltitude: smoothGradeAltitude }));
      }

      producedSmoothGrade = smoothGrade;
    }

    // A present counter or geographic source can disprove a historical
    // adjustment by establishing that no complete displacement survives.
    const gradeReassessed = !!priorGrade && !generatedSmoothGrade && adjustmentSource !== 'terrain' ||
      (adjustmentSource === 'terrain' || requalifiedTerrain && terrainAdjustment) && reassessedGrade;

    if (movement.rateSupported === false && retainedAdjustment && gradeReassessed) retireGeneratedMovementOutputs(activity, DataGradeAdjustedSpeed.type);

    // Get a grade adjusted speed (applies to running and cycling-like activity groups)
    const detachedLegacyRate = explicitRefresh && retainedMovement.has(DataSpeed.type) && !movementPreparation.inputs.speed;
    let adjustmentPreparation: NativeAdjustmentPreparation | undefined;

    if (gradeAdjustedSpeedEligible(activity) && !suppliedAdjustment && !detachedSuppliedGrade && !detachedLegacyRate &&
      this.canGenerateDerivedStream(activity, DataGradeAdjustedSpeed.type)) {
      const speed = activity.getStream(DataSpeed.type), grade = activity.getStream(DataGradeSmooth.type);
      const previousAdjustment = explicitRefresh && retainedAdjustment && suppliedGradeInput ? existing.find(stream => stream.type === DataGradeAdjustedSpeed.type) : undefined;

      // Earlier adjusted grids can also be requalified directly from an
      // authoritative supplied grade without replacing that grade recording.
      const sourceScope = activity.parseOptions?.streams?.includeTypes;

      const originalSuppliedGrade = adjustmentSource === 'supplied' || adjustmentSource === undefined &&
        (!sourceScope?.length || [DataSpeed.type, DataGradeSmooth.type].every(type => sourceScope.includes(type)));

      const requalifiedSuppliedAdjustment = !!previousAdjustment && !retainedMovement.has(DataSpeed.type) && !hasNativeRecording(previousAdjustment) &&
        originalSuppliedGrade && (hasNativeRecording(speed) || hasNativeRecording(grade));

      const refresh = retainedAdjustment && (!hasAdjusted || movementSupportChanged(activity) || requalifiedSuppliedAdjustment ||
        !priorInputs?.includes(speed) || !priorInputs?.includes(grade));

      if (!retainedAdjustment || refresh) {
        const candidate = hasNativeRecording(speed) || hasNativeRecording(grade) ? nativeAdjustedSpeedFromGrade(activity, speed, grade, generatedTiming, !!chart) : undefined;
        const adjusted = candidate?.stream ?? adjustedSpeedFromGrade(speed, grade);

        adjustmentPreparation = candidate?.preparation;

        const supported = candidate?.supported ?? recordedGrid(adjusted).some(Number.isFinite);

        if (!retainedAdjustment || supported || gradeReassessed) {
          if (retainedAdjustment) retireGeneratedMovementOutputs(activity, DataGradeAdjustedSpeed.type);
          activity.addStream(adjusted);
          recordGradeAdjustmentSource(activity, generatedSmoothGrade || producedSmoothGrade ? 'terrain' : 'supplied');

          if (requalifiedSuppliedAdjustment) requalifiedTypes ??= [];
          requalifiedTypes?.push(DataGradeAdjustedSpeed.type);
        }
      }
    }

    let pairedPower: NativeMeasurementTiming | undefined;
    let balanceActive: ReturnType<typeof activeRecordingSegments> | undefined;

    // Retain the established right-first insertion order of generated side streams.
    for (const { powerType, balanceType } of [...powerBalanceSides].reverse()) {
      const existing = activity.hasStreamData(powerType);
      const refresh = existing && isGeneratedActivityStream(activity, powerType) && movementSupportChanged(activity);

      if (existing && !refresh) continue;

      if (!this.canGenerateDerivedStream(activity, powerType)) {
        if (refresh) {
          const missing = getStreamDerivationRule(powerType)?.requiresAll?.find(type => !activity.hasStreamData(type));
          throw new RangeError(`Changing paired power support requires the original ${missing} recording`);
        }

        continue;
      }

      balanceActive ??= activeRecordingSegments(activity);
      pairedPower ??= powerBalanceTiming(activity, activity.getStream(DataPower.type), balanceActive, true);
      const side = powerSideStream(activity, powerType, pairedPower, activity.getStream(balanceType), balanceActive);

      if (refresh) activity.removeStream(powerType);
      activity.addStream(side);
    }

    // If left stance time stream available, then add the right balance stream too
    if (
      !activity.hasStreamData(DataStanceTimeBalanceRight.type) &&
      this.canGenerateDerivedStream(activity, DataStanceTimeBalanceRight.type)
    ) {
      const rightStanceBalanceTimeStream = activity.createStream(DataStanceTimeBalanceRight.type);
      const leftStanceBalanceTimeStream = filteredGrid(activity.getStream(DataStanceTimeBalanceLeft.type));

      const rightStanceBalanceTimeData = leftStanceBalanceTimeStream.map(leftBalance => {
        return Number.isFinite(leftBalance) ? 100 - (leftBalance as number) : null;
      });

      rightStanceBalanceTimeStream.setData(rightStanceBalanceTimeData);
      activity.addStream(rightStanceBalanceTimeStream);
    }

    return requalifiedTypes || adjustmentPreparation ? { ...movement, requalifiedTypes, adjustmentPreparation } : movement;
  }

  /**
   * Provides squashed stream data through callback for data manipulation.
   * Then rebuild the stream based on duration including the missing values (null, Infinity, ...) like the source stream
   * @param streamType
   * @param activity
   * @param shapeStreamData
   */
  public static shapeStream(
    streamType: string,
    activity: ActivityInterface,
    shapeStreamData: (squashedStreamData: number[]) => number[]
  ): void {
    const sourceStream = activity.getStream(streamType);

    if (isRawIBI(sourceStream)) {
      const sourceItems = sourceStream.getStreamDataByDuration(0, true, true);
      const shapedValues = shapeStreamData(sourceItems.map(item => item.value) as number[]);
      const targetData: (number | null)[] = Array(this.getDataLength(activity.startDate, activity.endDate)).fill(null);

      for (let index = 0; index < sourceItems.length; index++) {
        targetData[activity.getDateIndex(new Date(activity.startDate.getTime() + sourceItems[index].time))] =
          shapedValues[index];
      }

      const recording = nativeIBI(sourceStream);
      const targetStream = Stream.fromSamples(streamType, recording.getSamples(), recording.getNativeTimingEvidence());
      targetStream.setCompatibilityTransform(targetData);
      activity.removeStream(streamType);
      activity.addStream(targetStream);

      return;
    }

    // A structural native implementation without a display transform owns its compatibility view.
    const native = isNativeStream(sourceStream);

    if (native && !sourceStream.setCompatibilityTransform) return;

    const sourceData = unfilledGrid(sourceStream);
    const sourceIndexes: number[] = [];
    const sourceValues: number[] = [];

    for (let index = 0; index < sourceData.length; index++) {
      const value = sourceData[index];
      if (Number.isFinite(value)) {
        sourceIndexes.push(index);
        sourceValues.push(value as number);
      }
    }

    const shapedValues = shapeStreamData(sourceValues);
    const targetData: (number | null)[] = Array(this.getDataLength(activity.startDate, activity.endDate)).fill(null);

    for (let index = 0; index < sourceIndexes.length; index++) {
      targetData[sourceIndexes[index]] = shapedValues[index];
    }

    if (native) {
      sourceStream.setCompatibilityTransform?.(targetData);

      // The historical legacy shaping path moved the stream to the end of the activity.
      // Retain that ordering while keeping the same recording and attachment reference.
      const sourceId = sourceStream.getNativeTimingEvidence()?.sourceId;

      if (!hasNativeRecording(sourceStream) || sourceId?.startsWith('fit:') || sourceId?.startsWith('gpx:') || sourceId?.startsWith('suunto:')) {
        activity.removeStream(sourceStream);
        activity.addStream(sourceStream);
      }

      return;
    }

    const evidence = legacyIntervalSupport(sourceStream);
    activity.removeStream(streamType);
    activity.addStream(new Stream(streamType, targetData, evidence ? {
      direction: evidence.direction,
      durations: targetData.map((value, index) => Number.isFinite(value) ? evidence.durations[index] ?? null : null)
    } : undefined));
  }

  public static cloneStream(activity: ActivityInterface, sourceStreamType: string, targetStreamType: string): void {
    const sourceStream = activity.getStream(sourceStreamType);

    const targetStream = cloneRecording(sourceStream, targetStreamType);

    activity.addStream(targetStream);
  }

  /**
   * Create derived primitive streams which will be needed for others streams & stats computations
   * @param activity
   */
  public static createDerivedStreams(activity: ActivityInterface): ActivityInterface {
    return withOwnedBoundaryStreams(activity, () => this.createDerivedStreamsInternal(activity));
  }

  private static createDerivedStreamsInternal(activity: ActivityInterface): ActivityInterface {
    if (
      activity.parseOptions?.streams?.smooth?.altitudeSmooth &&
      this.canGenerateDerivedStream(activity, DataAltitudeSmooth.type) &&
      unavailableAltitudeSummarySource(activity) !== DataAltitudeSmooth.type &&
      !activity.hasStreamData(DataAltitudeSmooth.type)
    ) {
      // Duplicate and create an altitude smooth stream (we want to keep original altitude stream available)
      // Activity stats will be computed on the smoothed altitude stream
      this.cloneStream(activity, DataAltitude.type, DataAltitudeSmooth.type);

      // Remove spiky data altitudes
      this.shapeStream(DataAltitudeSmooth.type, activity, smoothTerrainAltitude);
    }
    return activity;
  }

  private static canGenerateDerivedStream(activity: ActivityInterface, streamType: string): boolean {
    return canDeriveStreamType(streamType, requiredType => activity.hasStreamData(requiredType));
  }

  /**
   * Back and forth fills an activity's stream data so they can be more "tree" like
   * It does this for:
   *
   *  [DataAltitude.type,
   * DataHeartRate.type,
   * DataCadence.type,
   * DataStrokeRate.type]
   * Distance is deliberately excluded: missing distance is not a stationary measurement.
   *
   * Example
   *
   * Distance[0, 10, 30, 40, 50,null,60] #null here is legit eg missing record
   * Altitude[100, 101, null, 103, null, null, 106]
   * Should be
   * Altitude[100,101,101,103,103,103,106]
   *
   * @param activity
   */
  public static addMissingDataToStreams(activity: ActivityInterface): void {
    return withImportedSensorFillTimes(activity, () => this.addMissingDataToStreamsInternal(activity));
  }

  private static addMissingDataToStreamsInternal(activity: ActivityInterface): void {
    captureHeartRateCoverageBeforeFill(activity);
    /**
     * This tries to align data with Strava.
     * Strava fills HR alti cadence with the last value.
     * For Power and temperature it doesn't but keeps nulls.
     * However, if you keep nulls for paused portions then strava doens't give back null
     * that typically indicates a sensor disconnect I suppose.
     */
    const streamTypesToBackAndForthFill = [
      DataAltitude.type,
      DataHeartRate.type,
      DataCadence.type,
      DataStrokeRate.type
      // DataSpeed.type, @todo should we be backfilling speed?
    ];

    const fillClock = importedSensorFillClock(activity);
    const length = fillClock?.length ?? this.getDataLength(activity.startDate, activity.endDate);
    const fillGrid = activitySensorFillGrid(activity, length, type => isGeneratedActivityStream(activity, type), fillClock);
    retainPreparedSensorFillTimes(activity, fillGrid);
    /**
     * We do a second pass here and we add missing data on crossing time indexes
     * for example:
     * Time[0,1,2,3,4,5,7]
     * Distance[0, 10, 30, 40, 50,null,60] #null here is legit eg missing record
     * Altitude[100, 101, null, 103, null, null, 106]
     * Should be
     * Altitude[100,101,101,103,103,103,106]
     */
    activity
      .getAllStreams()
      .filter(stream => streamTypesToBackAndForthFill.indexOf(stream.type) !== -1 &&
        !(stream.type === DataHeartRate.type && recordedPoolHeartRate.has(activity)))
      .forEach(stream => {
        // Recompute from original evidence; neither a previous fill nor a filter supplies occupancy.
        const source = unfilledGrid(stream);
        const segmented = fillTCXRecordingSegments(stream, source, fillGrid, (fillClock?.durationMs ?? +activity.endDate - +activity.startDate) + 1);

        if (segmented && isNativeStream(stream)) {
          stream.setCompatibilityFill?.(segmented);

          return;
        }

        const native = hasNativeRecording(stream);
        const missing = native ? null : undefined;
        let currentValue = source.find(value => Number.isFinite(value)) ?? missing;
        const filled: (number | null)[] = [];

        for (let index = 0; index < fillGrid.length; index++) {
          const time = fillGrid[index];
          let value = source[index];

          if (time !== null && isNumber(time)) {
            value = source[time];

            if (value !== null && isNumber(value)) currentValue = value;
            // SAFETY: legacy compatibility retains undefined empty slots.
            value = currentValue as number | null;
          } else if (native && value === undefined) {
            value = null;
          }

          filled.push(value);
        }

        if (isNativeStream(stream)) {
          stream.setCompatibilityFill?.(filled);
        } else {
          writeLegacyGrid(stream, filled, true);
        }
      });
    retainHeartRateCoverageAfterFill(activity);
    /**
     * @todo
     * Linear fill distance where:
     * a) There is not distance but it's not paused
     * b) There is no corespoding lat/long but there is distace (aka distance = not trusted)
     * About B I am not sure. That is because if there is for example an internal accelerometer
     * that reports better this can help with pace and other things. Even for GAP
     */

    // Existing FIT and legacy recordings can contain a broken initial position. GPX trackpoints
    // explicitly supply coordinates, including genuine equatorial and prime-meridian zeroes.
    for (const type of [DataLongitudeDegrees.type, DataLatitudeDegrees.type]) {
      if (!activity.hasStreamData(type)) continue;
      const stream = activity.getStream(type);

      const sourceId = isNativeStream(stream) ? stream.getNativeTimingEvidence()?.sourceId : undefined;

      if (sourceId?.startsWith('gpx:') || sourceId?.startsWith('tcx:') || sourceId?.startsWith('suunto:')) {
        activity.removeStream(stream);
        activity.addStream(stream);
        continue;
      }

      this.shapeStream(type, activity, (values: number[]) => {
        const firstKnownCoord = values.find(value => value !== 0);

        if (firstKnownCoord != null) {
          let index = 0;

          while (values[index] === 0) {
            values[index] = firstKnownCoord;
            index++;
          }
        }

        return values;
      });
    }
  }

  /**
   *
   * @param secondsPer100m
   * @param avgStrokesPerMin
   * @param poolLength
   */
  public static computeSwimSwolf(secondsPer100m: number, avgStrokesPerMin: number, poolLength: number): number {
    const minutesPer100m = secondsPer100m / 60;
    const avgStrokePer100m = avgStrokesPerMin * minutesPer100m;
    const strokesPerMeter = avgStrokePer100m / 100;
    const secondsPerMeter = secondsPer100m / 100;
    return this.round((secondsPerMeter + strokesPerMeter) * poolLength, 1);
  }

  /** Refresh only estimates with an actual current source and generated ownership. */
  private static needsStrokeRateEstimate(target: StatsClassInterface, method: 'cycles' | 'laps'): boolean {
    return !target.getStat(DataStrokeRateAvg.type) || isGeneratedStat(target, DataStrokeRateAvg.type) && generatedStatOwnership(target)?.get(DataStrokeRateAvg.type)?.method === method;
  }

  private static refreshStrokeRateEstimate(target: StatsClassInterface, method: 'cycles' | 'laps', rate?: number): void {
    if (target.getStat(DataStrokeRateAvg.type)?.getValue() === rate) return;

    if (rate !== undefined) {
      addGeneratedStat(target, new DataStrokeRateAvg(rate), method);
    } else if (removeGeneratedStat(target, DataStrokeRateAvg.type)) {
      retireGeneratedSummaryDependents(target, DataStrokeRateAvg.type);
    }
  }

  private static refreshGeneratedPause(target: StatsClassInterface, pause?: number): void {
    const current = target.getStat(DataPause.type);

    if (current?.getValue() === pause || current && !isGeneratedStat(target, DataPause.type)) return;

    if (pause === undefined) removeGeneratedStat(target, DataPause.type);
    else target.addStat(new DataPause(pause));
  }

  private static hydrateSwolf(target: StatsClassInterface, speed?: number, cadence?: number): void {
    if (speed !== undefined && !(speed > 0) || cadence !== undefined && !(cadence > 0)) {
      removeGeneratedStat(target, DataSWOLF25m.type);
      removeGeneratedStat(target, DataSWOLF50m.type);

      return;
    }

    if (speed === undefined || cadence === undefined) return;
    const pace = convertSpeedToSwimPace(speed);

    for (const [Stat, poolLength] of [[DataSWOLF25m, 25], [DataSWOLF50m, 50]] as const) {
      const current = target.getStat(Stat.type);

      if (current && !isGeneratedStat(target, Stat.type)) continue;
      const value = this.computeSwimSwolf(pace, cadence, poolLength);

      if (!Object.is(current?.getValue(), value)) target.addStat(new Stat(value));
    }
  }

  private static getActivityDataTypeGainOrLoss(
    activity: ActivityInterface,
    streamType: string,
    gain: boolean,
    startDate?: Date,
    endDate?: Date,
    minDiff?: number
  ): number | null {
    return this.getGainOrLoss(measurementValues(activity, streamType, startDate, endDate), gain, minDiff);
  }

  private static getActivityDataTypeMinOrMax(
    activity: ActivityInterface,
    streamType: string,
    max: boolean,
    startDate?: Date,
    endDate?: Date,
    filterOver?: number
  ): number {
    if (startDate === undefined && endDate === undefined) {
      const data = filteredGrid(activity.getStream(streamType));
      const shouldFilterOver = Number.isFinite(filterOver);
      let result = max ? -Infinity : Infinity;

      for (const value of data) {
        if (Number.isFinite(value) && (!shouldFilterOver || (value as number) > (filterOver as number))) {
          result = max ? Math.max(result, value as number) : Math.min(result, value as number);
        }
      }

      return result;
    }

    const data = measurementValues(activity, streamType, startDate, endDate)
      .filter(
        streamData =>
          streamData !== Infinity &&
          streamData !== -Infinity &&
          (Number.isFinite(filterOver) ? streamData > <number>filterOver : true)
      );
    if (max) {
      return this.getMax(data);
    }
    return this.getMin(data);
  }

  /**
   * Generates the stats for an activity
   * TODO move to factory with next version
   * @param activity
   */
  private static generateMissingStatsForActivity(activity: ActivityInterface, power: PowerIntervals | null, heart: HeartRateRecording | null, speed: NativeSpeedRecording | null, distanceSupport: NativeDistanceRecording | null, native: ReturnType<typeof nativeSummaries>,
    rateSources: Pick<StreamSummaryPolicyContext, 'attributeStrokeSources' | 'strokeRecordingEdited' | 'refreshGeneratedSources' | 'omittedStrokeRateInputs'> & { movement: NativeMovementGeneration }, altitude?: NativeAltitudeProfile) {
    if (power || isGeneratedStat(activity, DataPowerWork.type)) {
      const activeMs = power?.timing.activeDurationMs ?? activeRecordingDurationMs(activeRecordingSegments(activity));
      const coveredMs = power?.coveredDurationMs ?? activeMs;
      const complete = completeScoringCoverage(coveredMs, activeMs, resolvedScoringTiming(activity, activeMs));

      if (!complete) removeGeneratedStat(activity, DataPowerWork.type);
      else if (power && !activity.getStat(DataPowerWork.type)) activity.addStat(new DataPowerWork(power.coverage.observedWorkKilojoules));
    }
    addMissingRRStats(activity);
    hydrateSummaryOnlySpeed(activity);

    const needHeartRate = !activity.getStat(DataHeartRateAvg.type) ||
      rateSources.refreshGeneratedSources?.has(DataHeartRate.type) && isGeneratedStat(activity, DataHeartRateAvg.type);

    const hrSummary = heart ? heartRateSummary(heart, heart.bounds, needHeartRate, needHeartRate && heart.native) : null;
    const speedSummary = speed ? nativeSpeedSummary(speed, speed.bounds, !activity.getStat(DataSpeedAvg.type) || isGeneratedStat(activity, DataSpeedAvg.type)) : null;

    if (strokeMeanRecording(activity) === DataCadence.type && rateSources.strokeRecordingEdited && native.get(DataStrokeRate.type)?.average != null) {
      removeGeneratedStat(activity, DataStrokeRateAvg.type);
      storeGeneratedAggregation(activity, DataStrokeRateAvg.type);
    }

    const previousGrade = activity.getStat(DataGradeAvg.type), previousAltitude = activity.getStat(DataAltitudeAvg.type);

    addMissingStreamSummaryStats({
      activityType: activity.type,
      target: activity,
      ...rateSources,
      strokeMeanSource: strokeMeanRecording(activity),
      readStream: streamType => {
        const stream = activity.getAllStreams().find(item => item.type === streamType);

        if (streamType === DataHeartRate.type && heart) return hrSummary?.extrema ?? [];

        if (streamType === DataSpeed.type && speed) return speedSummary?.extrema ?? [];

        if (native.has(streamType)) return native.get(streamType)!.extrema;

        return stream && (streamType === DataPower.type && power ? powerExtremaWithin(power) : filteredGrid(stream));
      },
      readAverage: streamType => {
        if (streamType === DataPower.type) return { average: power?.coverage.observedAveragePowerWatts ?? null };

        if (streamType === DataHeartRate.type && heart) return hrSummary ?? { average: null };

        if (streamType === DataSpeed.type && speed) return speedSummary ?? { average: null };

        if (native.has(streamType)) return native.get(streamType)!;
        const stream = activity.getAllStreams().find(item => item.type === streamType);

        return stream ? { average: intervalAverage(stream) } : undefined;
      }
    });

    recordHeartRateMeanEvidence(activity, heart, hrSummary?.aggregation);

    if (speedSummary) native.set(DataSpeed.type, speedSummary);
    recordNativeMeanEvidence(activity, native, previousGrade !== activity.getStat(DataGradeAvg.type));
    recordAltitudeMeanEvidence(activity, altitude, altitude && native.get(altitude.type)?.aggregation, previousAltitude !== activity.getStat(DataAltitudeAvg.type));
    normalizeStrokeRateSummaries(activity);

    // Missing native distance is derived from original endpoints. A supplied zero remains authoritative.
    const refreshDistance = rateSources.refreshGeneratedSources?.has(DataDistance.type) && distanceSupport?.sourceInterval &&
      !distanceSupport.lengthDerived && isGeneratedStat(activity, DataDistance.type) && activity.hasStreamData(DataDistance.type) &&
      hasNativeRecording(activity.getStream(DataDistance.type));

    if (!activity.getStat(DataDistance.type) || refreshDistance) {
      let distance: number | undefined;

      if (distanceSupport && !distanceSupport.lengthDerived) {
        if (distanceSupport.sourceInterval) distance = nativeDistanceWithin(distanceSupport) ?? 0;
      } else if (activity.hasStreamData(DataDistance.type)) {
        if (hasNativeRecording(activity.getStream(DataDistance.type))) distance = nativeCumulativeDistance(activity, DataDistance.type);
        else {
          const distanceData = measurementValues(activity, DataDistance.type);

          if (distanceData.length > 1) distance = distanceData[distanceData.length - 1] - distanceData[0] || 0;
        }
      } else if (activity.hasStreamData(DataLongitudeDegrees.type) && activity.hasStreamData(DataLatitudeDegrees.type) &&
        !hasNativeRecording(activity.getStream(DataLongitudeDegrees.type)) && !hasNativeRecording(activity.getStream(DataLatitudeDegrees.type))) {
        const positions = measurementPositions(activity, activity.startDate, activity.endDate).filter((position): position is DataPositionInterface => position !== null);

        if (positions.length > 1) distance = this.geoLibAdapter.getDistance(positions);
      }

      if (distance !== undefined) this.publishNativeDistance(activity, distance);
    }

    if (!activity.getStat(DataGNSSDistance.type) && activity.hasStreamData(DataGNSSDistance.type)) {
      const native = nativeCumulativeDistance(activity, DataGNSSDistance.type);

      if (native !== undefined) activity.addStat(new DataGNSSDistance(native));
      else if (!hasNativeRecording(activity.getStream(DataGNSSDistance.type))) {
        const observations = filteredGrid(activity.getStream(DataGNSSDistance.type)).filter(
          (value): value is number => value !== null && Number.isFinite(value)
        );

        if (observations.length) activity.addStat(new DataGNSSDistance(observations[observations.length - 1]));
      }
    }

    if (altitude?.observations.length) {
      const { observations, sections } = altitude;
      const heights = sections.map(section => section.map(point => point.value));
      const change = (gain: boolean) => heights.reduce((total, section) => total + (this.getGainOrLoss(section, gain) ?? 0), 0);

      if (!ActivityTypesHelper.shouldExcludeAscent(activity.type) && !activity.getStat(DataAscent.type))
        activity.addStat(new DataAscent(change(true)));

      if (!ActivityTypesHelper.shouldExcludeDescent(activity.type) && !activity.getStat(DataDescent.type))
        activity.addStat(new DataDescent(change(false)));

      if (!activity.getStat(DataStartAltitude.type)) activity.addStat(new DataStartAltitude(observations[0].value));

      if (!activity.getStat(DataEndAltitude.type)) activity.addStat(new DataEndAltitude(observations[observations.length - 1].value));
    }

    recordPowerMeanEvidence(activity, power);

    // Power-to-Weight Ratio (W/kg) from average power and body weight
    refreshRelativePowerSummary(activity);

    // A file-supplied summary wins; calculated NP uses only complete active windows.
    if (!activity.getStat(DataPowerNormalized.type)) this.resolveNormalizedPower(activity, true, power);

    if (!isGeneratedStat(activity, DataPowerNormalized.type)) storeGeneratedAggregation(activity, DataPowerNormalized.type);

    // Power Curve and its exact estimated FTP (if eligible).
    const generatedCurve = !activity.getStat(DataPowerCurve.type) && power ? this.powerCurveFromIntervals(activity, power) : null;

    if (generatedCurve) {
      activity.addStat(generatedCurve.curve);
      activity.powerCurve = generatedCurve.curve;
      storeGeneratedPowerCapacity(activity, power!.timing, generatedCurve.curve.getValue(), generatedCurve.shortAnchors);
    }

    if (!activity.getStat(DataFTP.type)) {
      let ftpWatts = this.resolveFunctionalThresholdPower(activity);

      if (ftpWatts === null) ftpWatts = generatedCurve ? generatedCurve.ftpWatts : this.estimateFtpWatts(activity, power);

      if (ftpWatts !== null) activity.addStat(new DataFTP(ftpWatts));
    }

    // Intensity Factor (IF = Normalized Power / FTP)
    if (!activity.getStat(DataPowerIntensityFactor.type)) {
      const intensityFactor = this.calculatePowerIntensityFactor(activity, power);

      if (intensityFactor) {
        addGeneratedStat(activity, intensityFactor);
      }
    }

    // Training Stress Score (priority: POWER -> HR -> PACE/SWIM_PACE -> MET)
    this.generateTrainingStressScore(activity, power, heart, speedSummary?.average, { speedTiming: speed?.timing, movement: rateSources.movement });

    // Battery Consumption Avg
    if (!activity.getStat(DataBatteryConsumption.type) && activity.hasStreamData(DataBatteryCharge.type)) {
      activity.addStat(
        new DataBatteryConsumption(this.getDataTypeMinToMaxDifference(activity, DataBatteryCharge.type))
      );
    }

    // Battery Life Estimation based on Consumption
    if (!activity.getStat(DataBatteryLifeEstimation.type)) {
      const consumption = activity.getStat(DataBatteryConsumption.type);
      if (consumption && consumption.getValue()) {
        activity.addStat(
          new DataBatteryLifeEstimation(
            Number(((+activity.endDate - +activity.startDate) / 1000) * 100) / Number(consumption.getValue())
          )
        );
      }
    }

    // Start and end position
    if (
      (!activity.getStat(DataStartPosition.type) || !activity.getStat(DataEndPosition.type)) &&
      activity.hasPositionData()
    ) {
      const native = nativePositionEndpoints(activity);
      const positions = native ? undefined : measurementPositions(activity).filter(data => data !== null);
      const startPosition = native?.first ?? positions?.[0];
      const endPosition = native?.last ?? positions?.[positions.length - 1];

      if (startPosition && !activity.getStat(DataStartPosition.type)) {
        activity.addStat(new DataStartPosition(startPosition));
      }
      if (endPosition && !activity.getStat(DataEndPosition.type)) {
        activity.addStat(new DataEndPosition(endPosition));
      }
    }

    const retainedBalance = currentPowerBalanceSource(activity);

    const balanceSource = this.addLeftRightBalanceStatsFromStreams(activity, DataPowerBalanceLeft, DataPowerBalanceRight, streamType =>
      powerBalanceAverage(activity, activity.getStream(streamType)), true
    );

    recordPowerBalanceSource(activity, generatedPowerBalanceSummaryTypes(activity).length ? balanceSource ?? retainedBalance : undefined);

    this.addLeftRightBalanceStatsFromStreams(
      activity,
      DataGroundContactTimeBalanceLeft,
      DataGroundContactTimeBalanceRight
    );
    this.addLeftRightBalanceStatsFromStreams(
      activity,
      DataVerticalOscillationBalanceLeft,
      DataVerticalOscillationBalanceRight
    );
    this.addLeftRightBalanceStatsFromStreams(
      activity,
      DataLegSpringStiffnessBalanceLeft,
      DataLegSpringStiffnessBalanceRight
    );
    this.addLeftRightBalanceStatsFromStreams(
      activity,
      DataImpactLoadingRateBalanceLeft,
      DataImpactLoadingRateBalanceRight
    );

    // Backward compatibility for Stance Time Balance
    this.addLeftRightBalanceStatsFromStreams(activity, DataStanceTimeBalanceLeft, DataStanceTimeBalanceRight);

    this.addMissingJumpStatsFromEvents(activity);
  }

  /** Refresh an owned cumulative total and its existing generated units. */
  private static publishNativeDistance(target: StatsClassInterface, distance: number): void {
    const previous = target.getStat(DataDistance.type);

    if (previous?.getValue() === distance) return;
    target.addStat(new DataDistance(distance));

    if (previous) hydrateSummaryUnits(target, Object.keys(DynamicDataLoader.dataTypeUnitGroups[DataDistance.type]).filter(type => !!target.getStat(type)));
  }

  // @todo move to factory
  private static generateMissingUnitStatsForActivity(activity: ActivityInterface, speed: NativeSpeedRecording | null) {
    // Keep the existing summary insertion order while using registered conversions.
    hydrateSummaryUnits(activity, [
      DataPaceMaxMinutesPerMile.type,
      DataPaceMinMinutesPerMile.type,
      DataPaceAvgMinutesPerMile.type,
      DataEffortPaceMaxMinutesPerMile.type,
      DataEffortPaceMinMinutesPerMile.type,
      DataEffortPaceAvgMinutesPerMile.type,
      DataGradeAdjustedPaceMaxMinutesPerMile.type,
      DataGradeAdjustedPaceMinMinutesPerMile.type,
      DataGradeAdjustedPaceAvgMinutesPerMile.type,
      DataSwimPaceMaxMinutesPer100Yard.type,
      DataSwimPaceMinMinutesPer100Yard.type,
      DataSwimPaceAvgMinutesPer100Yard.type,
      DataSpeedMaxKilometersPerHour.type,
      DataSpeedMaxMilesPerHour.type,
      DataSpeedMaxFeetPerSecond.type,
      DataSpeedMaxFeetPerMinute.type,
      DataSpeedMaxMetersPerMinute.type,
      DataSpeedMaxKnots.type,
      DataSpeedMinKilometersPerHour.type,
      DataSpeedMinMilesPerHour.type,
      DataSpeedMinFeetPerSecond.type,
      DataSpeedMinFeetPerMinute.type,
      DataSpeedMinMetersPerMinute.type,
      DataSpeedMinKnots.type,
      DataSpeedAvgKilometersPerHour.type,
      DataSpeedAvgMilesPerHour.type,
      DataSpeedAvgFeetPerSecond.type,
      DataSpeedAvgFeetPerMinute.type,
      DataSpeedAvgMetersPerMinute.type,
      DataSpeedAvgKnots.type,
      DataGradeAdjustedSpeedMaxKilometersPerHour.type,
      DataGradeAdjustedSpeedMaxMilesPerHour.type,
      DataGradeAdjustedSpeedMaxFeetPerSecond.type,
      DataGradeAdjustedSpeedMaxFeetPerMinute.type,
      DataGradeAdjustedSpeedMaxMetersPerMinute.type,
      DataGradeAdjustedSpeedMaxKnots.type,
      DataGradeAdjustedSpeedMinKilometersPerHour.type,
      DataGradeAdjustedSpeedMinMilesPerHour.type,
      DataGradeAdjustedSpeedMinFeetPerSecond.type,
      DataGradeAdjustedSpeedMinFeetPerMinute.type,
      DataGradeAdjustedSpeedMinMetersPerMinute.type,
      DataGradeAdjustedSpeedMinKnots.type,
      DataGradeAdjustedSpeedAvgKilometersPerHour.type,
      DataGradeAdjustedSpeedAvgMilesPerHour.type,
      DataGradeAdjustedSpeedAvgFeetPerSecond.type,
      DataGradeAdjustedSpeedAvgFeetPerMinute.type,
      DataGradeAdjustedSpeedAvgMetersPerMinute.type,
      DataGradeAdjustedSpeedAvgKnots.type,
    ]);

    // Vertical speed
    const verticalSpeedAvg = activity.getStat<number>(DataVerticalSpeedAvg.type);

    if (verticalSpeedAvg) {
      const verticalSpeedAvgValue = verticalSpeedAvg.getValue();

      if (!activity.getStat(DataVerticalSpeed.type)) {
        activity.addStat(new DataVerticalSpeed(verticalSpeedAvgValue));
      }
      if (!activity.getStat(DataVerticalSpeedFeetPerSecond.type)) {
        activity.addStat(new DataVerticalSpeedFeetPerSecond(convertSpeedToSpeedInFeetPerSecond(verticalSpeedAvgValue)));
      }
      if (!activity.getStat(DataVerticalSpeedMetersPerMinute.type)) {
        activity.addStat(
          new DataVerticalSpeedMetersPerMinute(convertSpeedToSpeedInMetersPerMinute(verticalSpeedAvgValue))
        );
      }
      if (!activity.getStat(DataVerticalSpeedFeetPerMinute.type)) {
        activity.addStat(new DataVerticalSpeedFeetPerMinute(convertSpeedToSpeedInFeetPerMinute(verticalSpeedAvgValue)));
      }
      if (!activity.getStat(DataVerticalSpeedMetersPerHour.type)) {
        activity.addStat(new DataVerticalSpeedMetersPerHour(convertSpeedToSpeedInMetersPerHour(verticalSpeedAvgValue)));
      }
      if (!activity.getStat(DataVerticalSpeedFeetPerHour.type)) {
        activity.addStat(new DataVerticalSpeedFeetPerHour(convertSpeedToSpeedInFeetPerHour(verticalSpeedAvgValue)));
      }
      if (!activity.getStat(DataVerticalSpeedKilometerPerHour.type)) {
        activity.addStat(
          new DataVerticalSpeedKilometerPerHour(convertSpeedToSpeedInKilometersPerHour(verticalSpeedAvgValue))
        );
      }
      if (!activity.getStat(DataVerticalSpeedMilesPerHour.type)) {
        activity.addStat(new DataVerticalSpeedMilesPerHour(convertSpeedToSpeedInMilesPerHour(verticalSpeedAvgValue)));
      }
    }

    for (const [Unit, convert] of verticalSpeedAverageUnits) {
      if (!activity.getStat(Unit.type) && verticalSpeedAvg) activity.addStat(new Unit(convert(verticalSpeedAvg.getValue())));
    }

    if (!activity.getStat(DataVerticalSpeedMaxFeetPerSecond.type)) {
      const verticalSpeedMax = activity.getStat(DataVerticalSpeedMax.type);
      if (verticalSpeedMax) {
        activity.addStat(
          new DataVerticalSpeedMaxFeetPerSecond(convertSpeedToSpeedInFeetPerSecond(<number>verticalSpeedMax.getValue()))
        );
      }
    }

    if (!activity.getStat(DataVerticalSpeedMaxMetersPerMinute.type)) {
      const verticalSpeedMax = activity.getStat(DataVerticalSpeedMax.type);
      if (verticalSpeedMax) {
        activity.addStat(
          new DataVerticalSpeedMaxMetersPerMinute(
            convertSpeedToSpeedInMetersPerMinute(<number>verticalSpeedMax.getValue())
          )
        );
      }
    }

    if (!activity.getStat(DataVerticalSpeedMaxFeetPerMinute.type)) {
      const verticalSpeedMax = activity.getStat(DataVerticalSpeedMax.type);
      if (verticalSpeedMax) {
        activity.addStat(
          new DataVerticalSpeedMaxFeetPerMinute(convertSpeedToSpeedInFeetPerMinute(<number>verticalSpeedMax.getValue()))
        );
      }
    }

    if (!activity.getStat(DataVerticalSpeedMaxMetersPerHour.type)) {
      const verticalSpeedMax = activity.getStat(DataVerticalSpeedMax.type);
      if (verticalSpeedMax) {
        activity.addStat(
          new DataVerticalSpeedMaxMetersPerHour(convertSpeedToSpeedInMetersPerHour(<number>verticalSpeedMax.getValue()))
        );
      }
    }

    if (!activity.getStat(DataVerticalSpeedMaxFeetPerHour.type)) {
      const verticalSpeedMax = activity.getStat(DataVerticalSpeedMax.type);
      if (verticalSpeedMax) {
        activity.addStat(
          new DataVerticalSpeedMaxFeetPerHour(convertSpeedToSpeedInFeetPerHour(<number>verticalSpeedMax.getValue()))
        );
      }
    }

    if (!activity.getStat(DataVerticalSpeedMaxKilometerPerHour.type)) {
      const verticalSpeedMax = activity.getStat(DataVerticalSpeedMax.type);
      if (verticalSpeedMax) {
        activity.addStat(
          new DataVerticalSpeedMaxKilometerPerHour(
            convertSpeedToSpeedInKilometersPerHour(<number>verticalSpeedMax.getValue())
          )
        );
      }
    }

    if (!activity.getStat(DataVerticalSpeedMaxMilesPerHour.type)) {
      const verticalSpeedMax = activity.getStat(DataVerticalSpeedMax.type);
      if (verticalSpeedMax) {
        activity.addStat(
          new DataVerticalSpeedMaxMilesPerHour(convertSpeedToSpeedInMilesPerHour(<number>verticalSpeedMax.getValue()))
        );
      }
    }

    if (!activity.getStat(DataVerticalSpeedMinFeetPerSecond.type)) {
      const verticalSpeedMin = activity.getStat(DataVerticalSpeedMin.type);
      if (verticalSpeedMin) {
        activity.addStat(
          new DataVerticalSpeedMinFeetPerSecond(convertSpeedToSpeedInFeetPerSecond(<number>verticalSpeedMin.getValue()))
        );
      }
    }

    if (!activity.getStat(DataVerticalSpeedMinMetersPerMinute.type)) {
      const verticalSpeedMin = activity.getStat(DataVerticalSpeedMin.type);
      if (verticalSpeedMin) {
        activity.addStat(
          new DataVerticalSpeedMinMetersPerMinute(
            convertSpeedToSpeedInMetersPerMinute(<number>verticalSpeedMin.getValue())
          )
        );
      }
    }

    if (!activity.getStat(DataVerticalSpeedMinFeetPerMinute.type)) {
      const verticalSpeedMin = activity.getStat(DataVerticalSpeedMin.type);
      if (verticalSpeedMin) {
        activity.addStat(
          new DataVerticalSpeedMinFeetPerMinute(convertSpeedToSpeedInFeetPerMinute(<number>verticalSpeedMin.getValue()))
        );
      }
    }

    if (!activity.getStat(DataVerticalSpeedMinMetersPerHour.type)) {
      const verticalSpeedMin = activity.getStat(DataVerticalSpeedMin.type);
      if (verticalSpeedMin) {
        activity.addStat(
          new DataVerticalSpeedMinMetersPerHour(convertSpeedToSpeedInMetersPerHour(<number>verticalSpeedMin.getValue()))
        );
      }
    }

    if (!activity.getStat(DataVerticalSpeedMinFeetPerHour.type)) {
      const verticalSpeedMin = activity.getStat(DataVerticalSpeedMin.type);
      if (verticalSpeedMin) {
        activity.addStat(
          new DataVerticalSpeedMinFeetPerHour(convertSpeedToSpeedInFeetPerHour(<number>verticalSpeedMin.getValue()))
        );
      }
    }

    if (!activity.getStat(DataVerticalSpeedMinKilometerPerHour.type)) {
      const verticalSpeedMin = activity.getStat(DataVerticalSpeedMin.type);
      if (verticalSpeedMin) {
        activity.addStat(
          new DataVerticalSpeedMinKilometerPerHour(
            convertSpeedToSpeedInKilometersPerHour(<number>verticalSpeedMin.getValue())
          )
        );
      }
    }

    if (!activity.getStat(DataVerticalSpeedMinMilesPerHour.type)) {
      const verticalSpeedMin = activity.getStat(DataVerticalSpeedMin.type);
      if (verticalSpeedMin) {
        activity.addStat(
          new DataVerticalSpeedMinMilesPerHour(convertSpeedToSpeedInMilesPerHour(<number>verticalSpeedMin.getValue()))
        );
      }
    }

    if (activity.type === ActivityTypes.Swimming || activity.type === ActivityTypes.OpenWaterSwimming)
      this.hydrateSwolf(activity, activity.getStat<number>(DataSpeedAvg.type)?.getValue(), activity.getStat<number>(DataStrokeRateAvg.type)?.getValue());

    if (fileActiveDuration.get(activity) === null) {
      // Contradictory file timing is unavailable, not zero or elapsed time. This
      // survives repeated same-instance generation without persisting evidence.
      const reconstructed = hasTimingReconstruction(activity);

      for (const type of [
        DataDuration.type,
        DataTimerTime.type,
        DataPause.type,
        DataMovingTime.type,
        DataPowerWork.type
      ]) {
        if (!reconstructed || isGeneratedStat(activity, type)) activity.removeStat(type);
      }
      return;
    }

    const reconstructed = reconstructedActiveDuration(activity);
    let durationStat = activity.getDuration();
    if (!durationStat) {
      const clock = recordingTimeline(activity);
      durationStat = new DataDuration(reconstructed ?? secondsFromMilliseconds(shiftRecordingTime(clock.end, -clock.start)));
      activity.setDuration(durationStat);
    }

    // If timer time not set, then assign elapsed time by default (e.g. GPX file dont support timer time)
    if (!activity.getStat(DataTimerTime.type)) {
      activity.addStat(new DataTimerTime(reconstructed ?? defaultTimerSeconds(durationStat.getValue())));
    }

    // Preserve recorded moving time; use complete nonoverlapping source laps or observed speed intervals.
    const timerTime = movingTimeLimit(activity);
    const refreshedLaps = refreshAttachedLapMovingTime(activity);
    const retainedMoving = activity.getStat<number>(DataMovingTime.type)?.getValue();

    if (retainedMoving !== undefined && retainedMoving > timerTime) removeGeneratedStat(activity, DataMovingTime.type);

    if (!activity.getStat(DataMovingTime.type)) {
      const moving = supportedActivityMovingTime(activity, timerTime, speed, refreshedLaps);

      // Zero is a valid stationary result. Unsupported movement is not timer time.
      if (moving) addGeneratedStat(activity, new DataMovingTime(moving.seconds), moving.method);
    }

    this.refreshGeneratedPause(activity, generatedActivityPause(activity, undefined, reconstructed));
  }
}

// Preserve the direct conversions and the historical destination order.
const verticalSpeedAverageUnits = [
  [DataVerticalSpeedAvgFeetPerSecond, convertSpeedToSpeedInFeetPerSecond],
  [DataVerticalSpeedAvgMetersPerMinute, convertSpeedToSpeedInMetersPerMinute],
  [DataVerticalSpeedAvgFeetPerMinute, convertSpeedToSpeedInFeetPerMinute],
  [DataVerticalSpeedAvgMetersPerHour, convertSpeedToSpeedInMetersPerHour],
  [DataVerticalSpeedAvgFeetPerHour, convertSpeedToSpeedInFeetPerHour],
  [DataVerticalSpeedAvgKilometerPerHour, convertSpeedToSpeedInKilometersPerHour],
  [DataVerticalSpeedAvgMilesPerHour, convertSpeedToSpeedInMilesPerHour]
] as const;

/** Event regeneration resolves retained observation evidence in its own event. */
export function getEventSummaryStats(event: EventInterface): DataInterface[] {
  return summarizeEvent(event);
}

/** Internal inspection of the same event summary decisions, without publication. */
export function inspectEventSummary(event: EventInterface, activities: ActivityInterface[], inspection: EventAggregationInspection): DataInterface[] {
  return summarizeEvent(event, activities, inspection);
}

/** Internal read-only policy inspection used only by optional diagnostics. */
export function inspectTrainingStressScore(activity: ActivityInterface, prepared?: ScoringDiagnosticPreparation): ReturnType<typeof inspectScore> {
  return inspectScore(activity, prepared);
}

/** Prepare imported display streams without generating activity, lap or event summaries. @internal */
export function prepareImportedChartStreams(activity: ActivityInterface, importAllowSet?: ReadonlySet<string>): void {
  // An absent selection includes every stream. An explicit one includes dependencies.
  prepareChartStreams(activity, { excludeGnss: importAllowSet?.has(DataGNSSDistance.type) === false });
}
