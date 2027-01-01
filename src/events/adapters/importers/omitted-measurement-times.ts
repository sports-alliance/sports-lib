import type { NativeTimingEvidence, SampleEvidence } from '../../../streams/native-stream';

/** Equal-time complementary rows still belong to the supplied observation. */
function omittedTimes(rows: readonly number[], observations?: readonly number[]): number[] | undefined {
  if (!observations?.length || rows === observations || rows.length === observations.length && rows.every((time, index) => time === observations[index])) return undefined;
  const supplied = new Set(observations);
  const omitted = Array.from(new Set(rows.filter(time => !supplied.has(time)))).sort((left, right) => left - right);

  return omitted.length ? omitted : undefined;
}

/** Source rows without the selected field, before any compatibility projection. */
export function omittedMeasurements(rows: readonly number[], observations?: readonly number[]): NativeTimingEvidence['omittedMeasurements'] {
  const times = omittedTimes(rows, observations);

  return times ? [{ times }] : undefined;
}

/**
 * FIT chart columns can omit or repeat a source time. An observation at that
 * time covers the entire group, even when several records contribute to it.
 */
export function omittedFitChartMeasurements(rows: readonly number[], observations: readonly number[]): NativeTimingEvidence['omittedMeasurements'] {
  if (!observations.length || rows === observations) return undefined;

  if (rows.length === observations.length && rows.every((time, index) => time === observations[index])) return undefined;

  const times: number[] = [];
  let previous = -Infinity, next = 0, priorObservation = -Infinity;

  for (let index = 0; index < rows.length; index++) {
    const time = rows[index];

    if (!Number.isFinite(time) || time < previous) return omittedMeasurements(rows, observations);

    if (time === previous) continue;
    previous = time;

    while (next < observations.length && observations[next] < time) {
      const current = observations[next++];

      if (!Number.isFinite(current) || current < priorObservation) return omittedMeasurements(rows, observations);
      priorObservation = current;
    }

    // The existing Set-based resolver normalizes a missing -0 to +0.
    if (next === observations.length || observations[next] !== time) times.push(time === 0 ? 0 : time);
  }

  // A later out-of-order observation could cover a time already marked missing.
  while (next < observations.length) {
    const current = observations[next++];

    if (!Number.isFinite(current) || current < priorObservation) return omittedMeasurements(rows, observations);
    priorObservation = current;
  }

  return times.length ? [{ times }] : undefined;
}

/** Retain the original recording group when independent source tracks overlap. */
export function scopedOmittedMeasurements(rows: ReadonlyMap<number, readonly number[]>, observations: readonly number[], evidence: readonly (SampleEvidence | undefined)[]): NativeTimingEvidence['omittedMeasurements'] {
  const supplied = new Map<number, number[]>();

  for (const [index, time] of observations.entries()) {
    const segment = evidence[index]?.segmentId;

    if (!Number.isSafeInteger(segment)) continue;
    const id = Number(segment);
    let positions = supplied.get(id);

    if (!positions) supplied.set(id, positions = []);
    positions.push(time);
  }

  const omitted = Array.from(rows).flatMap(([segmentId, positions]) => {
    const times = omittedTimes(positions, supplied.get(segmentId));

    return times ? [{ segmentId, times }] : [];
  });

  return omitted.length ? omitted : undefined;
}
