import type { ActivityInterface } from '../../activities/activity.interface';
import { activeRecordingDurationMs, activeRecordingSegments, explicitSourcePauses, continuousCoverage } from '../../activities/active-recording-timeline';
import { hasPendingScoringDuration, hasStaleCalculations, isActivityEditPending } from '../../activities/activity-editing';
import { appliedCalculationTiming, hasPendingTimerSupport, pendingAggregationSupport } from '../../activities/activity-calculation-timing';
import { isGeneratedActivityStream } from '../../activities/activity-calculation-state';
import { aggregationEvidenceEntries, calculationEvidence, currentGeneratedAggregation, externalAggregationEvidence, type NativeAggregationEvidence } from '../../activities/activity-calculation-evidence';
import { recordingTimeline } from '../../activities/activity-recording-timeline';
import { DataSpeed } from '../../data/data.speed';
import { DataPower } from '../../data/data.power';
import { DataHeartRate } from '../../data/data.heart-rate';
import { DataHeartRateAvg } from '../../data/data.heart-rate-avg';
import { DataPowerNormalized } from '../../data/data.power-normalized';
import { DataPowerAvg } from '../../data/data.power-avg';
import { isGeneratedStat } from '../../stats/generated-stat-ownership';
import { isOriginalSampleOrigin } from '../../streams/native-stream';
import { millisecondsFromSeconds, shiftRecordingTime } from '../../streams/recording-clock';
import type { RecordingWindow } from '../../streams/recording-transform';
import type { StreamInterface } from '../../streams/stream.interface';
import { hasNativeRecording, isNativeStream } from '../../streams/stream-views';
import { eligibleSummaryObservation, nativeEnvironmentalSummary, nativeIntervalSummary, type NativeMeasurementTiming } from './native-measurement-timing';
import { streamMeasurementTiming } from './native-terrain-overlap';
import { heartRateRecording, heartRateSummary } from './native-heart-rate';
import { powerIntervals } from './power-intervals';
import { normalizeIntervals, type RollingNormalization } from './normalized-intervals';
import { prepareRunningPaceSupport } from './native-running-pace';
import { prepareNativeRunningPaceCandidate, type NativeRunningPaceCoverage } from './native-running-pace-score';
import { supportsRunningPaceTrainingStressScore } from './tss/tss-eligibility';
import { STREAM_SUMMARY_FAMILY_POLICIES } from './stream-summary-policies';
import { resolvedScoringTiming } from './tss/scoring-duration';
import type { NativeTimingIssue, NativeTimingIssueKind } from './native-point-timing';
import { diagnosticMeasurementContributions } from './measurement-aggregation';
import { diagnosticPowerContributions } from './power-aggregation';
import type { ScoringDiagnosticPreparation } from './activity-scoring-diagnostics';

/** Diagnostic ranges are activity-relative elapsed milliseconds. */
export interface DiagnosticTimingRange {
  readonly start: number;
  readonly end: number;
}

export interface DiagnosticTimingIssue extends DiagnosticTimingRange {
  readonly kind: NativeTimingIssueKind;
  readonly periodMs?: number;
  readonly nextPeriodMs?: number;
  readonly expectedTimeMs?: number;
  readonly missingCount?: number;
  readonly missingEvidence?: 'confirmed' | 'inferred';
  readonly observationCount?: number;
  readonly independentlyChangingGps?: boolean;
}

/** Actual denominator of an eligible mean or rolling result, in its own unit. */
export interface DiagnosticTimingDenominator {
  readonly unit: 'milliseconds' | 'observations' | 'windows';
  readonly value: number;
}

export interface DiagnosticRollingTiming {
  readonly kind: 'normalized-power' | 'graded-running-pace';
  readonly windowCount: number;
  readonly representativeDurationMs: number | null;
  readonly coverageDenominatorMs: number;
  readonly coverageRatio: number | null;
}

export interface StreamTimingDiagnostics {
  readonly type: string;
  readonly availability: 'native' | 'legacy-grid' | 'derived' | 'retained' | 'stale' | 'unavailable';
  /** Raw observed extent, independently of support or nominal frequency. */
  readonly observedSpanMs: number | null;
  readonly observationCount: number | null;
  readonly derivedSampleCount: number | null;
  readonly validObservationCount: number | null;
  readonly invalidObservationCount: number | null;
  readonly missingObservationCount: number | null;
  /** Declared source rows without this field, independently of explicit missing samples. */
  readonly omittedObservationCount: number | null;
  readonly supportedDurationMs: number | null;
  readonly unsupportedDurationMs: number | null;
  readonly eligibleDenominator: DiagnosticTimingDenominator | null;
  readonly coverageDenominatorMs: number | null;
  readonly coverageRatio: number | null;
  readonly rolling: DiagnosticRollingTiming | null;
  readonly acquisitionClock: {
    readonly verified: boolean;
    readonly startOffsetMs: number;
    readonly periodNumeratorMs: number;
    readonly periodDenominator: number;
  } | null;
  readonly nominalFrequencyHz: number | null;
  readonly timestampPrecisionMs: number | null;
  readonly counters: {
    readonly acquisitionPositions: number;
    readonly sampleCounters: number;
    readonly separateCounters: number;
    readonly compressedPowerCounters: number;
  } | null;
  /** Explicit source boundaries, distinct from inferred timing loss. */
  readonly sourceBreaks: readonly (DiagnosticTimingRange & {
    readonly kind: 'inherited-timer-pause' | 'recording-discontinuity';
    readonly sharedEndpoint?: true;
  })[] | null;
  /** Null when the source has been omitted or its observations cannot be inspected. */
  readonly issues: readonly DiagnosticTimingIssue[] | null;
}

export interface AggregationTimingDiagnostics {
  readonly family: string;
  readonly provenance: NativeAggregationEvidence['provenance'] | 'reported';
  readonly availability: 'available' | 'retained' | 'stale' | 'unavailable';
  readonly weighting: NativeAggregationEvidence['weighting'];
  readonly eligibleDenominator: DiagnosticTimingDenominator | null;
  /** Original evidence denominator when it is distinct from current eligibility. */
  readonly recordedDenominator?: number;
  readonly sourceTypes: readonly string[];
}

export interface ActivityTimingDiagnostics {
  readonly elapsedDurationMs: number;
  readonly activeDurationMs: number;
  readonly scoringDurationMs: number;
  readonly appliedElapsedDurationMs: number | null;
  readonly appliedActiveDurationMs: number | null;
  readonly appliedScoringDurationMs: number | null;
  readonly stale: boolean;
  readonly pendingEdit: boolean;
  readonly pendingTiming: boolean;
  readonly explicitPauses: readonly DiagnosticTimingRange[];
  readonly streams: readonly StreamTimingDiagnostics[];
  readonly aggregations: readonly AggregationTimingDiagnostics[];
}

function denominator(weighting: NativeAggregationEvidence['weighting'], value: number | null): DiagnosticTimingDenominator | null {
  if (value === null || !Number.isFinite(value)) return null;

  if (weighting === 'sample-count') return { unit: 'observations', value };

  if (weighting === 'rolling-window-fourth-power') return { unit: 'windows', value };

  return { unit: 'milliseconds', value };
}

function timingIssue(issue: NativeTimingIssue, verified: boolean): DiagnosticTimingIssue {
  const { kind, start, end, periodMs, nextPeriodMs, expectedTimeMs, missingCount, observationCount, independentlyChangingGps } = issue;

  // Native inference supplies a local period; the verified clock and explicit
  // missing positions/rows are the independent sources of confirmed loss.
  const missingEvidence = kind === 'missing' ? verified || periodMs === undefined ? 'confirmed' : 'inferred' : undefined;

  return { kind, start, end, ...(periodMs !== undefined && { periodMs }), ...(nextPeriodMs !== undefined && { nextPeriodMs }),
    ...(expectedTimeMs !== undefined && { expectedTimeMs }), ...(missingCount !== undefined && { missingCount }),
    ...(observationCount !== undefined && { observationCount }), ...(independentlyChangingGps !== undefined && { independentlyChangingGps }),
    ...(missingEvidence && { missingEvidence }) };
}

function ratio(value: number | null, base: number | null): number | null {
  return value !== null && base !== null && base > 0 ? value / base : null;
}

export function diagnosticPaceRolling(rolling: RollingNormalization, coverage: NativeRunningPaceCoverage): DiagnosticRollingTiming {
  const base = Math.max(coverage.activeDurationMs, millisecondsFromSeconds(coverage.scoringDurationSeconds));

  return { kind: 'graded-running-pace', windowCount: rolling.windowCount, representativeDurationMs: rolling.representedDurationMs,
    coverageDenominatorMs: base, coverageRatio: ratio(rolling.representedDurationMs, base) };
}

function emptyStream(type: string, availability: StreamTimingDiagnostics['availability']): StreamTimingDiagnostics {
  return { type, availability, observedSpanMs: null, observationCount: null, derivedSampleCount: null, validObservationCount: null, invalidObservationCount: null,
    missingObservationCount: null, omittedObservationCount: null, supportedDurationMs: null, unsupportedDurationMs: null, eligibleDenominator: null,
    coverageDenominatorMs: null, coverageRatio: null, rolling: null, acquisitionClock: null, nominalFrequencyHz: null, timestampPrecisionMs: null,
    counters: null, sourceBreaks: null, issues: null };
}

function recordingFacts(timing: NativeMeasurementTiming) {
  const source = timing.sourceTiming, clock = source?.acquisitionClock;
  const sourceBreaks = new Map<string, NonNullable<StreamTimingDiagnostics['sourceBreaks']>[number]>();
  let start = Infinity, end = -Infinity, valid = 0, invalid = 0, missing = 0, derived = 0, positions = 0, counters = 0;

  for (const { sample } of timing.observations) {
    if (!isOriginalSampleOrigin(sample.origin)) {
      derived++;

      continue;
    }

    start = Math.min(start, sample.time);
    end = Math.max(end, sample.time);

    if (sample.validity === 'valid') valid++;
    else if (sample.validity === 'invalid') invalid++;
    else missing++;

    if (sample.evidence?.acquisitionPosition !== undefined) positions++;

    if (sample.evidence?.sourceCounter !== undefined) counters++;
  }

  for (const { start, end, inheritedTimerPause, sharedEndpoint } of timing.structuralBreaks ?? source?.discontinuities ?? []) {
    const kind = inheritedTimerPause ? 'inherited-timer-pause' : 'recording-discontinuity';
    const boundary = { start, end, kind, ...(sharedEndpoint && { sharedEndpoint }) } as const;

    sourceBreaks.set(JSON.stringify([start, end, kind, sharedEndpoint]), boundary);
  }

  return { observedSpanMs: end >= start ? shiftRecordingTime(end, -start) : null, observationCount: valid + invalid + missing, derivedSampleCount: derived,
    validObservationCount: valid, invalidObservationCount: invalid, missingObservationCount: missing,
    omittedObservationCount: source?.omittedMeasurements?.reduce((count, group) => count + group.times.length, 0) ?? 0,
    acquisitionClock: clock ? { verified: clock.verified, startOffsetMs: clock.startOffsetMs, periodNumeratorMs: clock.periodNumeratorMs,
      periodDenominator: clock.periodDenominator } : null,
    nominalFrequencyHz: source?.nominalFrequencyHz ?? null, timestampPrecisionMs: source?.timestampPrecisionMs ?? null,
    counters: { acquisitionPositions: positions, sampleCounters: counters, separateCounters: source?.counterObservations?.length ?? 0,
      compressedPowerCounters: source?.compressedPowerCounters?.length ?? 0 },
    sourceBreaks: [...sourceBreaks.values()],
    issues: timing.issues.map(issue => timingIssue(issue, clock?.verified === true)) };
}

interface StreamCoverage {
  supportedDurationMs: number | null;
  eligibleDenominator: DiagnosticTimingDenominator | null;
  coverageDenominatorMs: number | null;
  rolling?: DiagnosticRollingTiming;
}

interface PreparedCoverage {
  timing: NativeMeasurementTiming;
  coverage: StreamCoverage;
}

function measuredCoverage(activity: ActivityInterface, stream: StreamInterface, active: readonly RecordingWindow[], bounds: RecordingWindow,
  activeMs: number, scoringMs: number, shared?: ReadonlyMap<string, NativeMeasurementTiming>, prepared?: ScoringDiagnosticPreparation): PreparedCoverage {
  if (stream.type === DataPower.type) {
    const power = powerIntervals(activity, stream, undefined, { captureBreaks: true, readOnly: true });

    if (prepared) prepared.power = power;
    const normalized = normalizeIntervals(power.timing.intervals, power.timerStops);
    const base = Math.max(activeMs, scoringMs);

    return { timing: power.timing, coverage: { supportedDurationMs: power.coveredDurationMs, coverageDenominatorMs: base,
      eligibleDenominator: denominator('measurement-integral', power.coveredDurationMs),
      rolling: { kind: 'normalized-power', windowCount: normalized.windowCount, representativeDurationMs: normalized.representedDurationMs,
        coverageDenominatorMs: base, coverageRatio: ratio(normalized.representedDurationMs, base) } } };
  }

  const policy = STREAM_SUMMARY_FAMILY_POLICIES.find(item => item.sourceTypes.includes(stream.type));
  const mode = policy?.nativeWeighting ?? (policy?.avg ? 'forward' : 'observations');

  const timing = mode === 'forward' ? shared?.get(stream.type) ?? streamMeasurementTiming(activity, stream, active, mode, { captureBreaks: true, readOnly: true }) :
    streamMeasurementTiming(activity, stream, active, mode, { captureBreaks: true, readOnly: true });

  if (prepared && stream.type === DataSpeed.type && mode === 'forward') prepared.speedTiming = timing;

  if (mode === 'observations') {
    const count = timing.observations.filter(point => eligibleSummaryObservation(timing, point, bounds, policy?.avg?.isValueValid)).length;

    return { timing, coverage: { supportedDurationMs: null, coverageDenominatorMs: null, eligibleDenominator: denominator('sample-count', count) } };
  }

  const ranges: RecordingWindow[] = [], visit = ({ start, end }: RecordingWindow) => { ranges.push({ start, end }); };
  let evidence: { weighting: NativeAggregationEvidence['weighting']; integral: { denominator: number } } | undefined;

  if (stream.type === DataHeartRate.type) {
    const heart = heartRateRecording(activity, true, active);
    evidence = heart ? heartRateSummary(heart, bounds, false, true, visit).aggregation : undefined;
  } else if (mode === 'midpoint') evidence = nativeEnvironmentalSummary(timing, bounds, bounds, visit).aggregation;
  else {
    const summary = nativeIntervalSummary(timing.intervals, bounds, policy?.avg?.isValueValid, false, true);

    if (summary.integral) evidence = { weighting: 'measurement-integral', integral: summary.integral };
  }

  const eligible = evidence ? denominator(evidence.weighting, evidence.integral.denominator) : null;
  const pointOnly = eligible?.unit === 'observations';
  const supported = mode === 'forward' && stream.type !== DataHeartRate.type ? timing.intervals : ranges;

  return { timing, coverage: { supportedDurationMs: pointOnly ? null : activeRecordingDurationMs(continuousCoverage(supported)),
    coverageDenominatorMs: pointOnly ? null : activeMs, eligibleDenominator: eligible } };
}

function streamDiagnostics(activity: ActivityInterface, stream: StreamInterface, active: readonly RecordingWindow[], bounds: RecordingWindow,
  activeMs: number, scoringMs: number, shared?: ReadonlyMap<string, NativeMeasurementTiming>, paceRolling?: DiagnosticRollingTiming, prepared?: ScoringDiagnosticPreparation): StreamTimingDiagnostics {
  // A structural legacy provider cannot prove that inspecting its display
  // will preserve its original recording or its fill witness.
  if (!isNativeStream(stream)) return emptyStream(stream.type, 'unavailable');

  const { timing, coverage } = measuredCoverage(activity, stream, active, bounds, activeMs, scoringMs, shared, prepared);
  const { supportedDurationMs, coverageDenominatorMs, eligibleDenominator } = coverage;
  let rolling = coverage.rolling;

  if (stream.type === DataSpeed.type && supportsRunningPaceTrainingStressScore(activity.type)) {
    rolling = paceRolling;

    if (!rolling && !isActivityEditPending(activity) && activity.getAllStreams().every(isNativeStream)) {
      const evaluate = prepareNativeRunningPaceCandidate(activity, null, prepareRunningPaceSupport(activity, timing, { readOnly: true }));

      evaluate([], (windows, pace) => { rolling = diagnosticPaceRolling(windows, pace); });
    }
  }

  const availability = isGeneratedActivityStream(activity, stream.type) ? 'derived' : hasNativeRecording(stream) ? 'native' : 'legacy-grid';

  return { ...emptyStream(stream.type, availability), ...recordingFacts(timing), supportedDurationMs, eligibleDenominator, coverageDenominatorMs,
    coverageRatio: ratio(supportedDurationMs, coverageDenominatorMs),
    unsupportedDurationMs: supportedDurationMs === null ? null : Math.max(0, shiftRecordingTime(activeMs, -supportedDurationMs)), rolling: rolling ?? null };
}

function aggregationDiagnostics(activity: ActivityInterface, streams: ReadonlySet<string>, pending: ReturnType<typeof pendingAggregationSupport>) {
  const proofs = aggregationEvidenceEntries(calculationEvidence(activity)) ?? [];
  const aggregates: AggregationTimingDiagnostics[] = [];
  const actual = new Map([...diagnosticMeasurementContributions(activity, proofs, pending), ...diagnosticPowerContributions(activity, proofs, pending)]);

  for (const proof of proofs) {
    const types = proof.recordings.map(recording => recording.type), external = externalAggregationEvidence(proof);
    const present = types.every(type => streams.has(type));

    const clockChanged = proof.family === DataHeartRateAvg.type ? pending.heartRate : proof.weighting === 'sample-count' ? pending.observations :
      proof.weighting === 'rolling-window-fourth-power' ? pending.normalized : pending.mean;

    const current = external ? proof : currentGeneratedAggregation(activity, proof.family, proofs);
    const contribution = actual.get(proof.family);

    const associated = !external && current === proof && proof.validity === 'valid';
    const used = associated && contribution?.weighting === proof.weighting && contribution.integral.denominator === proof.denominator;

    // A current contribution can be withheld by the event timing policy
    // while the same applied recording association still proves its support.
    const availability = !used && !external && (clockChanged || current === null) ? 'stale' :
      associated || external && proof.validity === 'valid' ? present ? 'available' : 'retained' : 'unavailable';

    if (used) actual.delete(proof.family);

    const eligibleDenominator = used ? denominator(proof.weighting, proof.denominator) : null;

    aggregates.push({ family: proof.family, provenance: proof.provenance, availability, weighting: proof.weighting, sourceTypes: types, eligibleDenominator,
      ...(eligibleDenominator === null && proof.denominator !== null && { recordedDenominator: proof.denominator }) });
  }

  for (const [family, item] of actual) {
    const estimated = item.weighting === 'active-timer-estimate' || item.weighting === 'elapsed-duration-estimate';

    aggregates.push({ family, provenance: estimated && !isGeneratedStat(activity, family) ? 'reported' : 'calculated',
      availability: 'available', weighting: item.weighting, eligibleDenominator: denominator(item.weighting, item.integral.denominator), sourceTypes: [] });
  }

  return { aggregates, proofs };
}

function retainedStreams(aggregates: readonly AggregationTimingDiagnostics[], proofs: readonly NativeAggregationEvidence[],
  attached: ReadonlySet<string>, activeMs: number, scoringMs: number): StreamTimingDiagnostics[] {
  const retained = new Map<string, StreamTimingDiagnostics>();

  for (const [index, proof] of proofs.entries()) {
    const aggregate = aggregates[index];

    if (externalAggregationEvidence(proof)) continue;

    for (const type of aggregate.sourceTypes) {
      if (attached.has(type)) continue;
      const previous = retained.get(type) ?? emptyStream(type, aggregate.availability === 'retained' ? 'retained' : aggregate.availability === 'stale' ? 'stale' : 'unavailable');

      if (aggregate.availability !== 'retained') {
        retained.set(type, previous);
        continue;
      }

      const supported = proof.support ? activeRecordingDurationMs(proof.support) : null;
      const base = type === DataPower.type ? Math.max(activeMs, scoringMs) : activeMs;
      const retainedDenominator = denominator(proof.weighting, proof.denominator);

      if (proof.family === DataPowerNormalized.type && retainedDenominator?.unit === 'windows') {
        retained.set(type, { ...previous, availability: 'retained', rolling: { kind: 'normalized-power', windowCount: retainedDenominator.value,
          representativeDurationMs: supported, coverageDenominatorMs: base, coverageRatio: ratio(supported, base) } });
      } else {
        const measured = proof.weighting === 'measurement-integral';
        const keepMean = !previous.eligibleDenominator || proof.family === DataPowerAvg.type;

        retained.set(type, { ...previous, availability: 'retained',
          ...(keepMean && { eligibleDenominator: retainedDenominator, supportedDurationMs: measured ? supported : null,
            coverageDenominatorMs: measured ? base : null, coverageRatio: measured ? ratio(supported, base) : null,
            unsupportedDurationMs: measured && supported !== null ? Math.max(0, shiftRecordingTime(activeMs, -supported)) : null }) });
      }
    }
  }

  return [...retained.values()];
}

/** Build only on demand. No source observations, source identifiers, calibration
 * or cached score values enter this snapshot. */
export function activityTimingDiagnostics(activity: ActivityInterface, shared?: ReadonlyMap<string, NativeMeasurementTiming>, paceRolling?: DiagnosticRollingTiming, prepared?: ScoringDiagnosticPreparation): ActivityTimingDiagnostics {
  const bounds = recordingTimeline(activity), active = activeRecordingSegments(activity, bounds);
  const elapsedDurationMs = shiftRecordingTime(bounds.end, -bounds.start), activeDurationMs = activeRecordingDurationMs(active);
  const scoring = resolvedScoringTiming(activity, activeDurationMs, elapsedDurationMs);
  const scoringDurationMs = scoring.nativeMs ?? millisecondsFromSeconds(scoring.seconds);
  const applied = appliedCalculationTiming(activity), pending = pendingAggregationSupport(activity);
  const streams = activity.getAllStreams(), attached = new Set(streams.map(stream => stream.type));
  const { aggregates, proofs } = aggregationDiagnostics(activity, attached, pending);
  const measurements = streams.map(stream => streamDiagnostics(activity, stream, active, bounds, activeDurationMs, scoringDurationMs, shared, paceRolling, prepared));
  measurements.push(...retainedStreams(aggregates, proofs, attached, activeDurationMs, scoringDurationMs));

  return { elapsedDurationMs, activeDurationMs, scoringDurationMs, appliedElapsedDurationMs: applied.elapsedDurationMs,
    appliedActiveDurationMs: applied.activeDurationMs, appliedScoringDurationMs: applied.scoringDurationMs,
    stale: hasStaleCalculations(activity), pendingEdit: isActivityEditPending(activity), pendingTiming: hasPendingTimerSupport(activity) || hasPendingScoringDuration(activity),
    explicitPauses: (explicitSourcePauses(activity, bounds, active) ?? []).map(({ start, end }) => ({ start, end })),
    streams: measurements, aggregations: aggregates };
}
