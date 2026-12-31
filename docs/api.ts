/**
 * The supported API surface for the generated reference.
 *
 * This file is intentionally documentation-only. It does not replace the package entry point;
 * it defines the stable, consumer-oriented view that is published to GitHub Pages.
 * DynamicDataLoader's summary-family maps include speed, swim pace, air power and partial dive families.
 * Unit-type lookups agree with value conversion for summary metrics and empty unit selections; summary preferences
 * exclude units from other metric families. Feet-, mile- and yard-based metric variants report imperial unit-system
 * metadata. Within a release, the root and metrics package entries share these classes, metric tokens and JSON representations.
 * Missing per-yard average swim pace derives from the canonical swim average; existing values retain priority.
 * Older incorrect derived values need targeted source reparsing, independently of the metadata-only corrections.
 * The public `EventImporterJSON.getEventFromJSON`, `getActivityFromJSON` and `getStreamFromJSON` methods are described in
 * [native JSON round trips](guides/exporting.md#native-json-round-trips).
 *
 * @module API
 */

/**
 * Primary import/export facade. Native JSON restoration preserves applicable explicit stats except
 * Diving-group terrain summaries, and keeps missing pace summaries absent until regeneration. Historical JSON
 * hydration fills eligible missing speed-derived pace on events, activities, and laps.
 * GPX route exports emit links before route numbers and waypoint symbols/types,
 * following the GPX 1.1 metadata sequence.
 * FIT imports preserve credible session timestamps without duration summaries; recovery uses session-owned
 * records, allowing whole-file record bounds only for a sole session. Existing affected imports require reparsing.
 * A sole explicit FIT session with ordered endpoint-spanning records and complete corroborated timer intervals
 * retains full chronology across long pauses, with active duration and configured duration limits unchanged.
 * Whole-workout timing recovery and pool timing rejection require any explicit session count to agree;
 * missing sessions or multiple activity summaries cannot supply sole-session ownership. Absent legacy counts remain compatible.
 * FIT activity imports reject explicit non-activity file types; FIT courses use the route importer.
 * FIT route import/export retains Road Running, Road/Track/Gravel Cycling, Cyclocross, Indoor Walking and
 * Skate Skiing through standard sport/sub-sport pairs. Courses without a recognized subtype retain the parent sport.
 * Completed activity_summary files retain their recorded sessions without sessionless synthesis.
 * A single declared missing final FIT session becomes Unknown Sport only with corroborated timer, record and
 * distance bounds. Earlier legs retain their samples and calibration; ambiguous laps are not reassigned.
 * The recovered leg does not inherit sport-only activity metrics or unrelated/ambiguous user metrics.
 * A user-metric observation requires one explicit start matching that leg.
 * Recovery requires original-file reparse and consumer reconciliation of child identities and user controls.
 * Suunto JSON/SML separates active and elapsed timing. Contradictory active duration needs independent
 * source evidence; unresolved duration-dependent load and durability stay unavailable without changing JSON schemas.
 * Native movement pairs original coordinates on their precise clock and generates ending speed intervals across eligible distance endpoints.
 * Reported distance and recorded speed retain authority; corroborated counter defects use eligible geographic rates.
 * Power summaries, coverage/windows and derived side watts read original samples, ignoring attached stream filters.
 * Lap power extrema include a leading partial reading only when it supports active time inside the lap.
 * Power curves keep active timer segments separate, including a stop/resume at the same timestamp.
 * FIT session/lap balance summaries retain hundredths precision independently of record balance streams.
 * Multisport Average Power and W/kg weight leg means by timer duration; missing power is not zero and unknown timing
 * makes that aggregate unavailable. Regenerate event summaries to apply this rule to existing leg statistics.
 * Native Suunto multisport laps use timestamped, sport-owned windows; cross-leg laps stay on their ending leg
 * without deriving whole-lap averages or sport semantics from only that leg. Historical matching needs source reparse.
 * A final lap summary keeps its own manual/automatic counter even when only one counter flushes at Stop.
 * A concurrent manual summary cannot resolve an ambiguous automatic remainder; that remainder stays unassigned.
 * Final-batch recovery requires the final leg's latest Activity summary and preserves explicit lap endpoints.
 * Suunto mixed-sport legs require leg-owned speed-zone thresholds. GPX imports recognize namespace-qualified
 * ClueTrust GPXDATA HR observations without changing canonical metric tokens or JSON schemas.
 * Native JSON retains child activity names. GPX schema versions do not populate creator manufacturer metadata.
 * GPX point times accept date-time text or exactly 13-digit Unix milliseconds; invalid times fail before streams
 * are allocated. Successful historical imports need no reparse for this compatibility change.
 * GPX retains directly owned v2 speed in m/s, with narrow evidenced v1 exporter compatibility and existing
 * direct-field precedence. Historical recovery requires original-file reparse; metric names and JSON stay stable.
 * TCX accepts summary laps without tracks. When activities are present, missing laps in every activity
 * cause `EVENT_EMPTY_ERROR`. Missing laps in only some activities cause `PARSING_LIB_ERROR` for the whole file.
 * TCX sport aliases resolve to canonical types; unrecognized or absent sport labels remain Unknown Sport.
 * TCX retains finite recorded speed from a single ActivityExtension/v2 TPX directly under a trackpoint when
 * Extensions is absent. Wrapped extensions retain precedence; historical missing speed requires original-file reparse.
 * Compatibility scalars reject non-namespace attributes and competing namespace lookalikes.
 * Recognized COROS direct Extensions/Speed uses km/h and is normalized to m/s for streams and lap calculations.
 * Position/AltitudeMeters can supply missing standard altitude in metres. Both paths reject ambiguous candidates,
 * retain existing canonical metrics and require source reparse; unsupported TPX/Cadence units are not inferred.
 * Each TCX trackpoint uses valid direct Cadence, including zero, or its own wrapped Extensions/TPX/RunCadence.
 * Values retain their recorded scale. Reparse affected TCX files to recover previously missed readings.
 * Recorded lap cadence must belong directly to its lap. Descendant trackpoint cadence does not supply lap summaries.
 * Versioned native event and activity JSON including nested laps retains explicit nonfinite summary values through
 * nonFiniteStats tags. Legacy exports and route JSON omit nonfinite scalar summaries. Restoration skips untagged null
 * or nonfinite scalar summary values before resolving aliases.
 * Suunto-created FIT training/flexibility_training (10/19) imports preserve the existing Stretching classification.
 * Other distinct Suunto export pairs reuse existing canonical sports; explicit Kettlebell and Telemark Skiing
 * profiles refine their shared pairs using recorded creator identity and decoded FIT fields.
 *
 * @category Import and export
 */
export { SportsLib } from '../src/index';

export type { FITChartRecording, FITChartLeg, FITChartStream, FITChartGrid, FITChartDisplayPosition, FITChartMap, FITChartLap } from '../src/index';
/**
 * Suunto SML imports load the XML parser when getFromXML is called; failures reject its promise.
 * JSON imports and ordinary package imports do not load the XML parser.
 * SML retains fractional sample and beat clocks, original source positions and supported pause representations.
 * @category Import and export
 */
export { EventImporterSuuntoSML } from '../src/events/adapters/importers/suunto/importer.suunto.sml';

/** DeviceLog JSON import and synchronously accessible source field mappings.
 * @category Import and export
 */
export { EventImporterSuuntoJSON, SuuntoSampleMapper } from '../src/events/adapters/importers/suunto/importer.suunto.json';
/** Positional activity GPX uses TrackPointExtension/v2, preserving finite nonnegative speed including zero.
 * @category Import and export
 */
export { EventExporterGPX } from '../src/events/adapters/exporters/exporter.gpx';

export type { EventGPXOptions, GPXTiming } from '../src/events/adapters/exporters/exporter.gpx';

export { EventExporterJSON } from '../src/events/adapters/exporters/exporter.json';
/** Lazy event summaries for dashboards and lists, with canonical metric construction on demand, display pace derivation
 * and stable enumeration. Use the full native event importer to restore recording and overlap evidence.
 * @category Activities and events
 */
export { EventSummary } from '../src/events/event-summary';
export type { EventSummaryJSONInterface } from '../src/events/event-summary';
/**
 * Recorded sustainable-distance estimates, distinct from travelled or target distance.
 * Canonical metres and minimum; miles variants are presentation only. Suunto source values
 * are in metres and are retained without scaling.
 * @category Data
 */
export {
  DataEstimatedSustainableDistance,
  DataEstimatedSustainableDistanceMin,
  DataEstimatedSustainableDistanceMiles,
  DataEstimatedSustainableDistanceMinMiles
} from '../src/data/data.estimated-sustainable-distance';
export type { EventExporter } from '../src/events/adapters/exporters/exporter.interface';

/**
 * Opt-in source metadata reader with dynamic developer-field resolution, isolated diagnostics and no activity writes.
 * Invalid optional session context does not discard independent Guide evidence; ambiguous Guide groups are rejected.
 * @category FIT workout references
 */
export { readFITWorkoutReferences } from '../src/fit/fit-workout-references';
export type {
  FITWorkoutReferencesResult,
  FITWorkoutReferenceSession,
  FITWorkoutReferenceDiagnostic
} from '../src/fit/fit-workout-references';
/**
 * Strict JSON snapshot validation for observed Wahoo app reference metadata.
 * Does not authenticate an account, associate sessions or assert completion.
 * @category FIT workout references
 */
export { parseFITWahooWorkoutReferences } from '../src/fit/wahoo-workout-references';
export type { FITWahooWorkoutReference } from '../src/fit/wahoo-workout-references';
/**
 * Serializable source metadata with unversioned references or definitions values and strict JSON validation.
 * @category FIT workout references
 */
export {
  DataFITTrainingFileReferences,
  DataFITWorkoutDefinitions,
  DataSuuntoPlusGuideReferences
} from '../src/data/data.workout-references';
export type {
  FITTrainingFileReference,
  FITWorkoutDefinition,
  SuuntoPlusGuideReference,
  SuuntoPlusGuideExporter,
  FITTrainingFileReferencesValue,
  FITWorkoutDefinitionsValue,
  SuuntoPlusGuideReferencesValue
} from '../src/data/data.workout-references';

/**
 * FIT device metadata can retain all rows or compact unchanged runs per device index, including interleaved devices.
 * @category Parsing options
 */
export { ActivityParsingOptions } from '../src/activities/activity-parsing-options';
export type {
  ActivityParsingOptionsInput,
  ActivityParsingStreamOptions,
  GeographicSmoothing,
  ActivityParsingTCXOptions,
  ActivityParsingTssOptions,
  ActivityParsingTssOverridesOptions
} from '../src/activities/activity-parsing-options';
export { RouteParsingOptions } from '../src/routes/route-parsing-options';
export type {
  RouteParsingGPXOptions,
  RouteParsingOptionsInput,
  RouteParsingStreamOptions
} from '../src/routes/route-parsing-options';

/**
 * Duration, timer, moving-time and pause getters return their Data class or undefined when absent.
 * Keep measured zero distinct from missing timing; do not reconstruct rejected timing from elapsed dates.
 * `addDataToStream()` edits the original values and invalidates calculated interval evidence, even with a read filter.
 * @category Activities and events
 */
export type { ActivityInterface } from '../src/activities/activity.interface';

/** @category Activities and events */
export type { ActivityRecordingTimeline, AppliedRecordingWindow, RecordingDateAssociation } from '../src/activities/activity-recording-timeline';

export type { ActivityCalculationStateJSON, SuuntoHeartRateSelectionJSON } from '../src/activities/activity-calculation-state-json';

export type { ImportedHeartRateBoundary } from '../src/activities/activity-calculation-state';

export type { CounterMovementAssociation, CounterMovementSource, CounterMovementState } from '../src/events/utilities/native-counter-association';

export type { RecordingWindow } from '../src/streams/recording-transform';

export type { ImportedFillTimesJSON } from '../src/events/utilities/imported-sensor-fill-times';

/** @category Activities and events */
export type { PreciseCropOptions, StreamTransferOptions } from '../src/activities/activity-lifecycle';

export type { RebuildableStreamJSON } from '../src/activities/activity-json-derived';

export type { ActivityJSONInterface, ActivityRecordingJSON, TimingReconstructionJSON, LegacyTimingValue } from '../src/activities/activity.json.interface';
/**
 * Structured FIT gas and tank records are native activity JSON data, not
 * numeric metrics. `ActivityInterface.getDiveSourceRecords()` preserves their
 * source order and parser-decoded units; native JSON uses UTC milliseconds for
 * tank timestamps. Sports Lib does not derive a gas-to-tank association or
 * consumption summary.
 *
 * @category Activities and events
 */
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
} from '../src/activities/dive-source-records';
/**
 * Canonicalizes unambiguous activity-summary semantics: cadence-shaped stroke-rate summaries
 * become `Stroke Rate`, with independently supplied values preferred over generated siblings.
 * Homogeneous Diving-group summaries omit terrain metrics.
 *
 * @category Activities and events
 */
export { normalizeActivityMetricSemanticsForStats } from '../src/activities/activity.metric-semantics';
/**
 * Canonical activity types, activity groups, and alias resolution. `Skating` and `Inline Skating`
 * belong to `skating_group`, while `Ice Skating` remains a winter sport. Aerial activities expose
 * vertical-speed derivation; Motorized and Adaptive Mobility activities do not receive calculated
 * TSS or durability, but preserve source-imported TSS. Snorkeling and Mermaiding are canonical
 * diving activities, whose terrain summaries are excluded while raw source streams remain available.
 * Meditation belongs to Indoor Sports; the FIT `generic/breathing` classification defaults to Meditation.
 * Padel belongs to Team/Racket; the FIT `racket/padel` classification resolves to Padel.
 * Racket Sport (FIT 64) and Ultimate Disc belong to Team/Racket; Para Sport (FIT 68) belongs to Unspecified.
 * Bare Racket preserves its broad category; recognized racket sub-sports or precise racket profiles retain their specific type.
 * A recognized Para Sport profile can identify its discipline. Ultimate Disc/Ultimate Frisbee require explicit names; sub-sport 92 alone is ambiguous.
 * AMRAP, EMOM, and Tabata retain separate canonical types, including FIT pairs 62/73, 62/74, and 62/75.
 * E-Bike Fitness (21/28), Casual Walking (11/30), and Bike Commute (2/48) reuse E-Biking, Walking, and Cycling.
 * Dynamic Apnea (53/121, also 85/121) retains its own type in Diving. Workout-specific sub-sports require their documented parents.
 * Garmin profile names preserve canonical sports: Road Bike keeps Road Cycling and XC Classic Ski keeps Classic Crosscountry Skiing.
 * Other aliases include Bike Indoor, Bike Tour, Gravel Bike, MTB, Climb Indoor, Row Indoor, XC Skate Ski, Pool Swim, Bike, eBike, Cardio, Floor Climb, Strength, Fish, Horseback, Hunt, Kayak, and Row.
 * Provider name resolution accepts optional Garmin, Polar or Strava context for source-specific names.
 * The expanded catalog has 284 canonical types; Polar profile refinements require compatible FIT parents.
 * Dance styles, static/dynamic mobility, classic skiing, road sports and named Les Mills classes remain distinct.
 * Parkour belongs to Performance, Vertical Running to Trail Running, and Spearfishing to Diving.
 * Explicit profiles preserve these names; Suunto Running/Trail requires a Vertical Running profile to distinguish it.
 * Broad stored canonical names remain readable; recovering specific historical names requires retained source information.
 * Name lookup rejects non-string values and inherited object keys; invalid native JSON sport names restore Unknown Sport.
 * LES MILLS RPM, SPRINT and THE TRIP retain Indoor Cycling's trainer flag through serialization.
 * Decoded scuba and apnea names retain their specific classification across capitalization and separators.
 * Explicit Garmin Breathwork stays distinct from Meditation; Snorkel requires its recorded profile name.
 * These aliases normalize through FIT sport/profile fallback and native JSON, retaining each canonical type's group and calculations.
 * Specific incompatible FIT classifications take precedence; arbitrary activity titles do not identify a profile name.
 * Pickleball belongs to Team/Racket; FIT `racket/pickleball` (64/84) preserves it separately from Racquet Ball and Padel.
 * Platform Tennis belongs to Team/Racket; FIT `racket/platform` (64/93) preserves it separately from Tennis and Padel.
 * Shooting and Geocaching belong to Outdoor Adventures; explicit FIT sports 56 and 87 retain their distinct canonical types.
 * Pool Apnea belongs to Diving; explicit FIT sport 85 preserves it separately from Free Diving and excludes terrain summaries.
 * Mobility belongs to Indoor Sports; explicit FIT sport 86 preserves it separately from Flexibility Training and Stretching.
 * Video Gaming belongs to Unspecified; explicit FIT sport 63 and Gaming aliases resolve to it without calculated TSS.
 * Video Gaming retains source-imported TSS; the shared FIT esport sub-sport does not establish Video Gaming on its own.
 * Grinding belongs to Water Sports; explicit FIT sport 59 preserves sailing winch activity.
 * Indoor Grinding belongs to Indoor Sports; FIT grinding/indoor_grinding (59/71) and Grind Onshore names preserve it separately.
 * Sail Racing belongs to Water Sports; FIT sailing/sail_race (32/65) and Sail Race names preserve it separately from Sailing.
 * Rucking belongs to Outdoor Adventures; FIT hiking/rucking (17/124) preserves it separately from Hiking and Walking.
 * Sailing Expedition belongs to Water Sports; FIT sailing/expedition (32/66) and Sail Expedition names preserve it separately.
 * CCR Diving belongs to Diving; FIT diving/ccr_diving (53/63) preserves the closed-circuit rebreather type and excludes terrain summaries.
 * Walking, Indoor Walking, and Nordic Walking belong to WalkingGroup; the indoor hint is independent of group membership.
 * FIT walking/indoor_walking (11/27) and fitness_equipment/indoor_walking (4/27) preserve Indoor Walking.
 * Obstacle Racing and Ultra Running belong to Running; FIT running/obstacle (1/59) and running/ultra (1/67) preserve them.
 * FIT cycling/enduro (2/123) reuses Enduro MTB; ambiguous Enduro names without cycling context do not establish it.
 * Rally belongs to Motorized; FIT motor_sports/rally (81/125) preserves it without calculating TSS.
 * FIT Spin (2/5) reuses Indoor Cycling; cycling/e_bike_mountain (2/47) reuses E-Mountain Biking, like e_biking/47.
 * Adventure Race (18/82, 1/82) reuses Adventure Racing; Fly Paraglide (20/111) reuses Paragliding.
 * Broad Hockey (73), Winter Sport (58), Team Sport (70), and Water Sport (78) preserve the source category without guessing subtypes.
 * Paramotoring (20/112) belongs to Aerial Sports; RC Drone Flying (20/39) belongs to Unspecified. Both retain imported TSS only.
 * E-Enduro MTB belongs to Mountain Biking; FIT cycling/e_bike_enduro (2/127) retains gravity-MTB durability exclusion.
 * Track Cycling (2/13) and Recumbent Cycling (2/10) belong to Cycling without assuming an indoor venue.
 * Speed Walking (11/31) belongs to Walking, without inferring race-walking rules.
 * Whitewater Kayaking (41/41) and Whitewater Rafting (42/41) remain separate Water Sports types.
 * Wingsuit Flying (20/40), Brick Training (18/80), and Hunting with Dogs (28/72) belong to Aerial Sports, Performance, and Outdoor Adventures.
 * Explicit Indoor Track and Indoor Track Running names preserve Indoor Track Running; bare running/track remains ambiguous.
 * BMX belongs to Cycling; FIT cycling/bmx (2/29) preserves it separately from general Cycling.
 * Indoor Skiing belongs to Indoor Sports; FIT fitness_equipment/indoor_skiing (4/25) and XC Ski Indoor names preserve it.
 * ATV and Motocross belong to Motorized; FIT motorcycling/atv (22/35) and motorcycling/motocross (22/36) preserve them.
 * Pool Triathlon belongs to Performance; FIT multisport/pool_triathlon (18/126) preserves it without assuming all legs are indoors.
 * Indoor Hand Cycle belongs to Cycling; FIT cycling/indoor_hand_cycling (2/88) preserves its indoor hint and existing cycling calculations.
 * Indoor Wheelchair Push Walk and Run belong to Adaptive Mobility; FIT pairs 65/86 and 66/87 retain their separate indoor types.
 * Overlanding belongs to Motorized; Overland names and the overland sub-sport under motorized parents retain it without calculated TSS.
 * Trucker Workout belongs to Indoor Sports; generic, fitness_equipment, and training parents with sub-sport 83 identify exercise during driving breaks.
 * FIT Dance (sport 83) reuses the existing Dancing type in Indoor Sports.
 * Jump Rope belongs to Indoor Sports; explicit FIT sport 84 preserves it separately from Pickleball sub-sport 84.
 * Disc Golf belongs to Team/Racket, distinct from Golf and Frisbee; FIT `disc_golf` and explicit Frisbee golf names resolve to it.
 * Lacrosse belongs to Team/Racket; FIT sport 74 and explicit Lacrosse names preserve its distinct canonical type.
 * Water Tubing belongs to Water Sports; explicit FIT sport 76 preserves it separately from Water Skiing and Wakeboarding.
 * Wakesurfing belongs to Water Sports; explicit FIT sport 77 preserves it separately from Surfing and Wakeboarding.
 * Archery belongs to Outdoor Adventures; explicit FIT sport 79 preserves it separately from Hunting.
 * Mixed Martial Arts belongs to Indoor Sports; explicit FIT sport 80 and MMA aliases preserve it separately from Combat and Boxing.
 * Field Hockey belongs to Team/Racket; FIT `hockey/field` resolves to it across manufacturers.
 * Suunto FIT `generic/match` resolves to Field Hockey using creator identity.
 * Ice Hockey belongs to Team/Racket; FIT `hockey/ice` resolves to it across manufacturers.
 * Chores belongs to Unspecified; Suunto FIT `generic/exercise` resolves to it using creator identity.
 * Hand Cycle belongs to Cycling; the FIT `cycling/hand_cycling` classification resolves to Hand Cycle.
 * Suunto FIT `generic/hand_cycling` resolves to the existing Wheel Chair type in Adaptive Mobility using creator identity.
 * Wheelchair Push Walk and Wheelchair Push Run belong to Adaptive Mobility, distinct from general Wheel Chair.
 * FIT `wheelchair_push_walk` and `wheelchair_push_run` preserve the distinct push modes across manufacturers before profile fallbacks.
 * Cyclocross belongs to Cycling; the FIT `cycling/cyclocross` classification resolves to Cyclocross.
 * Gravel Cycling belongs to Cycling; FIT `cycling/gravel_cycling` and the `GravelRide` alias resolve to Gravel Cycling.
 * E-Mountain Biking belongs to Mountain Biking; FIT `e_biking/e_bike_mountain` and `EMountainBikeRide` resolve to it.
 * Splitboarding belongs to Winter Sports; the FIT `snowboarding/backcountry` classification resolves to Splitboarding.
 * Ski Mountaineering belongs to Winter Sports; FIT `mountaineering/backcountry` resolves to Ski Mountaineering.
 * Skate Skiing belongs to Winter Sports; FIT `cross_country_skiing/skate_skiing` resolves to Skate Skiing.
 * FIT `backcountry` sub-sports require sport context and do not classify unrelated sports as skiing.
 * Track Running belongs to Running and recognizes explicit Track Run/Track Running sport or profile names.
 * FIT `running/track` honors explicit Track Running or Track and Field profiles; the pair alone remains Running.
 *
 * Every canonical type has exactly one group; group member lists contain each type once, including all intentionally unspecified types.
 * Indoor status is an independent hint and does not move an activity out of its sport family.
 *
 * @category Activities and events
 */
export { ActivityTypeGroups, ActivityTypes, ActivityTypesHelper } from '../src/activities/activity.types';
export type { ActivityTypeGroup, ActivityTypeSource } from '../src/activities/activity.types';
/**
 * Duration, timer, moving-time and pause getters may return undefined, as on activities and laps.
 * @category Activities and events
 */
export type { EventInterface } from '../src/events/event.interface';

export type { EventJSONOptions, LegacyJSONLoss, LegacyJSONWarning } from '../src/events/event-json-options';

export type { EventJSONInterface, EventObservationOverlapJSON } from '../src/events/event.json.interface';

export { FileType } from '../src/events/adapters/file-type.enum';

/**
 * First-class routes and route files serialize without non-finite scalar summaries.
 * Native JSON restoration skips legacy null/non-finite summaries and aggregates child routes
 * only when no valid file-level summary remains; geometry, streams and metadata retain their contracts.
 * @category Routes
 */
export { Route, RouteFile, RouteStream } from '../src/routes';
export type {
  RouteFileInterface,
  RouteFileJSONInterface,
  RouteInterface,
  RouteJSONInterface,
  RouteLinkInterface,
  RouteMetadataInterface,
  RoutePointInterface,
  RouteStreamDataItem,
  RouteStreamInterface,
  RouteWaypointInterface
} from '../src/routes';
export {
  ROUTE_PREVIEW_DEFAULT_MAX_POINTS_PER_ROUTE,
  ROUTE_PREVIEW_DEFAULT_MAX_POINTS_PER_SEGMENT,
  ROUTE_PREVIEW_ENCODING,
  ROUTE_PREVIEW_POLYLINE_PRECISION,
  ROUTE_PREVIEW_VERSION,
  RoutePreviewUtilities,
  buildRoutePreviewBounds,
  decodeRoutePolyline5,
  encodeRoutePolyline5,
  mergeRoutePreviewBounds,
  simplifyCoordinatePairsVisvalingamWhyatt
} from '../src/routes/route-preview.utilities';
export type {
  CoordinatePairSimplificationOptions,
  CoordinatePairSimplificationResult
} from '../src/routes/route-preview.utilities';
export type {
  RoutePreviewBoundsInterface,
  RoutePreviewCoordinateInterface,
  RoutePreviewJSONInterface,
  RoutePreviewOptions,
  RoutePreviewRouteFileSourceInterface,
  RoutePreviewRouteSourceInterface,
  RoutePreviewSegmentJSONInterface
} from '../src/routes/route-preview.interface';
export { RouteFileUtilities } from '../src/routes/route-file.utilities';
export { RouteUtilities } from '../src/routes/route.utilities';

/** Timestamped native observations and protected compatibility views.
 * Recording clones and library-owned display preparation retain available legacy interval weights. Observable interval corrections update retained weights; explicit replacement invalidates them.
 * @category Streams, stats, and data
 */
/** Legacy-compatible stream class; native factory streams and explicit sampled reads retain original timing. */
export { Stream } from '../src/streams/stream';

export type { StreamDataItem, StreamInterface, NativeStreamInterface } from '../src/streams/stream.interface';

export type { NativeStream, StreamJSONInterface, StreamIntervalSupport } from '../src/streams/stream';

export type { NativeObservationsJSON, NativeSampleJSONOverride, NonFiniteSampleJSON, RecordingValuesJSON, StreamProjectionJSON, StreamRecordingJSON, StreamJSONOptions } from '../src/streams/recording-json';

export type { StreamFilterInterface } from '../src/streams/stream.filter.interface';

export type {
  SampleValidity,
  SampleOrigin,
  SampleId,
  SampleEvidence,
  NativeSampleInput,
  NativeSample,
  NativeTimingEvidence,
  NativeSampling,
  NativeSampleVisitor,
  NativeSampleRange,
  StreamSamplingOptions
} from '../src/streams/native-stream';

/** Summary access includes `getDistance(): DataDistance | undefined`; check availability without discarding a valid zero. */
export type { StatsClassInterface } from '../src/stats/stats.class.interface';
/** Shared summary serialization omits non-finite scalar numbers while preserving finite zero and structured stats. */
export { StatsUtilities } from '../src/stats/stats.utilities';
export type { NumericRecordAggregation } from '../src/stats/stats.utilities';
export { Data, DataArray, DataBare, DataBoolean, DataNumber, DataString } from '../src/data';
export type {
  DataInterface,
  DataJSONInterface,
  DataJSONPrimitive,
  DataJSONValue,
  DataPositionInterface,
  DefaultDataClassValue,
  DefaultDataValue
} from '../src/data';
export { UnitSystem } from '../src/data/data.interface';
/**
 * Estimated horizontal and vertical position error in meters. Base and Average/Minimum/Maximum
 * metrics display one decimal place while retaining full-precision canonical numeric JSON.
 *
 * @category Streams, stats, and data
 */
export {
  DataEHPE,
  DataEHPEAvg,
  DataEHPEMax,
  DataEHPEMin,
  DataEVPE,
  DataEVPEAvg,
  DataEVPEMax,
  DataEVPEMin
} from '../src/data';
/**
 * Canonical running-dynamics metrics. FIT protocol fields named `stance_time*` map to the
 * Ground Contact Time family; those protocol names are not public metric tokens. Suunto running
 * flight time and contact-time-to-flight-time ratio remain distinct from jump hang time and FIT
 * ground-contact-time percentage.
 *
 * @category Streams, stats, and data
 */
export {
  DataContactTimeToFlightTimeRatio,
  DataContactTimeToFlightTimeRatioAvg,
  DataContactTimeToFlightTimeRatioMax,
  DataContactTimeToFlightTimeRatioMin,
  DataGroundContactTime,
  DataGroundContactTimeAvg,
  DataGroundContactTimeBalanceLeft,
  DataGroundContactTimeBalanceRight,
  DataGroundContactTimeMax,
  DataGroundContactTimeMin,
  DataGroundContactTimePercentage,
  DataGroundContactTimePercentageAvg,
  DataGroundContactTimePercentageMax,
  DataGroundContactTimePercentageMin,
  DataRunningFlightTime,
  DataRunningFlightTimeAvg,
  DataRunningFlightTimeMax,
  DataRunningFlightTimeMin
} from '../src/data';
/**
 * Provider-neutral Health and sleep scalar data classes.
 *
 * @category Health and sleep
 * @category Streams, stats, and data
 */
export {
  DataActiveDuration,
  DataActiveEnergy,
  DataAltitude,
  DataBasalEnergy,
  DataBloodOxygenSaturation,
  DataBloodPressureDiastolic,
  DataBloodPressureSystolic,
  DataBodyEnergy,
  DataBodyEnergyChange,
  DataBodyFat,
  DataBodyMassIndex,
  DataBodyWater,
  DataBoneMass,
  DataDistance,
  DataSwimDistance,
  SwimDistanceUnits,
  DataFitnessAge,
  DataFloorsClimbed,
  DataHeartRate,
  DataHeartRateVariability,
  DataModerateIntensityDuration,
  DataMuscleMass,
  DataPulseRate,
  DataRecoveryScore,
  DataRespirationRate,
  DataRestingHeartRate,
  DataSkinTemperatureDeviation,
  DataSleepAwakeDuration,
  DataSleepBloodOxygenSaturationMax,
  DataSleepDeepDuration,
  DataSleepDuration,
  DataSleepHeartRateAvg,
  DataSleepHeartRateMin,
  DataSleepHRVAvg,
  DataSleepHRVOvernight,
  DataSleepHRVSampleCount,
  DataSleepInBedDuration,
  DataSleepLightDuration,
  DataSleepRemDuration,
  DataSleepRespirationRateAvg,
  DataSleepRestingHeartRate,
  DataSleepScore,
  DataSleepUnknownDuration,
  DataSleepUnmeasurableDuration,
  DataSteps,
  DataStressDuration,
  DataStressLevel,
  DataStressState,
  DataTotalEnergy,
  DataVigorousIntensityDuration,
  DataVO2Max,
  DataWeight,
  DataWheelchairPushDistance,
  DataWheelchairPushes
} from '../src/data';

/** @category Unit settings */
export {
  DaysOfTheWeek,
  DistanceUnits,
  GradeAdjustedPaceUnits,
  GradeAdjustedSpeedUnits,
  PaceUnits,
  SpeedUnits,
  SwimPaceUnits,
  VerticalSpeedUnits,
  WeightUnits,
  ElevationUnits
} from '../src/users/settings/user.unit.settings.interface';
export type { UserUnitSettingsInterface } from '../src/users/settings/user.unit.settings.interface';

export {
  DataCadence,
  DataStrokeRate,
  DataStrokeRateAvg,
  DataStrokeRateMax,
  DataStrokeRateMin,
  DataDepth,
  DataDepthAvg,
  DataDepthAvgFeet,
  DataDepthFeet,
  DataDepthMax,
  DataDepthMaxFeet,
  DataAirTimeRemaining,
  DataBottomTime,
  DataCNSLoad,
  DataDiveAscentRate,
  DataDiveAscentRateAvg,
  DataDiveAscentRateAvgFeetPerSecond,
  DataDiveAscentRateFeetPerSecond,
  DataDiveAscentRateMax,
  DataDiveAscentRateMaxFeetPerSecond,
  DataDiveAscentTime,
  DataDiveDescentRateAvg,
  DataDiveDescentRateAvgFeetPerSecond,
  DataDiveDescentRateMax,
  DataDiveDescentRateMaxFeetPerSecond,
  DataDiveDescentTime,
  DataDiveHangTime,
  DataDiveNumber,
  DataEndingCNSLoad,
  DataEndingN2Load,
  DataN2Load,
  DataNextStopDepth,
  DataNextStopDepthFeet,
  DataNextStopTime,
  DataNoDecompressionLimit,
  DataOxygenToxicity,
  DataPO2,
  DataPressureSAC,
  DataPressureSACAvg,
  DataRMV,
  DataRMVAvg,
  DataStartingCNSLoad,
  DataStartingN2Load,
  DataSurfaceInterval,
  DataTimeToSurface,
  DataVolumeSAC,
  DataVolumeSACAvg,
  DataCriticalPower,
  DataDuration,
  DataEvent,
  DataEnergy,
  DataMetabolicCalories,
  DataIntensity,
  DataMovingTime,
  DataPause,
  DataPower,
  // Preserves explicit zero W/kg when restoring serialized curve points.
  DataPowerCurve,
  DataPowerWattsPerKg,
  DataRiderPositionChangeEvent,
  DataSpeed,
  DataStartEvent,
  DataStopAllEvent,
  DataStopEvent,
  DataThreeDimensionalStrainEvidence,
  DataTimerTime,
  DataWPrime
} from '../src/data';
export type { DataPowerCurvePoint } from '../src/data/data.power-curve';
export type {
  AerobicDurabilityEvidence,
  DurabilityContext,
  DurabilityDiscipline,
  DurabilityEligibility,
  DurabilityEligibilityReason,
  DurabilityEvidence,
  DurabilityEvidenceValue,
  DurabilityOutputSource,
  DurabilityOutputUnit,
  PoolDurabilityEvidence
} from '../src/data/data.durability-evidence';
export {
  THREE_DIMENSIONAL_STRAIN_LEGACY_PROTOCOL_VERSION,
  THREE_DIMENSIONAL_STRAIN_PROTOCOL_VERSION
} from '../src/data/data.three-dimensional-strain-evidence';
export type {
  ThreeDimensionalStrainDiscipline,
  ThreeDimensionalStrainEligibility,
  ThreeDimensionalStrainEligibilityReason,
  ThreeDimensionalStrainEvidence,
  ThreeDimensionalStrainEvidenceValue,
  ThreeDimensionalStrainEvidenceValueV1,
  ThreeDimensionalStrainEvidenceValueV2,
  ThreeDimensionalStrainFitDiagnostics,
  ThreeDimensionalStrainInputDiagnostics
} from '../src/data/data.three-dimensional-strain-evidence';
export { RiderPosition } from '../src/data/data.cycling-position';

/** @category Serialization and supporting contracts */
export type { SerializableClassInterface } from '../src/serializable/serializable.class.interface';
export type { IDClassInterface } from '../src/id/id.class.interface';
export type { DurationClassInterface } from '../src/duration/duration.class.interface';
export { Privacy } from '../src/privacy/privacy.class.interface';
export type { PrivacyClassInterface } from '../src/privacy/privacy.class.interface';
export type { CreatorInterface } from '../src/creators/creator.interface';
export type { CreatorJSONInterface } from '../src/creators/creator.json.interface';
export type { DeviceInterface } from '../src/activities/devices/device.interface';
export type { DeviceJsonInterface } from '../src/activities/devices/device.json.interface';
export type { IntensityZonesInterface } from '../src/intensity-zones/intensity-zones.interface';
export type { IntensityZonesJSONInterface } from '../src/intensity-zones/intensity-zones.json.interface';
export { LapTypes, LapTypesHelper } from '../src/laps/lap.types';
export type { LapType } from '../src/laps/lap.types';
export type { LapInterface } from '../src/laps/lap.interface';
/** Native JSON preserves valid source lap IDs, including zero; IDs are not row ordinals. */
export type { LapJSONInterface } from '../src/laps/lap.json.interface';
export type { SwimLengthInterface } from '../src/swim-lengths/swim-length.interface';
export type { SwimLengthJSONInterface } from '../src/swim-lengths/swim-length.json.interface';

/** @category Analytics */
export {
  DEFAULT_DURABILITY_PROTOCOL,
  analyzeActivityDurability,
  calculateActivityDurabilitySourceFingerprint,
  calculateAerobicEfficiency,
  hasActivityDurabilitySourceData
} from '../src/events/utilities/activity-durability';
export type {
  ActivityDurabilityAnalysis,
  AnalyzeActivityDurabilityOptions,
  DurabilityProtocol,
  DurabilityTimelinePoint
} from '../src/events/utilities/activity-durability';
export {
  DEFAULT_POWER_CURVE_MAXIMUM_BRACKET_DURATION_RATIO,
  MAXIMUM_ALLOWED_POWER_CURVE_BRACKET_DURATION_RATIO,
  comparePowerCurveWindows,
  samplePowerCurveAtDuration
} from '../src/events/utilities/power-curve-sampling';
export type {
  PowerCurveSampleLike,
  PowerCurveWindowComparison,
  SamplePowerCurveOptions
} from '../src/events/utilities/power-curve-sampling';
export {
  THREE_DIMENSIONAL_CAPACITY_CRITICAL_POWER_ANCHORS_SECONDS,
  THREE_DIMENSIONAL_CAPACITY_MAXIMUM_POWER_ANCHORS_SECONDS,
  buildPowerDurationEnvelope,
  fitThreeDimensionalCapacityModel
} from '../src/events/utilities/three-dimensional-capacity';
export type {
  BuildPowerDurationEnvelopeOptions,
  CriticalPowerFitCandidate,
  CriticalPowerFitMethod,
  DatedActivityPowerCurve,
  FitThreeDimensionalCapacityOptions,
  PowerDurationEnvelope,
  PowerDurationEnvelopePoint,
  PowerDurationEnvelopeStatus,
  ThreeDimensionalCapacityComponent,
  ThreeDimensionalCapacityComponentStatus,
  ThreeDimensionalCapacityDiagnostics,
  ThreeDimensionalCapacityFit,
  ThreeDimensionalCapacityReason,
  ThreeDimensionalCapacityStatus
} from '../src/events/utilities/three-dimensional-capacity';
export {
  calculateImpulseResponse,
  calculateMaximumPowerAvailable,
  calculateThreeDimensionalImpulseResponse,
  calculateThreeDimensionalStrain,
  calculateThreeDimensionalStrainCoefficient,
  fitThreeParameterCriticalPowerModel,
  predictThreeParameterCriticalPower,
  resolveThreeDimensionalPowerContributions
} from '../src/events/utilities/three-dimensional-impulse-response';
export type {
  CalculateThreeDimensionalStrainOptions,
  ImpulseResponseParameters,
  ImpulseResponsePoint,
  ThreeDimensionalImpulseResponseParameters,
  ThreeDimensionalImpulseResponsePoint,
  ThreeDimensionalPowerContributions,
  ThreeDimensionalPowerSample,
  ThreeDimensionalStrainAnalysis,
  ThreeDimensionalStrainLoad,
  ThreeDimensionalStrainReason,
  ThreeDimensionalStrainScores,
  ThreeDimensionalStrainStatus,
  ThreeParameterCriticalPowerFit,
  ThreeParameterCriticalPowerFitOptions,
  ThreeParameterCriticalPowerModel,
  WPrimeBalanceTiming
} from '../src/events/utilities/three-dimensional-impulse-response';
export { fitThreeDimensionalImpulseResponseParameters } from '../src/events/utilities/three-dimensional-impulse-response-calibration';
export type {
  FitThreeDimensionalImpulseResponseOptions,
  ImpulseResponseCalibrationDiagnostics,
  ImpulseResponseCalibrationError,
  ImpulseResponseCalibrationReason,
  ImpulseResponseCalibrationStatus,
  ImpulseResponseComponentCalibration,
  ThreeDimensionalDailyStrainLoad,
  ThreeDimensionalImpulseResponseCalibration,
  ThreeDimensionalImpulseResponseCalibrationReason,
  ThreeDimensionalImpulseResponseCalibrationStatus,
  ThreeDimensionalPerformanceObservation
} from '../src/events/utilities/three-dimensional-impulse-response-calibration';
/**
 * Event aggregation and regeneration. Independently supplied event summaries retain their authority;
 * generated fields refresh and missing eligible siblings are filled independently. Single-activity summaries and
 * curves are independently owned by the event. Generated homogeneous Diving-group event summaries omit
 * terrain ascent/descent, altitude min/max/avg, and grade min/max/avg; mixed event summaries
 * aggregate those metrics only from their non-diving activities. Distance and timer/elapsed/moving totals each require complete,
 * finite nonnegative child values; missing generated totals remain unavailable. Compatible non-overlapping native power means use
 * unrounded measurement integrals and durations. Normalized power combines native fourth-power sums and counts
 * or uses the reported-only or mixed arithmetic estimate without creating windows across activities.
 * General event heart rate combines the original guarded pair weights and valid reported-duration estimates,
 * rounds once, and uses eligible observation counts only when no timed contributions exist. Temperature and absolute
 * pressure similarly use their actual midpoint or explicit-interval weights and retain signed or zero measurements.
 * Cadence and stroke rate use positive supported durations within compatible sport groups, excluding transitions.
 * Signed vertical speed combines supported intervals across eligible legs.
 *
 * @category Activities and events
 */
export { EventUtilities } from '../src/events/utilities/event.utilities';

/**
 * Generate and recalculate activity streams and statistics, read observed power coverage, and evaluate training stress
 * using original recording evidence. See [v24 walkthroughs](guides/v24-highlights.md) and
 * [training stress evaluations](guides/parsing-options.md#training-stress-evaluations).
 * @category Activities and events
 */
export { ActivityUtilities } from '../src/index';

/**
 * Parse-time TSS policies and diagnostics. Power requires independent file/override FTP;
 * same-ride estimates and restored FTP stats are not calibration.
 * Complete eligible recorded zero-power windows can produce POWER TSS 0; bare zero summaries and missing file
 * power fields cannot. Private file calibration and cached evaluations remain on the parsed instance. Native JSON
 * retains original measurements, applicable aggregation evidence and generated-score status.
 * Sample-derived NP requires complete recorded windows and at least 80% observed coverage for power TSS;
 * positive supplied NP can support power TSS with sparse samples and applicable duration and calibration.
 * Swimming never assumes its workout speed is threshold speed; consumers can explain `missing-swim-threshold`.
 * Swimming Automatic and `SWIM_PACE` prefer independent swim pace, then calibrated HR and MET; calculated power is ineligible.
 * Evaluations include optional `swimPace` for compatibility with older saved results. After initializing ordinary
 * evaluations, ActivityUtilities.evaluateTrainingStressScoreWithSwimThreshold accepts independently measured CSS
 * in metres/second and returns modeled evaluations without changing recorded statistics, JSON or cached results.
 * Imported scores retain priority for every preference, including an explicit CSS.
 * HR integration excludes explicit timer pauses, including gaps spanning a pause; imported scores remain authoritative.
 * The eligible threshold-HR fallback includes equality at 100% of threshold in its 100 TSS/hour band;
 * other exact band boundaries retain their lower rate. Every sport eligible for calculated TSS can use the fallback;
 * complete valid calibration continues to use Banister, with existing method priority and load exclusions unchanged.
 * FIT rejects a complete scoped HRR threshold below its exact six-boundary 50–100% reserve pattern with
 * `invalid-hr-calibration`; custom patterns remain eligible under existing rules and fallbacks are unchanged.
 * Running pace integrates native speed and grade support using grade cost and complete rolling windows retaining recorded zeros. Their represented union must cover at least 90% of both located active and resolved scoring duration.
 * FIT pool imports retain recorded HR and gaps, single-lap data and unambiguous boundary lengths;
 * swim length endpoints respect chronological lap/session bounds, independently of active timer sampling limits.
 * Shared pool timestamps use elapsed endpoints only with consecutive-length corroboration; complete raw lap ranges
 * can prove a generated distance counter incomplete, disabling it while retaining recorded samples when available.
 * These FIT pool recovery rules preserve applicable source totals, timer/elapsed statistics and canonical metric
 * tokens and units. FIT multisport timing preserves unambiguous initial pauses and prevents adjacent-session record leakage.
 * Missing FIT timer summaries can use explicit active intervals; Suunto JSON/SML retains recorded pause/resume events.
 * TSS evaluation keeps missing input diagnostics distinct from `calculation-unavailable` when a supplied
 * candidate cannot produce an accepted result. Existing calculation limits and fallback ordering are unchanged.
 */
export type {
  TrainingStressScorePreference,
  TrainingStressScoreHrAlgorithm,
  TrainingStressScoreCalibration,
  TrainingStressScoreReason,
  TrainingStressScoreEvaluation,
  TrainingStressScoreEvaluations
} from '../src/events/utilities/tss/tss-evaluation';

/** Validate a complete, independent resting/threshold/maximum HR tuple for Banister.
 * @category Activities and events
 */
export { isValidTrainingStressScoreHrCalibration } from '../src/events/utilities/tss/tss-evaluation';

/** Existing running/Trail Running groups and Track and Field eligibility for explicit running pace TSS.
 * Consumer calibration accepts `thresholdRunningSpeed` in m/s and evaluations add optional `runningPace`.
 * `RUNNING_PACE` preserves Automatic priority and uses the existing grade/timer/coverage calculation.
 * @category Activities and events
 */
export { supportsRunningPaceTrainingStressScore } from '../src/events/utilities/tss/tss-eligibility';

/**
 * Optional read-only timing and sport consistency diagnostics, including native support and hypothetical running pace.
 * Diagnostic candidates do not change sport, score, or confirmation instructions.
 * @category Analytics
 */
export { getCalculationDiagnostics } from '../src/index';

export type {
  CalculationDiagnostics,
  CalculationDiagnosticsOptions,
  EventCalculationDiagnostics,
  EventCalculationDiagnosticsOptions,
  EventAggregationDiagnostics,
  EventAggregationFieldDiagnostics,
  EventAggregationOverlapDiagnostics,
  EventAggregationAuthority,
  EventAggregationMethod,
  EventAggregationWeighting,
  EventAggregationReason,
  ActivityTimingDiagnostics,
  ActivityScoringDiagnostics,
  ActivityGeographicDiagnostics,
  CoordinateComponentDiagnostics,
  CoordinateQualityDiagnostics,
  GeographicCounterDiagnostics,
  GeographicJumpDiagnostic,
  GeographicMovementDiagnostics,
  GeographicSpeedDiagnostics,
  GeographicSourceDiagnostics,
  GeographicRepeatDiagnostics,
  GeographicEvidenceRange,
  GeographicRangeStatistics,
  AppliedScoreDiagnostics,
  DiagnosticScoreEvaluation,
  DiagnosticScoreEvaluations,
  ScoringCalibrationAvailability,
  ScoringCoveragePolicies,
  ScoringEvaluationSource,
  StreamTimingDiagnostics,
  AggregationTimingDiagnostics,
  DiagnosticTimingRange,
  DiagnosticTimingIssue,
  DiagnosticTimingDenominator,
  DiagnosticRollingTiming,
  SportConsistencySettings,
  SportConsistencyCandidate,
  DiagnosticSignalSupport,
  DiagnosticPaceResult,
  NativeRunningPaceCoverage,
  NativeTimingIssueKind
} from '../src/index';

export type { TrainingStressScoreMethodType } from '../src/data/data.training-stress-score-method';

export { TrainingStressScoreMethod } from '../src/data/data.training-stress-score-method';

/** Canonical TSS metric with integer default display and optional one-decimal load-editor display. */
export { DataTrainingStressScore } from '../src/data/data.training-stress-score';

export { normalizeTimingValidity, resolveSwimTimingSeconds } from '../src/duration/timing-validity';
export type { TimingValidity } from '../src/duration/timing-validity';

/** Observed power support from original samples; attached stream filters cannot supply missing readings. */
export type { PowerCoverage } from '../src/activities/power-coverage';
/** Activity-only unsmoothed R–R analysis with gap-safe adjacency and quality-gated DFA.
 * @category Activity analysis
 */
export { analyzeRRIntervals, calculateDFAAlpha1, RR_ANALYSIS_VERSION } from '../src/events/utilities/rr-analysis';
export type {
  RRIntervalSample,
  RRBeatClassification,
  RRAnalyzedBeat,
  RRWindow,
  RRSummary,
  RRAnalysis,
  RRAnalysisOptions
} from '../src/events/utilities/rr-analysis';
/** Analyze raw IBI using the activity's elapsed bounds; regular one-second chart streams stay ineligible after JSON reload.
 * @category Activity analysis
 */
export { analyzeActivityRR } from '../src/events/utilities/activity-rr';
/** Causal HR estimation from raw R–R, with 40-interval consistency and gap-safe timed filtering.
 * @category Activity analysis
 */
export { RRHeartRateFilter, filterRRHeartRate } from '../src/events/utilities/rr-heart-rate';
export type { RRHeartRateSample } from '../src/events/utilities/rr-heart-rate';
/** Irregular IBI stream supporting explicit elapsed end timestamps and timestamp-based activity cropping.
 * Explicitly imported invalid null beat values remain distinguishable in native reads.
 * @category Streams
 */
export { IBIStream } from '../src/streams/ibi-stream';
/** Canonical activity R–R statistics, independent of Health and overnight HRV.
 * @category Data
 */
export * from '../src/data/data.rr';

export { GoogleHealthAPIEventMetaData, ServiceNames } from '../src/index';
export type { GoogleHealthAPIEventMetaDataInterface, GoogleHealthAPIEventMetaDataJsonInterface } from '../src/index';

export type { ActivityCalculationEvidence, NativeAggregationEvidence, NativePowerCapacityWitness, NativePowerCapacityCurveAssociation, PowerWitnessContribution, ConfirmedPaceExclusion, EvidenceRecordingRevision } from '../src/activities/activity-calculation-evidence';

export type { NativeStatMetadata } from '../src/stats/native-stat-metadata';

export type { StrokeExtremumSource, StrokeRateSource } from '../src/stats/generated-stat-ownership';
