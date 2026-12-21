export { readFITWorkoutReferences } from './fit/fit-workout-references';
export { parseFITWahooWorkoutReferences } from './fit/wahoo-workout-references';
export type { FITWahooWorkoutReference } from './fit/wahoo-workout-references';
export type {
  FITWorkoutReferenceDiagnostic,
  FITWorkoutReferenceSession,
  FITWorkoutReferencesResult
} from './fit/fit-workout-references';

export { SportsLib } from './sports-lib';

export * from './activities/activity.interface';

export type { PreciseCropOptions, StreamTransferOptions } from './activities/activity-lifecycle';

export type { RebuildableStreamJSON } from './activities/activity-json-derived';

export type { ActivityRecordingTimeline } from './activities/activity-recording-timeline';

export type { ActivityCalculationStateJSON, SuuntoHeartRateSelectionJSON, ImportedHeartRateBoundary } from './activities/activity-editing';

export type { CounterMovementAssociation, CounterMovementSource, CounterMovementState } from './events/utilities/native-counter-association';

export type { RecordingWindow } from './streams/recording-transform';

export type { ImportedFillTimesJSON } from './events/utilities/imported-sensor-fill-times';

export type { EventJSONOptions, LegacyJSONLoss, LegacyJSONWarning } from './events/event-json-options';

export { normalizeActivityMetricSemanticsForStats } from './activities/activity.metric-semantics';
export * from './activities/activity-parsing-options';
export * from './activities/activity.json.interface';
export * from './activities/activity.types';
export type {
  DiveGasMode,
  DiveGasJSONInterface,
  DiveGasRecord,
  DiveGasStatus,
  DiveMessageIndex,
  DiveSourceRecordsJSONInterface,
  DiveSourceRecords,
  DiveSourceRecordsInput,
  DiveTankSummaryJSONInterface,
  DiveTankSummaryRecord,
  DiveTankUpdateJSONInterface,
  DiveTankUpdateRecord
} from './activities/dive-source-records';
export * from './activities/devices/device.interface';
export * from './activities/devices/device.json.interface';
export * from './constants/constants';
export * from './creators/creator.interface';
export * from './creators/creator.json.interface';
export * from './data';
export * from './duration/duration.class.interface';
export * from './events/adapters/exporters/exporter.gpx';
export * from './events/adapters/exporters/exporter.interface';
export * from './events/adapters/exporters/exporter.json';
export * from './events/adapters/file-type.enum';

export { EventImporterFIT } from './events/adapters/importers/fit/fit-importer';

export type { FITFileActivityEvent } from './events/adapters/importers/fit/fit-importer';

export * from './events/adapters/importers/gpx/importer.gpx';
export * from './events/adapters/importers/json/importer.json';

export { EventImporterSuuntoJSON, SuuntoSampleMapper, SuuntoSettingsMapper, SuuntoIntensityZonesMapper } from './events/adapters/importers/suunto/importer.suunto.json';

export * from './events/adapters/importers/suunto/importer.suunto.sml';
export * from './events/adapters/importers/tcx/importer.tcx';
export * from './events/event.interface';
export * from './events/event.json.interface';
export { EventSummary } from './events/event-summary';
export type { EventSummaryJSONInterface } from './events/event-summary';

// Named exports keep shared lazy FIT dependencies out of unrelated browser bundles.
export { ActivityUtilities } from './events/utilities/activity.utilities';

export { analyzeActivityRR } from './events/utilities/activity-rr';
export * from './events/utilities/rr-analysis';
export { RRHeartRateFilter, filterRRHeartRate } from './events/utilities/rr-heart-rate';
export type { RRHeartRateSample } from './events/utilities/rr-heart-rate';
export * from './events/utilities/activity-durability';
export * from './events/utilities/event.utilities';
export * from './events/utilities/power-curve-sampling';
export * from './events/utilities/three-dimensional-capacity';
export * from './events/utilities/three-dimensional-impulse-response';
export * from './events/utilities/three-dimensional-impulse-response-calibration';
export * from './events/utilities/helpers';

export { GeoLibAdapter } from './geodesy/adapters/geolib.adapter';

export * from './id/id.class.interface';
export * from './intensity-zones/intensity-zones.interface';
export * from './intensity-zones/intensity-zones.json.interface';
export * from './laps/lap.interface';
export * from './laps/lap.json.interface';
export * from './laps/lap.types';
export * from './meta-data/event-meta-data.interface';
export * from './meta-data/meta-data';
export type { GoogleHealthAPIEventMetaDataJsonInterface } from './meta-data/meta-data.json.interface';
export * from './privacy/privacy.class.interface';
export * from './routes';
export * from './serializable/serializable.class.interface';
export * from './service-tokens/oauth1-service-token.interface';
export * from './service-tokens/oauth2-service-token.interface';
export * from './stats/stats.class.interface';
export * from './stats/stats.utilities';
export * from './streams/compressed.stream.interface';
export * from './streams/stream.filter.interface';

export { Stream } from './streams/stream';

export type { NativeStream, StreamJSONInterface, StreamIntervalSupport } from './streams/stream';

export { IBIStream } from './streams/ibi-stream';
export * from './streams/stream.interface';

export type { NativeObservationsJSON, NativeSampleJSONOverride, NonFiniteSampleJSON, RecordingValuesJSON, StreamProjectionJSON, StreamRecordingJSON, StreamJSONOptions } from './streams/recording-json';

export type { SampleValidity, SampleOrigin, SampleId, SampleEvidence, NativeSampleInput, NativeSample, NativeTimingEvidence, NativeSampling, NativeSampleVisitor, NativeSampleRange, StreamSamplingOptions } from './streams/native-stream';

export * from './swim-lengths/swim-length';
export * from './swim-lengths/swim-length.interface';
export * from './swim-lengths/swim-length.json.interface';
export * from './tiles/tile.settings.interface';
export * from './users/settings/dashboard/user.dashboard.settings.interface';
export * from './users/settings/user.app.settings.interface';
export * from './users/settings/user.chart.settings.interface';
export * from './users/settings/user.map.settings.interface';
export * from './users/settings/user.my-tracks.settings.interface';
export * from './users/settings/user.settings.interface';
export * from './users/settings/user.summaries.settings.interface';
export * from './users/settings/user.unit.settings.interface';
export * from './users/user';
export * from './users/user.export-to-csv.settings.interface';
export * from './users/user.service.meta.interface';

export type {
  TrainingStressScorePreference,
  TrainingStressScoreHrAlgorithm,
  TrainingStressScoreCalibration,
  TrainingStressScoreReason,
  TrainingStressScoreEvaluation,
  TrainingStressScoreEvaluations
} from './events/utilities/tss/tss-evaluation';
export { supportsRunningPaceTrainingStressScore } from './events/utilities/tss/tss-eligibility';

export * from './duration/timing-validity';

export type { PowerCoverage } from './activities/power-coverage';

export { isValidTrainingStressScoreHrCalibration } from './events/utilities/tss/tss-evaluation';

export type { ActivityCalculationEvidence, NativeAggregationEvidence, NativePowerCapacityWitness, NativePowerCapacityCurveAssociation, PowerWitnessContribution, ConfirmedPaceExclusion, EvidenceRecordingRevision } from './activities/activity-calculation-evidence';

export type { NativeStatMetadata } from './stats/native-stat-metadata';
