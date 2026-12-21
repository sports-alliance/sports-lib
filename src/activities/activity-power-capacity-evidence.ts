import { CapacityFingerprint } from '../events/utilities/capacity-fingerprint';
import { isGeneratedStat } from '../stats/generated-stat-ownership';
import { corroboratedPowerWindow, nativeCurveCalculation } from '../events/utilities/native-power-curve';
import { exactAnchorDecision, validPowerCapacityProof, type ExactShortPowerAnchors } from '../events/utilities/power-capacity-proof';
import { powerIntervals } from '../events/utilities/power-intervals';
import type { NativeMeasurementTiming } from '../events/utilities/native-measurement-timing';
import { hasNativeRecording, isNativeStream } from '../streams/stream-views';
import type { ActivityInterface } from './activity.interface';
import { recordingTimeline, type ActivityRecordingTimeline } from './activity-recording-timeline';
import { activeRecordingSegments, recordingSupportKey } from './active-recording-timeline';
import type { NativeSample, SampleId } from '../streams/native-stream';
import type { RecordingWindow } from '../streams/recording-transform';
import { requireJSONArray, requireJSONRecord, validSampleId } from '../streams/recording-json';
import { journalWeakMap, sharedWeakMap } from '../streams/recording-edits';
import { DataPower } from '../data/data.power';
import { DataPowerCurve, type DataPowerCurvePoint } from '../data/data.power-curve';
import { validRange, validRevision, requireRecordingRevision } from './activity-evidence-validation';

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
}

/** Independent association of a ratio-relevant generated native curve with
 * its exact winning short efforts. This is native recording metadata, not a
 * caller-settable calculation instruction. */
export interface NativePowerCapacityCurveAssociation {
  readonly evidenceVersion: 1;
  readonly policyVersion: 1;
  readonly activityStartDate: number;
  readonly timeline: ActivityRecordingTimeline;
  readonly recordingRevision: number;
  readonly shortAnchors: { readonly energies: readonly [string, string, string]; readonly denominator: string };
  readonly curveFingerprint: string;
  readonly witnessFingerprint?: string;
}

const capacityCurves = sharedWeakMap<ActivityInterface, NativePowerCapacityCurveAssociation>('native-capacity-curve-associations');

export function replaceCapacityCurve(activity: ActivityInterface, value?: NativePowerCapacityCurveAssociation): void {
  if (capacityCurves.get(activity) === value) return;
  journalWeakMap(capacityCurves, activity);

  if (value) capacityCurves.set(activity, value);
  else capacityCurves.delete(activity);
}

function ownedCapacityCurve(activity: ActivityInterface): readonly DataPowerCurvePoint[] | undefined {
  const curve = activity.powerCurve;

  return curve && curve === activity.getStat<DataPowerCurvePoint[]>(DataPowerCurve.type) && isGeneratedStat(activity, DataPowerCurve.type) ? curve.getValue() : undefined;
}

function shortCurveWatts(curve: readonly DataPowerCurvePoint[]): readonly [number, number, number] {
  const powerAt = (duration: number) => curve.find(point => point.duration.getValue() === duration)?.power.getValue() ?? NaN;

  return [powerAt(1), powerAt(2), powerAt(3)];
}

function curveFingerprint(curve: readonly DataPowerCurvePoint[], anchors: ExactShortPowerAnchors, segments: readonly RecordingWindow[]): string {
  const hash = new CapacityFingerprint();

  for (const point of curve) {
    hash.add('duration', point.duration.getValue());
    hash.add('power', point.power.getValue());
  }

  hash.add('active-support', recordingSupportKey(segments));
  hash.add('one-second-denominator', anchors.denominator);

  for (const energy of anchors.energies) hash.add('short-anchor-energy', energy);

  return hash.digest('native-capacity-curve');
}

function witnessFingerprint(witness: NativePowerCapacityWitness): string {
  const hash = new CapacityFingerprint();

  hash.add('revision', witness.recordingRevision);
  hash.add('units', witness.exactSupport?.unitsPerMs);
  hash.add('boundaries', JSON.stringify(witness.exactSupport?.boundaries));

  for (const item of witness.contributions) hash.add('contribution', JSON.stringify(copyProofContribution(item)));

  return hash.digest('native-capacity-witness');
}

function capacityCurveDecision(activity: ActivityInterface, association: NativePowerCapacityCurveAssociation, segments: readonly RecordingWindow[]): boolean | undefined {
  const curve = ownedCapacityCurve(activity), clock = recordingTimeline(activity);
  const timeline = association.timeline;

  if (!curve || association.evidenceVersion !== 1 || association.policyVersion !== 1 || association.activityStartDate !== +activity.startDate || !validRevision(association.recordingRevision) ||
    !timeline || timeline.start !== clock.start || timeline.end !== clock.end || timeline.originFractionMs !== clock.originFractionMs) return undefined;
  const decision = exactAnchorDecision(association.shortAnchors, shortCurveWatts(curve));

  if (decision === undefined || association.curveFingerprint !== curveFingerprint(curve, association.shortAnchors, segments)) return undefined;
  requireRecordingRevision(activity, { type: DataPower.type, revision: association.recordingRevision });

  return decision;
}

/** A current generated curve owns its independent exact ratio association. */
export function nativePowerCapacityCurve(activity: ActivityInterface, segments?: readonly RecordingWindow[]): NativePowerCapacityCurveAssociation | undefined {
  const association = capacityCurves.get(activity);

  if (!association) return undefined;

  try {
    return capacityCurveDecision(activity, association, segments ?? activeRecordingSegments(activity)) !== undefined ? association : undefined;
  } catch {
    return undefined;
  }
}

function freezeCapacityCurve(input: NativePowerCapacityCurveAssociation): NativePowerCapacityCurveAssociation {
  const { evidenceVersion, policyVersion, activityStartDate, timeline, recordingRevision, shortAnchors, curveFingerprint, witnessFingerprint } = input;

  return Object.freeze({ evidenceVersion, policyVersion, activityStartDate, recordingRevision, curveFingerprint, witnessFingerprint,
    timeline: Object.freeze({ start: timeline.start, end: timeline.end, originFractionMs: timeline.originFractionMs }),
    shortAnchors: Object.freeze({ energies: Object.freeze([shortAnchors.energies[0], shortAnchors.energies[1], shortAnchors.energies[2]] as const), denominator: shortAnchors.denominator }) });
}

/** Native hydration verifies exact short energies against Power when present.
 * A summary-only record retains this independent association after selection. */
export function restorePowerCapacityCurve(activity: ActivityInterface, input: NativePowerCapacityCurveAssociation): void {
  requireJSONRecord(input);
  const decision = capacityCurveDecision(activity, input, activeRecordingSegments(activity));

  if (decision === undefined || input.witnessFingerprint !== undefined && (String(input.witnessFingerprint) !== input.witnessFingerprint || !decision)) throw new RangeError('Invalid native power-capacity curve association');
  const stream = activity.getAllStreams().find(item => item.type === DataPower.type);

  if (stream) {
    if (!isNativeStream(stream) || !hasNativeRecording(stream)) throw new RangeError('Native power-capacity curve requires original Power');
    const calculated = nativeCurveCalculation(powerIntervals(activity).timing, [1, 2, 3]).shortAnchors;

    if (!calculated || calculated.denominator !== input.shortAnchors.denominator || calculated.energies.some((energy, index) => energy !== input.shortAnchors.energies[index])) throw new RangeError('Stale native power-capacity short anchors');
  }

  replaceCapacityCurve(activity, freezeCapacityCurve(input));
}

/** Record only ratio-relevant generated native curves. Even a triggering curve
 * with no qualifying witness retains its independently calculated decision. */
export function calculatePowerCapacityWitness(activity: ActivityInterface, timing: NativeMeasurementTiming, curve: readonly DataPowerCurvePoint[],
  shortAnchors?: ExactShortPowerAnchors): NativePowerCapacityWitness | undefined {
  const stream = shortAnchors && activity.getAllStreams().find(item => item.type === DataPower.type);

  if (!shortAnchors || !stream || !isNativeStream(stream) || !hasNativeRecording(stream)) {
    if (capacityCurves.has(activity)) replaceCapacityCurve(activity);

    return undefined;
  }

  const anchors = shortCurveWatts(curve), trigger = exactAnchorDecision(shortAnchors, anchors);

  const association = { evidenceVersion: 1 as const, policyVersion: 1 as const, activityStartDate: +activity.startDate, timeline: recordingTimeline(activity),
    recordingRevision: stream.getRecordingRevision() };

  const window = trigger ? corroboratedPowerWindow(timing, anchors[0]) : undefined;
  const candidate: NativePowerCapacityWitness | undefined = window && { ...association, curve: anchors, durationMs: 1000, ...window };
  const witness = candidate && validPowerCapacityProof(candidate, shortAnchors) ? freezeExactWitness(candidate) : undefined;

  replaceCapacityCurve(activity, freezeCapacityCurve({ ...association, shortAnchors, curveFingerprint: curveFingerprint(curve, shortAnchors, activeRecordingSegments(activity)),
    witnessFingerprint: witness && witnessFingerprint(witness) }));

  return witness;
}

function copyProofContribution(item: PowerWitnessContribution): PowerWitnessContribution {
  const { id, time, watts, origin, sourceId, sensorId, segmentId, sourceRecordId, observationIndex, resolvedTime, curveWatts, start, end } = item;

  return Object.freeze({ id, time, watts, origin, sourceId, sensorId, segmentId, sourceRecordId, observationIndex, resolvedTime, curveWatts, start, end });
}

function freezeExactWitness(witness: NativePowerCapacityWitness): NativePowerCapacityWitness {
  const support = witness.exactSupport!;

  return Object.freeze({ evidenceVersion: witness.evidenceVersion, policyVersion: witness.policyVersion, activityStartDate: witness.activityStartDate,
    timeline: Object.freeze({ start: witness.timeline.start, end: witness.timeline.end, originFractionMs: witness.timeline.originFractionMs }), recordingRevision: witness.recordingRevision,
    curve: Object.freeze([witness.curve[0], witness.curve[1], witness.curve[2]] as const), start: witness.start, durationMs: witness.durationMs,
    contributions: Object.freeze(witness.contributions.map(copyProofContribution)),
    exactSupport: Object.freeze({ unitsPerMs: support.unitsPerMs, boundaries: Object.freeze([...support.boundaries]) }) });
}

function copyExactWitness(activity: ActivityInterface, witness: NativePowerCapacityWitness, association: NativePowerCapacityCurveAssociation): NativePowerCapacityWitness {
  if (!validPowerCapacityProof(witness, association.shortAnchors)) throw new RangeError('Invalid power-capacity proof');
  const copy = freezeExactWitness(witness);
  const stream = activity.getAllStreams().find(item => item.type === DataPower.type);

  if (stream) {
    if (!isNativeStream(stream) || !hasNativeRecording(stream)) throw new RangeError('Power-capacity proof requires original measurements');
    const calculated = corroboratedPowerWindow(powerIntervals(activity).timing, witness.curve[0]);

    if (!calculated || calculated.start !== witness.start || JSON.stringify(calculated.exactSupport) !== JSON.stringify(copy.exactSupport) ||
      JSON.stringify(calculated.contributions.map(copyProofContribution)) !== JSON.stringify(copy.contributions)) throw new RangeError('Power-capacity proof does not match the original winning effort');
  }

  return copy;
}

export function validateWitnessAssociation(activity: ActivityInterface, witness: NativePowerCapacityWitness): NativePowerCapacityCurveAssociation | undefined {
  requireJSONRecord(witness);
  const { evidenceVersion, policyVersion, activityStartDate, recordingRevision, timeline, start, durationMs } = witness;
  const clock = recordingTimeline(activity);
  requireJSONRecord(timeline);
  requireJSONArray(witness.curve, 3);
  requireJSONArray(witness.contributions);
  const end = witness.exactSupport ? witness.contributions[witness.contributions.length - 1]?.end : start + durationMs;

  if (evidenceVersion !== 1 || policyVersion !== 1 || activityStartDate !== +activity.startDate || !validRevision(recordingRevision) ||
    timeline.start !== clock.start || timeline.end !== clock.end || timeline.originFractionMs !== clock.originFractionMs || durationMs !== 1000 ||
    !validRange({ start, end }, clock) || witness.curve.length !== 3 || witness.curve.some(watts => !Number.isFinite(watts) || watts < 0)) throw new RangeError('Invalid or stale power-capacity witness');
  const segments = activeRecordingSegments(activity);

  if (!segments.some(segment => segment.start <= start && segment.end >= end)) throw new RangeError('Power witness crosses a timer pause');

  if (witness.exactSupport !== undefined) {
    const association = nativePowerCapacityCurve(activity, segments);

    if (!association || association.recordingRevision !== recordingRevision || !association.witnessFingerprint || association.witnessFingerprint !== witnessFingerprint(witness) ||
      exactAnchorDecision(association.shortAnchors, witness.curve) !== true) throw new RangeError('Stale power-capacity witness association');

    return association;
  }

  const curves = [activity.powerCurve, activity.getStat<DataPowerCurvePoint[]>(DataPowerCurve.type)].filter(curve => curve !== undefined);

  if (!curves.length || witness.curve.some((watts, index) => curves.some(curve => !curve!.getValue().some(point => point.duration.getValue() === index + 1 && point.power.getValue() === watts)))) throw new RangeError('Invalid or stale power-capacity witness');
  requireRecordingRevision(activity, { type: DataPower.type, revision: recordingRevision });

  return undefined;
}

export function copyWitness(activity: ActivityInterface, witness: NativePowerCapacityWitness): NativePowerCapacityWitness {
  const association = validateWitnessAssociation(activity, witness);

  if (association) return copyExactWitness(activity, witness, association);
  const { evidenceVersion, policyVersion, activityStartDate, recordingRevision, start, durationMs } = witness;
  const clock = recordingTimeline(activity);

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

  if (timing?.discontinuities?.some(range => range.start === range.end ? !range.originalBounds && range.start > start && range.start < start + durationMs : range.start < start + durationMs && range.end > start)) throw new RangeError('Power witness crosses a recording break');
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
