import { Stream, StreamIntervalSupport, StreamJSONInterface } from './stream';
import { IBIStream } from './ibi-stream';
import type { NativeStreamInterface, StreamInterface } from './stream.interface';
import { compatibilityCell, copyGrid, sameGrid, streamRead, StreamReadKind, validateIntervalSupport, isNativeStream, isInternalStream, isRawIBI, type RawIBIStream } from './stream-internal';

import { journalWeakMap } from './recording-edits';

export { isNativeStream, isInternalStream, isRawIBI } from './stream-internal';

interface InternalReader {
  [streamRead](kind: StreamReadKind): readonly (number | null)[];
}

function readInternal(stream: StreamInterface, kind: StreamReadKind): readonly (number | null)[] {
  // SAFETY: the built-in capability guard verifies the private read method before calling this bridge.
  const reader = stream as StreamInterface & InternalReader;

  return reader[streamRead](kind);
}

// ESM and CommonJS builds have distinct constructors. Use the recording capabilities
// themselves so an activity never mistakes a native stream for a legacy grid.
export function isStreamReference(value: string | StreamInterface): value is StreamInterface {
  return 'getData' in Object(value);
}

/** Adapt the pre-native raw beat interface without losing its explicit timing. */
export function nativeIBI(stream: RawIBIStream): NativeStreamInterface | Stream {
  return isNativeStream(stream) ? stream : new IBIStream(stream.toJSON().data, stream.getSampleTimes() ?? undefined);
}

export function hasNativeRecording(stream: StreamInterface): boolean {
  return isInternalStream(stream) ? stream.hasNativeObservations() : isNativeStream(stream);
}

// Legacy structural providers have no revision or display-only setter. Retain the
// original and witness the values written by library-owned fill, shared across formats.
const legacyFillKey = Symbol.for('@sports-alliance/sports-lib/legacy-fill');

interface LegacyFill {
  original: StreamJSONInterface;
  prepared: readonly (number | null)[];
  direction?: StreamIntervalSupport['direction'];
  durations?: readonly (number | null)[];
}
// SAFETY: Both module formats own this key and use the same weak recording association.

const legacyScope = globalThis as typeof globalThis & { [legacyFillKey]?: WeakMap<StreamInterface, LegacyFill> };
const legacyFill = (legacyScope[legacyFillKey] ??= new WeakMap());

function observedIntervals(stream: StreamInterface, json = stream.toJSON()): StreamIntervalSupport | undefined {
  return json.intervalSupport ?? stream.getIntervalSupport?.();
}

/** Read original positions; legacy calculations can opt into deliberate unfiltered shaping.
 * Structural stream implementations without a recording revision use the fill witness. */
export function recordedGrid(stream: StreamInterface, includeLegacyTransform = false): readonly (number | null)[] {
  if (isInternalStream(stream)) return readInternal(stream, includeLegacyTransform && !stream.hasNativeObservations() ? 'unfilled' : 'recorded');

  if (isNativeStream(stream)) return stream.getUnfilteredData();

  const current = stream.toJSON().data;
  const evidence = legacyFill.get(stream);

  if (evidence && sameGrid(current, evidence.prepared)) return evidence.original.data;

  legacyFill.delete(stream);

  return current;
}

/** Sensor filling uses original observations even when editing one value
 * transfers authority over a formerly derived stream to the caller. */
export function sensorSourceGrid(stream: StreamInterface): readonly (number | null)[] {
  if (isInternalStream(stream)) return readInternal(stream, 'sensor-source');
  const grid = recordedGrid(stream);

  if (!isNativeStream(stream)) return grid;
  const values: (number | null)[] = Array(grid.length).fill(null), calculatedCells = new Set<number>();

  stream.forEachSample((value, time, _id, validity, origin) => {
    const index = compatibilityCell(time, validity, undefined, origin === 'calculated');

    if (index === undefined || index >= grid.length) return;

    if (origin === 'calculated') calculatedCells.add(index);
    else values[index] = value;
  });

  if (!calculatedCells.size) return grid;
  // Retain the structural provider's original projection at cells that do not
  // contain calculated observations. Mixed cells use ordinary native ownership.
  const source = copyGrid(grid);

  for (const index of calculatedCells) source[index] = values[index];

  return source;
}

/** Legacy edits invalidate fill evidence. A preparation write preserves the original recording. */
export function writeLegacyGrid(stream: StreamInterface, values: (number | null)[], prepare?: boolean): void {
  if (prepare && sameGrid(stream.toJSON().data, values)) return;
  const original = prepare && cloneRecording(stream).toJSON();

  stream.setData(values);

  if (original) {
    const json = stream.toJSON();
    const intervals = observedIntervals(stream, json);
    legacyFill.set(stream, {
      original, prepared: copyGrid(json.data), direction: intervals?.direction,
      durations: intervals || !stream.hasFilter() ? copyGrid(intervals?.durations ?? []) : undefined
    });
  } else legacyFill.delete(stream);
}

export function unfilledGrid(stream: StreamInterface): readonly (number | null)[] {
  if (isInternalStream(stream)) return readInternal(stream, 'unfilled');

  return (isNativeStream(stream) ? stream.getUnfilledCompatibilityData?.() : undefined) ?? recordedGrid(stream);
}

export function displayGrid(stream: StreamInterface): readonly (number | null)[] {
  if (isInternalStream(stream)) return readInternal(stream, 'display');

  return isNativeStream(stream) ? stream.getUnfilteredCompatibilityData?.() ?? stream.getUnfilteredData() : stream.toJSON().data;
}

export function filteredGrid(stream: StreamInterface): readonly (number | null)[] {
  return isInternalStream(stream) ? readInternal(stream, 'filtered') : stream.getData();
}

/** Interval evidence supplied by a legacy provider for its unfiltered recording. */
export function legacyIntervalSupport(stream: StreamInterface): StreamIntervalSupport | undefined {
  // Reading the original grid also invalidates a stale fill witness after a recording edit.
  recordedGrid(stream);
  const fill = legacyFill.get(stream);
  const intervals = observedIntervals(stream);

  if (!fill) return intervals;
  const direction = intervals?.direction, durations = intervals?.durations ?? [];

  // If a filter hid the post-write evidence, the next observable state establishes the comparison basis.
  if ((intervals || !stream.hasFilter()) && (!fill.durations || direction !== fill.direction || !sameGrid(durations, fill.durations))) {
    if (fill.durations || !fill.original.intervalSupport)
      fill.original.intervalSupport = validateIntervalSupport(fill.original.data, intervals);

    fill.direction = direction;
    fill.durations = copyGrid(durations);
  }

  return fill.original.intervalSupport;
}

export function cloneRecording(stream: StreamInterface, type = stream.type): StreamInterface {
  // Renaming is a recording operation, not a call to a subclass's same-type clone.
  if (isInternalStream(stream) && type !== stream.type) return Stream.prototype.clone.call(stream, type);

  if (isNativeStream(stream)) return stream.clone(type);

  if (isRawIBI(stream)) return nativeIBI(stream).clone(type);

  return new Stream(type, recordedGrid(stream), legacyIntervalSupport(stream));
}

// Both public module formats must agree which activity has claimed a stream. The
// token does not retain the owning activity and the weak key does not retain streams.
const ownershipKey = Symbol.for('@sports-alliance/sports-lib/stream-activity-ownership');

export function ownStream(stream: StreamInterface, owner: symbol): StreamInterface {
  // SAFETY: the module owns this registered symbol and initializes its value only with a WeakMap.
  const scope = globalThis as typeof globalThis & { [ownershipKey]?: WeakMap<StreamInterface, symbol> };
  const owners = (scope[ownershipKey] ??= new WeakMap());
  const previous = owners.get(stream);

  if (previous && previous !== owner) {
    stream = cloneRecording(stream);

    if (isInternalStream(stream)) stream.clearCompatibilityFill();
  }

  if (isInternalStream(stream)) stream.claimBoundaryOwner?.(owner);
  journalWeakMap(owners, stream);
  owners.set(stream, owner);

  return stream;
}
