import { Stream } from './stream';
import { IBIStream } from './ibi-stream';
import { EventImporterJSON } from '../events/adapters/importers/json/importer.json';
import { isNativeStream, isRawIBI } from './stream-views';

function reopen(stream: Stream) {
  const restored = EventImporterJSON.getStreamFromJSON(JSON.parse(JSON.stringify(stream.toJSON({ format: 'native' }))));

  if (!isNativeStream(restored)) throw new Error('Expected native capability');

  return restored;
}

it('separates native observations, revisions, reservations and timing from compatibility views', () => {
  const stream = Stream.fromSamples('Power', [
    { id: 'zero', time: 100.125, value: 0, evidence: { sensorId: 'source' } },
    { id: 'invalid', time: 100.125, value: 65535, validity: 'invalid' },
    { id: 'missing', time: 100.125, value: null, validity: 'missing' },
    { id: 'next', time: 2500.75, value: 200, evidence: { interval: { direction: 'ending', durationMs: 2000, support: { startOffsetMs: -1500, endOffsetMs: -50 } } } }
  ], { sourceId: 'synthetic', acquisitionClock: { verified: true, startOffsetMs: 100.125, periodNumeratorMs: 1000, periodDenominator: 2 }, discontinuities: [{ start: 1000, end: 2000 }] });

  const discarded = stream.insertSample({ id: 'edit:0', time: 4000, value: 1 });
  stream.removeSample(discarded);
  stream.updateSample('next', 250);
  stream.useFilter({ filterData: values => values.map(() => 999) });
  const copy = reopen(stream);
  expect(copy.getSamples()).toEqual(stream.getSamples());
  expect(copy.getNativeTimingEvidence()).toEqual(stream.getNativeTimingEvidence());
  expect(copy.getRecordingRevision()).toBe(stream.getRecordingRevision());
  expect(copy.getUnfilteredData()).toEqual(stream.getUnfilteredData());
  expect(copy.hasFilter()).toBe(false);
  expect(() => copy.insertSample!({ id: discarded, time: 3000, value: 1 })).toThrow();
  expect(copy.insertSample!({ time: 3000, value: 1 })).not.toBe(discarded);
  expect(stream.getSamples()).toHaveLength(4);
  expect(stream.toJSON()).not.toHaveProperty('recording');
});

it('preserves physical regular storage and original non-finite invalid values through JSON text', () => {
  const stream = Stream.fromSamples('Power', [
    { time: 0, value: 0 }, { time: 250, value: NaN }, { time: 500, value: Infinity }, { time: 750, value: -Infinity }
  ]);

  const copy = reopen(stream);
  expect(copy.getSamples()).toEqual(stream.getSamples());
  expect(copy.getNativeSampling()).toEqual({ kind: 'regular', start: 0, interval: 250 });
});

it('preserves cumulative legacy IBI, explicit invalid beats and cropped beat-ending support separately from regular IBI', () => {
  const cumulative = new IBIStream([800, null, 900]);
  const invalid = new IBIStream([800, null, 900], [800, 900, 2400], true, { discontinuities: [{ start: 1000, end: 1400 }] });
  const retained = IBIStream.fromRetainedBeats(invalid, [{ id: 'beat', time: 900, value: 900, validity: 'valid', origin: 'recorded', evidence: { interval: { direction: 'ending', durationMs: 900, support: { startOffsetMs: -300, endOffsetMs: 0 } } } }], {});

  for (const stream of [cumulative, invalid, retained, new Stream('IBI', [800, null, 900])]) {
    const copy = reopen(stream);
    expect(copy.getSamples()).toEqual(stream.getSamples());
    expect(copy.getNativeTimingEvidence()).toEqual(stream.getNativeTimingEvidence());
    expect(copy.getRecordingRevision()).toBe(stream.getRecordingRevision());
    expect(copy.getData()).toEqual(stream.getData());
    expect('getSampleTimes' in copy).toBe('getSampleTimes' in stream);
  }

  const legacy = reopen(cumulative);

  if (!isRawIBI(legacy)) throw new Error('Expected raw IBI');
  expect(legacy.getSampleTimes()).toBeNull();
});

it('rejects malformed or oversized native recording metadata before promoting values', () => {
  const stream = Stream.fromSamples('Power', [
    { time: 0, value: 100, evidence: { segmentId: 1 } }, { time: 500.25, value: 0, evidence: { segmentId: 1 } },
    { time: 500.25, value: null, validity: 'invalid' }
  ], { recordingSegments: [{ id: 1, start: 0, end: 1000 }] });

  const wire = () => stream.toJSON({ format: 'native' });

  const mutations: ((json: ReturnType<Stream['toJSON']>) => void)[] = [
    json => { Object.assign(json.recording!, { schemaVersion: 999 }); },
    json => { json.recording!.observations!.timestamps!.pop(); },
    json => { json.recording!.observations!.timestamps![1] = -1; },
    json => { json.recording!.observations!.overrides!.push({ index: 2, id: 0 }); },
    json => { json.recording!.observations!.overrides![0].id = 1; },
    json => { json.recording!.observations!.overrides![0].evidence = { segmentId: 42 }; },
    json => { json.recording!.projection = { length: 10_000_001 }; },
    json => { json.recording!.reservedIds = ['x', 'x']; },
    json => { json.recording!.nonFinite = [{ index: 0, value: 'NaN' }]; }
  ];

  for (const mutate of mutations) {
    const json = wire();
    mutate(json);
    expect(() => EventImporterJSON.getStreamFromJSON(json)).toThrow();
  }

  expect(reopen(stream).getSamples()).toEqual(stream.getSamples());
});
