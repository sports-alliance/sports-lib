export const RR_TIME_EPSILON_MS = 1e-3;

/** Validate the same beat-ending order at recording hydration, edits and analysis. */
export function rrIntervalStart(time: number, interval: number, previousEnd: number | null): number {
  const start = time - interval;

  if (!Number.isFinite(start) || !Number.isFinite(time)) throw new RangeError('R-R interval time is outside the finite range');

  if (previousEnd !== null && start < previousEnd - RR_TIME_EPSILON_MS) throw new RangeError('R-R intervals must be ordered and non-overlapping');

  return start;
}
