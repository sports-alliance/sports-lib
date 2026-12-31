export * from './fit/fit-workout-references';

export { SportsLib } from './sports-lib';

export * from './activities/activity.interface';

export type { PreciseCropOptions, StreamTransferOptions } from './activities/activity-lifecycle';

export type { RebuildableStreamJSON } from './activities/activity-json-derived';

export type { ActivityRecordingTimeline, AppliedRecordingWindow, RecordingDateAssociation } from './activities/activity-recording-timeline';

export type { ActivityCalculationStateJSON, SuuntoHeartRateSelectionJSON } from './activities/activity-calculation-state-json';

export type { ImportedHeartRateBoundary } from './activities/activity-calculation-state';

export type { CounterMovementAssociation, CounterMovementSource, CounterMovementState } from './events/utilities/native-counter-association';

export type { RecordingWindow } from './streams/recording-transform';

export type { ImportedFillTimesJSON } from './events/utilities/imported-sensor-fill-times';

export type { EventJSONOptions, LegacyJSONLoss, LegacyJSONWarning } from './events/event-json-options';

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

export type { FITChartRecording, FITChartLeg, FITChartStream, FITChartGrid, FITChartDisplayPosition, FITChartMap, FITChartLap } from './events/adapters/importers/fit/fit-chart-recording';

export * from './events/adapters/importers/gpx/importer.gpx';
export * from './events/adapters/importers/json/importer.json';

export { EventImporterSuuntoJSON, SuuntoSampleMapper, SuuntoSettingsMapper, SuuntoIntensityZonesMapper } from './events/adapters/importers/suunto/importer.suunto.json';

export * from './events/adapters/importers/suunto/importer.suunto.sml';
export * from './events/adapters/importers/tcx/importer.tcx';
export * from './events/event.interface';
export * from './events/event.json.interface';

export * from './events/event-summary';

// Named exports keep shared lazy FIT dependencies out of unrelated browser bundles.
export { ActivityUtilities } from './events/utilities/activity.utilities';

export * from './events/utilities/activity-calculations';

export * from './events/utilities/activity-calculation-diagnostics';

export type { NativeRunningPaceCoverage } from './events/utilities/native-running-pace-score';

export type { NativeTimingIssueKind } from './events/utilities/native-point-timing';

export * from './events/utilities/rr-analysis';

export * from './events/utilities/activity-durability';
export * from './events/utilities/event.utilities';
export * from './events/utilities/power-curve-sampling';
export * from './events/utilities/three-dimensional-capacity';
export * from './events/utilities/three-dimensional-impulse-response';
export * from './events/utilities/three-dimensional-impulse-response-calibration';
export * from './events/utilities/helpers';

export * from './geodesy/adapters/geolib.adapter';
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
export * from './streams/stream';

export * from './streams/ibi-stream';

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

export { normalizeTimingValidity, resolveSwimTimingSeconds } from './duration/timing-validity';

export type { TimingValidity } from './duration/timing-validity';

export type { PowerCoverage } from './activities/power-coverage';

export type { ActivityCalculationEvidence, NativeAggregationEvidence, NativePowerCapacityWitness, NativePowerCapacityCurveAssociation, PowerWitnessContribution, ConfirmedPaceExclusion, EvidenceRecordingRevision } from './activities/activity-calculation-evidence';

export type { NativeStatMetadata } from './stats/native-stat-metadata';

export type { StrokeExtremumSource, StrokeRateSource } from './stats/generated-stat-ownership';
