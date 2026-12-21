import { compareProducts } from '../../../streams/recording-clock';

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
