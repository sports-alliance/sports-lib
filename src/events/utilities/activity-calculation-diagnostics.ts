import type { ActivityInterface } from '../../activities/activity.interface';
import { activeRecordingDurationMs, activeRecordingSegments } from '../../activities/active-recording-timeline';
import { confirmedPaceExclusions } from '../../activities/activity-calculation-evidence';
import { recordingTimeline } from '../../activities/activity-recording-timeline';
import { ownsGeographicOutput, retainsDetachedPaceScore, hasPendingTimerSupport, isActivityEditPending, pendingPaceCalibration, pendingPacePolicy } from '../../activities/activity-editing';
import { geographicStreamPolicy } from '../../activities/geographic-policy';
import { DataSpeed } from '../../data/data.speed';
import { DataCadence } from '../../data/data.cadence';
import { DataLatitudeDegrees } from '../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../data/data.longitude-degrees';
import { DataHeartRate } from '../../data/data.heart-rate';
import { DataAltitude } from '../../data/data.altitude';
import { DataPower } from '../../data/data.power';
import { DataDistance } from '../../data/data.distance';
import { DataGNSSDistance } from '../../data/data.gnss-distance';
import { DataTrainingStressScore } from '../../data/data.training-stress-score';
import { importedTrainingStressScore } from '../../stats/generated-stat-ownership';
import type { NativeSample } from '../../streams/native-stream';
import type { RecordingWindow } from '../../streams/recording-transform';
import { shiftRecordingTime, compareProducts, exactDecimal, scaledExactDecimal } from '../../streams/recording-clock';
import { exactRatioAsNumber } from '../../streams/exact-rational';
import { streamMeasurementTiming } from './native-terrain-overlap';
import { firstOverlappingSegment } from './native-measurement-support';
import { CompensatedSum } from './compensated-sum';
import { nativeIntervalSummary, type NativeMeasurementInterval, type NativeMeasurementTiming } from './native-measurement-timing';
import { coordinateRecording, nativeMovementStream, nativeMovementClockIssues } from './native-movement-clock';
import { cumulativeSteps, distanceWithinSteps, geographicMovement, type MovementStep } from './native-movement-intervals';
import type { Endpoint } from './native-coordinate-rows';
import type { NativeTimingIssueKind } from './native-point-timing';
import { prepareNativeRunningPaceCandidate, nativeRunningPaceThreshold, type NativeRunningPaceCoverage } from './native-running-pace-score';
import type { RollingNormalization } from './normalized-intervals';
import { prepareRunningPaceSupport } from './native-running-pace';
import { supportsRunningPaceTrainingStressScore } from './tss/tss-eligibility';
import type { TrainingStressScoreReason } from './tss/tss-evaluation';
import { activityTimingDiagnostics, diagnosticPaceRolling, type ActivityTimingDiagnostics, type DiagnosticRollingTiming } from './activity-timing-diagnostics';
import { activityScoringDiagnostics, type ActivityScoringDiagnostics, type ScoringDiagnosticPreparation } from './activity-scoring-diagnostics';

export type { ActivityScoringDiagnostics, AppliedScoreDiagnostics, DiagnosticScoreEvaluation, DiagnosticScoreEvaluations, ScoringCalibrationAvailability, ScoringCoveragePolicies, ScoringEvaluationSource } from './activity-scoring-diagnostics';

export type { ActivityTimingDiagnostics, AggregationTimingDiagnostics, DiagnosticRollingTiming, DiagnosticTimingDenominator, DiagnosticTimingIssue, DiagnosticTimingRange, StreamTimingDiagnostics } from './activity-timing-diagnostics';

/** Experimental diagnostic thresholds only. They are never scoring settings. */
export interface SportConsistencySettings {
  /** Speed must strictly exceed this value (default 12 m/s). */
  minimumSpeedMetersPerSecond: number;
  /** Minimum continuous high-speed or zero-cadence overlap (default 30,000 elapsed ms). */
  minimumDurationMs: number;
  /** Minimum supported positive cadence outside the candidate (default 30,000 ms). */
  minimumPositiveCadenceDurationMs: number;
  /** Minimum independently supported coordinate coverage (default 90%). */
  minimumCoordinateCoveragePercent: number;
  /** Maximum speed difference on matched coordinate and speed support (default 30%). */
  maximumCoordinateDifferencePercent: number;
  /** Minimum distinct supporting original observations per required signal (default 3). */
  minimumObservations: number;
}

const defaults: Readonly<SportConsistencySettings> = Object.freeze({ minimumSpeedMetersPerSecond: 12, minimumDurationMs: 30000,
  minimumPositiveCadenceDurationMs: 30000, minimumCoordinateCoveragePercent: 90, maximumCoordinateDifferencePercent: 30, minimumObservations: 3 });

/** Optional calculation-only diagnostics and independent calibration for a single call. */
export interface CalculationDiagnosticsOptions {
  /** Inspect current and applied timing support, coverage and clock evidence. */
  timing?: boolean;
  /** Inspect score provenance, input eligibility and the ordinary calculation alternatives without publication. */
  scoring?: boolean;
  /** Enable the sport diagnostic with defaults or experimental overrides. Omission or false disables it. */
  sportConsistency?: boolean | Partial<SportConsistencySettings>;
  /** Independent running threshold speed in m/s, used after applicable file calibration. It is not stored or returned. */
  thresholdRunningSpeed?: number;
}

/** Native signal support in the candidate or specified context, using the signal's canonical units. */
export interface DiagnosticSignalSupport {
  /** Duration of eligible support in elapsed milliseconds. */
  durationMs: number;
  /** Distinct original supporting observations, counted once across interval subdivisions. */
  observationCount: number;
  /** Interval-weighted mean, or null without eligible measurements. */
  average: number | null;
  /** Minimum supported value, or null without eligible measurements. */
  minimum: number | null;
  /** Maximum supported value, or null without eligible measurements. */
  maximum: number | null;
}

/** A candidate on the exact activity-relative millisecond clock. Classification describes signal evidence; intent remains a consumer decision. */
export interface SportConsistencyCandidate extends RecordingWindow {
  /** Strong when all corroboration gates pass; otherwise weak. */
  classification: 'strong' | 'weak';
  durationMs: number;
  /** Distance integrated from eligible speed over the candidate, in metres. */
  distanceMeters: number;
  speed: DiagnosticSignalSupport;
  /** Actual zero/positive cadence within the interval and positive cadence elsewhere in the activity. */
  cadence: { zero: DiagnosticSignalSupport; positive: DiagnosticSignalSupport; positiveElsewhere: DiagnosticSignalSupport };
  /** Coordinate coverage as a fraction of candidate duration, and relative speed difference on matched support (null when unavailable). */
  coordinates: { durationMs: number; observationCount: number; distanceMeters: number; coverageRatio: number; differenceRatio: number | null;
    independence: 'independent' | 'dependent' | 'potentially-dependent' | 'missing' };
  /** Additional signal and counter evidence. Missing counter displacement is null. */
  context: { heartRate: DiagnosticSignalSupport; altitude: DiagnosticSignalSupport; power: DiagnosticSignalSupport;
    distanceMeters: number | null; gnssDistanceMeters: number | null };
  /** Applicable timing uncertainty, without private original record identities. */
  timingIssues: (RecordingWindow & { kind: NativeTimingIssueKind; type: string })[];
  /** Reasons the candidate does not satisfy the strong-evidence gates. */
  reasons: string[];
  /** Coverage of the interval by existing explicit confirmation instructions. */
  confirmation: 'confirmed' | 'partial' | 'unconfirmed';
  /** Current running pace result and the result if this interval were additionally excluded. */
  hypotheticalRunningPace: { current: DiagnosticPaceResult; excluded: DiagnosticPaceResult };
}

/** A calculation-only running pace or authoritative imported result. */
export interface DiagnosticPaceResult {
  /** Rounded score, including valid zero; null when unavailable. */
  score: number | null;
  /** Running pace, imported authority, or null when unavailable. */
  method: 'PACE' | 'IMPORTED' | null;
  /** Explains missing prerequisites, calculation unavailability or imported authority. */
  reason: TrainingStressScoreReason | null;
  /** Available represented-window coverage, or null when it cannot be established. */
  coverage: NativeRunningPaceCoverage | null;
}

/** Versioned, transient calculation diagnostics. No diagnostic result is automatically persisted. */
export interface CalculationDiagnostics {
  version: 1;
  /** Read-only timing evidence, present only when requested. */
  readonly timing?: ActivityTimingDiagnostics;
  readonly scoring?: ActivityScoringDiagnostics;
  /** Present only when requested. An empty candidate list means no qualifying interval was found in the available evidence. */
  sportConsistency?: { settings: SportConsistencySettings; candidates: SportConsistencyCandidate[] };
}

function duration(range: RecordingWindow): number {
  return shiftRecordingTime(range.end, -range.start);
}

function clippedIntervals(intervals: readonly NativeMeasurementInterval[], range: RecordingWindow): NativeMeasurementInterval[] {
  const result: NativeMeasurementInterval[] = [];

  for (let index = firstOverlappingSegment(intervals, range.start); index < intervals.length && intervals[index].start < range.end; index++) {
    const interval = intervals[index], start = Math.max(interval.start, range.start), end = Math.min(interval.end, range.end);

    if (end > start) result.push({ ...interval, start, end });
  }

  return result;
}

function originalObservation(sample: NativeSample): boolean {
  return (sample.origin === 'recorded' || sample.origin === 'edited' || sample.origin === 'unknown') && !sample.evidence?.timestampEdited;
}

function observationKey(sample: NativeSample): string {
  return sample.evidence?.sourceRecordId === undefined ? JSON.stringify(['id', sample.id]) : JSON.stringify(['record', sample.evidence.sourceId, sample.evidence.segmentId, sample.evidence.sourceRecordId]);
}

function summarize(intervals: readonly NativeMeasurementInterval[], range: RecordingWindow): DiagnosticSignalSupport {
  const selected = clippedIntervals(intervals, range), summary = nativeIntervalSummary(selected, range);
  const identities = new Set(selected.filter(interval => originalObservation(interval.sample)).map(interval => observationKey(interval.sample)));

  return { durationMs: activeRecordingDurationMs(selected), observationCount: identities.size, average: summary.average,
    minimum: summary.extrema[0] ?? null, maximum: summary.extrema[1] ?? null };
}

function continuousWindows(intervals: readonly NativeMeasurementInterval[], predicate: (sample: NativeSample) => boolean): RecordingWindow[] {
  const windows: RecordingWindow[] = [];
  let previous: NativeMeasurementInterval | undefined;

  for (const interval of intervals) {
    if (!predicate(interval.sample)) {
      previous = undefined;
      continue;
    }

    if (previous?.run === interval.run && previous.end === interval.start) windows[windows.length - 1].end = interval.end;
    else windows.push({ start: interval.start, end: interval.end });
    previous = interval;
  }

  return windows;
}

interface MeasurementIdentity {
  source?: string;
  sensor?: string;
}

function measurementIdentity(sample: NativeSample, timing: NativeMeasurementTiming): MeasurementIdentity {
  return { source: sample.evidence?.sourceId ?? timing.sourceTiming?.sourceId, sensor: sample.evidence?.sensorId ?? timing.sourceTiming?.sensorId };
}

/** Importer field paths identify a location in the file, not a sensor. An
 * explicit sensor association can establish independence even within a file. */
function independentSourceId(source?: string): boolean {
  return !!source && !/^(fit|gpx|tcx|suunto):/.test(source);
}

function independentlyIdentified(left: readonly MeasurementIdentity[], right: readonly MeasurementIdentity[]): boolean {
  const sensors = new Set(right.map(identity => identity.sensor));

  if (left.some(identity => identity.sensor && sensors.has(identity.sensor))) return false;

  if (left.every(identity => !!identity.sensor) && right.every(identity => !!identity.sensor)) return true;
  const sources = new Set(right.map(identity => identity.source));

  return right.every(identity => independentSourceId(identity.source)) &&
    left.every(identity => independentSourceId(identity.source) && !sources.has(identity.source));
}

interface GeographicEvidence {
  steps: MovementStep[];
  endpoints: { left: Endpoint; right: Endpoint }[];
}

function geographicEvidence(activity: ActivityInterface, active: readonly RecordingWindow[], bounds: RecordingWindow): GeographicEvidence {
  const latitude = nativeMovementStream(activity, DataLatitudeDegrees.type), longitude = nativeMovementStream(activity, DataLongitudeDegrees.type);
  const endpoints: GeographicEvidence['endpoints'] = [];

  if (!latitude || !longitude) return { steps: [], endpoints };

  const movement = geographicMovement(coordinateRecording(latitude, longitude), active, { range: bounds, retainSamples: false,
    visitStep: (left, right) => { endpoints.push({ left, right }); } });

  return { steps: movement.steps, endpoints };
}

/** Compare the represented distances and percentage without rounding their
 * difference or its ratio before testing the inclusive boundary. */
function coordinateAgreement(meters: number, matchedSpeedMeters: number, maximumDifferencePercent: number) {
  if (!Number.isFinite(meters) || !Number.isFinite(matchedSpeedMeters) || matchedSpeedMeters <= 0) return { differenceRatio: null, agrees: false };
  const actual = exactDecimal(meters), reference = exactDecimal(matchedSpeedMeters), limit = exactDecimal(maximumDifferencePercent);
  const scale = Math.max(actual.scale, reference.scale), percentScale = Math.max(0, limit.scale);
  const observed = scaledExactDecimal(actual, scale), expected = scaledExactDecimal(reference, scale);
  const difference = observed >= expected ? observed - expected : expected - observed;
  const hundred = scaledExactDecimal(exactDecimal(100), percentScale);
  const allowed = scaledExactDecimal(limit, percentScale);

  return { differenceRatio: exactRatioAsNumber(difference, expected), agrees: difference * hundred <= expected * allowed };
}

function coordinateSupport(activity: ActivityInterface, evidence: GeographicEvidence, range: RecordingWindow, speeds: NativeMeasurementTiming,
  maximumDifferencePercent: number) {
  const windows: RecordingWindow[] = [], observations = new Set<string>(), coordinateIdentities: MeasurementIdentity[] = [];
  const distance = new CompensatedSum(), speedIntegral = new CompensatedSum();

  for (let index = firstOverlappingSegment(evidence.steps, range.start); index < evidence.steps.length && evidence.steps[index].start < range.end; index++) {
    const step = evidence.steps[index], start = Math.max(step.start, range.start), end = Math.min(step.end, range.end);

    if (end <= start) continue;
    windows.push({ start, end });
    distance.add(step.meters * (duration({ start, end }) / duration(step)));

    for (const interval of clippedIntervals(speeds.intervals, { start, end })) speedIntegral.add(interval.sample.value! * duration(interval));

    for (const point of [evidence.endpoints[index].left, evidence.endpoints[index].right]) {
      if (originalObservation(point.sample) && point.longitudeSample && originalObservation(point.longitudeSample)) observations.add(observationKey(point.sample));
      coordinateIdentities.push(point);
    }
  }

  const speedIntervals = clippedIntervals(speeds.intervals, range);
  const speedIdentities = speedIntervals.map(interval => measurementIdentity(interval.sample, speeds));
  const dependent = ownsGeographicOutput(activity, DataSpeed.type) || geographicStreamPolicy(speeds.sourceTiming?.sourceId) !== undefined;
  const independent = speedIntervals.every(interval => originalObservation(interval.sample)) && independentlyIdentified(speedIdentities, coordinateIdentities);
  const covered = activeRecordingDurationMs(windows);
  const independence = covered === 0 ? 'missing' : dependent ? 'dependent' : independent ? 'independent' : 'potentially-dependent';
  const meters = distance.value, matchedSpeedMeters = speedIntegral.value / 1000;
  const { differenceRatio, agrees } = coordinateAgreement(meters, matchedSpeedMeters, maximumDifferencePercent);

  return { coordinates: { durationMs: covered, observationCount: observations.size, distanceMeters: meters, coverageRatio: covered / duration(range),
    differenceRatio, independence } satisfies SportConsistencyCandidate['coordinates'], agrees };
}

type ObservePaceRolling = (rolling: RollingNormalization, coverage: NativeRunningPaceCoverage) => void;

function preparePaceDiagnostic(activity: ActivityInterface, threshold: number | null, speed: NativeMeasurementTiming): (excluded: readonly RecordingWindow[],
  observeRolling?: ObservePaceRolling) => DiagnosticPaceResult {
  const imported = importedTrainingStressScore(activity);

  if (isActivityEditPending(activity) || hasPendingTimerSupport(activity)) return () => ({ score: imported ?? null, method: imported !== undefined ? 'IMPORTED' : null,
    reason: imported !== undefined ? 'imported-score' : 'calculation-unavailable', coverage: null });

  const support = prepareRunningPaceSupport(activity, speed, { readOnly: true });

  if (retainsDetachedPaceScore(activity, support)) {
    const pending = pendingPacePolicy(activity) || pendingPaceCalibration(activity);
    const stat = activity.getStat<number>(DataTrainingStressScore.type);

    return excluded => {
      const unavailable = excluded.length > 0 || pending;

      return { score: unavailable ? null : stat?.getValue() ?? null, method: unavailable ? null : 'PACE',
        reason: unavailable ? 'missing-pace-inputs' : null, coverage: null };
    };
  }

  const evaluate = prepareNativeRunningPaceCandidate(activity, threshold, support);

  return (excluded, observeRolling) => {
    const candidate = evaluate(excluded, observeRolling);

    return { score: imported ?? (candidate.result ? Math.round(candidate.result.trainingStressScore * 10) / 10 : null),
      method: imported !== undefined ? 'IMPORTED' : candidate.result ? 'PACE' : null, reason: imported !== undefined ? 'imported-score' : candidate.reason, coverage: candidate.coverage ?? null };
  };
}

/**
 * Inspect optional experimental calculation diagnostics on the native activity clock.
 * The result never changes instructions, sport, measurements, summaries, or score caches.
 * A candidate's hypothetical pace uses the same rolling coverage rule as normal scoring.
 * @param activity Activity whose available recordings are inspected.
 * @param options Enable diagnostics and optionally provide independent running threshold speed.
 * @returns Transient, versioned diagnostics. Without opt-in, returns only the version.
 * @throws RangeError for invalid sport consistency settings.
 * @category Analytics
 */
export function getCalculationDiagnostics(activity: ActivityInterface, options: CalculationDiagnosticsOptions = {}): CalculationDiagnostics {
  const timings = options.sportConsistency && (options.timing || options.scoring) ? new Map<string, NativeMeasurementTiming>() : undefined;
  let paceRolling: DiagnosticRollingTiming | undefined;
  const observeRolling: ObservePaceRolling | undefined = options.timing && timings ? (rolling, coverage) => { paceRolling = diagnosticPaceRolling(rolling, coverage); } : undefined;
  const result = options.sportConsistency ? sportConsistencyDiagnostics(activity, options.sportConsistency, options.thresholdRunningSpeed, timings, observeRolling) : { version: 1 as const };

  if (!options.timing && !options.scoring) return result;

  const prepared: ScoringDiagnosticPreparation | undefined = options.scoring && (options.timing || options.sportConsistency) ? { speedTiming: timings?.get(DataSpeed.type) } : undefined;

  return freezeSnapshot({ ...result, ...(options.timing && { timing: activityTimingDiagnostics(activity, timings, paceRolling, prepared) }),
    ...(options.scoring && { scoring: activityScoringDiagnostics(activity, prepared) }) });
}

/** All properties are newly constructed diagnostic snapshots. */
function freezeSnapshot<T extends object>(snapshot: T): T {
  for (const child of Object.values(snapshot)) {
    if (child !== null && Object(child) === child && !Object.isFrozen(child)) freezeSnapshot(child);
  }

  return Object.freeze(snapshot);
}

function sportConsistencyDiagnostics(activity: ActivityInterface, sportConsistency: NonNullable<CalculationDiagnosticsOptions['sportConsistency']>,
  thresholdRunningSpeed?: number, timings = new Map<string, NativeMeasurementTiming>(), observeRolling?: ObservePaceRolling): CalculationDiagnostics {
  const settings = { ...defaults };

  if (sportConsistency !== true && sportConsistency !== false) {
    const requested = sportConsistency;

    // SAFETY: defaults contains exactly the declared numeric settings.
    for (const key of Object.keys(defaults) as (keyof SportConsistencySettings)[]) if (Object.prototype.hasOwnProperty.call(requested, key)) settings[key] = requested[key]!;
  }

  if (Object.values(settings).some(value => !Number.isFinite(value) || value <= 0) || settings.minimumCoordinateCoveragePercent > 100 ||
    settings.maximumCoordinateDifferencePercent > 100 || !Number.isSafeInteger(settings.minimumObservations)) throw new RangeError('Invalid sport consistency diagnostic settings');
  const candidates: SportConsistencyCandidate[] = [];
  const result: CalculationDiagnostics = { version: 1, sportConsistency: { settings, candidates } };

  if (!supportsRunningPaceTrainingStressScore(activity.type)) return result;
  const active = activeRecordingSegments(activity), bounds = recordingTimeline(activity), streams = activity.getAllStreams();

  for (const type of [DataSpeed.type, DataCadence.type, DataHeartRate.type, DataAltitude.type, DataPower.type]) {
    const stream = streams.find(item => item.type === type);

    if (stream) timings.set(type, streamMeasurementTiming(activity, stream, active, 'forward', { captureBreaks: true, readOnly: true }));
  }

  const speed = timings.get(DataSpeed.type);

  if (!speed) return result;
  const fast = continuousWindows(speed.intervals, sample => sample.value! > settings.minimumSpeedMetersPerSecond).filter(window => duration(window) >= settings.minimumDurationMs);

  if (!fast.length) return result;
  const cadence = timings.get(DataCadence.type)?.intervals.filter(interval => originalObservation(interval.sample)) ?? [];
  const zeros = cadence.filter(interval => interval.sample.value === 0), positive = cadence.filter(interval => interval.sample.value! > 0);
  const geo = geographicEvidence(activity, active, bounds);
  const fallbackThreshold = thresholdRunningSpeed;
  const threshold = nativeRunningPaceThreshold(activity) ?? (fallbackThreshold !== undefined && Number.isFinite(fallbackThreshold) && fallbackThreshold > 0 ? fallbackThreshold : null);
  const paceDiagnostic = preparePaceDiagnostic(activity, threshold, speed);
  const current = paceDiagnostic([], observeRolling);
  const confirmed = confirmedPaceExclusions(activity);

  const counterSteps = (type: string) => {
    const stream = nativeMovementStream(activity, type);

    return stream ? cumulativeSteps(stream, active).steps : [];
  };

  const distance = counterSteps(DataDistance.type), gnssDistance = counterSteps(DataGNSSDistance.type);
  const issues = [...timings].flatMap(([type, timing]) => timing.issues.map(({ kind, start, end }) => ({ type, kind, start, end })));

  for (const type of [DataLatitudeDegrees.type, DataLongitudeDegrees.type, DataDistance.type, DataGNSSDistance.type])
    for (const { kind, start, end } of nativeMovementClockIssues(activity, type)) issues.push({ type, kind, start, end });

  for (const window of fast) {
    const zeroWindows = continuousWindows(clippedIntervals(zeros, window), () => true).filter(range => duration(range) >= settings.minimumDurationMs);

    for (const range of zeroWindows.length ? zeroWindows : [window]) {
      const speedSupport = summarize(speed.intervals, range), distanceMeters = (speedSupport.average ?? 0) * speedSupport.durationMs / 1000;
      const zero = summarize(zeros, range), positiveInside = summarize(positive, range);
      const elsewhere = [...clippedIntervals(positive, { start: bounds.start, end: range.start }), ...clippedIntervals(positive, { start: range.end, end: bounds.end })];
      const positiveElsewhere = summarize(elsewhere, bounds);
      const { coordinates, agrees } = coordinateSupport(activity, geo, range, speed, settings.maximumCoordinateDifferencePercent);
      const signalIssues = issues.filter(issue => issue.start <= range.end && issue.end >= range.start);
      const reasons: string[] = [];

      if (!zeroWindows.length || zero.durationMs < settings.minimumDurationMs) reasons.push('insufficient-zero-cadence');

      if (positiveElsewhere.durationMs < settings.minimumPositiveCadenceDurationMs) reasons.push('insufficient-positive-cadence');

      if (speedSupport.observationCount < settings.minimumObservations || zero.observationCount < settings.minimumObservations ||
        positiveElsewhere.observationCount < settings.minimumObservations || coordinates.observationCount < settings.minimumObservations) reasons.push('insufficient-distinct-observations');

      if (coordinates.independence !== 'independent') reasons.push('coordinates-' + coordinates.independence);

      if (compareProducts(coordinates.durationMs, 100, duration(range), settings.minimumCoordinateCoveragePercent) < 0) reasons.push('insufficient-coordinate-coverage');

      if (!agrees) reasons.push('coordinate-disagreement');

      if (positiveInside.durationMs > 0) reasons.push('positive-cadence');

      const confirmedDuration = activeRecordingDurationMs(confirmed.flatMap(cue => {
        const start = Math.max(range.start, cue.start), end = Math.min(range.end, cue.end);

        return end > start ? [{ start, end }] : [];
      }));

      const context = { heartRate: summarize(timings.get(DataHeartRate.type)?.intervals ?? [], range), altitude: summarize(timings.get(DataAltitude.type)?.intervals ?? [], range),
        power: summarize(timings.get(DataPower.type)?.intervals ?? [], range), distanceMeters: distanceWithinSteps(distance, range), gnssDistanceMeters: distanceWithinSteps(gnssDistance, range) };

      candidates.push({ ...range, classification: reasons.length ? 'weak' : 'strong', durationMs: duration(range), distanceMeters, speed: speedSupport,
        cadence: { zero, positive: positiveInside, positiveElsewhere }, coordinates, context, timingIssues: signalIssues, reasons,
        confirmation: confirmedDuration === duration(range) ? 'confirmed' : confirmedDuration ? 'partial' : 'unconfirmed',
        hypotheticalRunningPace: { current, excluded: paceDiagnostic([range]) } });
    }
  }

  return result;
}
