import { shiftRecordingTime } from '../streams/recording-clock';
import { canonicalRecordingType } from '../streams/activity-stream-json';
import type { ActivityInterface } from './activity.interface';
import { recordingTimeline } from './activity-recording-timeline';
import type { RecordingTransform, RecordingWindow } from '../streams/recording-transform';
import { requireJSONArray, requireJSONRecord } from '../streams/recording-json';
import { journalWeakMap, sharedWeakMap } from '../streams/recording-edits';
import { DataPower } from '../data/data.power';
import type { DataPowerCurvePoint } from '../data/data.power-curve';
import type { NativeMeasurementTiming } from '../events/utilities/native-measurement-timing';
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
  const copy = copyRanges(ranges, recordingTimeline(activity)), previous = confirmedPaceExclusions(activity);

  if (copy.length === previous.length && copy.every((range, index) => range.start === previous[index].start && range.end === previous[index].end)) return false;
  beforeChange?.();
  replace(activity, { ...instructions.get(activity), confirmedPaceExclusions: copy });

  return true;
}

function copyAggregation(activity: ActivityInterface, item: NativeAggregationEvidence): NativeAggregationEvidence {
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

  const support = item.support === undefined ? undefined : copyRanges(item.support, recordingTimeline(activity));

  return Object.freeze({ evidenceVersion, calculationVersion, family, provenance, validity, weighting, numerator, denominator, recordings, support });
}

export function calculationEvidence(activity: ActivityInterface): ActivityCalculationEvidence | undefined {
  const prior = instructions.get(activity), evidence = prior?.calculationEvidence;

  if (!evidence?.powerCapacityWitness) return evidence;

  try {
    // A stored exact proof was checked against its full original recording at
    // admission. Immutable support, the current recording revision and located
    // timer/curve association suffice for subsequent reads.
    if (evidence.powerCapacityWitness.exactSupport) validateWitnessAssociation(activity, evidence.powerCapacityWitness);
    else copyWitness(activity, evidence.powerCapacityWitness);

    return evidence;
  } catch (_error) {
    const retained = evidence.aggregations?.length ? Object.freeze({ aggregations: evidence.aggregations }) : undefined;

    return retained;
  }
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

export function storeCalculationEvidence(activity: ActivityInterface, input?: ActivityCalculationEvidence): void {
  if (input === undefined) {
    replace(activity, { ...instructions.get(activity), calculationEvidence: undefined });

    return;
  }

  requireJSONRecord(input);
  const families = new Set<string>();

  if (input.aggregations !== undefined) requireJSONArray(input.aggregations, 1024);

  const aggregations = input.aggregations === undefined ? undefined : Object.freeze(Array.from(input.aggregations, item => {
    const copy = copyAggregation(activity, item);

    if (families.has(copy.family)) throw new RangeError('Duplicate native aggregation family');
    families.add(copy.family);

    return copy;
  }));

  const powerCapacityWitness = input.powerCapacityWitness === undefined ? undefined : copyWitness(activity, input.powerCapacityWitness);
  replace(activity, { ...instructions.get(activity), calculationEvidence: Object.freeze({ aggregations, powerCapacityWitness }) });
}

/** The native curve just calculated this immutable proof from its current
 * interval analysis. External setters and hydration still use copyWitness. */
export function storeGeneratedPowerCapacity(activity: ActivityInterface, timing: NativeMeasurementTiming, curve: readonly DataPowerCurvePoint[], anchors?: ExactShortPowerAnchors): void {
  const witness = calculatePowerCapacityWitness(activity, timing, curve, anchors);
  const prior = instructions.get(activity);

  if (witness || prior?.calculationEvidence?.powerCapacityWitness) {
    const aggregations = prior?.calculationEvidence?.aggregations;

    replace(activity, { ...prior, calculationEvidence: witness || aggregations?.length ? Object.freeze({ aggregations, powerCapacityWitness: witness }) : undefined });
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
  storeCalculationEvidence(activity, aggregations?.length || witness ? { aggregations, powerCapacityWitness: witness } : undefined);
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

    const shifted = transform ? ranges.flatMap(range => {
      const start = Math.max(range.start, transform.window?.start ?? -Infinity), end = Math.min(range.end, transform.window?.end ?? Infinity);

      return end > start ? [{ start: shiftRecordingTime(start, transform.shift), end: shiftRecordingTime(end, transform.shift) }] : [];
    }) : ranges;

    const evidence = !transform && +target.startDate === +source.startDate ? sourceEvidence : undefined;
    let retained = evidence;

    if (!clone && (retainedWitness || evidence?.powerCapacityWitness?.exactSupport)) {
      const aggregations = evidence?.aggregations;

      retained = retainedWitness || aggregations?.length ? Object.freeze({ aggregations, powerCapacityWitness: retainedWitness }) : undefined;
    }

    replace(target, { confirmedPaceExclusions: copyRanges(shifted, recordingTimeline(target)), calculationEvidence: retained });
  };
}
