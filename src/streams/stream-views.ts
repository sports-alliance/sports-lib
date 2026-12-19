import { Stream } from './stream';
import type { StreamInterface } from './stream.interface';

/** Internal accessors also accept pre-native structural stream implementations. */
export function recordedGrid(stream: StreamInterface): readonly (number | null)[] {
  return stream instanceof Stream ? stream.getUnfilteredData() : stream.toJSON().data;
}

export function unfilledGrid(stream: StreamInterface): readonly (number | null)[] {
  return stream instanceof Stream ? stream.getUnfilledCompatibilityData() : stream.toJSON().data;
}

export function displayGrid(stream: StreamInterface): readonly (number | null)[] {
  return stream instanceof Stream ? stream.getUnfilteredCompatibilityData() : stream.toJSON().data;
}

export function cloneRecording(stream: StreamInterface, type = stream.type): Stream {
  if (stream instanceof Stream) return stream.clone(type);
  const json = stream.toJSON();

  return new Stream(type, json.data, json.intervalSupport);
}
