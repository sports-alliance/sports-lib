import { compareExactDecimals, exactDecimal, MAX_JSON_STREAM_VALUES, shiftRecordingTime } from '../streams/recording-clock';
import { canonicalRecordingType } from '../streams/activity-stream-json';
import type { ActivityInterface } from './activity.interface';
import { appliedDateWindow, copyAppliedDateWindow, recordingTimeline, validateAppliedDateWindow, type AppliedRecordingWindow } from './activity-recording-timeline';
import { appliedAggregationBounds } from './activity-editing';
import { activeRecordingDurationMs, activeRecordingSegments, appliedRecordingWindow, continuousCoverage, locatedTimerStops, readAppliedTimerSupport, retainedTimerEndpoints } from './active-recording-timeline';
import { normalizeIntervals, representedRollingWindowCount, type RollingTailWindow } from '../events/utilities/normalized-intervals';
import { powerIntervals } from '../events/utilities/power-intervals';
import { heartRateActivePrefix, heartRateRecording, heartRateSummary } from '../events/utilities/native-heart-rate';
import { copyExactIntegral, exactTerms, sameIntegral } from '../events/utilities/aggregation-integrals';
import { hasNativeRecording, isNativeStream } from '../streams/stream-views';
import type { RecordingTransform, RecordingWindow } from '../streams/recording-transform';
import { requireJSONArray, requireJSONRecord } from '../streams/recording-json';
import { journalWeakMap, sharedWeakMap } from '../streams/recording-edits';
import { DataPower } from '../data/data.power';
import { DataPowerAvg } from '../data/data.power-avg';
import { DataPowerNormalized } from '../data/data.power-normalized';
import { DataCadence } from '../data/data.cadence';
import { DataCadenceAvg } from '../data/data.cadence-avg';
import { DataStrokeRate } from '../data/data.stroke-rate';
import { DataStrokeRateAvg } from '../data/data.stroke-rate-avg';
import { ActivityTypesHelper } from './activity.types';
import { activitySummaryStats, activitySummaryStatSource } from './activity.metric-semantics';
import { DataHeartRate } from '../data/data.heart-rate';
import { DataHeartRateAvg } from '../data/data.heart-rate-avg';
import { isGeneratedStat } from '../stats/generated-stat-ownership';
import type { DataPowerCurvePoint } from '../data/data.power-curve';
import { nativeEnvironmentalSummary, nativeForwardAggregation, nativeIntervalSummary, nativeMeasurementTiming, type NativeMeasurementTiming } from '../events/utilities/native-measurement-timing';
import { NATIVE_MEAN_SUMMARY_POLICIES } from '../events/utilities/stream-summary-policies';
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
  /** Applicable nonoverlapping support on the activity's exact clock. */
  readonly support?: readonly Readonly<RecordingWindow>[];
}

/** Persisted calculation inputs. O11 witnesses retain the original contributors and exact calculation support. */
export interface ActivityCalculationEvidence {
  readonly aggregations?: readonly NativeAggregationEvidence[];
  readonly powerCapacityWitness?: NativePowerCapacityWitness;
}

interface ActivityInstructions {
  readonly confirmedPaceExclusions?: readonly ConfirmedPaceExclusion[];
  readonly confirmedPaceExclusionWindow?: AppliedRecordingWindow;
  readonly calculationEvidence?: ActivityCalculationEvidence;
}

const instructions = sharedWeakMap<ActivityInterface, ActivityInstructions>('native-calculation-instructions');
const emptyRanges: readonly ConfirmedPaceExclusion[] = Object.freeze([]);

function replace(activity: ActivityInterface, value: ActivityInstructions): void {
  journalWeakMap(instructions, activity);

  if (value.confirmedPaceExclusions?.length || value.calculationEvidence) instructions.set(activity, Object.freeze(value));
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

  const window = retained ?? (outside && applied?.dateAssociation ? applied : current);

  if (retained !== undefined) {
    requireJSONRecord(retained);
    requireJSONRecord(retained.dateAssociation);
    validateAppliedDateWindow(retained);

    if (!ranges.length) throw new RangeError('Invalid native confirmed pace exclusion window');
  }

  const copy = copyRanges(ranges, window);

  replace(activity, { ...instructions.get(activity), confirmedPaceExclusions: copy, confirmedPaceExclusionWindow: copy.length ? copyAppliedDateWindow(window) : undefined });
}

function nativeAggregationSource(family: string): string | undefined {
  if (family === DataPowerAvg.type || family === DataPowerNormalized.type) return DataPower.type;

  if (family === DataHeartRateAvg.type) return DataHeartRate.type;

  return NATIVE_MEAN_SUMMARY_POLICIES.find(policy => policy.avg?.target.type === family)?.sourceTypes[0];
}

function validCalculatedAggregation(item: NativeAggregationEvidence): boolean {
  return !!item && item.provenance === 'calculated' && item.validity === 'valid';
}

function generatedNativeAggregation(item: NativeAggregationEvidence): boolean {
  return validCalculatedAggregation(item) && nativeAggregationSource(item.family) !== undefined;
}

function generatedPowerAggregation(item: NativeAggregationEvidence): boolean {
  return validCalculatedAggregation(item) && (item.family === DataPowerAvg.type || item.family === DataPowerNormalized.type);
}

function generatedMeanPolicy(item: NativeAggregationEvidence) {
  return validCalculatedAggregation(item) ? NATIVE_MEAN_SUMMARY_POLICIES.find(policy => policy.avg?.target.type === item.family) : undefined;
}

function generatedHeartRateAggregation(item: NativeAggregationEvidence): boolean {
  return validCalculatedAggregation(item) && item.family === DataHeartRateAvg.type;
}

/** When the canonical stroke recording really replaces its cadence-shaped
 * source, carry the generated mean's original proof through that same rename. */
export function normalizedRateAggregationEvidence(activity: ActivityInterface, input?: ActivityCalculationEvidence, competingStroke = false): ActivityCalculationEvidence | undefined {
  if (!ActivityTypesHelper.usesStrokeRate(activity.type) || !Array.isArray(input?.aggregations) || competingStroke || activity.getAllStreams().some(stream => stream.type === DataStrokeRate.type)) return input;
  const items = input.aggregations, cadence = items.filter(item => item?.family === DataCadenceAvg.type);

  if (cadence.length !== 1 || items.some(item => item?.family === DataStrokeRateAvg.type)) return input;
  const proof = cadence[0];

  if (!validCalculatedAggregation(proof) || !Array.isArray(proof.recordings) || proof.recordings.length !== 1 || proof.recordings[0]?.type !== DataCadence.type || !isGeneratedStat(activity, DataCadenceAvg.type)) return input;
  const projected = activitySummaryStats(activity, activity.type).get(DataStrokeRateAvg.type);

  if (!projected || activitySummaryStatSource(activity, DataStrokeRateAvg.type, projected) !== DataCadenceAvg.type) return input;

  return { ...input, aggregations: items.map(item => item === proof ? { ...proof, family: DataStrokeRateAvg.type,
    recordings: [{ ...proof.recordings[0], type: DataStrokeRate.type }] } : item) };
}

/** Complete original sources needed to admit generated measurement evidence. */
export function generatedAggregationRecordings(evidence?: ActivityCalculationEvidence): ReadonlySet<string> {
  const sources = new Set<string>();

  if (Array.isArray(evidence?.aggregations)) for (const item of evidence.aggregations) {
    if (generatedNativeAggregation(item)) sources.add(nativeAggregationSource(item.family)!);
  }

  return sources;
}

/** Read a current owned proof without altering its child summary or recording. */
export function currentGeneratedAggregation(activity: ActivityInterface, family: string, proofs: readonly NativeAggregationEvidence[] | undefined): NativeAggregationEvidence | null | undefined {
  if (!isGeneratedStat(activity, family)) return;
  const proof = proofs?.find(item => item.family === family && item.provenance === 'calculated');

  if (!proof) return;

  if (proof.validity !== 'valid' || proof.numerator === null || proof.denominator === null) return null;

  try {
    requireRecordingRevision(activity, proof.recordings[0]);

    return proof;
  } catch (_error) {
    return null;
  }
}

/** Each ordered retained range must fit wholly inside one containing range. */
function rangesWithin(ranges: readonly RecordingWindow[], support: readonly RecordingWindow[]): boolean {
  let index = 0;

  return ranges.every(range => {
    while (support[index] && support[index].end <= range.start) index++;
    const containing = support[index];

    return !!containing && containing.start <= range.start && containing.end >= range.end;
  });
}

interface NativeAggregationVerification {
  priorTimer?: string;
  priorBounds?: RecordingWindow;
  powerRollingTails?: readonly RollingTailWindow[];
}

/** Complete recordings verify numerical proof at admission. Detached recordings
 * can still establish compatible revisions, measurement and rolling support,
 * and the applied timer without inventing independent observations. */
function validatePowerAggregations(activity: ActivityInterface, items: readonly NativeAggregationEvidence[], timer: ReturnType<typeof readAppliedTimerSupport> & { bounds: RecordingWindow },
  powerRollingTails?: readonly RollingTailWindow[]): void {
  if (!items.length) return;
  const mean = items.find(item => item.family === DataPowerAvg.type), rolling = items.find(item => item.family === DataPowerNormalized.type);
  const measured = mean && continuousCoverage(mean.support!);

  if (mean && !rangesWithin(mean.support!, continuousCoverage(timer.active))) throw new RangeError('Invalid native power aggregation timer support');

  if (powerRollingTails && (!rangesWithin(powerRollingTails, timer.active) || measured && !rangesWithin(powerRollingTails, measured)))
    throw new RangeError('Invalid native rolling power evidence: inconsistent measurement terminal support');

  if (rolling) {
    const support = rolling.support!;

    if (!rangesWithin(support, timer.active)) throw new RangeError('Invalid native power aggregation rolling support');

    if (representedRollingWindowCount(support, timer.stops, powerRollingTails) !== rolling.denominator) {
      if (powerRollingTails !== undefined && representedRollingWindowCount(support, timer.stops) === rolling.denominator)
        throw new RangeError('Invalid native rolling power evidence: inconsistent represented rolling support');

      throw new RangeError('Invalid native power aggregation rolling support');
    }
  }

  if (mean && rolling && (mean.recordings[0].revision !== rolling.recordings[0].revision || !rangesWithin(rolling.support!, measured!)))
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

function validateNativeAggregations(activity: ActivityInterface, aggregations: readonly NativeAggregationEvidence[], { priorTimer, powerRollingTails }: NativeAggregationVerification, bounds: RecordingWindow): void {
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
    const label = environmental ? 'environmental' : 'rate';
    const integral = { numerator: item.numerator!, denominator: item.denominator!, exact: item.exact };

    if (item.weighting === 'measurement-integral') {
      const excessive = rounded ? compareExactDecimals(exactTerms(integral).denominator, activeRecordingDurationMs(timer.active, true)) > 0 :
        integral.denominator > activeRecordingDurationMs(timer.active);

      if (excessive) throw new RangeError(`Invalid native ${label} aggregation duration`);
    }

    const stream = activity.getAllStreams().find(stream => stream.type === policy.sourceTypes[0]);

    if (!stream) continue;
    let summary;

    if (isNativeStream(stream) && hasNativeRecording(stream)) {
      const timing = nativeMeasurementTiming(activity, stream, timer.active, undefined, policy.nativeWeighting, false, new Set(timer.endpoints), bounds);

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

function copyAggregation(activity: ActivityInterface, item: NativeAggregationEvidence, bounds: RecordingWindow = recordingTimeline(activity)): NativeAggregationEvidence {
  requireJSONRecord(item);
  const { evidenceVersion, calculationVersion, family, provenance, validity, weighting, numerator, denominator } = item;

  if (evidenceVersion !== 1 || calculationVersion !== 1 || String(family) !== family || !family.length || !['calculated', 'device', 'historical'].includes(provenance) ||
    !['valid', 'invalid', 'unavailable'].includes(validity) || !['measurement-integral', 'sample-count', 'rolling-window-fourth-power', 'active-timer-estimate', 'elapsed-duration-estimate'].includes(weighting) ||
    numerator !== null && !Number.isFinite(numerator) || denominator !== null && (!Number.isFinite(denominator) || denominator < 0) ||
    validity === 'valid' && (numerator === null || denominator === null || denominator <= 0) ||
    ['sample-count', 'rolling-window-fourth-power'].includes(weighting) && denominator !== null && !Number.isSafeInteger(denominator) ||
    weighting === 'rolling-window-fourth-power' && numerator !== null && numerator < 0 ||
    provenance !== 'calculated' && ['sample-count', 'rolling-window-fourth-power'].includes(weighting)) throw new RangeError('Invalid native aggregation evidence');
  requireJSONArray(item.recordings, 1024);
  const types = new Set<string>();

  const recordings = Object.freeze(Array.from(item.recordings, source => {
    requireRecordingRevision(activity, source);

    const type = canonicalRecordingType(source.type);

    if (types.has(type)) throw new RangeError('Duplicate calculation recording association');
    types.add(type);

    return Object.freeze({ type, revision: source.revision });
  }));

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
    const weights = environmental ? ['measurement-integral', 'sample-count'] : ['measurement-integral'];
    const positive = exact ? BigInt(exact.numerator) > BigInt(0) : numerator !== null && numerator > 0;

    if (!weights.includes(weighting) || meanPolicy.avg?.isValueValid && !positive || weighting === 'sample-count' && denominator! > MAX_JSON_STREAM_VALUES ||
      recordings.length !== 1 || recordings[0].type !== meanPolicy.sourceTypes[0] || support !== undefined)
      throw new RangeError(`Invalid native ${environmental ? 'environmental' : 'rate'} aggregation support`);
  }

  if (generatedPowerAggregation(item)) {
    const normalized = family === DataPowerNormalized.type;
    let expected: number | null = null;

    if (support?.length) expected = normalized ? representedRollingWindowCount(support) : activeRecordingDurationMs(support);

    if (weighting !== (normalized ? 'rolling-window-fourth-power' : 'measurement-integral') || expected !== denominator || numerator === null || numerator < 0 ||
      recordings.length !== 1 || recordings[0].type !== DataPower.type) throw new RangeError('Invalid native power aggregation support');
  }

  const copy = { evidenceVersion, calculationVersion, family, provenance, validity, weighting, numerator, denominator, recordings, support };

  return Object.freeze(exact ? { ...copy, exact } : copy);
}

export function calculationEvidence(activity: ActivityInterface): ActivityCalculationEvidence | undefined {
  const evidence = instructions.get(activity)?.calculationEvidence;

  if (!evidence) return;
  let clock: RecordingWindow | undefined;

  const obsolete = (item: NativeAggregationEvidence) => item.provenance === 'calculated' &&
    nativeAggregationSource(item.family) !== undefined &&
    (!isGeneratedStat(activity, item.family) || item.support?.some(range => !validRange(range, clock ??= appliedAggregationBounds(activity))));

  const aggregations = evidence.aggregations?.some(obsolete) ? Object.freeze(evidence.aggregations.filter(item => !obsolete(item))) : evidence.aggregations;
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

  if (aggregations === evidence.aggregations && witness === evidence.powerCapacityWitness) return evidence;

  return aggregations?.length || witness ? Object.freeze({ aggregations, powerCapacityWitness: witness }) : undefined;
}

/** Validate associations against declared recordings even when selective reopening omits their storage. */
export function validateDeclaredEvidenceRevisions(evidence: ActivityCalculationEvidence, revisions: ReadonlyMap<string, number>): void {
  const check = (type: string, revision: number) => {
    const canonical = canonicalRecordingType(type);

    if (revisions.has(canonical) && revisions.get(canonical) !== revision) throw new RangeError('Stale calculation recording association');
  };

  for (const item of evidence.aggregations ?? []) {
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

export function storeCalculationEvidence(activity: ActivityInterface, input?: ActivityCalculationEvidence, verify?: NativeAggregationVerification): void {
  if (input === undefined) {
    replace(activity, { ...instructions.get(activity), calculationEvidence: undefined });

    return;
  }

  requireJSONRecord(input);
  const families = new Set<string>(), current = recordingTimeline(activity);
  const bounds = verify?.priorTimer === undefined ? current : appliedRecordingWindow(verify.priorTimer, current, verify.priorBounds);

  if (input.aggregations !== undefined) requireJSONArray(input.aggregations, 1024);

  const aggregations = input.aggregations === undefined ? undefined : Object.freeze(Array.from(input.aggregations, item => {
    const copy = copyAggregation(activity, item, bounds);

    if (families.has(copy.family)) throw new RangeError('Duplicate native aggregation family');
    families.add(copy.family);

    return copy;
  }));

  if (verify && aggregations) validateNativeAggregations(activity, aggregations, verify, bounds);
  const powerCapacityWitness = input.powerCapacityWitness === undefined ? undefined : copyWitness(activity, input.powerCapacityWitness);
  replace(activity, { ...instructions.get(activity), calculationEvidence: Object.freeze({ aggregations, powerCapacityWitness }) });
}

/** Install only proofs already admitted or calculated by the library. */
function installAdmittedEvidence(activity: ActivityInterface, aggregations: readonly NativeAggregationEvidence[] | undefined, witness?: NativePowerCapacityWitness): void {
  replace(activity, { ...instructions.get(activity), calculationEvidence: aggregations?.length || witness ?
    Object.freeze({ aggregations: aggregations && Object.freeze(aggregations), powerCapacityWitness: witness }) : undefined });
}

/** Retire only affected calculated families, retaining previously admitted proof. */
export function retireCalculatedEvidence(activity: ActivityInterface, families: ReadonlySet<string>): void {
  const evidence = calculationEvidence(activity);

  if (!evidence) return;
  const aggregations = evidence.aggregations?.filter(item => item.provenance !== 'calculated' || !families.has(item.family.toLowerCase()));

  installAdmittedEvidence(activity, aggregations, evidence.powerCapacityWitness);
}

/** Publish one generated family without rebuilding other immutable calculation evidence. */
export function storeGeneratedAggregation(activity: ActivityInterface, family: string, value?: NativeAggregationEvidence): void {
  const prior = instructions.get(activity), evidence = prior?.calculationEvidence;
  const previous = evidence?.aggregations ?? [];
  const existing = previous.find(item => item.family === family);

  // External device and historical evidence remains independent; a full
  // admitted family set must remain within the same native envelope limit.
  if (existing && existing.provenance !== 'calculated' || !existing && (!value || previous.length >= 1024)) return;
  const aggregations = previous.filter(item => item !== existing);

  if (value) aggregations.push(copyAggregation(activity, value));

  installAdmittedEvidence(activity, aggregations, evidence?.powerCapacityWitness);
}

/** The native curve just calculated this immutable proof from its current
 * interval analysis. External setters and hydration still use copyWitness. */
export function storeGeneratedPowerCapacity(activity: ActivityInterface, timing: NativeMeasurementTiming, curve: readonly DataPowerCurvePoint[], anchors?: ExactShortPowerAnchors): void {
  const witness = calculatePowerCapacityWitness(activity, timing, curve, anchors);
  const prior = instructions.get(activity);

  if (witness || prior?.calculationEvidence?.powerCapacityWitness) {
    const aggregations = prior?.calculationEvidence?.aggregations;

    installAdmittedEvidence(activity, aggregations, witness);
  }
}

/** Invalidate affected evidence even if the new recording or timer already
 * makes the previous proof unobservable through its public accessor. */
export function invalidateCalculationEvidence(activity: ActivityInterface, affectedTypes: ReadonlySet<string>, timingChanged: boolean): void {
  if (timingChanged || affectedTypes.has(DataPower.type)) replaceCapacityCurve(activity);
  const evidence = instructions.get(activity)?.calculationEvidence;

  if (!evidence) return;

  const aggregations = evidence.aggregations?.filter(item => (item.provenance !== 'calculated' || item.recordings.length > 0) &&
    !item.recordings.some(source => affectedTypes.has(source.type)) && (!timingChanged || item.provenance !== 'calculated' && !item.support?.length && item.weighting !== 'active-timer-estimate'));

  const witness = timingChanged || affectedTypes.has(DataPower.type) ? undefined : calculationEvidence(activity)?.powerCapacityWitness;

  // Surviving immutable proofs still describe their applied clock, which can
  // differ from the pending public Dates. They have already passed admission.
  installAdmittedEvidence(activity, aggregations, witness);
}

/** Capture the immutable inputs before replacing a target recording. Crops and shifts require new calculation evidence. */
export function prepareCalculationInstructions(source: ActivityInterface, transform?: RecordingTransform): (target: ActivityInterface, clone: boolean) => void {
  const prior = instructions.get(source);
  const association = nativePowerCapacityCurve(source);
  const sourceEvidence = calculationEvidence(source);

  return (target, clone) => {
    const existing = !clone ? calculationEvidence(target)?.powerCapacityWitness : undefined;
    const retainedWitness = existing?.exactSupport ? existing : undefined;

    if (clone && association) replaceCapacityCurve(target, association);
    else if (!clone && !retainedWitness && !nativePowerCapacityCurve(target)) replaceCapacityCurve(target);

    if (!prior) {
      replace(target, { calculationEvidence: retainedWitness ? Object.freeze({ powerCapacityWitness: retainedWitness }) : undefined });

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
    let retained = evidence;

    if (!clone && (retainedWitness || evidence?.powerCapacityWitness?.exactSupport)) {
      const aggregations = evidence?.aggregations;

      retained = retainedWitness || aggregations?.length ? Object.freeze({ aggregations, powerCapacityWitness: retainedWitness }) : undefined;
    }

    const exclusions = transform ? copyRanges(shifted, targetClock) : ranges;
    const window = transform ? targetClock : prior.confirmedPaceExclusionWindow;

    replace(target, { confirmedPaceExclusions: exclusions, confirmedPaceExclusionWindow: exclusions.length ? window : undefined, calculationEvidence: retained });
  };
}
