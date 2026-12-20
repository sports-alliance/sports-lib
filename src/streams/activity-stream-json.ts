import { DynamicDataLoader } from '../data/data.store';
import { Stream, StreamJSONInterface } from './stream';
import { IBIStream } from './ibi-stream';
import type { StreamInterface } from './stream.interface';
import { isNativeStream, isRawIBI, recordedGrid, legacyIntervalSupport } from './stream-views';
import { NativeObservations } from './native-stream';
import { encodeObservations, encodeRecordingValues, NATIVE_JSON_VERSION } from './recording-json';

/** Canonical public type names, including the aliases accepted by historical JSON. */
export function canonicalRecordingType(type: string): string {
  try {
    return DynamicDataLoader.getDataClassFromDataType(type).type;
  } catch (_error) {
    return type;
  }
}

/** A structural provider can expose native observations without implementing the built-in serializer. */
export function nativeActivityStreamJSON(stream: StreamInterface): StreamJSONInterface {
  const json = stream.toJSON({ format: 'native' });

  if (json.recording) return { ...json, type: canonicalRecordingType(stream.type) };

  if (isNativeStream(stream)) {
    const recording = new NativeObservations(stream.getSamples(), stream.getNativeTimingEvidence());
    const { data, nonFinite } = encodeRecordingValues(recording.values);

    const output: StreamJSONInterface = { type: canonicalRecordingType(stream.type), data, recording: { schemaVersion: NATIVE_JSON_VERSION,
      kind: isRawIBI(stream) ? 'raw-ibi' : 'observations', revision: stream.getRecordingRevision(), observations: encodeObservations(recording), timing: recording.timing, nonFinite } };

    if (stream.type === 'IBI' && !isRawIBI(stream)) output.sampling = '1Hz';
    const support = legacyIntervalSupport(stream);

    if (support) output.intervalSupport = support;

    return output;
  }

  if (isRawIBI(stream)) return new IBIStream(json.data, stream.getSampleTimes() ?? undefined).toJSON({ format: 'native' });

  return new Stream(canonicalRecordingType(stream.type), recordedGrid(stream), legacyIntervalSupport(stream)).toJSON({ format: 'native' });
}
