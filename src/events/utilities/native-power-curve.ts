import { acquisitionTimeAt, acquisitionZeroPosition, exactDecimal, scaledExactDecimal as scaled, type ExactDecimal } from '../../streams/recording-clock';
import type { NativeSample, NativeTimingEvidence } from '../../streams/native-stream';
import { exactRatioAsNumber } from '../../streams/exact-rational';
import type { NativeMeasurementInterval, NativeMeasurementTiming } from './native-measurement-timing';
import { ordinaryDurationOwners } from './native-measurement-support';
import type { NativePowerCapacityWitness, PowerWitnessContribution } from '../../activities/activity-calculation-evidence';
import { capacitySpikeAnchors, exactCapacitySpikeAnchors, corroboratedPower, originalPowerKey, originalWork, type ExactShortPowerAnchors, type PowerProofPiece } from './power-capacity-proof';

/** An original identity can occupy several calculation pieces, but those pieces
 * never establish additional independent observations. */
function sameOriginal(left: NativeSample, right: NativeSample): boolean {
  const record = left.evidence?.sourceRecordId;

  return left.id === right.id || record !== undefined && record === right.evidence?.sourceRecordId;
}

/** Independent original acquisition period before any subdivision. Repeated
 * pieces of one measurement identity do not increase its nominal rate. */
function originalAtLeastOneHertz(intervals: readonly NativeMeasurementInterval[], first: number, last: number, clock?: NativeTimingEvidence['acquisitionClock']): boolean {
  if (last - first === 1) return intervals[first].periodMs <= 1000;
  const ids = new Set<NativeSample['id']>();
  const verified = clock?.verified ? clock : undefined;
  const numerator = verified && exactDecimal(verified.periodNumeratorMs);
  const denominator = verified?.periodDenominator ?? 1;
  const verifiedPeriod = verified && verified.periodNumeratorMs / denominator;
  let ticks = 0, scale = Math.max(0, numerator?.scale ?? 0);
  const decimals: ExactDecimal[] = [];

  for (let index = first; index < last; index++) {
    const interval = intervals[index];

    if (ids.has(interval.sample.id)) continue;
    ids.add(interval.sample.id);

    if (interval.periodMs === verifiedPeriod) ticks++;
    else {
      const period = exactDecimal(interval.periodMs);
      decimals.push(period);
      scale = Math.max(scale, period.scale);
    }
  }

  const factor = BigInt(denominator);
  const exact = decimals.reduce((sum, period) => sum + scaled(period, scale) * factor, numerator ? scaled(numerator, scale) * BigInt(ticks) : BigInt(0));

  return exact <= BigInt(1000) * BigInt(`1${'0'.repeat(scale)}`) * factor;
}

function originalReading(sample: NativeSample): boolean {
  return (sample.origin === 'recorded' || sample.origin === 'unknown' || sample.origin === 'edited') && !sample.evidence?.timestampEdited;
}

/** Curve-only safeguard B. Group the original positive island before checking
 * its neighbouring eligible zero observations. Subdivisions are not readings. */
export function curvePowerValues(timing: NativeMeasurementTiming): number[] {
  const intervals = timing.intervals;
  const watts = intervals.map(interval => interval.sample.value!);

  const uncertain = timing.issues.filter(issue => ['missing', 'invalid', 'unresolved-timing', 'source-conflict', 'overlap', 'insufficient-context', 'discontinuity'].includes(issue.kind))
    .sort((left, right) => left.start - right.start);

  let ownerIndexes: Map<NativeSample['id'], number> | undefined;
  let issueIndex = 0;

  for (let first = 0; first < intervals.length;) {
    if (watts[first] <= 0) {
      first++;
      continue;
    }

    const entry = intervals[first];
    let last = first + 1;

    while (last < intervals.length && intervals[last].run === entry.run && watts[last] > 0) last++;
    const left = intervals[first - 1], right = intervals[last];

    if (!left || !right || left.run !== entry.run || right.run !== entry.run || watts[first - 1] !== 0 || watts[last] !== 0 ||
      !originalReading(entry.sample) ||
      !originalReading(left.sample) || !originalReading(right.sample) || sameOriginal(left.sample, entry.sample) ||
      sameOriginal(right.sample, entry.sample) || sameOriginal(left.sample, right.sample)) {
      first = last;
      continue;
    }

    let singleOriginal = true;

    for (let member = first; member < last; member++) {
      const interval = intervals[member];

      if (!sameOriginal(entry.sample, interval.sample) || !originalReading(interval.sample) || watts[member] !== watts[first]) singleOriginal = false;
    }

    let leftFirst = first - 1, rightEnd = last + 1;

    while (leftFirst > 0 && intervals[leftFirst - 1].run === entry.run && watts[leftFirst - 1] === 0 && sameOriginal(left.sample, intervals[leftFirst - 1].sample)) leftFirst--;

    while (rightEnd < intervals.length && intervals[rightEnd].run === entry.run && watts[rightEnd] === 0 && sameOriginal(right.sample, intervals[rightEnd].sample)) rightEnd++;

    const clock = timing.sourceTiming?.acquisitionClock;

    if (!singleOriginal || !originalAtLeastOneHertz(intervals, leftFirst, first, clock) || !originalAtLeastOneHertz(intervals, first, last, clock) || !originalAtLeastOneHertz(intervals, last, rightEnd, clock)) {
      first = last;
      continue;
    }

    while (issueIndex < uncertain.length && uncertain[issueIndex].end <= intervals[leftFirst].start) issueIndex++;
    ownerIndexes ??= new Map(ordinaryDurationOwners(timing.observations, point => point.sample.validity).map((point, index) => [point.sample.id, index]));
    const firstOwner = ownerIndexes.get(entry.sample.id), lastOwner = ownerIndexes.get(intervals[last - 1].sample.id);

    if (firstOwner !== undefined && lastOwner !== undefined && ownerIndexes.get(left.sample.id) === firstOwner - 1 &&
      ownerIndexes.get(right.sample.id) === lastOwner + 1 && !(uncertain[issueIndex] && uncertain[issueIndex].start < intervals[rightEnd - 1].end))
      watts.fill(0, first, last);
    first = last;
  }

  return watts;
}

interface RawRun {
  firstIndex: number;
  times: number[];
  watts: number[];
}

/** Coalesce equal adjacent values for the ordinary curve only. Original timing
 * intervals remain intact for independent-observation corroboration. */
function curveRuns(timing: NativeMeasurementTiming, watts: readonly number[], coalesce = true): RawRun[] {
  const runs: RawRun[] = [];
  let previousRun = -1;

  for (const [index, interval] of timing.intervals.entries()) {
    const value = watts[index];
    let run = runs[runs.length - 1];

    if (!run || previousRun !== interval.run || run.times[run.times.length - 1] !== interval.start) {
      run = { firstIndex: index, times: [interval.start, interval.end], watts: [value] };
      runs.push(run);
    } else if (coalesce && run.watts[run.watts.length - 1] === value) run.times[run.times.length - 1] = interval.end;
    else {
      run.times.push(interval.end);
      run.watts.push(value);
    }

    previousRun = interval.run;
  }

  return runs;
}

type ExactNumber = number | bigint;

interface Arithmetic<T extends ExactNumber> {
  zero: T;
  add: (left: T, right: T) => T;
  subtract: (left: T, right: T) => T;
  multiply: (left: T, right: T) => T;
  integer: (value: number) => T;
}

const numbers: Arithmetic<number> = { zero: 0, add: (a, b) => a + b, subtract: (a, b) => a - b, multiply: (a, b) => a * b, integer: value => value };
const integers: Arithmetic<bigint> = { zero: BigInt(0), add: (a, b) => a + b, subtract: (a, b) => a - b, multiply: (a, b) => a * b, integer: value => BigInt(value) };

interface ExactRun<T extends ExactNumber> {
  times: readonly T[];
  watts: readonly T[];
  cumulative: readonly T[];
}

function cumulativeRun<T extends ExactNumber>(times: readonly T[], watts: readonly T[], math: Arithmetic<T>): ExactRun<T> {
  const cumulative = [math.zero];

  for (let index = 0; index < watts.length; index++) cumulative.push(math.add(cumulative[index], math.multiply(watts[index], math.subtract(times[index + 1], times[index]))));

  return { times, watts, cumulative };
}

function integralAt<T extends ExactNumber>(run: ExactRun<T>, index: number, time: T, math: Arithmetic<T>): T {
  return index === run.watts.length ? run.cumulative[index] : math.add(run.cumulative[index], math.multiply(run.watts[index], math.subtract(time, run.times[index])));
}

/** Moving-window energy is linear between a left-edge or right-edge boundary.
 * Merge both ordered boundary sequences and advance the two integral cursors. */
function scanRun<T extends ExactNumber>(run: ExactRun<T>, duration: T, math: Arithmetic<T>, visit: (start: T, energy: T) => boolean | void): void {
  const { times } = run;
  const start = times[0], last = math.subtract(times[times.length - 1], duration);

  if (last < start) return;
  let leftBoundary = 0, rightBoundary = 0, left = 0, right = 0;

  while (rightBoundary < times.length && math.subtract(times[rightBoundary], duration) < start) rightBoundary++;

  while (leftBoundary < times.length || rightBoundary < times.length) {
    const a = times[leftBoundary];
    const b = rightBoundary < times.length ? math.subtract(times[rightBoundary], duration) : undefined;
    const candidate = a === undefined || b !== undefined && b < a ? b! : a;

    if (candidate > last) break;
    const end = math.add(candidate, duration);

    while (left + 1 < times.length && times[left + 1] <= candidate) left++;

    while (right + 1 < times.length && times[right + 1] <= end) right++;

    if (visit(candidate, math.subtract(integralAt(run, right, end, math), integralAt(run, left, candidate, math)))) return;

    if (a === candidate) leftBoundary++;

    if (b === candidate) rightBoundary++;
  }
}

interface ExactWinner<T extends ExactNumber> { best?: { start: T; energy: T } }

export interface NativeCurveEffort {
  durationSeconds: number;
  start: number;
  powerWatts: number;
  estimatedFtpWatts?: number;
}

function roundFtpRatio(numerator: bigint, denominator: bigint): number {
  const scaledPower = numerator * BigInt(19), scaledDuration = denominator * BigInt(20);

  return Number((scaledPower * BigInt(2) + scaledDuration) / (scaledDuration * BigInt(2)));
}

/** An independent stored curve point has no source integral; retain its actual
 * decimal watts for the same inclusive 95% FTP rounding policy. */
export function estimatedFtpFromValue(watts: number): number {
  const power = exactDecimal(watts), scale = Math.max(0, power.scale);

  return roundFtpRatio(scaled(power, scale), BigInt(`1${'0'.repeat(scale)}`));
}

/** All effort comparisons use exact integer energy in a common time/power
 * scale. Ordinary integer clocks stay on the safe Number fast path. */
interface NativeCurveCalculation {
  efforts: NativeCurveEffort[];
  shortAnchors?: ExactShortPowerAnchors;
}

function efforts<T extends ExactNumber>(runs: readonly ExactRun<T>[], durations: readonly number[], math: Arithmetic<T>, timeFactor: T,
  powerScale: number): NativeCurveCalculation {
  const result: NativeCurveEffort[] = [];
  const anchorEnergies: bigint[] = [], anchorWatts: number[] = [];

  for (const durationSeconds of durations) {
    if (!Number.isSafeInteger(durationSeconds) || durationSeconds <= 0) continue;
    const duration = math.multiply(math.multiply(math.integer(durationSeconds), math.integer(1000)), timeFactor);
    const winner: ExactWinner<T> = {};

    for (const run of runs) scanRun(run, duration, math, (start, energy) => {
      if (!winner.best || energy > winner.best.energy) winner.best = { start, energy };
    });

    const best = winner.best;

    if (best) {
      const energy = BigInt(best.energy), denominator = BigInt(duration) * BigInt(`1${'0'.repeat(powerScale)}`);
      const effort: NativeCurveEffort = { durationSeconds, start: exactRatioAsNumber(BigInt(best.start), BigInt(timeFactor)), powerWatts: exactRatioAsNumber(energy, denominator) };

      if (durationSeconds === 1200 && energy > BigInt(0)) effort.estimatedFtpWatts = roundFtpRatio(energy, denominator);
      result.push(effort);

      if (durationSeconds <= 3) {
        anchorEnergies[durationSeconds - 1] = energy;
        anchorWatts[durationSeconds - 1] = effort.powerWatts;
      }
    }
  }

  const [one, two, three] = anchorEnergies;

  if (one !== undefined && two !== undefined && three !== undefined && (exactCapacitySpikeAnchors(one, two, three) || capacitySpikeAnchors(anchorWatts[0], anchorWatts[1], anchorWatts[2]))) {
    const denominator = BigInt(timeFactor) * BigInt(1000) * BigInt(`1${'0'.repeat(powerScale)}`);

    return { efforts: result, shortAnchors: { energies: [one.toString(), two.toString(), three.toString()], denominator: denominator.toString() } };
  }

  return { efforts: result };
}

export function nativeCurveEfforts(timing: NativeMeasurementTiming, durations: readonly number[]): NativeCurveEffort[] {
  return nativeCurveCalculation(timing, durations).efforts;
}

export function nativeCurveCalculation(timing: NativeMeasurementTiming, durations: readonly number[]): NativeCurveCalculation {
  const runs = curveRuns(timing, curvePowerValues(timing));

  if (runs.every(run => run.times.every(Number.isSafeInteger) && run.watts.every(Number.isSafeInteger))) {
    const regular = runs.map(run => cumulativeRun(run.times, run.watts, numbers));

    if (regular.every(run => Number.isSafeInteger(run.cumulative[run.cumulative.length - 1]))) return efforts(regular, durations, numbers, 1, 0);
  }

  const { exact, timeFactor, powerScale } = exactCurveRuns(timing, runs);
  const safe = BigInt(Number.MAX_SAFE_INTEGER);

  // Rational clocks such as 6 Hz usually have small exact integer ticks after
  // scaling. Use the same safe Number scan when the entire integral fits.
  if (timeFactor <= safe && exact.every(run => run.times.every(time => time >= -safe && time <= safe) && run.watts.every(watt => watt <= safe) && run.cumulative[run.cumulative.length - 1] <= safe)) {
    const compact = exact.map(run => ({ times: run.times.map(Number), watts: run.watts.map(Number), cumulative: run.cumulative.map(Number) }));

    return efforts(compact, durations, numbers, Number(timeFactor), powerScale);
  }

  return efforts(exact, durations, integers, timeFactor, powerScale);
}

function exactCurveRuns(timing: NativeMeasurementTiming, runs: readonly RawRun[]) {
  const clock = timing.sourceTiming?.acquisitionClock;
  const verified = clock?.verified ? clock : undefined;
  const denominator = verified?.periodDenominator ?? 1;
  const denominatorTicks = BigInt(denominator);
  const zeroPosition = verified && acquisitionZeroPosition(verified);
  const offset = verified && zeroPosition === undefined ? exactDecimal(verified.startOffsetMs) : undefined, numerator = verified && exactDecimal(verified.periodNumeratorMs);

  const positionAt = (time: number): number | undefined => {
    if (!verified) return undefined;
    const position = Math.round((time - verified.startOffsetMs) * denominator / verified.periodNumeratorMs);

    return Number.isSafeInteger(position) && acquisitionTimeAt(verified, position) === time ? position : undefined;
  };

  const decimals = runs.map(run => ({ times: run.times.map(time => ({ decimal: exactDecimal(time), position: positionAt(time) })), watts: run.watts.map(exactDecimal) }));
  let timeScale = Math.max(0, offset?.scale ?? 0, numerator?.scale ?? 0), powerScale = 0;

  for (const run of decimals) {
    for (const time of run.times) if (time.position === undefined) timeScale = Math.max(timeScale, time.decimal.scale);

    for (const watt of run.watts) powerScale = Math.max(powerScale, watt.scale);
  }

  // A verified rational acquisition position keeps its actual rational time.
  // Other boundaries (including located pauses and explicit intervals) retain
  // their decimal recording-clock positions in the same integer unit.
  const clockStep = numerator && scaled(numerator, timeScale);
  const clockStart = zeroPosition !== undefined && clockStep !== undefined ? -clockStep * BigInt(zeroPosition) : offset && scaled(offset, timeScale) * denominatorTicks;

  const exact = decimals.map((run, index) => ({ ...cumulativeRun(run.times.map(time => time.position !== undefined && clockStart !== undefined && clockStep !== undefined ?
    clockStart + clockStep * BigInt(time.position) : scaled(time.decimal, timeScale) * denominatorTicks),
  run.watts.map(watt => scaled(watt, powerScale)), integers), firstIndex: runs[index].firstIndex }));

  const timeFactor = BigInt(`1${'0'.repeat(timeScale)}`) * denominatorTicks;

  return { exact, timeFactor, powerScale };
}

interface WitnessPiece extends PowerProofPiece {
  interval: NativeMeasurementInterval;
  start: bigint;
  end: bigint;
  resolvedTime: number;
}

type WitnessWindow = Pick<NativePowerCapacityWitness, 'start' | 'contributions' | 'exactSupport'>;

interface WitnessOwner { index: number; time: number; independent: boolean }

function witnessOwners(timing: NativeMeasurementTiming): Map<NativeSample['id'], WitnessOwner> {
  const positions = new Map<number | string, number>();
  const conflicts = new Set<number | string>();
  const verified = timing.sourceTiming?.acquisitionClock?.verified;

  const positionKey = (sample: NativeSample) => {
    const position = sample.evidence?.acquisitionPosition;

    return position === undefined ? undefined : verified ? position : JSON.stringify([sample.evidence?.sourceId, sample.evidence?.segmentId, position]);
  };

  for (const point of timing.observations) {
    const key = positionKey(point.sample);

    if (key === undefined) continue;

    if (verified && point.position !== point.sample.evidence?.acquisitionPosition) conflicts.add(key);

    const previous = positions.get(key);

    if (previous !== undefined && point.time !== previous) conflicts.add(key);
    else positions.set(key, point.time);
  }

  return new Map(ordinaryDurationOwners(timing.observations, point => point.sample.validity).map((point, index) =>
    [point.sample.id, { index, time: point.time, independent: !conflicts.has(positionKey(point.sample) ?? -1) }]));
}

/** Inspect just the original intervals touching a candidate winning second. */
function witnessPieces(run: ExactRun<bigint> & { firstIndex: number }, timing: NativeMeasurementTiming, owners: ReadonlyMap<NativeSample['id'], WitnessOwner>,
  start: bigint, duration: bigint, denominator: bigint): WitnessPiece[] {
  const end = start + duration * denominator;
  let first = 0, last = run.watts.length;

  while (first < last) {
    const middle = Math.floor((first + last) / 2);

    if (run.times[middle + 1] * denominator <= start) first = middle + 1;
    else last = middle;
  }

  const pieces: WitnessPiece[] = [];

  for (let index = first; index < run.watts.length && run.times[index] * denominator < end; index++) {
    const interval = timing.intervals[run.firstIndex + index], sample = interval.sample;
    const left = run.times[index] * denominator, right = run.times[index + 1] * denominator;
    const clippedStart = left < start ? start : left, clippedEnd = right > end ? end : right;
    const owner = owners.get(sample.id);

    if (!owner?.independent || sample.origin !== 'recorded' || sample.evidence?.timestampEdited) return [];
    pieces.push({ interval, start: clippedStart, end: clippedEnd, observationIndex: owner.index, resolvedTime: owner.time, original: originalPowerKey(sample.id, sample.evidence?.sourceRecordId),
      watts: run.watts[index], work: (clippedEnd - clippedStart) * run.watts[index] });
  }

  return pieces;
}

interface Fraction { numerator: bigint; denominator: bigint }

const fractionLess = (left: Fraction, right: Fraction) => left.numerator * right.denominator < right.numerator * left.denominator;

/** Between consecutive equal winning boundaries all work shares are affine.
 * Intersect the two-thirds inequalities and pick the midpoint of the feasible
 * range. Every strictly interior placement has the same contributing set. */
function interiorPlacement(left: readonly WitnessPiece[], right: readonly WitnessPiece[], energy: bigint): Fraction | undefined {
  if (!left.length || !right.length) return undefined;
  const first = originalWork(left), last = originalWork(right);
  let lower: Fraction = { numerator: BigInt(0), denominator: BigInt(1) }, upper: Fraction = { numerator: BigInt(1), denominator: BigInt(1) };

  for (const original of new Set([...first.keys(), ...last.keys()])) {
    const a = BigInt(3) * (first.get(original) ?? BigInt(0)) - BigInt(2) * energy;
    const b = BigInt(3) * (last.get(original) ?? BigInt(0)) - BigInt(2) * energy;

    if (a > BigInt(0) && b > BigInt(0)) return undefined;

    if (a > BigInt(0)) {
      const limit = { numerator: a, denominator: a - b };

      if (fractionLess(lower, limit)) lower = limit;
    } else if (b > BigInt(0)) {
      const limit = { numerator: -a, denominator: b - a };

      if (fractionLess(limit, upper)) upper = limit;
    }
  }

  if (fractionLess(upper, lower)) return undefined;
  const numerator = lower.numerator * upper.denominator + upper.numerator * lower.denominator;
  const denominator = BigInt(2) * lower.denominator * upper.denominator;

  return numerator > BigInt(0) && numerator < denominator ? { numerator, denominator } : undefined;
}

function witnessWindow(pieces: readonly WitnessPiece[], energy: bigint, unitsPerMs: bigint): WitnessWindow | undefined {
  if (!pieces.length || !corroboratedPower(pieces, energy) || pieces.some(piece => piece.interval.sample.evidence?.segmentId !== pieces[0].interval.sample.evidence?.segmentId)) return undefined;

  const contributions: PowerWitnessContribution[] = pieces.map(piece => {
    const { id, time, value, evidence } = piece.interval.sample;

    return { id, time, watts: value!, origin: 'recorded', sourceId: evidence?.sourceId, sensorId: evidence?.sensorId, segmentId: evidence?.segmentId,
      sourceRecordId: evidence?.sourceRecordId, observationIndex: piece.observationIndex, resolvedTime: piece.resolvedTime === time ? undefined : piece.resolvedTime, curveWatts: value! > 0 && piece.watts === BigInt(0) ? 0 : undefined,
      start: exactRatioAsNumber(piece.start, unitsPerMs), end: exactRatioAsNumber(piece.end, unitsPerMs) };
  });

  const boundaries = [pieces[0].start.toString(), ...pieces.map(piece => piece.end.toString())];

  return { start: contributions[0].start, contributions, exactSupport: { unitsPerMs: unitsPerMs.toString(), boundaries } };
}

/** O11 searches exact global winners only. All boundary winners take precedence
 * over an eligible interior placement. No dense clock or rounded ties. */
export function corroboratedPowerWindow(timing: NativeMeasurementTiming, expectedWatts?: number): WitnessWindow | undefined {
  const { exact, timeFactor, powerScale } = exactCurveRuns(timing, curveRuns(timing, curvePowerValues(timing), false));
  const duration = timeFactor * BigInt(1000);
  let best = BigInt(0);

  for (const run of exact) scanRun(run, duration, integers, (_start, energy) => {
    if (energy > best) best = energy;
  });

  if (best <= BigInt(0) || expectedWatts !== undefined && exactRatioAsNumber(best, duration * BigInt(`1${'0'.repeat(powerScale)}`)) !== expectedWatts) return undefined;
  const owners = witnessOwners(timing);
  let witness: WitnessWindow | undefined;

  for (const run of exact) {
    scanRun(run, duration, integers, (start, energy) => {
      if (energy === best) witness = witnessWindow(witnessPieces(run, timing, owners, start, duration, BigInt(1)), best, timeFactor);

      return !!witness;
    });

    if (witness) return witness;
  }

  for (const run of exact) {
    let previous: bigint | undefined;
    scanRun(run, duration, integers, (start, energy) => {
      if (energy !== best) previous = undefined;
      else {
        if (previous !== undefined) {
          const left = witnessPieces(run, timing, owners, previous, duration, BigInt(1));
          const right = witnessPieces(run, timing, owners, start, duration, BigInt(1));
          const placement = interiorPlacement(left, right, best);

          if (placement) {
            const { numerator, denominator } = placement;
            const candidate = previous * denominator + (start - previous) * numerator;
            const pieces = witnessPieces(run, timing, owners, candidate, duration, denominator);
            witness = witnessWindow(pieces, best * denominator, timeFactor * denominator);
          }
        }

        previous = start;
      }

      return !!witness;
    });

    if (witness) return witness;
  }

  return undefined;
}
