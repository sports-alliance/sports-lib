import type { ActivityInterface } from '../../activities/activity.interface';
import type { GeographicSmoothing } from '../../activities/activity-parsing-options';
import { activeRecordingDurationMs, activeRecordingSegments, explicitSourcePauses } from '../../activities/active-recording-timeline';
import { hasPendingScoringDuration, hasStaleCalculations, isActivityEditPending } from '../../activities/activity-editing';
import { hasPendingTimerSupport } from '../../activities/activity-calculation-timing';
import { isGeneratedActivityStream } from '../../activities/activity-calculation-state';
import { geographicCalculationProvenance, counterMovementSource, ownsGeographicOutput, selectedGeographicPolicy } from '../../activities/activity-movement-ownership';
import { recordingTimeline } from '../../activities/activity-recording-timeline';
import { geographicStreamPolicy } from '../../activities/geographic-policy';
import { DataDistance } from '../../data/data.distance';
import { DataGNSSDistance } from '../../data/data.gnss-distance';
import { DataLatitudeDegrees } from '../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../data/data.longitude-degrees';
import { DataSpeed } from '../../data/data.speed';
import { isOriginalSampleOrigin, type SampleEvidence } from '../../streams/native-stream';
import type { RecordingWindow } from '../../streams/recording-transform';
import { secondsFromMilliseconds, shiftRecordingTime } from '../../streams/recording-clock';
import { hasNativeRecording, isNativeStream } from '../../streams/stream-views';
import { validHorizontalSpeed } from '../../stats/speed-derived-stats';
import { CompensatedSum } from './compensated-sum';
import { coordinateRecording, nativeMovementClockIssues, nativeMovementStream, type CoordinateRecording } from './native-movement-clock';
import { cumulativeSteps, geographicMovement, selectedGeometry, type GeographicMovement, type MovementStep } from './native-movement-intervals';
import { coordinateValue, sameSection, type Endpoint } from './native-coordinate-rows';
import { assessCounterBeforeCrop } from './native-movement';
import { firstOverlappingSegment } from './native-measurement-support';
import { eligibleSummaryObservation, nativeIntervalSummary, type NativeMeasurementTiming } from './native-measurement-timing';
import { streamMeasurementTiming } from './native-terrain-overlap';
import { clippedIntervals, originalObservation, measurementIdentity, independentlyIdentified } from './activity-diagnostic-evidence';
import type { NativeTimingIssueKind } from './native-point-timing';

/** Counts and extrema of supplied numerical quality observations in their original units. */
export interface GeographicRangeStatistics {
  readonly count: number;
  readonly minimum: number | null;
  readonly maximum: number | null;
  readonly invalidCount: number;
}

export interface CoordinateQualityDiagnostics {
  readonly horizontalAccuracyMeters: GeographicRangeStatistics;
  readonly verticalAccuracyMeters: GeographicRangeStatistics;
  readonly hdop: GeographicRangeStatistics;
  readonly vdop: GeographicRangeStatistics;
  readonly pdop: GeographicRangeStatistics;
  readonly satellites: GeographicRangeStatistics;
  /** Separately supplied horizontal accuracy observations, not duplicated into coordinate rows. */
  readonly standaloneHorizontalAccuracyMeters: GeographicRangeStatistics;
  /** Standard textual fix categories and available numeric codes; unknown labels are counted without returning their text. */
  readonly fixes: { readonly none: number; readonly twoDimensional: number; readonly threeDimensional: number;
    readonly differential: number; readonly precision: number; readonly numeric: GeographicRangeStatistics; readonly other: number };
}

export interface CoordinateComponentDiagnostics {
  readonly availability: 'native' | 'legacy-grid' | 'retained' | 'unavailable';
  readonly originalObservations: number | null;
  readonly validObservations: number | null;
  readonly invalidObservations: number | null;
  readonly missingObservations: number | null;
  readonly derivedObservations: number | null;
  readonly timestampPrecisionMs: number | null;
  readonly sampleTimestampPrecisionMs: GeographicRangeStatistics | null;
  readonly nominalFrequencyHz: number | null;
  readonly verifiedAcquisitionClock: boolean | null;
  readonly quality: CoordinateQualityDiagnostics | null;
}

export interface GeographicEvidenceRange extends RecordingWindow {
  readonly kind: 'recording-discontinuity' | 'inherited-timer-pause' | 'shared-endpoint';
  readonly start: number;
  readonly end: number;
}

/** Independently supported movement on a matched elapsed range. No source or sensor identities are returned. */
export interface GeographicSourceDiagnostics {
  readonly independence: 'independent' | 'dependent' | 'potentially-dependent' | 'missing';
  readonly supportedDurationMs: number;
  readonly distanceMeters: number | null;
}

export interface GeographicRepeatDiagnostics {
  readonly intervalCount: number;
  readonly durationMs: number;
  /** Repeated positions with distinct, explicitly verified coordinate acquisitions. */
  readonly verifiedAcquisitions: number;
  readonly separatelyTimed: number;
  /** Matching complete-source snapshot evidence on separate original records. */
  readonly repeatedSnapshots: number;
  readonly unresolved: number;
  /** Positive independent speed support during repeated positions, without inferring GPS corruption. */
  readonly corroboratedMovementDurationMs: number;
}

export interface GeographicMovementDiagnostics {
  readonly availability: 'native' | 'partial' | 'legacy-grid' | 'retained' | 'unavailable';
  readonly latitude: CoordinateComponentDiagnostics;
  readonly longitude: CoordinateComponentDiagnostics;
  readonly eligiblePairs: number | null;
  readonly ineligiblePairs: number | null;
  readonly calculatedBoundaryPairs: number | null;
  readonly supportedDurationMs: number | null;
  readonly unsupportedActiveDurationMs: number | null;
  readonly rawDistanceMeters: number | null;
  readonly selectedDistanceMeters: number | null;
  readonly repeatedPositions: GeographicRepeatDiagnostics | null;
  readonly discontinuities: readonly GeographicEvidenceRange[] | null;
  readonly clockIssues: readonly (Readonly<RecordingWindow> & { readonly component: 'latitude' | 'longitude'; readonly kind: NativeTimingIssueKind })[] | null;
}

export interface GeographicSpeedDiagnostics {
  readonly availability: 'native' | 'legacy-grid' | 'derived' | 'retained' | 'unavailable';
  readonly originalSupportedDurationMs: number | null;
  readonly originalEligibleIntervalCount: number | null;
  readonly resolvedOriginalObservationCount: number | null;
  readonly eligibleObservationCount: number | null;
  readonly invalidObservationCount: number | null;
  readonly averageMetersPerSecond: number | null;
  readonly minimumMetersPerSecond: number | null;
  readonly maximumMetersPerSecond: number | null;
  /** Recorded speed support on actual eligible geographic intervals. */
  readonly matchedGeography: GeographicSourceDiagnostics | null;
}

export interface GeographicCounterDiagnostics {
  readonly type: string;
  readonly availability: 'native' | 'legacy-grid' | 'derived' | 'retained' | 'unavailable';
  /** Numerically eligible raw increments, before the separate movement-source assessment. */
  readonly eligibleDistanceMeters: number | null;
  readonly supportedDurationMs: number | null;
  readonly sectionStarts: readonly number[] | null;
  readonly invalidObservationCount: number | null;
  readonly declaredResetCount: number | null;
  readonly backwardChanges: readonly (Readonly<RecordingWindow> & { readonly decreaseMeters: number })[] | null;
  readonly frontLoadedPlateau: { readonly start: number; readonly end: number; readonly jumpEnd: number; readonly totalMeters: number } | null;
  readonly clockIssues: readonly (Readonly<RecordingWindow> & { readonly kind: NativeTimingIssueKind })[] | null;
}

/** Experimental 30× local comparison. This result never changes eligibility. */
export interface GeographicJumpDiagnostic {
  readonly start: number;
  readonly end: number;
  readonly durationMs: number;
  readonly displacementMeters: number;
  readonly speedMetersPerSecond: number;
  readonly referenceMetersPerSecond: number;
  readonly ratio: number;
  readonly before: { readonly medianMetersPerSecond: number | null; readonly positiveIntervals: number };
  readonly after: { readonly medianMetersPerSecond: number | null; readonly positiveIntervals: number };
  readonly maximumKnownTimestampPrecisionMs: number | null;
  readonly recordedSpeed: GeographicSourceDiagnostics;
  readonly counters: readonly (GeographicSourceDiagnostics & { readonly type: string })[];
  readonly status: 'unresolved';
}

export interface ActivityGeographicDiagnostics {
  readonly coordinates: GeographicMovementDiagnostics;
  readonly recordedSpeed: GeographicSpeedDiagnostics;
  readonly counters: readonly GeographicCounterDiagnostics[];
  readonly counterAssessment: 'counter' | 'counter-speed' | 'geographic' | 'unassessed';
  readonly counterAssessmentSource: 'applied' | 'current' | 'unavailable';
  readonly policy: { readonly selected: GeographicSmoothing; readonly applied: GeographicSmoothing | null;
    readonly appliedOutputs: readonly string[]; readonly changedCoordinateCount: number | null };
  readonly explicitPauses: readonly Readonly<RecordingWindow>[];
  /** Null means the original path was unavailable. Empty means the available path has no qualifying jump. */
  readonly suspectedJumps: readonly GeographicJumpDiagnostic[] | null;
  readonly stale: boolean;
  readonly pendingTiming: boolean;
  readonly pendingEdit: boolean;
}

interface GeographicPathDetails {
  readonly recording: CoordinateRecording;
  readonly raw: GeographicMovement;
  readonly selected: GeographicMovement;
  readonly eligiblePairs: number;
  readonly ineligiblePairs: number;
  readonly calculatedBoundaryPairs: number;
  readonly changedCoordinateCount: number;
  readonly discontinuities: readonly GeographicEvidenceRange[];
}

/** Transient original support shared with the sport diagnostic. Internal coordinates never reach a snapshot. */
export interface GeographicEvidence {
  steps: MovementStep[];
  endpoints: { left: Endpoint; right: Endpoint }[];
  details?: GeographicPathDetails;
}

function duration(range: RecordingWindow): number {
  return shiftRecordingTime(range.end, -range.start);
}

function rangeStatistics() {
  let count = 0, invalidCount = 0, minimum = Infinity, maximum = -Infinity;

  return {
    add(value?: number) {
      if (value === undefined) return;

      if (!Number.isFinite(value) || value < 0) {
        invalidCount++;

        return;
      }

      count++;
      minimum = Math.min(minimum, value);
      maximum = Math.max(maximum, value);
    },
    result(): GeographicRangeStatistics {
      return { count, minimum: count ? minimum : null, maximum: count ? maximum : null, invalidCount };
    }
  };
}

function coordinateComponent(activity: ActivityInterface, type: string, retained: boolean): CoordinateComponentDiagnostics {
  const attached = activity.getAllStreams().find(stream => stream.type === type), source = nativeMovementStream(activity, type);

  const empty = { originalObservations: null, validObservations: null, invalidObservations: null, missingObservations: null, derivedObservations: null,
    timestampPrecisionMs: null, sampleTimestampPrecisionMs: null, nominalFrequencyHz: null, verifiedAcquisitionClock: null, quality: null };

  if (!source) return { ...empty, availability: attached ? 'legacy-grid' : retained ? 'retained' : 'unavailable' };
  const horizontal = rangeStatistics(), vertical = rangeStatistics(), hdop = rangeStatistics(), vdop = rangeStatistics(), pdop = rangeStatistics();
  const satellites = rangeStatistics(), standalone = rangeStatistics(), numericFix = rangeStatistics(), precision = rangeStatistics();
  const fixes = { none: 0, twoDimensional: 0, threeDimensional: 0, differential: 0, precision: 0, other: 0 };
  let originalObservations = 0, validObservations = 0, invalidObservations = 0, missingObservations = 0, derivedObservations = 0;
  const maximum = type === DataLatitudeDegrees.type ? 90 : 180;

  source.forEachSample((value, time, id, validity, origin, evidence) => {
    if (!isOriginalSampleOrigin(origin)) {
      derivedObservations++;

      return;
    }

    originalObservations++;
    const quality = evidence?.coordinateQuality, fix = quality?.fix;

    if (validity === 'missing') missingObservations++;
    else if (coordinateValue({ value, time, id, validity, origin, evidence }, maximum)) validObservations++;
    else invalidObservations++;

    precision.add(evidence?.precisionMs);
    horizontal.add(quality?.horizontalAccuracy);
    vertical.add(quality?.verticalAccuracy);
    hdop.add(quality?.hdop);
    vdop.add(quality?.vdop);
    pdop.add(quality?.pdop);
    satellites.add(quality?.satellites);

    if (Number.isFinite(fix)) numericFix.add(Number(fix));
    else if (fix !== undefined) {
      switch (String(fix).toLowerCase()) {
        case 'none': fixes.none++; break;
        case '2d': fixes.twoDimensional++; break;
        case '3d': fixes.threeDimensional++; break;
        case 'dgps': fixes.differential++; break;
        case 'pps': fixes.precision++; break;
        default: fixes.other++;
      }
    }
  });
  const timing = source.getNativeTimingEvidence();

  for (const observation of timing?.coordinateAccuracy ?? []) standalone.add(observation.value);

  return { availability: 'native', originalObservations, validObservations, invalidObservations, missingObservations, derivedObservations,
    timestampPrecisionMs: timing?.timestampPrecisionMs ?? null, sampleTimestampPrecisionMs: precision.result(), nominalFrequencyHz: timing?.nominalFrequencyHz ?? null,
    verifiedAcquisitionClock: timing?.acquisitionClock?.verified ?? null, quality: { horizontalAccuracyMeters: horizontal.result(), verticalAccuracyMeters: vertical.result(),
      hdop: hdop.result(), vdop: vdop.result(), pdop: pdop.result(), satellites: satellites.result(), standaloneHorizontalAccuracyMeters: standalone.result(),
      fixes: { ...fixes, numeric: numericFix.result() } } };
}

export function captureGeographicEvidence(activity: ActivityInterface, active: readonly RecordingWindow[], bounds: RecordingWindow, inspect = false): GeographicEvidence {
  const latitude = nativeMovementStream(activity, DataLatitudeDegrees.type), longitude = nativeMovementStream(activity, DataLongitudeDegrees.type);
  const endpoints: GeographicEvidence['endpoints'] = [];

  if (!latitude || !longitude) return { steps: [], endpoints };
  const recording = coordinateRecording(latitude, longitude, undefined, inspect);
  const policy = inspect ? selectedGeographicPolicy(activity) : 'raw';
  let eligiblePairs = 0, ineligiblePairs = 0, calculatedBoundaryPairs = 0, changedCoordinateCount = 0;
  let previous: Endpoint | undefined;
  const breaks = new Map<string, GeographicEvidenceRange>();

  const addBreak = (start: number, end: number, kind: GeographicEvidenceRange['kind']) => {
    if (start > bounds.end || end < bounds.start) return;
    const range = { start: Math.max(start, bounds.start), end: Math.min(end, bounds.end), kind };
    breaks.set(`${range.start}:${range.end}:${kind}`, range);
  };

  const raw = geographicMovement(recording, active, { range: bounds, retainSamples: false, captureSections: inspect && policy !== 'raw',
    visitStep: (left, right) => { endpoints.push({ left, right }); }, visitPoint: inspect ? (point, eligible) => {
      if (point.breakBefore || eligible && previous && !sameSection(previous, point)) addBreak(point.time, point.time, 'recording-discontinuity');
      previous = eligible ? point : undefined;

      if (!eligible) ineligiblePairs++;
      else if (point.sample.evidence?.cropBoundary) calculatedBoundaryPairs++;
      else eligiblePairs++;
    } : undefined });

  if (!inspect) return { steps: raw.steps, endpoints };

  for (const timing of [recording.latitudeTiming, recording.longitudeTiming]) for (const gap of timing?.discontinuities ?? [])
    addBreak(gap.start, gap.end, gap.inheritedTimerPause ? 'inherited-timer-pause' : gap.sharedEndpoint ? 'shared-endpoint' : 'recording-discontinuity');
  const selected = selectedGeometry(raw, policy, false, () => { changedCoordinateCount++; });
  const discontinuities = [...breaks.values()].sort((a, b) => a.start - b.start || a.end - b.end || a.kind.localeCompare(b.kind));

  return { steps: raw.steps, endpoints, details: { recording, raw, selected, eligiblePairs, ineligiblePairs, calculatedBoundaryPairs, changedCoordinateCount, discontinuities } };
}

function originalPair(point: Endpoint): boolean {
  return originalObservation(point.sample) && !!point.longitudeSample && originalObservation(point.longitudeSample);
}

function evidencePair(point: Endpoint): readonly [SampleEvidence | undefined, SampleEvidence | undefined] {
  return [point.sample.evidence, point.longitudeSample?.evidence];
}

function completeRecordedSnapshot(point: Endpoint): SampleEvidence | undefined {
  const [latitude, longitude] = evidencePair(point);

  if (point.sample.origin === 'recorded' && point.longitudeSample?.origin === 'recorded' && latitude?.sourceSnapshotId !== undefined &&
    latitude.sourceSnapshotId === longitude?.sourceSnapshotId && latitude.sourceRecordId !== undefined && latitude.sourceRecordId === longitude.sourceRecordId) return latitude;
}

function repeatedPositionKind(left: Endpoint, right: Endpoint, recording: CoordinateRecording): 'verifiedAcquisitions' | 'separatelyTimed' | 'repeatedSnapshots' | 'unresolved' {
  if (!originalPair(left) || !originalPair(right)) return 'unresolved';
  const a = evidencePair(left), b = evidencePair(right);
  const first = completeRecordedSnapshot(left), second = completeRecordedSnapshot(right);

  if (first && second && first.sourceSnapshotId === second.sourceSnapshotId && first.sourceRecordId !== second.sourceRecordId) return 'repeatedSnapshots';

  const advancingPair = (key: 'acquisitionPosition' | 'sourceClockTimeMs') => {
    const before = a[0]?.[key], after = b[0]?.[key];

    return before !== undefined && after !== undefined && before < after && before === a[1]?.[key] && after === b[1]?.[key];
  };

  if (advancingPair('acquisitionPosition') && recording.latitudeTiming?.acquisitionClock?.verified && recording.longitudeTiming?.acquisitionClock?.verified) return 'verifiedAcquisitions';

  return advancingPair('sourceClockTimeMs') ? 'separatelyTimed' : 'unresolved';
}

const missingSource: GeographicSourceDiagnostics = Object.freeze({ independence: 'missing', supportedDurationMs: 0, distanceMeters: null });

function recordedSpeedEvidence(activity: ActivityInterface, shared?: NativeMeasurementTiming) {
  const attached = activity.getAllStreams().find(stream => stream.type === DataSpeed.type);
  const generated = isGeneratedActivityStream(activity, DataSpeed.type);
  const timing = attached && isNativeStream(attached) && (!generated || hasNativeRecording(attached)) ? shared ?? streamMeasurementTiming(activity, attached, undefined, 'forward', { readOnly: true }) : undefined;
  const intervals = timing?.intervals.filter(interval => isOriginalSampleOrigin(interval.sample.origin)) ?? [];
  const dependent = ownsGeographicOutput(activity, DataSpeed.type) || geographicStreamPolicy(timing?.sourceTiming?.sourceId) !== undefined || generated;

  return { attached, timing, intervals, dependent };
}

type RecordedSpeedEvidence = ReturnType<typeof recordedSpeedEvidence>;

interface SpeedMatch {
  evidence: GeographicSourceDiagnostics;
  independentPositiveDurationMs: number;
}

function speedMatch(speed: RecordedSpeedEvidence, range: RecordingWindow, left: Endpoint, right: Endpoint): SpeedMatch {
  const timing = speed.timing;

  if (!timing) return { evidence: missingSource, independentPositiveDurationMs: 0 };
  const intervals = clippedIntervals(speed.intervals, range);

  if (!intervals.length) return { evidence: missingSource, independentPositiveDurationMs: 0 };
  const distance = new CompensatedSum(), positive = new CompensatedSum();
  const originalCoordinates = !speed.dependent && originalPair(left) && originalPair(right);
  let independent = originalCoordinates;

  for (const interval of intervals) {
    const supported = duration(interval);
    const independentInterval = originalCoordinates && originalObservation(interval.sample) && independentlyIdentified([measurementIdentity(interval.sample, timing)], [left, right]);
    distance.add(interval.sample.value! * secondsFromMilliseconds(supported));
    independent &&= independentInterval;

    if (independentInterval && interval.sample.value! > 0) positive.add(supported);
  }

  return { evidence: { independence: speed.dependent ? 'dependent' : independent ? 'independent' : 'potentially-dependent',
    supportedDurationMs: activeRecordingDurationMs(intervals), distanceMeters: distance.value }, independentPositiveDurationMs: positive.value };
}

/** A single traversal of matched geographic and recorded-speed support also
 * establishes independent movement during repeated positions. */
function movementMatches(evidence: GeographicEvidence, speed: RecordedSpeedEvidence) {
  if (!evidence.details) return { matched: null, repeats: null };
  const { recording } = evidence.details;
  const counts = { intervalCount: 0, verifiedAcquisitions: 0, separatelyTimed: 0, repeatedSnapshots: 0, unresolved: 0 };
  const repeatedTime = new CompensatedSum(), corroborated = new CompensatedSum(), matchedTime = new CompensatedSum(), matchedDistance = new CompensatedSum();
  let matches = 0, independent = true;

  evidence.steps.forEach((step, index) => {
    const { left, right } = evidence.endpoints[index], match = speedMatch(speed, step, left, right);
    const support = match.evidence;

    if (support.independence !== 'missing') {
      matches++;
      independent &&= support.independence === 'independent';
      matchedTime.add(support.supportedDurationMs);
      matchedDistance.add(support.distanceMeters!);
    }

    if (step.meters !== 0) return;
    counts.intervalCount++;
    counts[repeatedPositionKind(left, right, recording)]++;
    repeatedTime.add(duration(step));

    corroborated.add(match.independentPositiveDurationMs);
  });

  const matched: GeographicSourceDiagnostics = matches ? { independence: speed.dependent ? 'dependent' : independent ? 'independent' : 'potentially-dependent',
    supportedDurationMs: matchedTime.value, distanceMeters: matchedDistance.value } : missingSource;

  const repeats: GeographicRepeatDiagnostics = { ...counts, durationMs: repeatedTime.value, corroboratedMovementDurationMs: corroborated.value };

  return { matched, repeats };
}

function speedDiagnostics(activity: ActivityInterface, speed: RecordedSpeedEvidence, matchedGeography: GeographicSourceDiagnostics | null, bounds: RecordingWindow): GeographicSpeedDiagnostics {
  const { attached, timing, intervals, dependent } = speed;

  const availability = attached ? dependent ? 'derived' : nativeMovementStream(activity, DataSpeed.type) ? 'native' : 'legacy-grid' :
    ownsGeographicOutput(activity, DataSpeed.type) ? 'retained' : 'unavailable';

  const summary = timing ? nativeIntervalSummary(intervals, bounds) : undefined;
  let originalCount = 0, eligibleCount = 0, invalidCount = 0, minimum = summary?.extrema[0] ?? Infinity, maximum = summary?.extrema[1] ?? -Infinity;

  for (const point of timing?.observations ?? []) {
    if (!isOriginalSampleOrigin(point.sample.origin)) continue;
    originalCount++;

    if (point.sample.validity === 'invalid' || point.sample.validity === 'valid' && !validHorizontalSpeed(point.sample.value)) invalidCount++;

    if (eligibleSummaryObservation(timing!, point, bounds, validHorizontalSpeed)) {
      eligibleCount++;
      minimum = Math.min(minimum, point.sample.value!);
      maximum = Math.max(maximum, point.sample.value!);
    }
  }

  return { availability, originalSupportedDurationMs: timing ? activeRecordingDurationMs(intervals) : null, originalEligibleIntervalCount: timing ? intervals.length : null,
    resolvedOriginalObservationCount: timing ? originalCount : null, eligibleObservationCount: timing ? eligibleCount : null, invalidObservationCount: timing ? invalidCount : null,
    averageMetersPerSecond: summary?.average ?? null, minimumMetersPerSecond: Number.isFinite(minimum) ? minimum : null, maximumMetersPerSecond: Number.isFinite(maximum) ? maximum : null, matchedGeography };
}

interface CounterEvidence {
  diagnostics: GeographicCounterDiagnostics;
  steps: MovementStep[];
  endpoints: GeographicEvidence['endpoints'];
  dependent: boolean;
}

function counterEvidence(activity: ActivityInterface, type: string, bounds: RecordingWindow, active: readonly RecordingWindow[]): CounterEvidence {
  const attached = activity.getAllStreams().find(stream => stream.type === type), source = nativeMovementStream(activity, type);
  const dependent = isGeneratedActivityStream(activity, type) || ownsGeographicOutput(activity, type);
  const availability = attached ? dependent ? 'derived' : source ? 'native' : 'legacy-grid' : ownsGeographicOutput(activity, type) ? 'retained' : 'unavailable';
  const endpoints: GeographicEvidence['endpoints'] = [];

  if (!source) return { diagnostics: { type, availability, eligibleDistanceMeters: null, supportedDurationMs: null, sectionStarts: null,
    invalidObservationCount: null, declaredResetCount: null, backwardChanges: null, frontLoadedPlateau: null, clockIssues: null }, steps: [], endpoints, dependent };
  let invalidObservationCount = 0, declaredResetCount = 0;
  source.forEachSample((value, _time, _id, validity, _origin, evidence) => {
    if (validity === 'invalid' || validity === 'valid' && (value === null || !Number.isFinite(value) || value < 0)) invalidObservationCount++;

    if (evidence?.counterResetBefore) declaredResetCount++;
  });
  const backwardChanges: { start: number; end: number; decreaseMeters: number }[] = [];

  const support = cumulativeSteps(source, active, { range: bounds, captureSectionStarts: true, visitStep: (left, right) => { endpoints.push({ left, right }); },
    visitBackwardChange: (left, right) => {
      if (left.time >= bounds.start && right.time <= bounds.end) backwardChanges.push({ start: left.time, end: right.time, decreaseMeters: left.sample.value! - right.sample.value! });
    } });

  const plateau = support.plateau;
  const clockIssues = nativeMovementClockIssues(activity, type).map(({ start, end, kind }) => ({ start, end, kind }));

  return { diagnostics: { type, availability, eligibleDistanceMeters: support.sourceInterval ? support.distance : null,
    supportedDurationMs: activeRecordingDurationMs(support.steps), sectionStarts: support.sectionStarts?.filter(time => time >= bounds.start && time <= bounds.end) ?? [],
    invalidObservationCount, declaredResetCount, backwardChanges, frontLoadedPlateau: plateau ? { start: plateau.start, end: plateau.end, jumpEnd: plateau.jumpEnd, totalMeters: plateau.total } : null, clockIssues },
    steps: support.steps, endpoints, dependent };
}

function counterMatch(counter: CounterEvidence, range: RecordingWindow, left: Endpoint, right: Endpoint): GeographicSourceDiagnostics & { type: string } {
  const time = new CompensatedSum(), distance = new CompensatedSum();
  let count = 0, independent = originalPair(left) && originalPair(right);

  for (let index = firstOverlappingSegment(counter.steps, range.start); index < counter.steps.length && counter.steps[index].start < range.end; index++) {
    const step = counter.steps[index];

    // A counter displacement owns its whole original interval; do not infer a partial increment.
    if (step.start < range.start || step.end > range.end) continue;
    const points = counter.endpoints[index];
    independent &&= originalObservation(points.left.sample) && originalObservation(points.right.sample) && independentlyIdentified([points.left, points.right], [left, right]);
    count++;
    time.add(duration(step));
    distance.add(step.meters);
  }

  return { type: counter.diagnostics.type, ...(count ? { independence: counter.dependent ? 'dependent' : independent ? 'independent' : 'potentially-dependent',
    supportedDurationMs: time.value, distanceMeters: distance.value } : missingSource) };
}

function neighboringSpeeds(steps: readonly MovementStep[], speeds: readonly number[], index: number, direction: -1 | 1) {
  const positive: number[] = [];
  let endpoint = false;

  for (let offset = 1; offset <= 5; offset++) {
    const next = index + direction * offset, adjacent = next - direction;
    const left = steps[Math.min(next, adjacent)], right = steps[Math.max(next, adjacent)];

    if (!left || !right || right.breakBefore || left.end !== right.start) {
      endpoint = true;
      break;
    }

    if (speeds[next] > 0 && Number.isFinite(speeds[next])) positive.push(speeds[next]);
  }

  positive.sort((a, b) => a - b);
  const middle = Math.floor(positive.length / 2);
  const medianMetersPerSecond = positive.length < 2 ? null : positive.length % 2 ? positive[middle] : (positive[middle - 1] + positive[middle]) / 2;

  return { endpoint, medianMetersPerSecond, positiveIntervals: positive.length };
}

function maximumPrecision(left: Endpoint, right: Endpoint, recording: CoordinateRecording): number | null {
  const values = [left.sample.evidence?.precisionMs ?? recording.latitudeTiming?.timestampPrecisionMs,
    left.longitudeSample?.evidence?.precisionMs ?? recording.longitudeTiming?.timestampPrecisionMs, right.sample.evidence?.precisionMs ?? recording.latitudeTiming?.timestampPrecisionMs,
    right.longitudeSample?.evidence?.precisionMs ?? recording.longitudeTiming?.timestampPrecisionMs].filter(value => value !== undefined);

  return values.length ? Math.max(...values) : null;
}

function suspectedJumps(evidence: GeographicEvidence, speed: RecordedSpeedEvidence, counters: readonly CounterEvidence[]): GeographicJumpDiagnostic[] | null {
  if (!evidence.details) return null;
  const steps = evidence.steps, speeds = steps.map(step => step.meters / secondsFromMilliseconds(duration(step)));
  const jumps: GeographicJumpDiagnostic[] = [];

  for (let index = 0; index < steps.length; index++) {
    const step = steps[index], actual = speeds[index];

    if (!(actual > 30) || !Number.isFinite(actual)) continue;
    const { endpoint: leftEndpoint, ...before } = neighboringSpeeds(steps, speeds, index, -1);
    const { endpoint: rightEndpoint, ...after } = neighboringSpeeds(steps, speeds, index, 1);

    if (before.medianMetersPerSecond === null && after.medianMetersPerSecond === null ||
      before.medianMetersPerSecond === null && !leftEndpoint || after.medianMetersPerSecond === null && !rightEndpoint) continue;
    const reference = Math.max(1, before.medianMetersPerSecond ?? 0, after.medianMetersPerSecond ?? 0);

    if (!(actual > 30 * reference)) continue;
    const { left, right } = evidence.endpoints[index];
    jumps.push({ start: step.start, end: step.end, durationMs: duration(step), displacementMeters: step.meters, speedMetersPerSecond: actual,
      referenceMetersPerSecond: reference, ratio: actual / reference, before, after, maximumKnownTimestampPrecisionMs: maximumPrecision(left, right, evidence.details.recording),
      recordedSpeed: speedMatch(speed, step, left, right).evidence, counters: counters.map(counter => counterMatch(counter, step, left, right)), status: 'unresolved' });
  }

  return jumps;
}

export function activityGeographicDiagnostics(activity: ActivityInterface, evidence: GeographicEvidence, sharedSpeed?: NativeMeasurementTiming): ActivityGeographicDiagnostics {
  const bounds = recordingTimeline(activity), active = activeRecordingSegments(activity, bounds);
  const provenance = geographicCalculationProvenance(activity), retained = provenance.outputs.length > 0;
  const latitude = coordinateComponent(activity, DataLatitudeDegrees.type, retained), longitude = coordinateComponent(activity, DataLongitudeDegrees.type, retained);
  const details = evidence.details, speed = recordedSpeedEvidence(activity, sharedSpeed), matches = movementMatches(evidence, speed);
  const counters = [DataDistance.type, DataGNSSDistance.type].map(type => counterEvidence(activity, type, bounds, active));
  const appliedAssessment = counterMovementSource(activity), currentAssessment = appliedAssessment === undefined ? assessCounterBeforeCrop(activity) : undefined;
  const supported = details ? activeRecordingDurationMs(evidence.steps) : null;

  const availability = details ? 'native' : latitude.availability === 'native' || longitude.availability === 'native' ? 'partial' :
    latitude.availability === 'legacy-grid' || longitude.availability === 'legacy-grid' ? 'legacy-grid' : retained ? 'retained' : 'unavailable';

  const clockIssues = details?.recording.clockIssues;

  return { coordinates: { availability, latitude, longitude, eligiblePairs: details?.eligiblePairs ?? null, ineligiblePairs: details?.ineligiblePairs ?? null,
    calculatedBoundaryPairs: details?.calculatedBoundaryPairs ?? null, supportedDurationMs: supported,
    unsupportedActiveDurationMs: supported === null ? null : Math.max(0, shiftRecordingTime(activeRecordingDurationMs(active), -supported)),
    rawDistanceMeters: details?.raw.sourceInterval ? details.raw.distance : null, selectedDistanceMeters: details?.selected.sourceInterval ? details.selected.distance : null,
    repeatedPositions: matches.repeats, discontinuities: details?.discontinuities ?? null,
    clockIssues: clockIssues ? [...clockIssues.latitude.map(({ start, end, kind }) => ({ start, end, kind, component: 'latitude' as const })),
      ...clockIssues.longitude.map(({ start, end, kind }) => ({ start, end, kind, component: 'longitude' as const }))] : null },
    recordedSpeed: speedDiagnostics(activity, speed, matches.matched, bounds), counters: counters.map(counter => counter.diagnostics),
    counterAssessment: appliedAssessment ?? (currentAssessment === undefined ? 'unassessed' : currentAssessment ? 'geographic' : 'counter'),
    counterAssessmentSource: appliedAssessment ? 'applied' : currentAssessment !== undefined ? 'current' : 'unavailable',
    policy: { selected: selectedGeographicPolicy(activity), applied: provenance.policy, appliedOutputs: provenance.outputs, changedCoordinateCount: details?.changedCoordinateCount ?? null },
    explicitPauses: (explicitSourcePauses(activity, bounds, active) ?? []).map(({ start, end }) => ({ start, end })), suspectedJumps: suspectedJumps(evidence, speed, counters),
    stale: hasStaleCalculations(activity), pendingTiming: hasPendingTimerSupport(activity) || hasPendingScoringDuration(activity), pendingEdit: isActivityEditPending(activity) };
}
