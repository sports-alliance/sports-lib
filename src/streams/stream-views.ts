import { Stream } from './stream';
import { IBIStream } from './ibi-stream';
import type { NativeStreamInterface, StreamInterface } from './stream.interface';
import { streamRead, StreamReadKind } from './stream-internal';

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

interface RawIBIStream extends StreamInterface {
  getSampleTimes(): number[] | null;
}

export function isRawIBI(stream: StreamInterface): stream is RawIBIStream {
  return stream.type === 'IBI' && 'getSampleTimes' in stream && stream.getSampleTimes instanceof Function;
}

/** Adapt the pre-native raw beat interface without losing its explicit timing. */
export function nativeIBI(stream: RawIBIStream): NativeStreamInterface | Stream {
  return isNativeStream(stream) ? stream : new IBIStream(stream.toJSON().data, stream.getSampleTimes() ?? undefined);
}

export function hasNativeRecording(stream: StreamInterface): boolean {
  return isInternalStream(stream) ? stream.hasNativeObservations() : isNativeStream(stream);
}

/** Internal accessors also accept pre-native structural stream implementations. */
export function recordedGrid(stream: StreamInterface): readonly (number | null)[] {
  if (isInternalStream(stream)) return readInternal(stream, 'recorded');

  return isNativeStream(stream) ? stream.getUnfilteredData() : stream.toJSON().data;
}

export function unfilledGrid(stream: StreamInterface): readonly (number | null)[] {
  if (isInternalStream(stream)) return readInternal(stream, 'unfilled');

  return (isNativeStream(stream) ? stream.getUnfilledCompatibilityData?.() : undefined) ?? recordedGrid(stream);
}

export function displayGrid(stream: StreamInterface): readonly (number | null)[] {
  if (isInternalStream(stream)) return readInternal(stream, 'display');

  return (isNativeStream(stream) ? stream.getUnfilteredCompatibilityData?.() : undefined) ?? recordedGrid(stream);
}

export function filteredGrid(stream: StreamInterface): readonly (number | null)[] {
  return isInternalStream(stream) ? readInternal(stream, 'filtered') : stream.getData();
}

export function cloneRecording(stream: StreamInterface, type = stream.type): StreamInterface {
  if (isNativeStream(stream)) return stream.clone(type);

  if (isRawIBI(stream)) return nativeIBI(stream).clone(type);

  const json = stream.toJSON();

  return new Stream(type, json.data, json.intervalSupport);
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

  owners.set(stream, owner);

  return stream;
}
