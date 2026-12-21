import { exactDecimal } from '../../../streams/recording-clock';

/** Compare decimal quantities in a common unit without rounding the products. */
function compareProducts(left: number, leftFactor: number, right: number, rightFactor: number): number {
  const a = exactDecimal(left), b = exactDecimal(right);
  const scale = Math.max(a.scale, b.scale);
  const x = a.coefficient * BigInt(leftFactor) * BigInt(`1${'0'.repeat(scale - a.scale)}`);
  const y = b.coefficient * BigInt(rightFactor) * BigInt(`1${'0'.repeat(scale - b.scale)}`);

  return x < y ? -1 : x > y ? 1 : 0;
}

/** Evaluate coverage against both T and S, retaining their original units.
 * Dividing first can reject an exactly inclusive boundary. */
export function meetsCoverageRequirement(coveredMs: number, activeMs: number, scoringSeconds: number, minimumPercent: number): boolean {
  if (!Number.isFinite(coveredMs) || coveredMs < 0 || !Number.isFinite(activeMs) || !Number.isFinite(scoringSeconds) ||
    Math.max(activeMs, scoringSeconds) <= 0) return false;

  return compareProducts(coveredMs, 100, activeMs, minimumPercent) >= 0 && compareProducts(coveredMs, 100, scoringSeconds, minimumPercent * 1000) >= 0;
}

/** Complete work requires full native support and consistent scoring time. */
export function completeScoringCoverage(coveredMs: number, activeMs: number, scoringSeconds: number): boolean {
  return scoringSeconds > 0 && coveredMs === activeMs && compareProducts(activeMs, 1, scoringSeconds, 1000) === 0;
}

/** Convert a decimal recording offset to seconds with one final rounding. */
export function secondsFromMilliseconds(milliseconds: number): number {
  if (Number.isInteger(milliseconds)) return milliseconds / 1000;
  const { coefficient, scale } = exactDecimal(milliseconds);

  return Number(`${coefficient}e${-scale - 3}`);
}
