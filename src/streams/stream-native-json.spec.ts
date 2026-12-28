import { Activity } from '../activities/activity';
import { ActivityTypes } from '../activities/activity.types';
import { Creator } from '../creators/creator';
import { ActivityUtilities } from '../events/utilities/activity.utilities';
import { Stream } from './stream';
import { IBIStream } from './ibi-stream';
import { EventImporterJSON } from '../events/adapters/importers/json/importer.json';
import { isInternalStream, isNativeStream, isRawIBI, recordedGrid, sensorSourceGrid } from './stream-views';
import type { NativeSample } from './native-stream';
import { explicitMeasurementBounds } from './recording-clock';

function reopen(stream: Stream) {
  const restored = EventImporterJSON.getStreamFromJSON(JSON.parse(JSON.stringify(stream.toJSON({ format: 'native' }))));

  if (!isNativeStream(restored)) throw new Error('Expected native capability');

  return restored;
}

// Separate objects represent the same interval; observation identities and values remain independent.
const startingIntervalEvidence = () => ({ interval: { direction: 'starting' as const, durationMs: 1000 } });

it.each([['calculated', false], ['recorded', false], ['calculated', true]] as const)('retains exact intervals with first %s origin and explicit source IDs %s', (firstOrigin, explicitSourceIds) => {
  const expected: NativeSample[] = [
    { id: 0, time: 0, value: 0, validity: 'valid', origin: firstOrigin, evidence: startingIntervalEvidence() },
    { id: 1, time: 1000, value: 10, validity: 'valid', origin: 'calculated', evidence: startingIntervalEvidence() },
    { id: '1', time: 1000, value: 20, validity: 'valid', origin: 'recorded', evidence: { ...startingIntervalEvidence(), sourceId: 'sensor', precisionMs: 0.125 } },
    { id: 3, time: 1000, value: 30, validity: 'valid', origin: 'edited', evidence: startingIntervalEvidence() },
    { id: explicitSourceIds ? 'source-only' : 4, time: 2000, value: 40, validity: 'valid', origin: 'recorded' },
    { id: 5, time: 2000, value: 50, validity: 'valid', origin: 'calculated', evidence: { ...startingIntervalEvidence(), sourceId: 'independent', precisionMs: 0.25 } },
    { id: 6, time: 3000, value: 65535, validity: 'invalid', origin: 'calculated', evidence: startingIntervalEvidence() },
    { id: explicitSourceIds ? 'missing-source' : 7, time: 4000, value: null, validity: 'missing', origin: 'recorded', evidence: { sensorId: 'other' } },
    { id: 8, time: 4000.375, value: 80, validity: 'valid', origin: 'calculated', evidence: { interval: { direction: 'starting', durationMs: 1000,
      support: { startOffsetMs: 0.125, endOffsetMs: 999.5, preciseBounds: { start: 4000.5, end: 4999.875 } } } } },
    { id: 9, time: 5000.5, value: 90, validity: 'valid', origin: 'calculated', evidence: { interval: { direction: 'starting', durationMs: 500.125 } } },
    { id: 10, time: 6000.5, value: 100, validity: 'valid', origin: 'calculated', evidence: { interval: { direction: 'ending', durationMs: 1000 } } },
    { id: 11, time: 7000, value: 110, validity: 'valid', origin: 'calculated' },
    { id: 12, time: 8000, value: NaN, validity: 'invalid', origin: 'calculated', evidence: startingIntervalEvidence() }
  ];

  const firstEvidence = startingIntervalEvidence(), getterEvidence = startingIntervalEvidence();
  Object.defineProperty(getterEvidence.interval, 'durationMs', { get: () => 1000, enumerable: false });
  const stream = Stream.fromSamples('Power', [{ ...expected[0], evidence: firstEvidence }, { ...expected[1], evidence: getterEvidence }, ...expected.slice(2)]);
  firstEvidence.interval.durationMs = 1;
  const wire = stream.toJSON({ format: 'native' }), serialized = JSON.stringify(wire);
  const once = Stream.fromNativeJSON(JSON.parse(serialized));
  const twice = Stream.fromNativeJSON(JSON.parse(JSON.stringify(once.toJSON({ format: 'native' }))));
  expect(wire.recording?.observations?.origin).toBe(firstOrigin);
  const sourceMetadata = wire.recording?.observations?.overrides?.find(item => item.index === 4);

  if (explicitSourceIds) expect(sourceMetadata).toEqual({ index: 4, id: 'source-only', origin: 'recorded' });
  else expect(sourceMetadata).toEqual(firstOrigin === 'calculated' ? { index: 4, origin: 'recorded' } : undefined);

  for (const candidate of [stream, stream.clone(), once, twice]) {
    expect(candidate.getSamples()).toEqual(expected);
    expect(candidate.getSamples({ start: 1000, end: 2000 })).toEqual(expected.slice(1, 4));
    const visited: NativeSample[] = [];
    candidate.forEachSample((value, time, id, validity, origin, evidence) => visited.push({ value, time, id, validity, origin, evidence }));
    expect(visited).toEqual(expected);
    expect(Object.isFrozen(visited[1].evidence)).toBe(true);
    expect(Object.isFrozen(visited[1].evidence?.interval)).toBe(true);
    expect(explicitMeasurementBounds(visited[8])).toEqual({ start: 4000.5, end: 4999.875 });
    expect(explicitMeasurementBounds(visited[9])).toEqual({ start: 5000.5, end: 5500.625 });
    expect(explicitMeasurementBounds(visited[10])).toEqual({ start: 5000.5, end: 6000.5 });
    expect(visited[11].evidence).toBeUndefined();
    expect(candidate.getUnfilteredData()).toEqual([0, 30, 50, null, 80, 90, 100, 110, null]);
    expect(candidate.getSampledData({ resolution: 1000 })).toEqual([0, 30, 50, null, 80, 90, 100, 110, null]);
    expect(sensorSourceGrid(candidate)).toEqual([firstOrigin === 'calculated' ? null : 0, 30, 40, null, null, null, null, null, null]);
    candidate.releaseCachedViews();
    expect(candidate.getUnfilteredData()).toEqual([0, 30, 50, null, 80, 90, 100, 110, null]);
    expect(JSON.stringify(candidate.toJSON({ format: 'native' }))).toBe(serialized);
  }
});

it('retains ordinary generated-only intervals through value and source-only projections', () => {
  const stream = Stream.fromSamples('Power', [
    { time: 0, value: 0, origin: 'calculated', evidence: startingIntervalEvidence() },
    { time: 1000, value: 1, origin: 'calculated', evidence: startingIntervalEvidence() }
  ]);

  expect(stream.getSamples().map(({ id, origin, evidence }) => [id, origin, evidence?.interval])).toEqual([
    [0, 'calculated', startingIntervalEvidence().interval], [1, 'calculated', startingIntervalEvidence().interval]
  ]);
  expect(stream.getUnfilteredData()).toEqual([0, 1]);
  expect(sensorSourceGrid(stream)).toEqual([null, null]);
  expect(sensorSourceGrid(reopen(stream))).toEqual([null, null]);
});

it('retains an explicit negative zero calculated identity in memory and its existing native JSON normalization', () => {
  const stream = Stream.fromSamples('Power', [
    { id: -0, time: 0, value: 1, origin: 'calculated', evidence: startingIntervalEvidence() },
    { time: 1000, value: 2, origin: 'calculated', evidence: startingIntervalEvidence() }
  ]);

  const ids: NativeSample['id'][] = [];
  stream.forEachSample((_value, _time, id) => ids.push(id));
  expect(Object.is(ids[0], -0)).toBe(true);
  expect(Object.is(stream.getSamples()[0].id, -0)).toBe(true);
  expect(Object.is(stream.clone().getSamples()[0].id, -0)).toBe(true);
  expect(Object.is(reopen(stream).getSamples()[0].id, 0)).toBe(true);
});

it('retains typed generated identities and independent source evidence through reordered ties, edits and reopening', () => {
  const stream = Stream.fromSamples('Power', [
    { id: 0, time: 0, value: 1, origin: 'calculated', evidence: startingIntervalEvidence() },
    { id: 1, time: 1000, value: 2, origin: 'calculated', evidence: startingIntervalEvidence() },
    { id: '1', time: 1000, value: 3, evidence: { ...startingIntervalEvidence(), sourceId: 'sensor', precisionMs: 0.125 } },
    { id: 3, time: 2000, value: 4, origin: 'calculated', evidence: startingIntervalEvidence() }
  ]);

  const rows = stream.getSamples(), copy = stream.clone(), cached = stream.getData(), buckets = stream.getSampledData({ resolution: 1000 });
  stream.replaceSamples([rows[0], rows[2], rows[1], rows[3]]);
  expect(stream.getSamples()).toEqual([rows[0], rows[2], rows[1], rows[3]]);
  expect(stream.getData()).toEqual([1, 2, 4]);
  expect(sensorSourceGrid(stream)).toEqual([null, 3, null]);
  expect(cached).toEqual([1, 3, 4]);
  expect(stream.getSampledData({ resolution: 1000 })).not.toBe(buckets);

  stream.updateSample(1, 0);
  expect(stream.getSamples()[2]).toEqual({ ...rows[1], value: 0, origin: 'edited' });
  expect(sensorSourceGrid(stream)).toEqual([null, 0, null]);
  const edited = stream.getSamples();
  stream.replaceSamples([edited[0], { ...edited[1], time: 750.125 }, edited[2], edited[3]]);
  expect(stream.getSamples()[1]).toMatchObject({ id: '1', time: 750.125, origin: 'edited', evidence: { sourceId: 'sensor', precisionMs: 0.125, timestampEdited: true } });
  expect(stream.getSamples()[1].evidence?.interval).toBeUndefined();
  stream.removeSample(0);
  expect(stream.getSamples().map(row => row.id)).toEqual(['1', 1, 3]);
  expect(copy.getSamples()).toEqual(rows);

  const serialized = JSON.stringify(stream.toJSON({ format: 'native' }));
  const restored = Stream.fromNativeJSON(JSON.parse(serialized));
  expect(restored.getSamples()).toEqual(stream.getSamples());
  expect(restored.getRecordingRevision()).toBe(stream.getRecordingRevision());
  expect(sensorSourceGrid(restored)).toEqual(sensorSourceGrid(stream));
  expect(() => restored.insertSample({ id: 0, time: 3000, value: 0 })).toThrow(RangeError);
  expect(JSON.stringify(restored.toJSON({ format: 'native' }))).toBe(serialized);
});

it('validates interval evidence and additional source fields after an ordinary calculated interval', () => {
  const first = { time: 0, value: 1, origin: 'calculated' as const, evidence: startingIntervalEvidence() };

  for (const evidence of [{ interval: { direction: 'starting' as const, durationMs: 0 } }, { ...startingIntervalEvidence(), precisionMs: 0 }]) {
    expect(() => Stream.fromSamples('Power', [first, { ...first, time: 1000, evidence }])).toThrow(RangeError);
  }
});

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

it('rejects source projections and interval weights which contradict native measurement ownership', () => {
  const power = Stream.fromSamples('Power', [{ time: 0, value: 200 }, { time: 1000, value: 200 }]);
  const powerJSON = power.toJSON({ format: 'native' });
  powerJSON.recording!.projection = { length: 2, source: { data: [123] } };
  expect(() => EventImporterJSON.getStreamFromJSON(powerJSON)).toThrow('projection');
  powerJSON.recording!.projection.source = { data: [123, 123] };
  expect(() => EventImporterJSON.getStreamFromJSON(powerJSON)).toThrow('projection');

  const speed = new Stream('Speed', [null, 10, null, 20], { direction: 'ending', durations: [null, 1, null, 2] });
  speed.updateSample(1, 10);
  const speedJSON = speed.toJSON({ format: 'native' });
  expect(reopen(speed).getIntervalSupport!()).toEqual(speed.getIntervalSupport());
  speedJSON.intervalSupport!.durations[3] = 1;
  expect(() => EventImporterJSON.getStreamFromJSON(speedJSON)).toThrow('interval support');
});

it('validates beat overlap and edited HR using the same recording constraints', () => {
  const raw = new IBIStream([800, 750], [800, 1550]);
  const legacy = raw.toJSON({ format: 'native' });
  legacy.sampleTimes![1] = 1510;
  expect(() => EventImporterJSON.getStreamFromJSON(legacy)).toThrow('non-overlapping');

  const beats = IBIStream.fromRetainedBeats(raw, raw.getSamples(), {});
  const native = beats.toJSON({ format: 'native' });
  Object.assign(native.recording!.observations!, { sampling: { kind: 'regular', start: 800, interval: 710 } });
  expect(() => EventImporterJSON.getStreamFromJSON(native)).toThrow('non-overlapping');

  const heart = Stream.fromSamples('Heart Rate', [{ time: 0, value: 120 }]);
  heart.updateSample(0, 0);
  const hr = heart.toJSON({ format: 'native' });
  hr.recording!.observations!.overrides![0].validity = 'valid';
  expect(() => EventImporterJSON.getStreamFromJSON(hr)).toThrow('heart rate');
});

it('validates declared segment extent while allowing original interval endpoints outside clipped support', () => {
  const source = Stream.fromSamples('Power', [{ time: 100, value: 200, evidence: { segmentId: 1 } }], { recordingSegments: [{ id: 1, start: 0, end: 1000 }] });
  const malformed = source.toJSON({ format: 'native' });
  malformed.recording!.timing = { recordingSegments: [{ id: 1, start: 3000, end: 4000 }] };
  expect(() => EventImporterJSON.getStreamFromJSON(malformed)).toThrow('segment ownership');

  const clipped = Stream.fromSamples('Speed', [{ time: 4000, value: 2, evidence: { segmentId: 1,
    interval: { direction: 'ending', durationMs: 4000, support: { startOffsetMs: -3000, endOffsetMs: -1000 } } } }], { recordingSegments: [{ id: 1, start: 1000, end: 3000 }] });

  expect(reopen(clipped).getSamples()).toEqual(clipped.getSamples());
});

it('retains nonfinite compatibility values, sparse beat arrays and explicit view transformations without altering native observations', () => {
  const sensor = Stream.fromImportedSamples('Power', [{ time: 0, value: 100 }, { time: 1000, value: 120 }], {}, 2, [NaN, Infinity]);
  expect(reopen(sensor).getData()).toEqual([NaN, Infinity]);
  expect(reopen(sensor).getSamples()).toEqual(sensor.getSamples());

  const values = [800, 900, 750];
  delete values[1];
  const raw = new IBIStream(values);
  raw.setCompatibilityTransform([800, Infinity, 740]);
  const reopened = reopen(raw);
  expect(reopened.getSamples()).toEqual(raw.getSamples());
  expect(reopened.getData()).toEqual(raw.getData());
  expect(reopened.getSamples()).toHaveLength(2);
});

it('guards an exhausted edit identity cursor before changing recording state', () => {
  const stream = Stream.fromSamples('Power', [{ time: 0, value: 200 }]);
  const wire = stream.toJSON({ format: 'native' });
  wire.recording!.nextEditId = Number.MAX_SAFE_INTEGER - 1;
  const restored = EventImporterJSON.getStreamFromJSON(wire);

  if (!isNativeStream(restored)) throw new Error('Expected native capability');
  const data = restored.getData(), revision = restored.getRecordingRevision(), samples = restored.getSamples();
  expect(() => restored.insertSample!({ time: 1000, value: 210 })).toThrow('cursor exhausted');
  expect(() => restored.replaceSamples!([{ time: 1000, value: 210 }])).toThrow('cursor exhausted');
  expect(restored.getData()).toBe(data);
  expect(restored.getSamples()).toEqual(samples);
  expect(restored.getRecordingRevision()).toBe(revision);
});


it('retains supported calculated length projection and rejects unsupported secondary values', () => {
  const speed = Stream.fromImportedSamples('Speed', [{ time: 0, value: 2, origin: 'calculated', evidence: { interval: { direction: 'starting', durationMs: 2000 } } }],
    { sourceId: 'fit:length' }, 3, [2, 2, 2]);

  expect(reopen(speed).getUnfilteredData()).toEqual([2, 2, 2]);
  const malformed = speed.toJSON({ format: 'native' });
  malformed.recording!.projection!.source!.data[1] = 3;
  expect(() => EventImporterJSON.getStreamFromJSON(malformed)).toThrow('projection');
});


it.each(['starting', 'ending'] as const)('reopens intentionally omitted partial legacy interval weights (%s)', direction => {
  const activity = new Activity(new Date(0), new Date(4000), ActivityTypes.Cycling, new Creator('Synthetic'));
  const values = direction === 'starting' ? [10, null, 20, null, null] : [null, null, 10, null, 20];
  const durations = values.map(value => value === null ? null : 2);
  activity.addStream(new Stream('Speed', values, { direction, durations }));
  ActivityUtilities.cropTime(activity, new Date(1000), new Date(4000));
  const stream = activity.getStream('Speed');
  const restored = EventImporterJSON.getStreamFromJSON(JSON.parse(JSON.stringify(stream.toJSON({ format: 'native' }))));
  expect(restored.getIntervalSupport!()).toEqual(stream.getIntervalSupport!());
  expect(restored.getData()).toEqual(stream.getData());
});

it('prevents a segment edit from moving an observation outside its source extent', () => {
  const stream = Stream.fromSamples('Power', [
    { time: 0, value: 100, evidence: { segmentId: 0 } }, { time: 1000, value: 120, evidence: { segmentId: 0 } },
    { time: 3000, value: 130, evidence: { segmentId: 1 } }, { time: 4000, value: 140, evidence: { segmentId: 1 } }
  ], { recordingSegments: [{ id: 0, start: 0, end: 1000 }, { id: 1, start: 3000, end: 4000 }] });

  const original = stream.getSamples(), grid = stream.getData(), revision = stream.getRecordingRevision();
  expect(() => stream.replaceSamples(original.map((sample, index) => index === 1 ? { ...sample, time: 1500 } : sample))).toThrow('segment ownership');
  expect(stream.getSamples()).toEqual(original);
  expect(stream.getData()).toBe(grid);
  expect(stream.getRecordingRevision()).toBe(revision);
});

it('requires the calculated length owner rather than a recorded alternative or omission', () => {
  const stream = Stream.fromImportedSamples('Speed', [
    { id: 'length:0', time: 0, value: 1, origin: 'calculated', evidence: { sourceId: 'fit:length', interval: { direction: 'starting', durationMs: 2000 } } },
    { id: 'record:0', time: 1000, value: 2, origin: 'recorded' }
  ], { sourceId: 'fit:record:speed' }, 3, [1, 1, 1]);

  expect(reopen(stream).getUnfilteredData()).toEqual([1, 1, 1]);

  for (const value of [2, null]) {
    const malformed = stream.toJSON({ format: 'native' });
    malformed.recording!.projection!.source!.data[1] = value;
    expect(() => EventImporterJSON.getStreamFromJSON(malformed)).toThrow('projection');
  }
});

it('rejects cumulative beat clock overflow before any sample can disappear', () => {
  const raw = new IBIStream([1e308, 1e308]);
  expect(() => raw.toJSON({ format: 'native' })).toThrow('beat clock');
  const malformed = new IBIStream([800, 900]).toJSON({ format: 'native' });
  malformed.data = [1e308, 1e308];
  expect(() => EventImporterJSON.getStreamFromJSON(malformed)).toThrow('beat clock');
  expect(() => raw.getSamples()).toThrow('beat clock');
});

it('rejects omission of a complete interval weight even when a legacy marker is supplied', () => {
  const speed = new Stream('Speed', [10, null, 20, null, null], { direction: 'starting', durations: [2, null, 2, null, null] });
  speed.updateSample(0, 10);
  const wire = speed.toJSON({ format: 'native' });
  wire.intervalSupport!.durations[2] = null;
  expect(() => EventImporterJSON.getStreamFromJSON(wire)).toThrow('interval support');
  wire.recording!.projection = { legacyIntervalSupport: true, length: 5 };
  expect(() => EventImporterJSON.getStreamFromJSON(wire)).toThrow('interval support');
});

it('rejects removal of the entire complete interval support vector', () => {
  const stream = new Stream('Speed', [null, 10, null, 20], { direction: 'ending', durations: [null, 1, null, 2] });
  stream.updateSample(1, 10);
  const json = stream.toJSON({ format: 'native' });
  expect(json.intervalSupport?.durations).toEqual([null, 1, null, 2]);
  delete json.intervalSupport;
  expect(() => EventImporterJSON.getStreamFromJSON(json)).toThrow('Missing native interval support');
});

it('reopens edited raw beats without imposing a regular compatibility interval vector', () => {
  const beats = new IBIStream([null, 1000, 900], [0, 1000, 2000]);
  beats.updateSample(2, 1000);
  expect(reopen(beats).getSamples()).toEqual(beats.getSamples());
  expect(reopen(beats).getData()).toEqual(beats.getData());
});

it('retains original timestamp precision and distinguishes value-only edits from intentional clock changes', () => {
  const stream = Stream.fromSamples('Latitude', [{ id: 'position', time: 100.125, value: 1, evidence: { precisionMs: 0.001 } }]);
  stream.updateSample('position', 2);
  expect(reopen(stream).getSamples()[0]).toMatchObject({ time: 100.125, origin: 'edited', evidence: { precisionMs: 0.001 } });
  expect(stream.getSamples()[0].evidence?.timestampEdited).toBeUndefined();
  stream.replaceSamples([{ ...stream.getSamples()[0], time: 100.125001 }]);
  const inserted = stream.insertSample({ time: 200.125001, value: 3 });
  const copy = reopen(stream);
  expect(copy.getSamples()).toEqual(stream.getSamples());
  expect(copy.clone().getSamples()).toEqual(stream.getSamples());
  expect(copy.getSamples()[0].evidence).toMatchObject({ precisionMs: 0.001, timestampEdited: true });
  expect(copy.getSamples().find(sample => sample.id === inserted)?.evidence?.timestampEdited).toBe(true);
  const invalid = JSON.parse(JSON.stringify(stream.toJSON({ format: 'native' })));
  invalid.recording.observations.overrides[0].evidence.timestampEdited = false;
  expect(() => EventImporterJSON.getStreamFromJSON(invalid)).toThrow('Invalid timestamp edit evidence');
});

it('rejects contradictory timestamp-edit evidence on a recorded native observation', () => {
  const stream = Stream.fromSamples('Latitude', [{ time: 100.125, value: 1, evidence: { precisionMs: 0.001 } }]);
  const invalid = JSON.parse(JSON.stringify(stream.toJSON({ format: 'native' })));
  invalid.recording.observations.overrides[0].evidence.timestampEdited = true;
  expect(() => EventImporterJSON.getStreamFromJSON(invalid)).toThrow('Invalid timestamp edit evidence');
});


it('validates ordered distinct omitted source rows in native JSON', () => {
  const stream = Stream.fromSamples('Power', [{ time: 0, value: 100 }, { time: 2000, value: 200 }], { omittedMeasurements: [{ times: [1000] }] });

  expect(reopen(stream).getNativeTimingEvidence()?.omittedMeasurements).toEqual([{ times: [1000] }]);
  expect(Object.isFrozen(stream.getNativeTimingEvidence()?.omittedMeasurements?.[0]?.times)).toBe(true);

  for (const times of [[Infinity], [1000, 1000], [2000, 1000]]) {
    const json = stream.toJSON({ format: 'native' });

    json.recording!.timing = { omittedMeasurements: [{ times }] };
    expect(() => EventImporterJSON.getStreamFromJSON(json)).toThrow('omitted measurement times');
  }
});


it.each([false, true])('preserves immutable default views across closing display changes (imported=%s)', imported => {
  const stream = imported ? Stream.fromImportedSamples('Grade Adjusted Speed', [{ time: 0, value: 3 }], {}, 3) :
    new Stream('Grade Adjusted Speed', [3, null, null]);

  const original = stream.getData();
  expect(Object.isFrozen(original)).toBe(true);
  expect(stream.getData(false, false)).toBe(original);

  stream.setClosingDisplayPoints([{ time: 1000, value: 9 }]);
  const display = stream.getData();
  expect(display).toEqual([3, 9, null]);
  expect(Object.isFrozen(display)).toBe(true);
  expect(stream.getData()).toBe(display);
  expect(stream.getData(true)).toEqual([3, 9]);
  expect(original).toEqual([3, null, null]);

  stream.setClosingDisplayPoints([]);
  expect(stream.getClosingDisplayPoints()).toBeUndefined();
  expect(stream.getData()).toBe(original);
  expect(stream.getData(false, false)).toBe(stream.getData());
  expect(display).toEqual([3, 9, null]);
});

it('retains sparse closing compatibility points without promoting them to native observations', () => {
  const stream = Stream.fromImportedSamples('Grade Adjusted Speed', [{ time: 0, value: 3, origin: 'calculated' }], {}, 5);
  const points = [{ time: 1000.125, value: 0 }, { time: 3499.875, value: 9 }];
  stream.setClosingDisplayPoints(points);
  const wire = JSON.parse(JSON.stringify(stream.toJSON({ format: 'native' })));
  expect(wire.recording.projection.closingPoints).toEqual(points);
  expect(wire.recording.projection.transform).toBeUndefined();

  for (const result of [stream, stream.clone(), reopen(stream)]) {
    if (!isInternalStream(result)) throw new Error('Expected native display');
    expect(result.getClosingDisplayPoints()).toEqual(points);
    expect(result.getData()).toEqual([3, 0, null, 9, null]);
    expect(recordedGrid(result)).toEqual([3, null, null, null, null]);
    expect(result.getSamples()).toEqual(stream.getSamples());
  }

  const converted = new Stream('Grade Adjusted Pace', [333, null, null, null, null]);
  stream.convertClosingDisplayTo(converted, value => value === 0 ? Infinity : 1000 / value);
  expect(reopen(converted).getData()).toEqual([333, Infinity, null, 1000 / 9, null]);

  for (const malformed of [[{ time: -1, value: 2 }], [{ time: 6000, value: 2 }], [{ time: 1000, value: '2' }], [...points].reverse()]) {
    const bad = JSON.parse(JSON.stringify(wire));
    bad.recording.projection.closingPoints = malformed;
    expect(() => EventImporterJSON.getStreamFromJSON(bad)).toThrow('Invalid native closing display point');
  }

  stream.updateSample(0, 2);
  expect(stream.getData()).toEqual([2, null, null, null, null]);
  expect(stream.toJSON({ format: 'native' }).recording?.projection?.closingPoints).toBeUndefined();
});
