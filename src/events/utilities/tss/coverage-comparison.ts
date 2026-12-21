import { compareProducts } from '../../../streams/recording-clock';
import type { ScoringDuration } from './scoring-duration';

function compareScoringTime(milliseconds: number, leftFactor: number, scoring: ScoringDuration, rightFactor: number): number {
  return scoring.nativeMs === undefined ? compareProducts(milliseconds, leftFactor, scoring.seconds, rightFactor * 1000) :
    compareProducts(milliseconds, leftFactor, scoring.nativeMs, rightFactor);
}

/** Evaluate coverage against both T and S, retaining their original units.
 * Dividing first can reject an exactly inclusive boundary. */
export function meetsCoverageRequirement(coveredMs: number, activeMs: number, scoring: ScoringDuration, minimumPercent: number): boolean {
  if (!Number.isFinite(coveredMs) || coveredMs < 0 || !Number.isFinite(activeMs) || !Number.isFinite(scoring.seconds) ||
    Math.max(activeMs, scoring.seconds) <= 0) return false;

  return compareProducts(coveredMs, 100, activeMs, minimumPercent) >= 0 && compareScoringTime(coveredMs, 100, scoring, minimumPercent) >= 0;
}

/** Complete work requires full native support and consistent scoring time. */
export function completeScoringCoverage(coveredMs: number, activeMs: number, scoring: ScoringDuration): boolean {
  return scoring.seconds > 0 && coveredMs === activeMs && compareScoringTime(activeMs, 1, scoring, 1) === 0;
}
