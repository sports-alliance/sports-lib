import type { NativeSample, SampleOrigin, SampleEvidence } from './native-stream';

/** FIT length projections use the same endpoint arithmetic during import and validation. */
export function interpolateLengthDistance(start: number, meters: number, offsetMs: number, durationMs: number): number {
  return start + meters * offsetMs / durationMs;
}

/** The generated length source still owns its support when independent record
 * samples are retained in the same stream. The per-observation source survives
 * mixed recordings with their original record-level timing declaration. */
export function isLengthDerivedSample(origin: SampleOrigin, evidence?: SampleEvidence, sourceId?: string): boolean {
  return (origin === 'calculated' || origin === 'edited') && (evidence?.sourceId ?? sourceId) === 'fit:length';
}

function lengthSamplesForProjection(samples: readonly NativeSample[], sourceId?: string): NativeSample[] {
  return samples.filter(sample => sample.origin === 'calculated' && sample.validity === 'valid' && isLengthDerivedSample(sample.origin, sample.evidence, sourceId));
}

function sameCalculatedValue(left: number | null, right: number | null): boolean {
  if (left === right) return true;

  if (left === null || right === null || !Number.isFinite(left) || !Number.isFinite(right)) return false;

  // A length total reconstructed from two cumulative endpoints can differ by one rounding step.
  return Math.abs(left - right) <= 2 * Number.EPSILON * Math.max(1, Math.abs(left), Math.abs(right));
}

/** Reproduce the dense source-calculated length grid. Recorded alternatives never own a length cell. */
export function matchesPoolLengthProjection(type: string, samples: readonly NativeSample[], projection: readonly (number | null)[], sourceId?: string): boolean {
  const lengths = lengthSamplesForProjection(samples, sourceId);

  if (!lengths.length) return false;
  const expected: (number | null)[] = Array(projection.length).fill(null);

  const put = (time: number, value: number | null): void => {
    const index = Math.round(time / 1000);

    if (index >= 0 && index < expected.length) expected[index] = value;
  };

  const projectInterval = (start: number, duration: number, valueAt: (offset: number) => number | null, supportStart = 0, supportEnd = duration): void => {
    const first = Math.max(0, Math.ceil(supportStart / 1000), -Math.round(start / 1000));
    const last = Math.min(Math.ceil(duration / 1000), Math.ceil(supportEnd / 1000), expected.length - Math.round(start / 1000));

    for (let index = first; index <= last; index++) {
      const offset = Math.min(index * 1000, duration);

      if (offset >= supportStart && offset <= supportEnd) put(start + offset, valueAt(offset));
    }
  };

  if (type === 'Distance') {
    const groups = new Map<number, NativeSample[]>();

    for (const sample of lengths) {
      const id = sample.evidence?.sourceRecordId;

      if (id === undefined) return false;
      const group = groups.get(id) ?? [];
      group.push(sample);
      groups.set(id, group);
    }

    for (const group of groups.values()) {
      const [start, end] = group;

      if (group.length !== 2 || start.value === null || end.value === null || end.time <= start.time) return false;
      const elapsed = end.time - start.time, meters = end.value - start.value;
      projectInterval(start.time, elapsed, offset => interpolateLengthDistance(start.value!, meters, offset, elapsed));
    }
  } else {
    for (const sample of lengths) {
      const interval = sample.evidence?.interval;

      if (!interval || interval.direction !== 'starting') return false;
      projectInterval(sample.time, interval.durationMs, () => sample.value, interval.support?.startOffsetMs, interval.support?.endOffsetMs);
    }
  }
  // The transformed grid has no extra measured cells contributed by unselected alternatives.

  return expected.every((value, index) => sameCalculatedValue(value, projection[index]));
}
