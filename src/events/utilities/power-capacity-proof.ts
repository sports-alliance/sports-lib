import type { NativePowerCapacityWitness, PowerWitnessContribution } from '../../activities/activity-calculation-evidence';
import { compareProducts, exactDecimal } from '../../streams/recording-clock';
import { validSampleId } from '../../streams/recording-json';
import { exactRatioAsNumber } from '../../streams/exact-rational';
import type { SampleId } from '../../streams/native-stream';

/** The existing capacity-only dual ratio trigger. */
export function capacitySpikeAnchors(one: number | undefined, two: number | undefined, three: number | undefined): boolean {
  return one !== undefined && two !== undefined && three !== undefined && Number.isFinite(one) && Number.isFinite(two) && Number.isFinite(three) &&
    one > 0 && two > 0 && three > 0 && compareProducts(one, 5, two, 9) >= 0 && compareProducts(one, 2, three, 5) >= 0;
}

/** Exact winning energies for 1, 2 and 3 seconds, expressed in the same
 * integer time/power unit. The denominator converts the one-second energy to watts. */
export interface ExactShortPowerAnchors {
  readonly energies: readonly [string, string, string];
  readonly denominator: string;
}

export function exactCapacitySpikeAnchors(one: bigint, two: bigint, three: bigint): boolean {
  return one > BigInt(0) && two > BigInt(0) && three > BigInt(0) && one * BigInt(10) >= two * BigInt(9) && one * BigInt(6) >= three * BigInt(5);
}

/** Validate the preserved common unit and its numeric anchor association. */
export function exactAnchorDecision(anchor: ExactShortPowerAnchors, curve: readonly number[]): boolean | undefined {
  if (!anchor || !Array.isArray(anchor.energies) || anchor.energies.length !== 3 || !anchor.energies.every(isUnsignedInteger) || !isUnsignedInteger(anchor.denominator)) return undefined;
  const denominator = BigInt(anchor.denominator), [one, two, three] = anchor.energies.map(value => BigInt(value));

  if (denominator <= BigInt(0) || curve.length !== 3 || [one, two, three].some((energy, index) => exactRatioAsNumber(energy, denominator * BigInt(index + 1)) !== curve[index])) return undefined;

  return exactCapacitySpikeAnchors(one, two, three);
}

export function originalPowerKey(id: SampleId, sourceRecordId?: number): string {
  return sourceRecordId === undefined ? `sample:${JSON.stringify(id)}` : `record:${sourceRecordId}`;
}

export interface PowerProofPiece {
  original: string;
  observationIndex: number;
  watts: bigint;
  work: bigint;
}

export function originalWork(pieces: readonly PowerProofPiece[]): Map<string, bigint> {
  const work = new Map<string, bigint>();

  for (const piece of pieces) work.set(piece.original, (work.get(piece.original) ?? BigInt(0)) + piece.work);

  return work;
}

/** Both inclusive tests use the same exact power and time units. */
export function corroboratedPower(pieces: readonly PowerProofPiece[], energy: bigint): boolean {
  if (energy <= BigInt(0)) return false;
  let peak = BigInt(0);

  for (const piece of pieces) if (piece.watts > peak) peak = piece.watts;

  if ([...originalWork(pieces).values()].some(work => work * BigInt(3) > energy * BigInt(2))) return false;

  return pieces.some((piece, index) => {
    const next = pieces[index + 1];

    return next && piece.original !== next.original && Math.abs(next.observationIndex - piece.observationIndex) === 1 &&
      (piece.watts === peak && next.watts * BigInt(3) >= peak * BigInt(2) || next.watts === peak && piece.watts * BigInt(3) >= peak * BigInt(2));
  });
}

/** Validate the self-contained proof before allowing a summary-only witness to
 * affect capacity fitting. Underlying recordings, when present, are checked
 * against the native winning-window calculation by the activity. */
export function validPowerCapacityProof(witness: NativePowerCapacityWitness, anchors?: ExactShortPowerAnchors): boolean {
  const support = witness?.exactSupport;
  const trigger = anchors ? exactAnchorDecision(anchors, witness.curve) : capacitySpikeAnchors(witness?.curve?.[0], witness?.curve?.[1], witness?.curve?.[2]);

  if (!support || witness.evidenceVersion !== 1 || witness.policyVersion !== 1 || witness.durationMs !== 1000 ||
    !Array.isArray(witness.curve) || witness.curve.length !== 3 || !trigger ||
    !Number.isSafeInteger(witness.activityStartDate) || !Number.isSafeInteger(witness.recordingRevision) || witness.recordingRevision < 0 ||
    !witness.timeline || !Number.isFinite(witness.timeline.start) || !Number.isFinite(witness.timeline.end) ||
    witness.timeline.start < 0 || witness.timeline.end < witness.timeline.start || !Number.isFinite(witness.timeline.originFractionMs) ||
    witness.timeline.originFractionMs < 0 || witness.timeline.originFractionMs >= 1 || !isUnsignedInteger(support.unitsPerMs) ||
    !Array.isArray(support.boundaries) || !Array.isArray(witness.contributions) || support.boundaries.length !== witness.contributions.length + 1 ||
    !witness.contributions.length || !support.boundaries.every(isUnsignedInteger)) return false;
  const units = BigInt(support.unitsPerMs), ticks = support.boundaries.map(value => BigInt(value));
  const duration = BigInt(1000) * units;

  if (units <= BigInt(0) || ticks[ticks.length - 1] - ticks[0] !== duration || exactRatioAsNumber(ticks[0], units) !== witness.start ||
    witness.start < witness.timeline.start || exactRatioAsNumber(ticks[ticks.length - 1], units) > witness.timeline.end) return false;

  const decimals = witness.contributions.map(piece => {
    if (!piece || !Number.isFinite(piece.watts) || piece.watts < 0 || piece.curveWatts !== undefined && piece.curveWatts !== 0) return undefined;

    return exactDecimal(piece.curveWatts ?? piece.watts);
  });

  if (decimals.some(value => value === undefined)) return false;
  const scale = decimals.reduce((maximum, value) => Math.max(maximum, value!.scale), 0);
  const pieces: PowerProofPiece[] = [];
  const seen = new Map<SampleId, PowerWitnessContribution>();
  const locations = new Map<number, number>();
  const indexes = new Map<number, SampleId>();
  let energy = BigInt(0);

  for (const [index, piece] of witness.contributions.entries()) {
    if (!validSampleId(piece.id) || !Number.isFinite(piece.time) || piece.origin !== 'recorded' ||
      piece.sourceId !== undefined && String(piece.sourceId) !== piece.sourceId || piece.sensorId !== undefined && String(piece.sensorId) !== piece.sensorId ||
      piece.segmentId !== undefined && !validSampleId(piece.segmentId) || piece.segmentId !== witness.contributions[0].segmentId ||
      piece.sourceRecordId !== undefined && (!Number.isSafeInteger(piece.sourceRecordId) || piece.sourceRecordId < 0) ||
      piece.curveWatts !== undefined && piece.curveWatts !== 0 || !Number.isSafeInteger(piece.observationIndex) || piece.observationIndex! < 0 ||
      !Number.isFinite(piece.resolvedTime ?? piece.time) || ticks[index + 1] <= ticks[index] ||
      piece.start !== exactRatioAsNumber(ticks[index], units) || piece.end !== exactRatioAsNumber(ticks[index + 1], units)) return false;
    const prior = seen.get(piece.id), resolved = piece.resolvedTime ?? piece.time;
    const location = locations.get(resolved), owner = indexes.get(piece.observationIndex!);

    if (owner !== undefined && owner !== piece.id || location !== undefined && location !== piece.observationIndex || prior && (prior.observationIndex !== piece.observationIndex ||
      prior.time !== piece.time || prior.resolvedTime !== piece.resolvedTime || prior.watts !== piece.watts || prior.sourceRecordId !== piece.sourceRecordId ||
      prior.curveWatts !== piece.curveWatts || prior.sourceId !== piece.sourceId || prior.sensorId !== piece.sensorId)) return false;
    seen.set(piece.id, piece);
    locations.set(resolved, piece.observationIndex!);
    indexes.set(piece.observationIndex!, piece.id);
    const decimal = decimals[index]!;
    const watts = decimal.coefficient * BigInt(`1${'0'.repeat(scale - decimal.scale)}`), work = (ticks[index + 1] - ticks[index]) * watts;
    energy += work;
    pieces.push({ original: originalPowerKey(piece.id, piece.sourceRecordId), observationIndex: piece.observationIndex!, watts, work });
  }

  const ordered = [...seen.values()].sort((left, right) => left.observationIndex! - right.observationIndex!);

  if (ordered.some((piece, index) => index > 0 && (piece.resolvedTime ?? piece.time) <= (ordered[index - 1].resolvedTime ?? ordered[index - 1].time))) return false;

  const denominator = duration * BigInt(`1${'0'.repeat(scale)}`);
  const winningEnergy = anchors ? energy * BigInt(anchors.denominator) === BigInt(anchors.energies[0]) * denominator : exactRatioAsNumber(energy, denominator) === witness.curve[0];

  return winningEnergy && corroboratedPower(pieces, energy);
}

function isUnsignedInteger(value: unknown): value is string {
  return String(value) === value && value.length <= 2048 && /^(0|[1-9][0-9]*)$/.test(value);
}
