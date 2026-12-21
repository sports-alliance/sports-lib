import { corroboratedPowerWindow, nativeCurveEfforts } from '../events/utilities/native-power-curve';
import { capacitySpikeAnchors, validPowerCapacityProof } from '../events/utilities/power-capacity-proof';
import { powerIntervals } from '../events/utilities/power-intervals';
import type { NativeMeasurementTiming } from '../events/utilities/native-measurement-timing';
import { hasNativeRecording } from '../streams/stream-views';
import { shiftRecordingTime } from '../streams/recording-clock';
import { canonicalRecordingType } from '../streams/activity-stream-json';
import type { ActivityInterface } from './activity.interface';
import type { ActivityRecordingTimeline } from './activity-recording-timeline';
import { recordingTimeline } from './activity-recording-timeline';
import { activeRecordingSegments } from './active-recording-timeline';
import type { NativeSample, SampleId } from '../streams/native-stream';
import type { RecordingTransform, RecordingWindow } from '../streams/recording-transform';
import { requireJSONArray, requireJSONRecord, validSampleId } from '../streams/recording-json';
import { journalWeakMap, sharedWeakMap } from '../streams/recording-edits';
import { isNativeStream } from '../streams/stream-views';
import { DataPower } from '../data/data.power';
import { DataPowerCurve, type DataPowerCurvePoint } from '../data/data.power-curve';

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

/** One original power observation's contribution to a qualifying one-second effort. */
export interface PowerWitnessContribution extends Readonly<RecordingWindow> {
  readonly id: SampleId;
  readonly time: number;
  readonly watts: number;
  readonly origin: 'recorded';
  readonly sourceId?: string;
  readonly sensorId?: string;
  readonly segmentId?: SampleId;
  /** Original source record identity, shared by calculation subdivisions. */
  readonly sourceRecordId?: number;
  /** Position among resolved original duration owners. */
  readonly observationIndex?: number;
  /** Refined acquisition time when a verified clock differs from the original stored timestamp. */
  readonly resolvedTime?: number;
  /** Curve-only B suppression, if the original wattage was replaced by zero. */
  readonly curveWatts?: 0;
}

/** Durable O11 input, separate from 3D strain and from ordinary curve calculation. */
export interface NativePowerCapacityWitness {
  readonly evidenceVersion: 1;
  readonly policyVersion: 1;
  readonly activityStartDate: number;
  readonly timeline: ActivityRecordingTimeline;
  readonly recordingRevision: number;
  /** Power-curve anchors which participate in the capacity ratio check. */
  readonly curve: readonly [number, number, number];
  readonly start: number;
  readonly durationMs: 1000;
  readonly contributions: readonly PowerWitnessContribution[];
  /** Exact common time unit and successive clipped support boundaries (integer strings). */
  readonly exactSupport?: { readonly unitsPerMs: string; readonly boundaries: readonly string[] };
  /** Located active support when the winning-window proof was calculated. */
  readonly activeSegments?: readonly Readonly<RecordingWindow>[];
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

function validRange(range: RecordingWindow, clock: RecordingWindow): boolean {
  return Number.isFinite(range.start) && Number.isFinite(range.end) && range.end > range.start && range.start >= clock.start && range.end <= clock.end;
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

export function storeConfirmedPaceExclusions(activity: ActivityInterface, ranges: readonly ConfirmedPaceExclusion[]): boolean {
  const copy = copyRanges(ranges, recordingTimeline(activity)), previous = confirmedPaceExclusions(activity);

  if (copy.length === previous.length && copy.every((range, index) => range.start === previous[index].start && range.end === previous[index].end)) return false;
  replace(activity, { ...instructions.get(activity), confirmedPaceExclusions: copy });

  return true;
}

function validRevision(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function requireRecordingRevision(activity: ActivityInterface, source: EvidenceRecordingRevision): void {
  requireJSONRecord(source);

  if (String(source.type) !== source.type || !source.type.length || !validRevision(source.revision)) throw new RangeError('Invalid calculation recording association');
  const type = canonicalRecordingType(source.type);
  const streams = activity.getAllStreams().filter(value => canonicalRecordingType(value.type) === type);

  if (streams.length > 1) throw new RangeError('Ambiguous calculation recording association');
  const stream = streams[0];

  if (stream && (!isNativeStream(stream) || stream.getRecordingRevision() !== source.revision)) throw new RangeError('Stale calculation recording association');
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

/** Called only when generating a new native curve with the dual ratio trigger. */
export function calculatePowerCapacityWitness(activity: ActivityInterface, timing: NativeMeasurementTiming, curve: readonly DataPowerCurvePoint[]): NativePowerCapacityWitness | undefined {
  const anchors = [1, 2, 3].map(duration => curve.find(point => point.duration.getValue() === duration)?.power.getValue());

  if (!capacitySpikeAnchors(anchors[0], anchors[1], anchors[2])) return undefined;
  const stream = activity.getAllStreams().find(item => item.type === DataPower.type);

  if (!stream || !isNativeStream(stream) || !hasNativeRecording(stream)) return undefined;
  const window = corroboratedPowerWindow(timing, anchors[0]);

  return window && { evidenceVersion: 1, policyVersion: 1, activityStartDate: +activity.startDate, timeline: recordingTimeline(activity),
    recordingRevision: stream.getRecordingRevision(), curve: [anchors[0]!, anchors[1]!, anchors[2]!], durationMs: 1000, activeSegments: activeRecordingSegments(activity), ...window };
}

function copyProofContribution(item: PowerWitnessContribution): PowerWitnessContribution {
  const { id, time, watts, origin, sourceId, sensorId, segmentId, sourceRecordId, observationIndex, resolvedTime, curveWatts, start, end } = item;

  return Object.freeze({ id, time, watts, origin, sourceId, sensorId, segmentId, sourceRecordId, observationIndex, resolvedTime, curveWatts, start, end });
}

function copyExactWitness(activity: ActivityInterface, witness: NativePowerCapacityWitness): NativePowerCapacityWitness {
  if (!validPowerCapacityProof(witness)) throw new RangeError('Invalid power-capacity proof');
  const contributions = Object.freeze(witness.contributions.map(copyProofContribution));
  const support = witness.exactSupport!;
  const exactSupport = Object.freeze({ unitsPerMs: support.unitsPerMs, boundaries: Object.freeze([...support.boundaries]) });
  const activeSegments = copyRanges(witness.activeSegments!, recordingTimeline(activity));
  const stream = activity.getAllStreams().find(item => item.type === DataPower.type);

  if (stream) {
    if (!isNativeStream(stream) || !hasNativeRecording(stream)) throw new RangeError('Power-capacity proof requires original measurements');
    const timing = powerIntervals(activity).timing;
    const anchors = nativeCurveEfforts(timing, [1, 2, 3]);
    const calculated = corroboratedPowerWindow(timing, witness.curve[0]);

    if (anchors.length !== 3 || anchors.some((effort, index) => effort.powerWatts !== witness.curve[index]) || !calculated ||
      calculated.start !== witness.start || JSON.stringify(calculated.exactSupport) !== JSON.stringify(exactSupport) ||
      JSON.stringify(calculated.contributions.map(copyProofContribution)) !== JSON.stringify(contributions)) throw new RangeError('Power-capacity proof does not match the original winning effort');
  }

  return Object.freeze({ evidenceVersion: witness.evidenceVersion, policyVersion: witness.policyVersion, activityStartDate: witness.activityStartDate,
    timeline: Object.freeze({ ...recordingTimeline(activity) }), recordingRevision: witness.recordingRevision,
    curve: Object.freeze([witness.curve[0], witness.curve[1], witness.curve[2]] as const), start: witness.start, durationMs: witness.durationMs, contributions, exactSupport, activeSegments });
}

function validateWitnessAssociation(activity: ActivityInterface, witness: NativePowerCapacityWitness): void {
  requireJSONRecord(witness);
  const { evidenceVersion, policyVersion, activityStartDate, recordingRevision, timeline, start, durationMs } = witness;
  const clock = recordingTimeline(activity);
  requireJSONRecord(timeline);
  requireJSONArray(witness.curve, 3);
  const curves = [activity.powerCurve, activity.getStat<DataPowerCurvePoint[]>(DataPowerCurve.type)].filter(curve => curve !== undefined);
  requireJSONArray(witness.contributions);
  const end = witness.exactSupport ? witness.contributions[witness.contributions.length - 1]?.end : start + durationMs;

  if (evidenceVersion !== 1 || policyVersion !== 1 || activityStartDate !== +activity.startDate || !validRevision(recordingRevision) ||
    timeline.start !== clock.start || timeline.end !== clock.end || timeline.originFractionMs !== clock.originFractionMs || durationMs !== 1000 ||
    !validRange({ start, end }, clock) || witness.curve.length !== 3 || witness.curve.some((watts, index) => !Number.isFinite(watts) || watts < 0 ||
      (!curves.length || curves.some(curve => !curve!.getValue().some(point => point.duration.getValue() === index + 1 && point.power.getValue() === watts))))) throw new RangeError('Invalid or stale power-capacity witness');

  const segments = activeRecordingSegments(activity);

  if (!segments.some(segment => segment.start <= start && segment.end >= end)) throw new RangeError('Power witness crosses a timer pause');
  requireRecordingRevision(activity, { type: DataPower.type, revision: recordingRevision });

  if (witness.exactSupport !== undefined && (!Array.isArray(witness.activeSegments) || witness.activeSegments.length !== segments.length ||
    witness.activeSegments.some((segment, index) => !segment || segment.start !== segments[index].start || segment.end !== segments[index].end))) throw new RangeError('Stale power-capacity timer association');
}

function copyWitness(activity: ActivityInterface, witness: NativePowerCapacityWitness): NativePowerCapacityWitness {
  validateWitnessAssociation(activity, witness);
  const { evidenceVersion, policyVersion, activityStartDate, recordingRevision, start, durationMs } = witness;
  const clock = recordingTimeline(activity);

  if (witness.exactSupport !== undefined) return copyExactWitness(activity, witness);
  const power = activity.getAllStreams().find(stream => stream.type === DataPower.type);

  const requested = new Set(witness.contributions.map(item => {
    requireJSONRecord(item);

    return item.id;
  }));

  const original = new Map<SampleId, NativeSample>();

  if (power && isNativeStream(power)) power.forEachSample((value, time, id, validity, origin, evidence) => {
    if (requested.has(id)) original.set(id, { value, time, id, validity, origin, evidence });
  });
  const timing = power && isNativeStream(power) ? power.getNativeTimingEvidence() : undefined;

  if (timing?.discontinuities?.some(range => range.start < start + durationMs && range.end > start || range.start === range.end && range.start > start && range.start < start + durationMs)) throw new RangeError('Power witness crosses a recording break');
  const seen = new Set<SampleId>();
  let cursor = start;

  const contributions = Object.freeze(Array.from(witness.contributions, item => {
    requireJSONRecord(item);
    const { id, time, watts, origin, sourceId, sensorId, segmentId, start: left, end } = item;

    if (!validSampleId(id) || seen.has(id) || !Number.isFinite(time) || !Number.isFinite(watts) || watts < 0 || origin !== 'recorded' ||
      sourceId !== undefined && String(sourceId) !== sourceId || sensorId !== undefined && String(sensorId) !== sensorId || segmentId !== undefined && !validSampleId(segmentId) ||
      left !== cursor || !validRange(item, { start, end: start + durationMs })) throw new RangeError('Invalid power witness contribution');
    const observation = original.get(id);

    if (power && (!observation || observation.time !== time || observation.value !== watts || observation.origin !== origin || observation.validity !== 'valid' ||
      observation.evidence?.sourceId !== sourceId || observation.evidence?.sensorId !== sensorId || observation.evidence?.segmentId !== segmentId)) throw new RangeError('Power witness contribution does not match original observation');
    const interval = observation?.evidence?.interval;

    if (interval) {
      const lower = time + (interval.support?.startOffsetMs ?? (interval.direction === 'ending' ? -interval.durationMs : 0));
      const upper = time + (interval.support?.endOffsetMs ?? (interval.direction === 'starting' ? interval.durationMs : 0));

      if (left < lower || end > upper) throw new RangeError('Power witness exceeds original interval support');
    }

    seen.add(id);
    cursor = end;

    return Object.freeze({ id, time, watts, origin, start: left, end, sourceId, sensorId, segmentId });
  }));

  if (cursor !== start + durationMs) throw new RangeError('Incomplete power witness support');

  return Object.freeze({ evidenceVersion, policyVersion, activityStartDate, timeline: Object.freeze({ ...clock }), recordingRevision, curve: Object.freeze([witness.curve[0], witness.curve[1], witness.curve[2]] as const), start, durationMs, contributions });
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

/** Invalidate affected evidence even if the new recording or timer already
 * makes the previous proof unobservable through its public accessor. */
export function invalidateCalculationEvidence(activity: ActivityInterface, affectedTypes: ReadonlySet<string>, timingChanged: boolean): void {
  const evidence = instructions.get(activity)?.calculationEvidence;

  if (!evidence) return;

  const aggregations = evidence.aggregations?.filter(item => (item.provenance !== 'calculated' || item.recordings.length > 0) &&
    !item.recordings.some(source => affectedTypes.has(source.type)) && (!timingChanged || item.provenance !== 'calculated' && !item.support?.length && item.weighting !== 'active-timer-estimate'));

  const witness = timingChanged || affectedTypes.has(DataPower.type) ? undefined : calculationEvidence(activity)?.powerCapacityWitness;
  storeCalculationEvidence(activity, aggregations?.length || witness ? { aggregations, powerCapacityWitness: witness } : undefined);
}

/** Capture the immutable inputs before replacing a target recording. Crops and shifts require new calculation evidence. */
export function prepareCalculationInstructions(source: ActivityInterface, transform?: RecordingTransform): (target: ActivityInterface) => void {
  const prior = instructions.get(source);

  return target => {
    if (!prior) {
      replace(target, {});

      return;
    }

    const ranges = prior.confirmedPaceExclusions ?? emptyRanges;

    const shifted = transform ? ranges.flatMap(range => {
      const start = Math.max(range.start, transform.window?.start ?? -Infinity), end = Math.min(range.end, transform.window?.end ?? Infinity);

      return end > start ? [{ start: shiftRecordingTime(start, transform.shift), end: shiftRecordingTime(end, transform.shift) }] : [];
    }) : ranges;

    const evidence = !transform && +target.startDate === +source.startDate ? prior.calculationEvidence : undefined;
    replace(target, { confirmedPaceExclusions: copyRanges(shifted, recordingTimeline(target)), calculationEvidence: evidence });
  };
}
