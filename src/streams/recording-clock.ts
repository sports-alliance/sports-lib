import type { NativeSample, NativeTimingEvidence, SampleEvidence } from './native-stream';
import { exactRatioAsNumber } from './exact-rational';

/** Supported native recording size and maximum single lifecycle shift. */
export const MAX_JSON_STREAM_VALUES = 10_000_000;

export function validRecordingShift(shift: number): boolean {
  return Number.isFinite(shift) && Math.abs(shift) <= MAX_JSON_STREAM_VALUES * 1000;
}

/** Rebase finite decimal millisecond offsets on the existing Number clock.
 * Integer clocks use ordinary addition. When a timestamp is immediately beside
 * a shorter decimal representation, carry that representable difference through
 * the shift so rounding the decimal sum cannot collapse the two positions. */
export function shiftRecordingTime(time: number, shift: number): number {
  const ordinary = time + shift;

  if (!Number.isFinite(time) || !Number.isFinite(shift) || ordinary === 0 || time === 0 || shift === 0 || Number.isInteger(time) && Number.isInteger(shift))
    return ordinary;
  const left = decimalAnchor(time), right = decimalAnchor(shift);
  const residual = (time - left) + (shift - right);
  const result = decimalSum(left, right) + residual;

  // Cancellation cannot change the side of zero established by the actual
  // represented inputs. Close opposite operands on the same anchor subtract
  // exactly, including their representable residuals.
  return Math.sign(result) === Math.sign(ordinary) ? result : ordinary;
}

function decimalAnchor(time: number): number {
  // Binary64 guarantees 15 significant decimal digits; a neighboring finer
  // representable position must retain its actual difference from that anchor.
  const anchor = Number(time.toPrecision(15));

  return Math.abs(time - anchor) <= Number.EPSILON * Math.abs(time) ? anchor : time;
}

interface DecimalParts { coefficient: string; scale: number }

export interface ExactDecimal { coefficient: bigint; scale: number }

/** Project an exact decimal once into the native Number representation. */
export function decimalNumber(value: ExactDecimal): number {
  return Number(`${value.coefficient}e${-value.scale}`);
}

function decimalParts(value: number): DecimalParts {
  const text = String(value);
  const exponentIndex = text.indexOf('e');
  const mantissa = exponentIndex === -1 ? text : text.slice(0, exponentIndex);
  const point = mantissa.indexOf('.');
  const decimals = point === -1 ? 0 : mantissa.length - point - 1;
  const exponent = exponentIndex === -1 ? 0 : Number(text.slice(exponentIndex + 1));

  return { coefficient: point === -1 ? mantissa : mantissa.replace('.', ''), scale: decimals - exponent };
}

/** Internal decimal arithmetic shared by lifecycle shifts and RR batch ordering. */
export function exactDecimal(value: number): ExactDecimal {
  if (Number.isSafeInteger(value)) return { coefficient: BigInt(value), scale: 0 };
  const { coefficient, scale } = decimalParts(value);

  return { coefficient: BigInt(coefficient), scale };
}

export function addExact(left: ExactDecimal, right: ExactDecimal): ExactDecimal {
  const scale = Math.max(left.scale, right.scale);

  if (left.scale === right.scale) return { coefficient: left.coefficient + right.coefficient, scale };

  return { coefficient: scaledExactDecimal(left, scale) + scaledExactDecimal(right, scale), scale };
}

/** A measured span subtracts the represented endpoints before any projection.
 * Lifecycle shifts keep their separate representable-residual behavior. */
export function exactRecordingDifference(start: number, end: number): ExactDecimal {
  const difference = end - start;

  if (Number.isSafeInteger(start) && Number.isSafeInteger(end) && Number.isSafeInteger(difference)) return { coefficient: BigInt(difference), scale: 0 };
  const from = exactDecimal(start), to = exactDecimal(end);

  return addExact(to, { coefficient: -from.coefficient, scale: from.scale });
}

export function recordingTimeDifference(start: number, end: number): number {
  const ordinary = end - start;

  if (!Number.isFinite(ordinary) || start === end || start === 0 || end === 0 || Number.isSafeInteger(start) && Number.isSafeInteger(end)) return ordinary;

  return decimalSum(end, -start);
}

function decimalSum(time: number, shift: number): number {
  const left = decimalParts(time), right = decimalParts(shift);
  const scale = Math.max(left.scale, right.scale);
  const a = Number(left.coefficient) * 10 ** (scale - left.scale), b = Number(right.coefficient) * 10 ** (scale - right.scale);

  if (Number.isSafeInteger(a) && Number.isSafeInteger(b) && Number.isSafeInteger(a + b)) return Number(`${a + b}e${-scale}`);
  const exact = addExact({ coefficient: BigInt(left.coefficient), scale: left.scale }, { coefficient: BigInt(right.coefficient), scale: right.scale });

  return Number(`${exact.coefficient}e${-exact.scale}`);
}

/** Convert a decimal recording offset to seconds with one final rounding. */
export function secondsFromMilliseconds(milliseconds: number): number {
  if (!Number.isFinite(milliseconds) || Number.isInteger(milliseconds)) return milliseconds / 1000;
  const { coefficient, scale } = exactDecimal(milliseconds);

  return Number(`${coefficient}e${-scale - 3}`);
}

/** Convert a decimal duration in seconds back to the recording's millisecond unit. */
export function millisecondsFromSeconds(seconds: number): number {
  if (!Number.isFinite(seconds) || Number.isInteger(seconds)) return seconds * 1000;
  const { coefficient, scale } = exactDecimal(seconds);

  return Number(`${coefficient}e${3 - scale}`);
}

/** Compare a verified rational clock against the actual represented zero.
 * When a shifted clock projects exactly to zero, subsequent positions must
 * use that rational anchor rather than adding rounded period multiples. */
export function acquisitionZeroPosition(clock: NonNullable<NativeTimingEvidence['acquisitionClock']>): number | undefined {
  const position = Math.round(-clock.startOffsetMs * clock.periodDenominator / clock.periodNumeratorMs);

  return Number.isSafeInteger(position) && clock.startOffsetMs === -(position * clock.periodNumeratorMs / clock.periodDenominator) ? position : undefined;
}

/** Sequential lifecycle shifts preserve the same represented positions for
 * raw timestamps, source acquisition projections and retained window bounds. */
export function replayRecordingShifts(time: number, shifts: readonly number[]): number {
  return shifts.reduce((position, shift) => shiftRecordingTime(position, shift), time);
}

export function acquisitionSourceTime(sample: Pick<NativeSample, 'time' | 'evidence'>, clock: NonNullable<NativeTimingEvidence['acquisitionClock']>): number | undefined {
  const rebase = clock.rebase;

  if (!rebase) return sample.evidence?.acquisitionSourceTimeMs === undefined ? sample.time : undefined;
  const original = sample.evidence?.acquisitionSourceTimeMs ?? rebase.shifts.reduceRight((time, shift) => shiftRecordingTime(time, -shift), sample.time);

  return replayRecordingShifts(original, rebase.shifts) === sample.time ? original : undefined;
}

export function acquisitionTimeAt(clock: NonNullable<NativeTimingEvidence['acquisitionClock']>, position: number): number {
  if (clock.rebase) return replayRecordingShifts(acquisitionTimeAt({ ...clock, startOffsetMs: clock.rebase.startOffsetMs, rebase: undefined }, position), clock.rebase.shifts);
  const zero = acquisitionZeroPosition(clock);
  const offset = zero === undefined ? clock.startOffsetMs : 0, relative = position - (zero ?? 0);
  const denominator = clock.periodDenominator;
  const start = offset * denominator, elapsed = relative * clock.periodNumeratorMs;

  if (Number.isSafeInteger(offset) && Number.isSafeInteger(clock.periodNumeratorMs) && Number.isSafeInteger(start) && Number.isSafeInteger(elapsed) && Number.isSafeInteger(start + elapsed)) return (start + elapsed) / denominator;
  const a = exactDecimal(offset), b = exactDecimal(clock.periodNumeratorMs);
  const scale = Math.max(0, a.scale, b.scale);
  const units = BigInt(`1${'0'.repeat(scale)}`) * BigInt(denominator);
  const ticks = scaledExactDecimal(a, scale) * BigInt(denominator) + scaledExactDecimal(b, scale) * (BigInt(position) - BigInt(zero ?? 0));

  return ticks < BigInt(0) ? -exactRatioAsNumber(-ticks, units) : exactRatioAsNumber(ticks, units);
}

/** The declared precision is an inclusive bound on the represented original
 * source clock. Compare the decimal difference before it rounds to Number. */
function withinTimestampPrecision(time: number, expected: number, precision: number): boolean {
  const delta = time - expected;

  if (Number.isSafeInteger(time) && Number.isSafeInteger(expected) && Number.isSafeInteger(delta) && Number.isSafeInteger(precision)) return Math.abs(delta) <= precision / 2;
  const a = exactDecimal(time), b = exactDecimal(expected), bound = exactDecimal(precision);
  const scale = Math.max(a.scale, b.scale, bound.scale);
  const difference = scaledExactDecimal(a, scale) - scaledExactDecimal(b, scale);

  return (difference < BigInt(0) ? -difference : difference) * BigInt(2) <= scaledExactDecimal(bound, scale);
}

/** Resolve a declared acquisition position using its original stated precision.
 * Both native admission and calculation use this same agreement decision. */
export function acquisitionProjection(sample: Pick<NativeSample, 'time' | 'evidence'>, timing?: NativeTimingEvidence, retainedSource = false) {
  const clock = timing?.acquisitionClock;

  // Revoked clocks cannot infer measurement support. An intact observation
  // can still establish its original source-segment admission after a crop.
  if (!clock || !clock.verified && !(retainedSource && clock.rebase)) return undefined;
  const period = clock.periodNumeratorMs / clock.periodDenominator;
  const explicit = sample.evidence?.acquisitionPosition;
  const sourceTime = acquisitionSourceTime(sample, clock);
  const originalClock = clock.rebase ? { ...clock, startOffsetMs: clock.rebase.startOffsetMs, rebase: undefined } : clock;
  const position = explicit ?? Math.round(((sourceTime ?? NaN) - originalClock.startOffsetMs) / period);
  const expected = Number.isSafeInteger(position) ? acquisitionTimeAt(clock, position) : NaN;
  const original = clock.rebase && Number.isSafeInteger(position) ? acquisitionTimeAt(originalClock, position) : expected;
  const precision = sample.evidence?.precisionMs ?? timing?.timestampPrecisionMs;

  const agrees = Number.isFinite(period) && period > 0 && Number.isSafeInteger(position) && Number.isFinite(expected) && !sample.evidence?.timestampEdited && sourceTime !== undefined &&
    (explicit !== undefined || precision === undefined || precision < period) &&
    (sourceTime === original || precision !== undefined && withinTimestampPrecision(sourceTime, original, precision));

  return { period, expected, position, agrees };
}

/** An explicit interval owns its duration; a verified acquisition position
 * can refine its uncropped anchor and one-period rational endpoints. Retained
 * support offsets always refer to the original observation timestamp. */
export function explicitMeasurementBounds(sample: Pick<NativeSample, 'time' | 'evidence'>, time = sample.time, position?: number, clock?: NativeTimingEvidence['acquisitionClock']): { start: number; end: number } | undefined {
  const interval = sample.evidence?.interval;

  if (!interval) return undefined;
  const offset = interval.direction === 'ending' ? -interval.durationMs : 0;

  if (interval.support) return interval.support.preciseBounds ?? { start: shiftRecordingTime(sample.time, interval.support.startOffsetMs), end: shiftRecordingTime(sample.time, interval.support.endOffsetMs) };

  if (clock && position !== undefined && interval.durationMs === clock.periodNumeratorMs / clock.periodDenominator) return interval.direction === 'starting' ?
    { start: time, end: acquisitionTimeAt(clock, position + 1) } : { start: acquisitionTimeAt(clock, position - 1), end: time };

  if (clock?.rebase && position !== undefined) {
    const sourceClock = { ...clock, startOffsetMs: clock.rebase.startOffsetMs, rebase: undefined };
    const source = explicitMeasurementBounds(sample, acquisitionTimeAt(sourceClock, position), position, sourceClock)!;

    return { start: replayRecordingShifts(source.start, clock.rebase.shifts), end: replayRecordingShifts(source.end, clock.rebase.shifts) };
  }

  return { start: shiftRecordingTime(time, offset), end: shiftRecordingTime(time, offset + interval.durationMs) };
}

/** Retained v1 acquisition support may have been clipped using the declared
 * duration on an already aligned acquisition anchor. Each such prior bound
 * shares the same replayed anchor. The outer bound is therefore one exactly
 * reachable prior interval, not a tolerance around the current projection. */
export function retainedAcquisitionIntervalBounds(sample: Pick<NativeSample, 'time' | 'evidence'>, position: number,
  clock: NonNullable<NativeTimingEvidence['acquisitionClock']>): { start: number; end: number } | undefined {
  const interval = sample.evidence?.interval;

  if (!interval) return undefined;

  if (!clock.rebase || interval.durationMs === clock.periodNumeratorMs / clock.periodDenominator)
    return explicitMeasurementBounds({ time: sample.time, evidence: { interval: { direction: interval.direction, durationMs: interval.durationMs } } },
      acquisitionTimeAt(clock, position), position, clock);
  const sourceClock = { ...clock, startOffsetMs: clock.rebase.startOffsetMs, rebase: undefined };
  const ending = interval.direction === 'ending', offset = ending ? -interval.durationMs : interval.durationMs;
  let anchor = acquisitionTimeAt(sourceClock, position), edge = shiftRecordingTime(anchor, offset);

  for (const shift of clock.rebase.shifts) {
    anchor = shiftRecordingTime(anchor, shift);
    edge = shiftRecordingTime(edge, shift);
    const priorRule = shiftRecordingTime(anchor, offset);
    edge = ending ? Math.min(edge, priorRule) : Math.max(edge, priorRule);
  }

  return ending ? { start: edge, end: anchor } : { start: anchor, end: edge };
}

/** Prove a raw explicit interval's original endpoints on its aligned clock,
 * without changing the observation's independently supplied duration. */
export function rawRebasedIntervalBounds(sample: Pick<NativeSample, 'time' | 'evidence'>): { start: number; end: number } | undefined {
  const interval = sample.evidence?.interval, rebase = interval?.support?.rebase;

  if (!interval || !rebase || replayRecordingShifts(rebase.sourceTimeMs, rebase.shifts) !== sample.time) return undefined;
  const source = explicitMeasurementBounds({ time: rebase.sourceTimeMs, evidence: { interval: { direction: interval.direction, durationMs: interval.durationMs } } })!;

  return { start: replayRecordingShifts(source.start, rebase.shifts), end: replayRecordingShifts(source.end, rebase.shifts) };
}

/** The next binary64 position in the requested direction. */
export function adjacentRecordingNumber(value: number, increasing: boolean): number {
  if (value === 0) return increasing ? Number.MIN_VALUE : -Number.MIN_VALUE;
  const number = new Float64Array([value]), bits = new BigUint64Array(number.buffer);

  bits[0] += (value > 0) === increasing ? BigInt(1) : BigInt(-1);

  return number[0];
}

/** A calculated interval is owned by its two resolved positions. If they
 * cannot round-trip through a duration, encode exact support within an
 * enclosing duration instead of extending or shortening the calculation. */
export function calculatedMeasurementInterval(bounds: { start: number; end: number }, direction: 'starting' | 'ending'): NonNullable<SampleEvidence['interval']> {
  const { start, end } = bounds, sign = direction === 'starting' ? 1 : -1;
  const anchor = direction === 'starting' ? start : end;
  const edge = direction === 'starting' ? end : start;
  const startOffsetMs = shiftRecordingTime(start, -anchor), endOffsetMs = shiftRecordingTime(end, -anchor);
  let durationMs = direction === 'starting' ? endOffsetMs : -startOffsetMs;

  let represented = shiftRecordingTime(anchor, sign * durationMs);

  if (sign * (represented - edge) < 0) {
    durationMs = Math.max(durationMs, Math.abs(edge - anchor));
    represented = shiftRecordingTime(anchor, sign * durationMs);

    if (sign * (represented - edge) < 0) {
      const outer = adjacentRecordingNumber(edge, sign > 0);
      durationMs = Math.max(adjacentRecordingNumber(durationMs, true), Math.abs(outer - anchor), Math.abs(shiftRecordingTime(outer, -anchor)));
      represented = shiftRecordingTime(anchor, sign * durationMs);
    }
  }

  if (represented === edge) return { direction, durationMs };
  const preciseBounds = shiftRecordingTime(anchor, startOffsetMs) !== start || shiftRecordingTime(anchor, endOffsetMs) !== end ? { start, end } : undefined;

  return { direction, durationMs, support: { startOffsetMs, endOffsetMs, preciseBounds } };
}

/** A clipped acquisition interval may extend beyond the observation's raw
 * starting or ending orientation. Admission requires original clock evidence. */
export function retainedSupportUsesAcquisitionClock(sample: Pick<NativeSample, 'time' | 'evidence'>): boolean {
  const interval = sample.evidence?.interval;

  if (!interval?.support || interval.support.rebase) return false;
  const lower = interval.direction === 'ending' ? -interval.durationMs : 0, upper = lower + interval.durationMs;
  const { startOffsetMs, endOffsetMs, preciseBounds } = interval.support;

  return preciseBounds ? preciseBounds.start < shiftRecordingTime(sample.time, lower) || preciseBounds.end > shiftRecordingTime(sample.time, upper) :
    startOffsetMs < lower || endOffsetMs > upper;
}

export function scaledExactDecimal(decimal: ExactDecimal, scale: number): bigint {
  return decimal.coefficient * BigInt(`1${'0'.repeat(scale - decimal.scale)}`);
}

/** Compare exact decimal quantities without projecting either operand. */
export function compareExactDecimals(left: ExactDecimal, right: ExactDecimal): number {
  const scale = Math.max(left.scale, right.scale);
  const x = scaledExactDecimal(left, scale), y = scaledExactDecimal(right, scale);

  return x < y ? -1 : x > y ? 1 : 0;
}

/** Compare decimal quantities in a common unit without rounding the products. */
export function compareProducts(left: number, leftFactor: number, right: number, rightFactor: number): number {
  const a = exactDecimal(left), b = exactDecimal(right);
  const c = exactDecimal(leftFactor), d = exactDecimal(rightFactor);
  const leftProduct = { coefficient: a.coefficient * c.coefficient, scale: a.scale + c.scale };
  const rightProduct = { coefficient: b.coefficient * d.coefficient, scale: b.scale + d.scale };

  return compareExactDecimals(leftProduct, rightProduct);
}
