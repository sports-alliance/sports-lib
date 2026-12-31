import type { NativeSample, NativeTimingEvidence, SampleValidity } from './native-stream';
import type { Stream, StreamIntervalSupport } from './stream';
import type { NativeStreamInterface, StreamInterface } from './stream.interface';

// Stream installs this factory once to keep native construction private to the
// package without adding a method to the public class.
interface ChartGradePairFactory {
  create?: (rawType: string, smoothType: string, raw: readonly NativeSample[], smooth: readonly NativeSample[],
    timing: NativeTimingEvidence, length: number, projectionEnd: number) => [Stream, Stream];
}

export const chartGradePair: ChartGradePairFactory = {};

// A package-internal capability shared by the two public module formats. The
// operation is used only by read-only calculations; it is not exported at the root.
export const streamRead = Symbol.for('@sports-alliance/sports-lib/internal-stream-read');

// Type-only recording capability checks preserve ESM/CJS interoperability
// without importing the concrete stream classes or their mutation helpers.
export function isNativeStream(stream: StreamInterface): stream is NativeStreamInterface | Stream {
  if (isInternalStream(stream)) return true;

  const methods: (keyof NativeStreamInterface)[] = ['getSamples', 'getUnfilteredData', 'clone', 'setDataAtIndex',
    'getRecordingRevision', 'getNativeTimingEvidence', 'forEachSample'];

  // SAFETY: Every native method used by the guard is checked before consumers call it.
  const candidate = stream as StreamInterface & Partial<NativeStreamInterface>;

  return methods.every(method => candidate[method] instanceof Function);
}

export function isInternalStream(stream: StreamInterface): stream is Stream {
  return streamRead in stream && stream[streamRead] instanceof Function;
}

export interface RawIBIStream extends StreamInterface {
  getSampleTimes(): number[] | null;
}

export function isRawIBI(stream: StreamInterface): stream is RawIBIStream {
  return stream.type === 'IBI' && 'getSampleTimes' in stream && stream.getSampleTimes instanceof Function;
}

export type StreamReadKind = 'recorded' | 'sensor-source' | 'unfilled' | 'display' | 'filtered';

interface InternalReader {
  [streamRead](kind: StreamReadKind): readonly (number | null)[];
}

/** Read the built-in measurement projection without its public display-only points. */
export function readInternal(stream: StreamInterface, kind: StreamReadKind): readonly (number | null)[] {
  // SAFETY: Callers first verify the built-in capability in either module format.
  const reader = stream as StreamInterface & InternalReader;

  return reader[streamRead](kind);
}

/** Copy externally supplied grids without invoking caller-controlled array species or filling holes. */
export function copyGrid(values: readonly (number | null)[]): (number | null)[] {
  const copy: (number | null)[] = new Array(values.length);

  for (let index = 0; index < values.length; index++) {
    if (index in values) copy[index] = values[index];
  }

  return copy;
}

/** Recording witnesses distinguish missing positions from explicit undefined and preserve numeric states. */
export function sameGrid(a: readonly (number | null)[], b: readonly (number | null)[], equal = Object.is): boolean {
  if (a.length !== b.length) return false;

  for (let index = 0; index < a.length; index++) {
    const value = a[index];

    if (!equal(value, b[index]) || (value === undefined &&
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

/** Native observation projections and their pre-allocation wire validation
 * use the same represented final compatibility cell. */
export function nativeProjectionLength(lastTime: number | undefined, length?: number, end?: number): number {
  return end === undefined ? Math.max(length ?? 0, Math.round((lastTime ?? -1000) / 1000) + 1) : length!;
}

/** The one-second compatibility cell is owned by the last supplied eligible observation. */
export function compatibilityCell(time: number, validity: SampleValidity, projectionEnd?: number, includeInvalid = true): number | undefined {
  const index = Math.round(time / 1000);

  if (index < 0 || projectionEnd !== undefined && (time < 0 || time >= projectionEnd) || validity === 'missing' || !includeInvalid && validity === 'invalid') return undefined;

  return index;
}

/** A parallel legacy weight vector is eligible only when its native positions are
 * unambiguous exact grid cells. Fractional or tied cells retain their native support. */
export function projectIntervalSupport(samples: readonly NativeSample[], length: number, projectionEnd?: number,
  preferredDirection?: StreamIntervalSupport['direction'], legacyCrop = false): StreamIntervalSupport | undefined {
  const direction = preferredDirection ?? samples.find(sample => sample.evidence?.interval)?.evidence?.interval?.direction;

  if (!direction || length > 10000000) return undefined;
  const values: (number | null)[] = Array(length).fill(null), durations: (number | null)[] = Array(length).fill(null);
  let previousIndex = -1;

  for (const sample of samples) {
    if (projectionEnd !== undefined && (sample.time < 0 || sample.time >= projectionEnd)) continue;
    const index = Math.round(sample.time / 1000);

    if (sample.time !== index * 1000 || index <= previousIndex || index >= length) return undefined;
    previousIndex = index;
    const interval = sample.evidence?.interval;

    if (sample.validity !== 'valid') continue;
    values[index] = sample.value;

    if (!interval) continue;

    if (interval.direction !== direction) return undefined;
    const support = interval.support;

    if (legacyCrop && support && support.endOffsetMs - support.startOffsetMs < interval.durationMs) continue;
    const duration = support ? (support.endOffsetMs - support.startOffsetMs) / 1000 : interval.durationMs / 1000;
    const anchored = !support || (direction === 'ending' ? support.endOffsetMs === 0 : support.startOffsetMs === 0);

    if (!support && !Number.isInteger(duration)) return undefined;

    if (anchored && Number.isInteger(duration) && duration > 0) {
      const left = direction === 'ending' ? index - duration : index;

      if (left >= 0 && left + duration < length) durations[index] = duration;
    }
  }

  return validateIntervalSupport(values, { direction, durations });
}

/** Historical crop projections can omit a clipped interval's weight, but cannot omit complete interval ownership. */
export function matchesProjectedIntervalSupport(samples: readonly NativeSample[], support: StreamIntervalSupport, length: number,
  projectionEnd?: number, legacyCrop = false): boolean {
  const expected = projectIntervalSupport(samples, length, projectionEnd, support.direction);
  const omitted = new Set<number>();

  if (legacyCrop) {
    for (const sample of samples) {
      const interval = sample.evidence?.interval;

      if (interval?.support && interval.support.endOffsetMs - interval.support.startOffsetMs < interval.durationMs) omitted.add(Math.round(sample.time / 1000));
    }
  }

  return support.durations.every((duration, index) => {
    const projected = expected?.durations[index] ?? null;

    return duration === projected || duration === null && omitted.has(index);
  });
}
