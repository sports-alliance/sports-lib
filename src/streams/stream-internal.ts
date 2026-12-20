import type { StreamIntervalSupport } from './stream';

// A package-internal capability shared by the two public module formats. The
// operation is used only by read-only calculations; it is not exported at the root.
export const streamRead = Symbol.for('@sports-alliance/sports-lib/internal-stream-read');

export type StreamReadKind = 'recorded' | 'unfilled' | 'display' | 'filtered';

/** Copy externally supplied grids without invoking caller-controlled array species or filling holes. */
export function copyGrid(values: readonly (number | null)[]): (number | null)[] {
  const copy: (number | null)[] = new Array(values.length);

  for (let index = 0; index < values.length; index++) {
    if (index in values) copy[index] = values[index];
  }

  return copy;
}

/** Recording witnesses distinguish missing positions from explicit undefined and preserve numeric states. */
export function sameGrid(a: readonly (number | null)[], b: readonly (number | null)[]): boolean {
  if (a.length !== b.length) return false;

  for (let index = 0; index < a.length; index++) {
    const value = a[index];

    if (!Object.is(value, b[index]) || (value === undefined &&
      (index in a) !== (index in b))) return false;
  }

  return true;
}

export function validateIntervalSupport(
  data: readonly (number | null)[],
  evidence?: StreamIntervalSupport
): StreamIntervalSupport | undefined {
  if (!evidence) return undefined;
  const { direction, durations } = evidence;
  const starting = direction === 'starting';
  const length = data.length;

  if ((!starting && direction !== 'ending') || !Array.isArray(durations) || durations.length !== length)
    return undefined;
  let previousEnd = 0;

  for (let i = 0; i < length; i++) {
    const duration = durations[i];

    if (duration === null) continue;

    if (!Number.isInteger(duration) || duration <= 0 || !Number.isFinite(data[i])) return undefined;
    const start = starting ? i : i - duration;
    const end = start + duration;

    if (start < previousEnd || end >= length) return undefined;
    previousEnd = end;
  }

  const owned = copyGrid(durations);
  Object.freeze(owned);

  return Object.freeze({ direction, durations: owned });
}
