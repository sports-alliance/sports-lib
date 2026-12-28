import { compareExactDecimals, exactDecimal, MAX_JSON_STREAM_VALUES, shiftRecordingTime } from '../streams/recording-clock';
import { canonicalRecordingType } from '../streams/activity-stream-json';
import type { ActivityInterface } from './activity.interface';
import { appliedDateWindow, copyAppliedDateWindow, recordingTimeline, validateAppliedDateWindow, type AppliedRecordingWindow } from './activity-recording-timeline';
import { readActivityState, ensureActivityState, hasPendingRecordingChange } from './activity-calculation-state';
import { activeRecordingDurationMs, activeRecordingSegments, appliedRecordingWindow, continuousCoverage, locatedTimerStops, readAppliedTimerSupport, retainedTimerEndpoints } from './active-recording-timeline';
import { normalizeIntervals, representedRollingWindowCount, type RollingTailWindow } from '../events/utilities/normalized-intervals';
import { powerIntervals } from '../events/utilities/power-intervals';
import { heartRateActivePrefix, heartRateRecording, heartRateSummary } from '../events/utilities/native-heart-rate';
import { copyExactIntegral, exactTerms, matchesIntegralMean, sameIntegral } from '../events/utilities/aggregation-integrals';
import { hasNativeRecording, isNativeStream } from '../streams/stream-views';
import type { RecordingTransform, RecordingWindow } from '../streams/recording-transform';
import { MAX_NATIVE_AGGREGATIONS, requireJSONArray, requireJSONRecord } from '../streams/recording-json';
import { journalWeakMap, sharedWeakMap } from '../streams/recording-edits';
import { DataPower } from '../data/data.power';
import { DataPowerAvg } from '../data/data.power-avg';
import { DataPowerNormalized } from '../data/data.power-normalized';
import { DataCadence } from '../data/data.cadence';
import { DataCadenceAvg } from '../data/data.cadence-avg';
import { DataStrokeRate } from '../data/data.stroke-rate';
import { DataStrokeRateAvg } from '../data/data.stroke-rate-avg';
import { ActivityTypesHelper } from './activity.types';
import { activitySummaryStats, activitySummaryStatSource, normalizeStrokeRateStats } from './activity.metric-semantics';
import { DataHeartRate } from '../data/data.heart-rate';
import { DataHeartRateAvg } from '../data/data.heart-rate-avg';
import { DataGradeAvg } from '../data/data.grade-avg';
import { DataAltitude } from '../data/data.altitude';
import { DataAltitudeAvg } from '../data/data.altitude-avg';
import { DataAltitudeSmooth } from '../data/data.altitude-smooth';
import { DataDistance } from '../data/data.distance';
import { DataLatitudeDegrees } from '../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../data/data.longitude-degrees';
import { generatedStrokeRateSource, isGeneratedStat } from '../stats/generated-stat-ownership';
import type { DataPowerCurvePoint } from '../data/data.power-curve';
import { nativeEnvironmentalSummary, nativeForwardAggregation, nativeIntervalSummary, nativeMeasurementTiming, type NativeMeasurementTiming } from '../events/utilities/native-measurement-timing';
import { rangesWithinRecordingSupport } from '../events/utilities/native-measurement-support';
import { ALTITUDE_SUMMARY_POLICY, GRADE_SUMMARY_POLICY, hasGeneratedGradeSummary, NATIVE_MEAN_SUMMARY_POLICIES, SPEED_SUMMARY_POLICIES, nativeObservationAggregation } from '../events/utilities/stream-summary-policies';
import { validHorizontalSpeed } from '../stats/speed-derived-stats';
import { gradeSummaryRecording, historicalGradeSummaryRecording } from '../events/utilities/native-terrain-overlap';
import { altitudeSummarySourceInputs, altitudeSummaryWithin, replayAltitudeProfile } from '../events/utilities/native-altitude';
import type { ExactShortPowerAnchors } from '../events/utilities/power-capacity-proof';
import { validRange, requireRecordingRevision } from './activity-evidence-validation';
import { calculatePowerCapacityWitness, copyWitness, nativePowerCapacityCurve, replaceCapacityCurve, validateWitnessAssociation, type NativePowerCapacityWitness } from './activity-power-capacity-evidence';

export type { NativePowerCapacityWitness, NativePowerCapacityCurveAssociation, PowerWitnessContribution } from './activity-power-capacity-evidence';

/** A consumer-confirmed half-open exclusion on the activity's exact elapsed clock (ms). */
export interface ConfirmedPaceExclusion { readonly start: number; readonly end: number }

export interface EvidenceRecordingRevision { readonly type: string; readonly revision: number }

/** Durable inputs to one generated aggregation; estimates retain their own weighting methodology. */
export interface NativeAggregationEvidence {
  readonly evidenceVersion: 1;
  readonly calculationVersion: 1;
  readonly family: string;
  readonly provenance: 'calculated' | 'device' | 'historical';
  readonly validity: 'valid' | 'invalid' | 'unavailable';
  readonly weighting: 'measurement-integral' | 'sample-count' | 'rolling-window-fourth-power' | 'active-timer-estimate' | 'elapsed-duration-estimate';
  readonly numerator: number | null;
  readonly denominator: number | null;
  /** Optional exact decimal terms when their binary64 projections lose represented precision. */
  readonly exact?: { readonly numerator: string; readonly denominator: string; readonly scale: number };
  readonly recordings: readonly EvidenceRecordingRevision[];
  /** Actual altitude profile of a calculated height mean, independently of other height summaries. */
  readonly altitudeProfile?: 'raw' | 'counter' | 'coordinates' | 'supplied-smooth' | 'generated-smooth' | 'unresolved';
  /** Applicable nonoverlapping support on the activity's exact clock. */
  readonly support?: readonly Readonly<RecordingWindow>[];
}

/** Source authority retained without storing any numerical aggregation terms. */
export type AltitudeMeanSourceAssociation = { readonly altitudeProfile: NonNullable<NativeAggregationEvidence['altitudeProfile']>; readonly recordings: readonly EvidenceRecordingRevision[] };

/** Persisted calculation inputs. O11 witnesses retain the original contributors and exact calculation support. */
export interface ActivityCalculationEvidence {
  readonly aggregations?: readonly NativeAggregationEvidence[];
  /** Calculated support for a generated statistic whose family also has external evidence. */
  readonly generatedAggregations?: readonly NativeAggregationEvidence[];
  readonly powerCapacityWitness?: NativePowerCapacityWitness;
}

/** Both roles share the same admission and lifecycle path. The companion list
 * is needed only when an independently supplied proof occupies the family. */
export function aggregationEvidenceEntries(evidence?: ActivityCalculationEvidence): readonly NativeAggregationEvidence[] | undefined {
  if (!evidence?.generatedAggregations?.length) return evidence?.aggregations;

  return [...evidence.aggregations ?? [], ...evidence.generatedAggregations];
}

interface ActivityInstructions {
  readonly confirmedPaceExclusions?: readonly ConfirmedPaceExclusion[];
  readonly confirmedPaceExclusionWindow?: AppliedRecordingWindow;
  readonly calculationEvidence?: ActivityCalculationEvidence;
  readonly altitudeMeanSource?: AltitudeMeanSourceAssociation;
}

const instructions = sharedWeakMap<ActivityInterface, ActivityInstructions>('native-calculation-instructions');
const emptyRanges: readonly ConfirmedPaceExclusion[] = Object.freeze([]);

function replace(activity: ActivityInterface, value: ActivityInstructions): void {
  journalWeakMap(instructions, activity);

  if (value.confirmedPaceExclusions?.length || value.calculationEvidence || value.altitudeMeanSource) instructions.set(activity, Object.freeze(value));
  else instructions.delete(activity);
}

function copyRanges(ranges: readonly Readonly<RecordingWindow>[], clock: RecordingWindow): readonly Readonly<RecordingWindow>[] {
  requireJSONArray(ranges);
  let end = clock.start;

  return Object.freeze(Array.from(ranges, range => {
    requireJSONRecord(range);

    if (!validRange(range, clock) || range.start < end) throw new RangeError('Invalid native calculation interval');
    end = range.end;

    return Object.freeze({ start: range.start, end: range.end });
  }));
}

export function confirmedPaceExclusions(activity: ActivityInterface): readonly ConfirmedPaceExclusion[] {
  return instructions.get(activity)?.confirmedPaceExclusions ?? emptyRanges;
}

export function storeConfirmedPaceExclusions(activity: ActivityInterface, ranges: readonly ConfirmedPaceExclusion[], beforeChange?: () => void): boolean {
  const window = appliedDateWindow(activity);
  const copy = copyRanges(ranges, window), previous = confirmedPaceExclusions(activity);

  if (copy.length === previous.length && copy.every((range, index) => range.start === previous[index].start && range.end === previous[index].end)) return false;
  beforeChange?.();
  replace(activity, { ...instructions.get(activity), confirmedPaceExclusions: copy, confirmedPaceExclusionWindow: copy.length ? window : undefined });

  return true;
}

/** An instruction outside the current Date window retains its admitted clock. */
export function retainedPaceExclusionWindow(activity: ActivityInterface): AppliedRecordingWindow | undefined {
  const prior = instructions.get(activity), current = recordingTimeline(activity);

  if (!prior?.confirmedPaceExclusions?.some(range => !validRange(range, current))) return undefined;

  return prior.confirmedPaceExclusionWindow && copyAppliedDateWindow(prior.confirmedPaceExclusionWindow);
}

/** Native reopening may admit earlier instructions against a proven former clock. */
export function restoreConfirmedPaceExclusions(activity: ActivityInterface, ranges: readonly ConfirmedPaceExclusion[],
  retained?: AppliedRecordingWindow, applied?: AppliedRecordingWindow): void {
  requireJSONArray(ranges);
  const current = appliedDateWindow(activity);

  const outside = ranges.some(range => {
    requireJSONRecord(range);

    return !validRange(range, current);
  });

  const window = retained ?? (outside && applied ? applied : current);

  if (retained !== undefined) {
    requireJSONRecord(retained);

    if (retained.dateAssociation !== undefined) requireJSONRecord(retained.dateAssociation);
    validateAppliedDateWindow(retained);

    if (!ranges.length) throw new RangeError('Invalid native confirmed pace exclusion window');
  }

  const copy = copyRanges(ranges, window);

  replace(activity, { ...instructions.get(activity), confirmedPaceExclusions: copy, confirmedPaceExclusionWindow: copy.length ? copyAppliedDateWindow(window) : undefined });
}

export function nativeAggregationSources(family: string): readonly string[] {
  if (family === DataPowerAvg.type || family === DataPowerNormalized.type) return [DataPower.type];

  if (family === DataHeartRateAvg.type) return [DataHeartRate.type];

  return NATIVE_MEAN_SUMMARY_POLICIES.find(policy => policy.avg?.target.type === family)?.sourceTypes ?? [];
}

export function nativeAggregationSource(family: string): string | undefined {
  return nativeAggregationSources(family)[0];
}

function validCalculatedAggregation(item: NativeAggregationEvidence): boolean {
  return !!item && item.provenance === 'calculated' && item.validity === 'valid';
}

/** Older untyped altitude evidence was admitted as external calculation
 * evidence, even when its declared provenance was calculated. */
export function externalAggregationEvidence(item: NativeAggregationEvidence): boolean {
  return item.provenance !== 'calculated' || item.family === DataAltitudeAvg.type && item.altitudeProfile === undefined;
}

export function calculatedAltitudeEvidence(item: NativeAggregationEvidence): boolean {
  return item.family === DataAltitudeAvg.type && item.provenance === 'calculated';
}

export function generatedAltitudeEvidence(item: NativeAggregationEvidence): boolean {
  return calculatedAltitudeEvidence(item) && item.altitudeProfile !== undefined;
}

function nativeCalculatedFamily(item: NativeAggregationEvidence): boolean {
  return !externalAggregationEvidence(item) && nativeAggregationSource(item.family) !== undefined;
}

function generatedNativeAggregation(item: NativeAggregationEvidence): boolean {
  return validCalculatedAggregation(item) && nativeCalculatedFamily(item);
}

/** Height profiles associate their actual height recording and any path that
 * controls section boundaries. Other native means have one recording. */
function nativeMeanRecordings(family: string, recordings: readonly EvidenceRecordingRevision[]): boolean {
  const source = recordings[0]?.type;
  const sources = nativeAggregationSources(family);

  if (!sources.length || !sources.includes(source) && !(family === DataStrokeRateAvg.type && source === DataCadence.type)) return false;

  if (family !== DataAltitudeAvg.type) return recordings.length === 1;

  return recordings.length === 1 || recordings.length === 2 && recordings[1].type === DataDistance.type ||
    recordings.length === 3 && recordings[1].type === DataLatitudeDegrees.type && recordings[2].type === DataLongitudeDegrees.type;
}

/** Retire numerical height evidence while retaining a generated mean's
 * known recording association, if it has one. */
export function unknownAltitudeMeanEvidence(recordings: readonly EvidenceRecordingRevision[] = []): NativeAggregationEvidence {
  return Object.freeze({ family: DataAltitudeAvg.type, evidenceVersion: 1, calculationVersion: 1, provenance: 'calculated', validity: 'unavailable',
    weighting: 'sample-count', numerator: null, denominator: null, recordings: Object.freeze([...recordings]), altitudeProfile: 'unresolved' });
}

/** An older altitude mean can have complete saved heights but an unknown
 * profile origin. Such a marker preserves the reported value without claiming
 * either a recording association or a sample count. */
function unresolvedAltitudeMean(item: NativeAggregationEvidence): boolean {
  return item.family === DataAltitudeAvg.type && item.altitudeProfile === 'unresolved' && item.provenance === 'calculated' && item.validity === 'unavailable' &&
    item.weighting === 'sample-count' && item.numerator === null && item.denominator === null &&
    (!item.recordings.length || nativeMeanRecordings(item.family, item.recordings)) && item.support === undefined && item.exact === undefined;
}

/** A historical height summary can remain owned without knowing whether the
 * original preferred height recording is still available. */
export function hasUnresolvedAltitudeSource(activity: ActivityInterface): boolean {
  if (!isGeneratedStat(activity, DataAltitudeAvg.type)) return false;
  const evidence = instructions.get(activity)?.calculationEvidence;
  const proof = aggregationEvidenceEntries(evidence)?.find(generatedAltitudeEvidence);

  if (proof) return unresolvedAltitudeMean(proof) && !proof.recordings.length;
  const retained = altitudeMeanSourceAssociation(activity);

  return retained?.altitudeProfile === 'unresolved' && !retained.recordings.length;
}

/** Only a surviving generated mean can carry a source-only association. */
export function altitudeMeanSourceAssociation(activity: ActivityInterface): AltitudeMeanSourceAssociation | undefined {
  const source = instructions.get(activity)?.altitudeMeanSource;

  return source && isGeneratedStat(activity, DataAltitudeAvg.type) ? source : undefined;
}

export function storeAltitudeMeanSourceAssociation(activity: ActivityInterface, source?: AltitudeMeanSourceAssociation): void {
  const prior = instructions.get(activity);

  if (!source && !prior?.altitudeMeanSource) return;
  let association: AltitudeMeanSourceAssociation | undefined;

  if (source) {
    requireJSONRecord(source);
    const recordings = copyRecordingRevisions(activity, source.recordings, 3);
    const profile = source.altitudeProfile;

    const valid = isGeneratedStat(activity, DataAltitudeAvg.type) && Number.isFinite(activity.getStat(DataAltitudeAvg.type)?.getValue()) &&
      (profile === 'unresolved' ? !recordings.length || nativeMeanRecordings(DataAltitudeAvg.type, recordings) :
      nativeMeanRecordings(DataAltitudeAvg.type, recordings) && validAltitudeMeanProfile(profile, recordings) && recordings.every(recording => activity.getAllStreams().some(stream => stream.type === recording.type)));

    if (!valid || aggregationEvidenceEntries(prior?.calculationEvidence)?.some(generatedAltitudeEvidence))
      throw new RangeError('Invalid native altitude mean source association');
    association = Object.freeze({ altitudeProfile: profile, recordings });
  }

  replace(activity, { ...prior, altitudeMeanSource: association });
}

/** Optional historical evidence must fit alongside every admitted item. */
export function hasAggregationEvidenceCapacity(activity: ActivityInterface): boolean {
  const evidence = instructions.get(activity)?.calculationEvidence;

  return (evidence?.aggregations?.length ?? 0) + (evidence?.generatedAggregations?.length ?? 0) < MAX_NATIVE_AGGREGATIONS;
}

function validAltitudeMeanProfile(profile: NativeAggregationEvidence['altitudeProfile'], recordings: readonly EvidenceRecordingRevision[]): boolean {
  if (profile !== 'raw' && profile !== 'supplied-smooth' && profile !== 'generated-smooth' && profile !== 'counter' && profile !== 'coordinates') return false;
  const source = recordings[0]?.type;
  const required = new Set([source, ...(profile === 'raw' ? [] : altitudeSummarySourceInputs(profile))]);

  return (profile !== 'raw' || source === DataAltitude.type) && (profile !== 'supplied-smooth' || source === DataAltitudeSmooth.type) &&
    recordings.length === required.size && recordings.every(recording => required.has(recording.type));
}

/** Unavailable calculated measurements retain their source association for
 * semantic normalization, without claiming a positive weighting. */
function ownedNativeAggregation(item: NativeAggregationEvidence): boolean {
  const unavailable = item.validity === 'unavailable' && item.numerator === null && item.denominator === null && item.support === undefined && item.exact === undefined;

  return unresolvedAltitudeMean(item) || nativeCalculatedFamily(item) && (item.validity === 'valid' || unavailable) && nativeMeanRecordings(item.family, item.recordings);
}

function generatedPowerAggregation(item: NativeAggregationEvidence): boolean {
  return validCalculatedAggregation(item) && (item.family === DataPowerAvg.type || item.family === DataPowerNormalized.type);
}

function nativeMeanPolicy(family: string) {
  return NATIVE_MEAN_SUMMARY_POLICIES.find(policy => policy.avg?.target.type === family);
}

function generatedMeanPolicy(item: NativeAggregationEvidence) {
  return generatedNativeAggregation(item) ? nativeMeanPolicy(item.family) : undefined;
}

function nativeMeanLabel(policy: NonNullable<ReturnType<typeof generatedMeanPolicy>>): string {
  if (policy.nativeWeighting === 'midpoint') return 'environmental';

  if (policy.eventObservation) return 'observation';

  if (policy === GRADE_SUMMARY_POLICY) return 'grade';

  if (policy === ALTITUDE_SUMMARY_POLICY) return 'altitude';

  if (SPEED_SUMMARY_POLICIES.includes(policy)) return 'speed';

  return 'rate';
}

function generatedHeartRateAggregation(item: NativeAggregationEvidence): boolean {
  return validCalculatedAggregation(item) && item.family === DataHeartRateAvg.type;
}

/** Retain the proven source even if selection detached the preferred grade stream. */
export function gradeMeanRecording(activity: ActivityInterface): string | undefined {
  return isGeneratedStat(activity, DataGradeAvg.type) ? aggregationEvidenceEntries(instructions.get(activity)?.calculationEvidence)?.find(item =>
    item.family === DataGradeAvg.type && ownedNativeAggregation(item))?.recordings[0]?.type : undefined;
}

/** Grade extrema and means share the same selected source. The mean proof
 * already establishes this association whenever that field is generated. */
export function currentGradeSummarySource(activity: ActivityInterface): string | null | undefined {
  return gradeMeanRecording(activity) ?? (hasGeneratedGradeSummary(activity) ? readActivityState(activity)?.gradeSummarySource : undefined);
}

export function resolveGradeSummarySource(activity: ActivityInterface, known: string | null | undefined, recordings?: readonly { type: string }[]): string | null | undefined {
  if (known !== undefined) return known;
  const streams = recordings ?? activity.getAllStreams();

  return hasGeneratedGradeSummary(activity) ? historicalGradeSummaryRecording(activity, streams)?.type ?? null : gradeSummaryRecording(streams)?.type;
}

export function gradeSummarySourceForCalculation(activity: ActivityInterface, recordings?: readonly { type: string }[]): string | null | undefined {
  return resolveGradeSummarySource(activity, currentGradeSummarySource(activity), recordings);
}

export function recordGradeSummarySource(activity: ActivityInterface, source?: string | null): void {
  ensureActivityState(activity).gradeSummarySource = hasGeneratedGradeSummary(activity) ? source : undefined;
}

/** A canonical stroke-rate mean can still be owned by an original cadence recording. */
export function strokeMeanRecording(activity: ActivityInterface): string | undefined {
  if (!isGeneratedStat(activity, DataStrokeRateAvg.type)) return;

  return generatedStrokeRateSource(activity, DataStrokeRateAvg.type) ?? aggregationEvidenceEntries(instructions.get(activity)?.calculationEvidence)?.find(item => ownedNativeAggregation(item) &&
    item.family === DataStrokeRateAvg.type)?.recordings[0]?.type;
}

/** Normalize the stats and their admitted proofs using the same actual winner.
 * Rename a recording association only when that recording itself is renamed. */
export function normalizeStrokeRateSummaries(activity: ActivityInterface, renameCadence = false, competingNativeRates = false): void {
  if (!ActivityTypesHelper.usesStrokeRate(activity.type)) return;
  const evidence = instructions.get(activity)?.calculationEvidence, items = aggregationEvidenceEntries(evidence);
  const projected = activitySummaryStats(activity, activity.type).get(DataStrokeRateAvg.type);
  const cadenceWins = projected && activitySummaryStatSource(activity, DataStrokeRateAvg.type, projected) === DataCadenceAvg.type;
  const proof = isGeneratedStat(activity, DataCadenceAvg.type) ? items?.find(item => item.family === DataCadenceAvg.type && ownedNativeAggregation(item)) : undefined;

  normalizeStrokeRateStats(activity, { retainCadenceRecording: !renameCadence, competingNativeRates });

  if (!items) return;

  const retained = items.filter(item => item.provenance !== 'calculated' ||
    item.family !== DataCadenceAvg.type && (!cadenceWins || item.family !== DataStrokeRateAvg.type));

  if (cadenceWins && proof && !retained.some(item => item.family === DataStrokeRateAvg.type && item.provenance === 'calculated')) {
    const recordings = renameCadence ? Object.freeze([Object.freeze({ ...proof.recordings[0], type: DataStrokeRate.type })]) : proof.recordings;
    retained.push(Object.freeze({ ...proof, family: DataStrokeRateAvg.type, recordings }));
  }

  if (retained.length !== items.length || retained.some((item, index) => item !== items[index]))
    installAdmittedEvidence(activity, retained, evidence?.powerCapacityWitness);
}

/** Complete original sources needed to admit generated measurement evidence. */
export function generatedAggregationRecordings(evidence?: ActivityCalculationEvidence): ReadonlySet<string> {
  const sources = new Set<string>();

  for (const item of aggregationEvidenceEntries(evidence) ?? []) {
    if (generatedNativeAggregation(item)) {
      const recordings = item.family === DataStrokeRateAvg.type && Array.isArray(item.recordings) && item.recordings[0]?.type === DataCadence.type ?
        [DataCadence.type] : nativeAggregationSources(item.family);

      for (const source of recordings) sources.add(source);

      if (item.family === DataAltitudeAvg.type && Array.isArray(item.recordings))
        for (const recording of item.recordings) if (recording?.type) sources.add(recording.type);
    }
  }

  return sources;
}

/** Read a current owned proof without altering its child summary or recording. */
export function currentGeneratedAggregation(activity: ActivityInterface, family: string, proofs: readonly NativeAggregationEvidence[] | undefined): NativeAggregationEvidence | null | undefined {
  if (!isGeneratedStat(activity, family)) return;

  const proof = proofs?.find(item => item.family === family && !externalAggregationEvidence(item)) ??
    (family === DataAltitudeAvg.type ? proofs?.find(item => item.family === family && item.provenance === 'calculated') : undefined);

  if (!proof) return;

  if (family === DataAltitudeAvg.type && externalAggregationEvidence(proof)) {
    const source = altitudeMeanSourceAssociation(activity);

    if (source && source.altitudeProfile !== 'unresolved') return;
  }

  if (unresolvedAltitudeMean(proof) || family === DataAltitudeAvg.type && proof.altitudeProfile === undefined) return proof;

  if (proof.validity !== 'valid' || proof.numerator === null || proof.denominator === null) return null;

  try {
    for (const recording of proof.recordings) requireRecordingRevision(activity, recording);

    return proof;
  } catch (_error) {
    return null;
  }
}

interface NativeAggregationVerification {
  priorTimer?: string;
  priorBounds?: RecordingWindow;
  powerRollingTails?: readonly RollingTailWindow[];
  preparedRateTimings?: Map<string, NativeMeasurementTiming>;
  generatedAltitudeSmooth?: boolean;
}

/** Complete recordings verify numerical proof at admission. Detached recordings
 * can still establish compatible revisions, measurement and rolling support,
 * and the applied timer without inventing independent observations. */
function validatePowerAggregations(activity: ActivityInterface, items: readonly NativeAggregationEvidence[], timer: ReturnType<typeof readAppliedTimerSupport> & { bounds: RecordingWindow },
  powerRollingTails?: readonly RollingTailWindow[]): void {
  if (!items.length) return;
  const mean = items.find(item => item.family === DataPowerAvg.type), rolling = items.find(item => item.family === DataPowerNormalized.type);
  const measured = mean && continuousCoverage(mean.support!);

  if (mean && !rangesWithinRecordingSupport(mean.support!, continuousCoverage(timer.active))) throw new RangeError('Invalid native power aggregation timer support');

  if (powerRollingTails && (!rangesWithinRecordingSupport(powerRollingTails, timer.active) || measured && !rangesWithinRecordingSupport(powerRollingTails, measured)))
    throw new RangeError('Invalid native rolling power evidence: inconsistent measurement terminal support');

  if (rolling) {
    const support = rolling.support!;

    if (!rangesWithinRecordingSupport(support, timer.active)) throw new RangeError('Invalid native power aggregation rolling support');

    if (representedRollingWindowCount(support, timer.stops, powerRollingTails) !== rolling.denominator) {
      if (powerRollingTails !== undefined && representedRollingWindowCount(support, timer.stops) === rolling.denominator)
        throw new RangeError('Invalid native rolling power evidence: inconsistent represented rolling support');

      throw new RangeError('Invalid native power aggregation rolling support');
    }
  }

  if (mean && rolling && (mean.recordings[0].revision !== rolling.recordings[0].revision || !rangesWithinRecordingSupport(rolling.support!, measured!)))
    throw new RangeError('Inconsistent native power aggregation recording support');
  const stream = activity.getAllStreams().find(item => item.type === DataPower.type);

  if (!stream) return;

  if (!hasNativeRecording(stream)) throw new RangeError('Native power aggregation requires its original recording');
  const power = powerIntervals(activity, stream, timer);

  for (const item of items) {
    const normalized = item.family === DataPowerNormalized.type ? normalizeIntervals(power.timing.intervals, power.timerStops) : undefined;
    const numerator = normalized?.fourthSum ?? power.integral, denominator = normalized?.windowCount ?? power.coveredDurationMs;
    const support = normalized?.representedSupport ?? power.support;

    if (item.numerator !== numerator || item.denominator !== denominator || item.support?.length !== support.length ||
      !item.support.every((range, index) => range.start === support[index].start && range.end === support[index].end))
      throw new RangeError('Native power aggregation does not match the original recording support');
  }
}

function validateNativeAggregations(activity: ActivityInterface, aggregations: readonly NativeAggregationEvidence[], { priorTimer, powerRollingTails, preparedRateTimings, generatedAltitudeSmooth }: NativeAggregationVerification, bounds: RecordingWindow): void {
  const power = aggregations.filter(generatedPowerAggregation), heart = aggregations.find(generatedHeartRateAggregation);

  const measured = aggregations.flatMap(item => {
    const policy = generatedMeanPolicy(item);

    return policy ? [{ item, policy }] : [];
  });

  if (!power.length && !heart && !measured.length) return;
  const support = priorTimer === undefined ? { active: activeRecordingSegments(activity), stops: locatedTimerStops(activity), endpoints: [...retainedTimerEndpoints(activity)] } : readAppliedTimerSupport(priorTimer);
  const timer = { ...support, bounds };

  validatePowerAggregations(activity, power, timer, powerRollingTails);

  for (const { item, policy } of measured) {
    const environmental = policy.nativeWeighting === 'midpoint', rounded = policy.avg?.transform === Math.round;
    const label = nativeMeanLabel(policy);
    const integral = { numerator: item.numerator!, denominator: item.denominator!, exact: item.exact };

    if (item.weighting === 'measurement-integral') {
      const excessive = rounded ? compareExactDecimals(exactTerms(integral).denominator, activeRecordingDurationMs(timer.active, true)) > 0 :
        integral.denominator > activeRecordingDurationMs(timer.active);

      if (excessive) throw new RangeError(`Invalid native ${label} aggregation duration`);
    }

    if (policy === ALTITUDE_SUMMARY_POLICY) {
      const source = item.recordings[0].type;
      const altitudeSource = item.altitudeProfile === 'raw' ? undefined : item.altitudeProfile;

      if (altitudeSource === 'unresolved') throw new RangeError('Conflicting native altitude mean source');
      const attached = new Set(activity.getAllStreams().map(stream => stream.type));

      if (source === DataAltitudeSmooth.type && attached.has(source) && (altitudeSource === 'supplied-smooth') === !!generatedAltitudeSmooth)
        throw new RangeError('Conflicting native altitude mean source');

      if (item.recordings.some(recording => !attached.has(recording.type))) continue;

      const profile = replayAltitudeProfile(activity, altitudeSource, altitudeSource !== undefined && altitudeSource !== 'supplied-smooth',
        { active: timer.active, endpoints: new Set(timer.endpoints), bounds }, source);

      const summary = profile && altitudeSummaryWithin(profile, bounds).aggregation;

      if (!profile || profile.summarySource !== altitudeSource || profile.recordings?.[0]?.type !== source || !summary || !sameIntegral(summary.integral, integral))
        throw new RangeError('Native altitude aggregation does not match the original recording support');

      continue;
    }

    const stream = activity.getAllStreams().find(stream => stream.type === item.recordings[0].type);

    if (!stream) continue;

    if (policy === GRADE_SUMMARY_POLICY && gradeSummaryRecording(activity.getAllStreams()) !== stream)
      throw new RangeError('Conflicting native grade mean source');
    let summary;

    if (isNativeStream(stream) && policy.eventObservation) {
      summary = nativeObservationAggregation(activity, policy, stream, timer.active, new Set(timer.endpoints), bounds);
    } else if (isNativeStream(stream) && hasNativeRecording(stream)) {
      const timing = nativeMeasurementTiming(activity, stream, timer.active, SPEED_SUMMARY_POLICIES.includes(policy) ? validHorizontalSpeed : undefined, policy.nativeWeighting, false, new Set(timer.endpoints), bounds);

      if (stream.type === DataCadence.type || stream.type === DataStrokeRate.type) preparedRateTimings?.set(stream.type, timing);

      summary = environmental ? nativeEnvironmentalSummary(timing, bounds, bounds).aggregation :
        nativeForwardAggregation(nativeIntervalSummary(timing.intervals, bounds, policy.avg?.isValueValid, rounded, true), rounded);
    }

    if (!summary || summary.weighting !== item.weighting || !sameIntegral(summary.integral, integral))
      throw new RangeError(`Native ${label} aggregation does not match the original recording support`);
  }

  if (!heart) return;

  if (heart.weighting === 'measurement-integral') {
    const prefix = heartRateActivePrefix(timer.active);
    // Pool intervals use the direct active clock; ordinary pairs use its represented compressed prefix.
    const { denominator } = exactTerms({ numerator: heart.numerator!, denominator: heart.denominator!, exact: heart.exact });
    const direct = activeRecordingDurationMs(timer.active, true), compressed = exactDecimal(prefix[prefix.length - 1]);

    if (compareExactDecimals(denominator, direct) > 0 && compareExactDecimals(denominator, compressed) > 0) throw new RangeError('Invalid native heart-rate aggregation duration');
  }

  if (!activity.getAllStreams().some(stream => stream.type === DataHeartRate.type)) return;
  const recording = heartRateRecording(activity, true, timer.active, new Set(timer.endpoints), bounds);
  const summary = recording?.native ? heartRateSummary(recording, recording.bounds, true, true).aggregation : undefined;

  if (!summary || summary.weighting !== heart.weighting || !sameIntegral(summary.integral, { numerator: heart.numerator!, denominator: heart.denominator!, exact: heart.exact }))
    throw new RangeError('Native heart-rate aggregation does not match the original recording support');
}

function copyRecordingRevisions(activity: ActivityInterface, recordings: readonly EvidenceRecordingRevision[], maximum = 1024): readonly EvidenceRecordingRevision[] {
  requireJSONArray(recordings, maximum);
  const types = new Set<string>();

  return Object.freeze(Array.from(recordings, source => {
    requireRecordingRevision(activity, source);
    const type = canonicalRecordingType(source.type);

    if (types.has(type)) throw new RangeError('Duplicate calculation recording association');
    types.add(type);

    return Object.freeze({ type, revision: source.revision });
  }));
}

function copyAggregation(activity: ActivityInterface, item: NativeAggregationEvidence, bounds: RecordingWindow = recordingTimeline(activity)): NativeAggregationEvidence {
  requireJSONRecord(item);
  const { evidenceVersion, calculationVersion, family, provenance, validity, weighting, numerator, denominator, altitudeProfile } = item;

  if (evidenceVersion !== 1 || calculationVersion !== 1 || String(family) !== family || !family.length || !['calculated', 'device', 'historical'].includes(provenance) ||
    !['valid', 'invalid', 'unavailable'].includes(validity) || !['measurement-integral', 'sample-count', 'rolling-window-fourth-power', 'active-timer-estimate', 'elapsed-duration-estimate'].includes(weighting) ||
    numerator !== null && !Number.isFinite(numerator) || denominator !== null && (!Number.isFinite(denominator) || denominator < 0) ||
    validity === 'valid' && (numerator === null || denominator === null || denominator <= 0) ||
    ['sample-count', 'rolling-window-fourth-power'].includes(weighting) && denominator !== null && !Number.isSafeInteger(denominator) ||
    weighting === 'rolling-window-fourth-power' && numerator !== null && numerator < 0 ||
    provenance !== 'calculated' && ['sample-count', 'rolling-window-fourth-power'].includes(weighting)) throw new RangeError('Invalid native aggregation evidence');
  const recordings = copyRecordingRevisions(activity, item.recordings);

  const support = item.support === undefined ? undefined : copyRanges(item.support, bounds);

  const meanPolicy = generatedMeanPolicy(item);

  if (item.exact !== undefined && !generatedHeartRateAggregation(item) && meanPolicy?.avg?.transform !== Math.round) throw new RangeError('Invalid exact native aggregation family');
  const exact = item.exact === undefined ? undefined : copyExactIntegral(item.exact, numerator, denominator);

  if (generatedHeartRateAggregation(item)) {
    const positive = exact ? BigInt(exact.numerator) > BigInt(0) : numerator !== null && numerator > 0;

    if (!['measurement-integral', 'sample-count'].includes(weighting) || !positive || weighting === 'sample-count' && denominator! > MAX_JSON_STREAM_VALUES ||
      recordings.length !== 1 || recordings[0].type !== DataHeartRate.type || support !== undefined) throw new RangeError('Invalid native heart-rate aggregation support');

    if (weighting === 'sample-count' && exact &&
      compareExactDecimals(exactTerms({ numerator: numerator!, denominator: denominator!, exact }).denominator, exactDecimal(denominator!)) !== 0)
      throw new RangeError('Invalid native heart-rate aggregation count');
  }

  if (meanPolicy) {
    const environmental = meanPolicy.nativeWeighting === 'midpoint';
    const weights = meanPolicy.eventObservation || meanPolicy === ALTITUDE_SUMMARY_POLICY ? ['sample-count'] : environmental ? ['measurement-integral', 'sample-count'] : ['measurement-integral'];
    const positive = exact ? BigInt(exact.numerator) > BigInt(0) : numerator !== null && numerator > 0;

    const source = recordings[0]?.type;
    const strokeSource = family === DataStrokeRateAvg.type ? generatedStrokeRateSource(activity, family) : undefined;

    if (strokeSource && strokeSource !== source) throw new RangeError('Conflicting native stroke-rate mean source');

    const invalidObservationMean = !!meanPolicy.eventObservation && meanPolicy.avg?.isValueValid?.(numerator! / denominator!) === false;

    if (!weights.includes(weighting) || invalidObservationMean || meanPolicy.avg?.isValueValid?.(0) === false && !positive || SPEED_SUMMARY_POLICIES.includes(meanPolicy) && numerator! < 0 || weighting === 'sample-count' && denominator! > MAX_JSON_STREAM_VALUES ||
      !nativeMeanRecordings(family, recordings) || support !== undefined)
      throw new RangeError(`Invalid native ${nativeMeanLabel(meanPolicy)} aggregation support`);
  }

  if (generatedPowerAggregation(item)) {
    const normalized = family === DataPowerNormalized.type;
    let expected: number | null = null;

    if (support?.length) expected = normalized ? representedRollingWindowCount(support) : activeRecordingDurationMs(support);

    if (weighting !== (normalized ? 'rolling-window-fourth-power' : 'measurement-integral') || expected !== denominator || numerator === null || numerator < 0 ||
      recordings.length !== 1 || recordings[0].type !== DataPower.type) throw new RangeError('Invalid native power aggregation support');
  }

  if (altitudeProfile !== undefined && altitudeProfile !== 'unresolved' &&
    (family !== DataAltitudeAvg.type || !validCalculatedAggregation(item) || !validAltitudeMeanProfile(altitudeProfile, recordings)))
    throw new RangeError('Conflicting native altitude mean source');

  const copy = { evidenceVersion, calculationVersion, family, provenance, validity, weighting, numerator, denominator, recordings, support, ...(altitudeProfile !== undefined && { altitudeProfile }) };

  if (altitudeProfile === 'unresolved' && (!unresolvedAltitudeMean(copy) || !matchesGeneratedField(activity, copy))) throw new RangeError('Invalid unresolved native altitude aggregation');

  return Object.freeze(exact ? { ...copy, exact } : copy);
}

/** The recorded results retain their actual elapsed window until an edit settles. */
export function appliedAggregationBounds(activity: ActivityInterface): AppliedRecordingWindow {
  return readActivityState(activity)?.lastTimerSupport?.bounds ?? appliedDateWindow(activity);
}

export function calculationEvidence(activity: ActivityInterface): ActivityCalculationEvidence | undefined {
  const evidence = instructions.get(activity)?.calculationEvidence;

  if (!evidence) return;
  let clock: RecordingWindow | undefined;

  const obsolete = (item: NativeAggregationEvidence) => nativeCalculatedFamily(item) &&
    (!isGeneratedStat(activity, item.family) || item.support?.some(range => !validRange(range, clock ??= appliedAggregationBounds(activity))));

  const previous = aggregationEvidenceEntries(evidence);
  const aggregations = previous?.some(obsolete) ? previous.filter(item => !obsolete(item)) : previous;
  let witness = evidence.powerCapacityWitness;

  if (witness) {
    try {
      // A stored exact proof was checked against its full original recording at
      // admission. Immutable support, the current recording revision and located
      // timer/curve association suffice for subsequent reads.
      if (witness.exactSupport) validateWitnessAssociation(activity, witness);
      else copyWitness(activity, witness);
    } catch (_error) {
      witness = undefined;
    }
  }

  if (aggregations === previous && witness === evidence.powerCapacityWitness) return evidence;

  return admittedEvidence(aggregations, witness);
}

/** Validate associations against declared recordings even when selective reopening omits their storage. */
export function validateDeclaredEvidenceRevisions(evidence: ActivityCalculationEvidence, revisions: ReadonlyMap<string, number>): void {
  const check = (type: string, revision: number) => {
    const canonical = canonicalRecordingType(type);

    if (revisions.has(canonical) && revisions.get(canonical) !== revision) throw new RangeError('Stale calculation recording association');
  };

  for (const item of aggregationEvidenceEntries(evidence) ?? []) {
    for (const source of item.recordings) check(source.type, source.revision);
  }

  if (evidence.powerCapacityWitness) check(DataPower.type, evidence.powerCapacityWitness.recordingRevision);
}

/** Revalidate the retained source association after a lifecycle operation recalculates the destination. */
export function revalidateCalculationEvidence(activity: ActivityInterface): void {
  const prior = instructions.get(activity);
  const value = calculationEvidence(activity);

  if (prior?.calculationEvidence !== value) replace(activity, { ...prior, calculationEvidence: value });
}

/** The alternate proof is scoped to the real generated field. In the
 * unavailable case it establishes only source identity and weighting kind. */
function matchesGeneratedField(activity: ActivityInterface, item: NativeAggregationEvidence): boolean {
  if (!isGeneratedStat(activity, item.family)) return false;
  const value = activity.getStat<number>(item.family)?.getValue();
  const policy = nativeMeanPolicy(item.family);
  const heart = item.family === DataHeartRateAvg.type;
  const normalized = item.family === DataPowerNormalized.type;

  if (value === undefined || !Number.isFinite(value)) return false;

  if (item.validity === 'unavailable') {
    if (normalized) return item.weighting === 'rolling-window-fourth-power';

    if (policy?.eventObservation || policy === ALTITUDE_SUMMARY_POLICY) return item.weighting === 'sample-count';

    return item.weighting === 'measurement-integral' || item.weighting === 'sample-count' && (heart || policy?.nativeWeighting === 'midpoint');
  }

  const integral = { numerator: item.numerator!, denominator: item.denominator!, exact: item.exact };

  if (normalized) return Math.pow(integral.numerator / integral.denominator, 0.25) === value;

  if (item.family === DataPowerAvg.type) return integral.numerator / integral.denominator === value;

  return matchesIntegralMean(integral, value, heart || policy?.avg?.transform === Math.round);
}

/** Explicit replacement retires the count of the retained generated altitude
 * mean. Internal invalidation and unchanged copies preserve its known source. */
function installEvidenceRetainingAltitude(activity: ActivityInterface, entries: readonly NativeAggregationEvidence[] | undefined,
  witness: NativePowerCapacityWitness | undefined, retiring: boolean): void {
  const source = altitudeMeanSourceAssociation(activity);

  if (!retiring && source?.altitudeProfile !== 'unresolved' || !isGeneratedStat(activity, DataAltitudeAvg.type) ||
    entries?.some(generatedAltitudeEvidence)) {
    installAdmittedEvidence(activity, entries, witness);

    return;
  }

  const previousEntries = retiring ? aggregationEvidenceEntries(instructions.get(activity)?.calculationEvidence) : undefined;

  const previous = previousEntries?.find(generatedAltitudeEvidence) ??
    previousEntries?.find(calculatedAltitudeEvidence);

  if (!previous && !source) {
    installAdmittedEvidence(activity, entries, witness);

    return;
  }

  const recordings = previous ? previous.altitudeProfile === undefined ? [] : previous.recordings : source?.recordings;
  const unresolved = previous && unresolvedAltitudeMean(previous) ? previous : unknownAltitudeMeanEvidence(recordings);

  if ((entries?.length ?? 0) >= MAX_NATIVE_AGGREGATIONS) {
    const external = entries?.some(calculatedAltitudeEvidence);

    if (!external && previous && !source) throw new RangeError('Native aggregation evidence limit prevents preserving unresolved altitude support');
    installAdmittedEvidence(activity, entries, witness, source && { altitudeProfile: 'unresolved', recordings: unresolved.recordings });

    return;
  }

  installAdmittedEvidence(activity, [...entries ?? [], unresolved], witness);
}

/** A compact source has no public numerical entry to copy. Keep its separate
 * authority when copying the evidence or substituting valid generated proofs. */
function preservesCompactAltitudeEvidence(activity: ActivityInterface, entries: readonly NativeAggregationEvidence[] | undefined, witness?: NativePowerCapacityWitness): boolean {
  const previous = calculationEvidence(activity);
  const before = new Set((aggregationEvidenceEntries(previous) ?? []).map(item => JSON.stringify(item)));

  return before.size === (entries?.length ?? 0) && (entries ?? []).every(item => before.has(JSON.stringify(item)) ||
    generatedNativeAggregation(item) && matchesGeneratedField(activity, item)) &&
    JSON.stringify(previous?.powerCapacityWitness) === JSON.stringify(witness);
}

export function storeCalculationEvidence(activity: ActivityInterface, input?: ActivityCalculationEvidence, verify?: NativeAggregationVerification): void {
  if (input === undefined) {
    installEvidenceRetainingAltitude(activity, undefined, undefined, true);

    return;
  }

  requireJSONRecord(input);
  const families = new Map<string, boolean>(), current = recordingTimeline(activity);
  const bounds = verify?.priorTimer === undefined ? current : appliedRecordingWindow(verify.priorTimer, current, verify.priorBounds);

  if (input.aggregations !== undefined) requireJSONArray(input.aggregations, MAX_NATIVE_AGGREGATIONS);

  if (input.generatedAggregations !== undefined) requireJSONArray(input.generatedAggregations, MAX_NATIVE_AGGREGATIONS - (input.aggregations?.length ?? 0));

  const aggregations = input.aggregations === undefined ? undefined : Array.from(input.aggregations, item => {
    const copy = copyAggregation(activity, item, bounds);

    if (families.has(copy.family)) throw new RangeError('Duplicate native aggregation family');
    families.set(copy.family, externalAggregationEvidence(copy));

    return copy;
  });

  const generated = new Set<string>();

  const companions = input.generatedAggregations?.map(item => {
    const copy = copyAggregation(activity, item, bounds);
    const owner = families.get(copy.family);

    if (!owner || generated.has(copy.family) || !ownedNativeAggregation(copy) || !matchesGeneratedField(activity, copy))
      throw new RangeError('Invalid native generated aggregation companion');
    generated.add(copy.family);

    return copy;
  });

  const entries = companions?.length ? [...aggregations!, ...companions] : aggregations;

  if (verify && entries) validateNativeAggregations(activity, entries, verify, bounds);
  const powerCapacityWitness = input.powerCapacityWitness === undefined ? undefined : copyWitness(activity, input.powerCapacityWitness);
  const source = altitudeMeanSourceAssociation(activity);

  const retiring = !source || source.altitudeProfile === 'unresolved' ||
    !preservesCompactAltitudeEvidence(activity, entries, powerCapacityWitness);

  installEvidenceRetainingAltitude(activity, entries, powerCapacityWitness, retiring);
}

/** Keep one primary entry per family. Split only collisions with an external
 * owner, promoting any unpaired calculated entry to the primary list. */
function admittedEvidence(entries: readonly NativeAggregationEvidence[] | undefined, witness?: NativePowerCapacityWitness): ActivityCalculationEvidence | undefined {
  if (!entries?.length && !witness) return;
  const external = new Set<string>();

  for (const item of entries ?? []) if (externalAggregationEvidence(item)) external.add(item.family);
  const companions = external.size ? entries?.filter(item => !externalAggregationEvidence(item) && external.has(item.family)) : undefined;
  const aggregations = companions?.length ? entries!.filter(item => externalAggregationEvidence(item) || !external.has(item.family)) : entries;

  return Object.freeze({ aggregations: aggregations && Object.freeze(aggregations),
    ...(companions?.length && { generatedAggregations: Object.freeze(companions) }), powerCapacityWitness: witness });
}

/** Install only proofs already admitted or calculated by the library. */
function installAdmittedEvidence(activity: ActivityInterface, aggregations: readonly NativeAggregationEvidence[] | undefined, witness?: NativePowerCapacityWitness,
  source = altitudeMeanSourceAssociation(activity)): void {
  const prior = instructions.get(activity);
  const retained = source && !aggregations?.some(generatedAltitudeEvidence) ? source : undefined;

  replace(activity, { ...prior, calculationEvidence: admittedEvidence(aggregations, witness), altitudeMeanSource: retained });
}

/** Make room for indispensable selected evidence. A measured terrain proof
 * can use its existing source association while all original inputs survive. */
export function reserveSelectionEvidence(activity: ActivityInterface, retained: ReadonlySet<string>): void {
  const evidence = instructions.get(activity)?.calculationEvidence;
  const entries = aggregationEvidenceEntries(evidence);

  if (!entries || entries.length < MAX_NATIVE_AGGREGATIONS) return;
  const streams = activity.getAllStreams();

  const proof = entries.find(item => {
    if (!generatedAltitudeEvidence(item) && generatedMeanPolicy(item) !== GRADE_SUMMARY_POLICY) return false;

    if (!matchesGeneratedField(activity, item)) return false;

    // Native admission already checked the original revisions and terms.
    return item.altitudeProfile === 'unresolved' || item.recordings.every(recording => !hasPendingRecordingChange(activity, recording.type) && retained.has(recording.type) &&
      streams.some(stream => stream.type === recording.type));
  });

  if (!proof) return;
  const remaining = entries.filter(item => item !== proof);

  if (proof.altitudeProfile) {
    installAdmittedEvidence(activity, remaining, evidence?.powerCapacityWitness, { altitudeProfile: proof.altitudeProfile, recordings: proof.recordings });
  } else {
    recordGradeSummarySource(activity, proof.recordings[0].type);
    installAdmittedEvidence(activity, remaining, evidence?.powerCapacityWitness);
  }
}

/** Retire affected, previously admitted proof without revalidating its applied clock. */
export function retireCalculationAggregations(activity: ActivityInterface, obsolete: (item: NativeAggregationEvidence) => boolean): void {
  const prior = instructions.get(activity)?.calculationEvidence;
  const evidence = calculationEvidence(activity);
  const entries = aggregationEvidenceEntries(evidence);
  const retained = entries?.some(obsolete) ? entries.filter(item => !obsolete(item)) : entries;

  if (evidence !== prior || retained !== entries) installAdmittedEvidence(activity, retained, evidence?.powerCapacityWitness);
}

/** Retire only affected calculated families, retaining previously admitted proof. */
export function retireCalculatedEvidence(activity: ActivityInterface, families: ReadonlySet<string>): void {
  retireCalculationAggregations(activity, item => item.provenance === 'calculated' && families.has(item.family.toLowerCase()));
}

/** Publish one generated family without rebuilding other immutable calculation evidence. */
export function storeGeneratedAggregation(activity: ActivityInterface, family: string, value?: NativeAggregationEvidence, bounds?: RecordingWindow): boolean {
  const prior = instructions.get(activity), evidence = prior?.calculationEvidence;
  const previous = aggregationEvidenceEntries(evidence) ?? [];
  const existing = previous.find(item => item.family === family && !externalAggregationEvidence(item));

  if (!existing && (!value || previous.length >= MAX_NATIVE_AGGREGATIONS)) return false;
  const aggregations = previous.filter(item => item !== existing);

  if (value) {
    const copy = copyAggregation(activity, value, bounds);

    if (previous.some(item => item.family === family && externalAggregationEvidence(item)) && (!ownedNativeAggregation(copy) || !matchesGeneratedField(activity, copy))) return false;
    aggregations.push(copy);
  }

  installAdmittedEvidence(activity, aggregations, evidence?.powerCapacityWitness);

  return true;
}

/** The native curve just calculated this immutable proof from its current
 * interval analysis. External setters and hydration still use copyWitness. */
export function storeGeneratedPowerCapacity(activity: ActivityInterface, timing: NativeMeasurementTiming, curve: readonly DataPowerCurvePoint[], anchors?: ExactShortPowerAnchors): void {
  const witness = calculatePowerCapacityWitness(activity, timing, curve, anchors);
  const prior = instructions.get(activity);

  if (witness || prior?.calculationEvidence?.powerCapacityWitness) {
    const aggregations = aggregationEvidenceEntries(prior?.calculationEvidence);

    installAdmittedEvidence(activity, aggregations, witness);
  }
}

/** Invalidate affected evidence even if the new recording or timer already
 * makes the previous proof unobservable through its public accessor. */
export function invalidateCalculationEvidence(activity: ActivityInterface, affectedTypes: ReadonlySet<string>, timingChanged: boolean, retainedStrokeMean = false,
  retainedSummaries?: ReadonlyMap<string, string>): void {
  if (timingChanged || affectedTypes.has(DataPower.type)) replaceCapacityCurve(activity);
  const source = altitudeMeanSourceAssociation(activity);
  const evidence = instructions.get(activity)?.calculationEvidence;

  if (source?.recordings.some(recording => affectedTypes.has(recording.type)))
    storeAltitudeMeanSourceAssociation(activity, retainedSummaries?.has(DataAltitudeAvg.type) ? { altitudeProfile: 'unresolved', recordings: [] } : undefined);

  if (!evidence) return;

  const aggregations = aggregationEvidenceEntries(evidence)?.filter(item => {
    const policy = nativeMeanPolicy(item.family);

    if (unresolvedAltitudeMean(item)) return true;

    if (nativeCalculatedFamily(item) && (policy?.eventObservation || policy === GRADE_SUMMARY_POLICY || policy === ALTITUDE_SUMMARY_POLICY) &&
      retainedSummaries?.has(item.family) && (policy === ALTITUDE_SUMMARY_POLICY || retainedSummaries.get(item.family) === item.recordings[0]?.type)) return true;

    if (item.provenance === 'calculated' && externalAggregationEvidence(item) && !item.recordings.length)
      return !timingChanged && !affectedTypes.has(item.family);

    if (item.provenance === 'calculated' && item.family === DataStrokeRateAvg.type) {
      if (retainedStrokeMean && !timingChanged) return true;

      if (affectedTypes.has(item.family)) return false;
    }

    return (item.provenance !== 'calculated' || item.recordings.length > 0) && !item.recordings.some(source => affectedTypes.has(source.type)) &&
      (!timingChanged || item.provenance !== 'calculated' && !item.support?.length && item.weighting !== 'active-timer-estimate');
  });

  const witness = timingChanged || affectedTypes.has(DataPower.type) ? undefined : calculationEvidence(activity)?.powerCapacityWitness;

  // Surviving immutable proofs still describe their applied clock, which can
  // differ from the pending public Dates. They have already passed admission.
  installEvidenceRetainingAltitude(activity, aggregations, witness, false);
}

/** Capture the immutable inputs before replacing a target recording. Crops and shifts require new calculation evidence. */
export function prepareCalculationInstructions(source: ActivityInterface, transform?: RecordingTransform): (target: ActivityInterface, clone: boolean) => void {
  const prior = instructions.get(source);
  const association = nativePowerCapacityCurve(source);
  const sourceEvidence = calculationEvidence(source);

  return (target, clone) => {
    const receiverEvidence = !clone ? calculationEvidence(target) : undefined;
    const existing = receiverEvidence?.powerCapacityWitness;
    const retainedWitness = existing?.exactSupport ? existing : undefined;
    const transferring = !clone && source !== target;

    const altitudeMeanSource = transferring ? altitudeMeanSourceAssociation(target) : prior?.altitudeMeanSource;

    let retainedAltitude = altitudeMeanSource && isGeneratedStat(target, DataAltitudeAvg.type) &&
      (!transform || altitudeMeanSource.altitudeProfile === 'unresolved') ? altitudeMeanSource : undefined;

    // The donor's generated summaries are not transferred. Retain the
    // receiver's own proof only while its generated field and omitted source
    // association survive the replacement of the recordings.
    let retainedMeasurements = transferring ? aggregationEvidenceEntries(receiverEvidence)?.filter(item => ownedNativeAggregation(item) &&
      item.recordings.every(recording => !target.hasStreamData(recording.type)) && matchesGeneratedField(target, item)) ?? [] : [];

    if (clone && association) replaceCapacityCurve(target, association);
    else if (!clone && !retainedWitness && !nativePowerCapacityCurve(target)) replaceCapacityCurve(target);

    if (!prior) {
      replace(target, { calculationEvidence: admittedEvidence(retainedMeasurements.length ? retainedMeasurements : undefined, retainedWitness), altitudeMeanSource: retainedAltitude });

      return;
    }

    const ranges = prior.confirmedPaceExclusions ?? emptyRanges;
    const targetClock = appliedDateWindow(target);

    const shifted = transform ? ranges.flatMap(range => {
      const start = Math.max(range.start, transform.window?.start ?? -Infinity), end = Math.min(range.end, transform.window?.end ?? Infinity);
      const left = Math.max(targetClock.start, shiftRecordingTime(start, transform.shift)), right = Math.min(targetClock.end, shiftRecordingTime(end, transform.shift));

      return right > left ? [{ start: left, end: right }] : [];
    }) : ranges;

    const evidence = !transform && +target.startDate === +source.startDate ? sourceEvidence : undefined;
    const entries = aggregationEvidenceEntries(evidence);
    let aggregations = entries, witness = evidence?.powerCapacityWitness;

    if (transferring) {
      if (aggregations?.some(nativeCalculatedFamily)) aggregations = Object.freeze(aggregations.filter(item => !nativeCalculatedFamily(item)));

      if (retainedMeasurements.length) {
        const available = MAX_NATIVE_AGGREGATIONS - (aggregations?.length ?? 0);

        if (retainedMeasurements.length > available) {
          const unresolved = retainedMeasurements.find(unresolvedAltitudeMean);

          if (unresolved) {
            retainedAltitude = Object.freeze({ altitudeProfile: 'unresolved', recordings: unresolved.recordings });
            retainedMeasurements = retainedMeasurements.filter(item => item !== unresolved);
          }
        }

        if (retainedMeasurements.length > available) throw new RangeError('Native aggregation evidence limit prevents preserving selected measurement support');
        aggregations = Object.freeze([...(aggregations ?? []), ...retainedMeasurements]);
      }
    }

    if (!clone && (retainedWitness || witness?.exactSupport)) witness = retainedWitness;
    let retained = evidence;

    if (aggregations !== entries || witness !== evidence?.powerCapacityWitness) {
      retained = admittedEvidence(aggregations, witness);
    }

    const exclusions = transform ? copyRanges(shifted, targetClock) : ranges;
    const window = transform ? targetClock : prior.confirmedPaceExclusionWindow;

    replace(target, { confirmedPaceExclusions: exclusions, confirmedPaceExclusionWindow: exclusions.length ? window : undefined, calculationEvidence: retained, altitudeMeanSource: retainedAltitude });
  };
}
