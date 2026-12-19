import { Stream } from './stream';
import { IBIStream } from './ibi-stream';
import { NativeSampleInput, NativeTimingEvidence } from './native-stream';
import { Activity } from '../activities/activity';
import { ActivityTypes } from '../activities/activity.types';
import { Creator } from '../creators/creator';

const hr = [100, 400, 850, 2100, 2600].map((time, index) => ({
  time,
  value: [117, 118, 119, 121, 122][index]
}));

describe('Native stream observations (A70)', () => {
  it('retains ordered duplicates, exact time, zero, validity and provenance', () => {
    const inputs: NativeSampleInput[] = [
      { id: 'a', time: 100.125, value: 197 },
      { id: 'b', time: 100.125, value: 192, origin: 'edited' },
      { time: 250, value: 0 },
      { time: 400, value: null, validity: 'invalid' },
      { time: 450, value: null, validity: 'missing' },
      { time: 600, value: Infinity },
      { time: 800, value: 80, origin: 'repaired' },
      { time: 1000, value: 100, origin: 'calculated' },
      { time: 1100, value: 121, origin: 'ibi-derived' },
      { time: 1300, value: 122, origin: 'unknown' }
    ];

    const stream = Stream.fromSamples('Power', inputs);
    expect(stream.getNativeSampling()).toEqual({ kind: 'irregular' });
    expect(stream.getSamples().map(sample => sample.time)).toEqual(inputs.map(sample => sample.time));
    expect(stream.getSamples({ start: 100.125, end: 250 }).map(sample => sample.id)).toEqual(['a', 'b']);
    expect(stream.getSamples().map(sample => sample.validity)).toEqual([
      'valid',
      'valid',
      'valid',
      'invalid',
      'missing',
      'invalid',
      'valid',
      'valid',
      'valid',
      'valid'
    ]);
    expect(stream.getSamples().map(sample => sample.origin)).toEqual([
      'recorded',
      'edited',
      'recorded',
      'recorded',
      'recorded',
      'recorded',
      'repaired',
      'calculated',
      'ibi-derived',
      'unknown'
    ]);
    expect(stream.getSamples()[2].value).toBe(0);
  });

  it('uses exact uniform timing, even for an acquisition period independent of storage cadence', () => {
    const clock = { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 6 };
    const timing: NativeTimingEvidence = { acquisitionClock: clock, nominalFrequencyHz: 6, timestampPrecisionMs: 1 };

    const samples = Array.from({ length: 180 }, (_, index) => ({
      time: Math.round((index * 1000) / 6),
      value: index,
      evidence: { acquisitionPosition: index, interval: { direction: 'ending' as const, durationMs: 1000 / 6 } }
    }));

    const stream = Stream.fromSamples('Power', samples, timing);
    expect(stream.getNativeSampling().kind).toBe('irregular');
    expect(stream.getNativeTimingEvidence()?.acquisitionClock).toEqual(clock);
    expect(stream.getSamples()[179]?.time).toBe(29833);
    expect(stream.getSamples()[179]?.evidence?.interval?.durationMs).toBe(1000 / 6);

    const regular = Stream.fromSamples(
      'Power',
      Array.from({ length: 8 }, (_, index) => ({ time: index * 250 + 125, value: index }))
    );

    expect(regular.getNativeSampling()).toEqual({ kind: 'regular', start: 125, interval: 250 });
    expect(regular.getSamples().map(sample => sample.time)).toEqual([125, 375, 625, 875, 1125, 1375, 1625, 1875]);
    const legacy = new Stream('Power', [1, null, 2]);
    expect(legacy.getSamples().map(({ time, value }) => ({ time, value }))).toEqual([
      { time: 0, value: 1 },
      { time: 2000, value: 2 }
    ]);
  });

  it('retains interval and source evidence in independently owned clones', () => {
    const evidence = {
      sourceId: 'source',
      sensorId: 'sensor',
      segmentId: 'leg',
      sourceCounter: 42,
      precisionMs: 0.125,
      interval: { direction: 'starting' as const, durationMs: 1250 },
      coordinateQuality: { hdop: 2, fix: '3D' }
    };

    const timing = { discontinuities: [{ start: 500, end: 1000 }] };
    const stream = Stream.fromSamples('Power', [{ time: 0, value: 50, evidence }], timing);
    evidence.interval.durationMs = 25;
    timing.discontinuities[0].start = 0;
    const copy = stream.clone();
    expect(copy.getSamples()).toEqual(stream.getSamples());
    expect(copy.getSamples()[0].evidence?.interval?.durationMs).toBe(1250);
    expect(copy.getNativeTimingEvidence()?.discontinuities?.[0].start).toBe(500);
    copy.setData([9]);
    expect(stream.getSamples()[0].value).toBe(50);
    expect(copy.getRecordingRevision()).toBe(1);
    expect(stream.getRecordingRevision()).toBe(0);
  });

  it('rejects invalid time order, identities and support', () => {
    expect(() =>
      Stream.fromSamples('Power', [
        { time: 2, value: 1 },
        { time: 1, value: 2 }
      ])
    ).toThrow(RangeError);
    expect(() => Stream.fromSamples('Power', [{ time: 1, value: null, validity: 'valid' }])).toThrow(RangeError);
    expect(() =>
      Stream.fromSamples('Power', [
        { time: 1, value: 1, id: 1 },
        { time: 1, value: 2 }
      ])
    ).toThrow(RangeError);
    expect(() =>
      Stream.fromSamples('Power', [
        { time: 1, value: 1, evidence: { interval: { direction: 'starting', durationMs: 0 } } }
      ])
    ).toThrow(RangeError);
  });

  it('provides native traversal and beat-ending IBI independently from ordinary reads', () => {
    const stream = Stream.fromSamples('Heart Rate', hr);
    const ordered: number[] = [];
    stream.forEachSample((value, time) => ordered.push(value! + time), { start: 400, end: 2600 });
    expect(ordered).toEqual([518, 969, 2221]);
    const ibi = new IBIStream([800, 900], [900, 2000]);
    expect(ibi.getData()).toEqual([800, 900]);
    expect(
      ibi
        .getSamples()
        .map(sample => [sample.time, sample.evidence?.interval?.direction, sample.evidence?.interval?.durationMs])
    ).toEqual([
      [900, 'ending', 800],
      [2000, 'ending', 900]
    ]);
    expect(ibi.clone().getSamples()).toEqual(ibi.getSamples());
    expect(new IBIStream([800, 900]).getSamples().map(sample => sample.time)).toEqual([800, 1700]);
  });
});

describe('Native stream views (A71)', () => {
  it('preserves nearest-second compatibility independently from explicit buckets', () => {
    const stream = Stream.fromSamples('Heart Rate', hr);
    expect(stream.getData()).toEqual([118, 119, 121, 122]);
    expect(stream.getData({ resolution: 1000 })).toEqual([119, null, 122]);
    expect(stream.getData({ resolution: 500 })).toEqual([118, 119, null, null, 121, 122]);
    expect(stream.getData({ resolution: 1000, aggregation: 'average' })).toEqual([118, null, 121.5]);
    expect(stream.getData({ resolution: 1000, aggregation: 'first' })).toEqual([117, null, 121]);
    expect(stream.getData({ resolution: 1000, aggregation: 'min' })).toEqual([117, null, 121]);
    expect(stream.getData({ resolution: 1000, aggregation: 'max' })).toEqual([119, null, 122]);
    expect(stream.getData({ resolution: 500, start: 300, end: 2250 })).toEqual([118, 119, null, null, 121]);
    expect(stream.getData({ resolution: 500, start: 300, end: 400 })).toEqual([null]);
    expect(stream.getData({ resolution: 500, start: 300, end: 300 })).toEqual([]);
    expect(() => stream.getData({ resolution: 0 })).toThrow(RangeError);
    expect(() => stream.getData({ resolution: 0.5 })).toThrow(RangeError);
    expect(() => stream.getData({ resolution: 1000, fill: 'previous', maxFillGap: -1 })).toThrow(RangeError);
  });

  it('integrates protected native compatibility reads with activity occupancy', () => {
    const activity = new Activity(new Date(0), new Date(3000), ActivityTypes.Cycling, new Creator('Synthetic'));
    const native = Stream.fromSamples('Heart Rate', hr);
    activity.addStream(native);
    activity.addStream(new IBIStream([2000], [10000]));
    expect(activity.getStreamData('Heart Rate')).toEqual([118, 119, 121, 122]);
    expect(activity.generateTimeStream().getData()).toEqual([0, 1, 2, 3]);
    expect(Reflect.set(activity.getStreamData('Heart Rate'), 0, 500)).toBe(false);
    expect(native.getSamples()[0].value).toBe(117);
  });

  it('produces equivalent views for regular inputs and equivalent irregular bucket assignments', () => {
    const regular = Stream.fromSamples('Power', [
      { time: 0, value: 1 },
      { time: 1000, value: 2 },
      { time: 2000, value: 3 }
    ]);

    const irregular = Stream.fromSamples('Power', [
      { time: 10, value: 1 },
      { time: 1010, value: 2 },
      { time: 2000, value: 3 }
    ]);

    const legacy = new Stream('Power', [1, 2, 3]);
    expect(regular.getNativeSampling().kind).toBe('regular');
    expect(irregular.getNativeSampling().kind).toBe('irregular');
    expect(regular.getData()).toEqual(irregular.getData());
    expect(regular.getData({ resolution: 1000 })).toEqual(irregular.getData({ resolution: 1000 }));
    expect(regular.getData()).toEqual(legacy.getData());
  });

  it('bounds interpolation and previous filling at invalid samples and discontinuities', () => {
    const observations = [
      { time: 0, value: 10 },
      { time: 3000, value: 40 }
    ];

    const stream = Stream.fromSamples('Power', observations);
    expect(stream.getData({ resolution: 1000, fill: 'linear' })).toEqual([10, 20, 30, 40]);
    expect(stream.getData({ resolution: 1000, fill: 'linear', maxFillGap: 2999 })).toEqual([10, null, null, 40]);
    expect(stream.getData({ resolution: 1000, fill: 'previous', maxFillGap: 1000 })).toEqual([10, 10, null, 40]);

    const invalid = Stream.fromSamples('Power', [
      observations[0],
      { time: 2000, value: null, validity: 'invalid' },
      observations[1]
    ]);

    expect(invalid.getData({ resolution: 1000, fill: 'linear' })).toEqual([10, null, null, 40]);
    expect(invalid.getData({ resolution: 1000, fill: 'previous' })).toEqual([10, 10, null, 40]);
    const paused = Stream.fromSamples('Power', observations, { discontinuities: [{ start: 1000, end: 2500 }] });
    expect(paused.getData({ resolution: 1000, fill: 'previous' })).toEqual([10, null, null, 40]);
    expect(paused.getData({ resolution: 1000, fill: 'linear' })).toEqual([10, null, null, 40]);

    const segmented = Stream.fromSamples('Power', [
      observations[0],
      { ...observations[1], evidence: { discontinuityBefore: true } }
    ]);

    expect(segmented.getData({ resolution: 1000, fill: 'linear' })).toEqual([10, null, null, 40]);
    expect(segmented.getData({ resolution: 1000, fill: 'previous' })).toEqual([10, null, null, 40]);
  });

  it('protects input, cached views, filter arguments and legacy serialization', () => {
    const input = [1, 2, 3];
    const stream = new Stream('Power', input);
    input[0] = 100;
    const cached = stream.getData();
    expect(stream.getData()).toBe(cached);
    expect(Reflect.set(cached, 0, 99)).toBe(false);
    stream.toJSON().data[0] = 88;
    stream.useFilter({
      filterData: values => {
        values[0] = 77;

        return values;
      }
    });
    expect(stream.getData()).toEqual([77, 2, 3]);
    expect(stream.getUnfilteredData()).toEqual([1, 2, 3]);
    stream.clearFilters();
    stream.setDataAtIndex(0, 5);
    expect(cached).toEqual([1, 2, 3]);
    expect(stream.getData()).toEqual([5, 2, 3]);
    expect(stream.getRecordingRevision()).toBe(1);
  });

  it('limits custom view caching, invalidates on replacement, and releases native projections', () => {
    const stream = Stream.fromSamples('Heart Rate', hr);
    const view = stream.getData();
    const sampled = stream.getData({ resolution: 500 });
    expect(stream.getData({ resolution: 500 })).toBe(sampled);
    expect(Reflect.set(sampled, 0, 99)).toBe(false);

    for (const resolution of [600, 700, 800, 900]) stream.getData({ resolution });
    expect(stream.getData({ resolution: 500 })).not.toBe(sampled);
    stream.releaseCachedViews();
    expect(stream.getData()).not.toBe(view);
    expect(stream.getData()).toEqual(view);
    expect(stream.getSamples().map(sample => sample.value)).toEqual(hr.map(sample => sample.value));
    stream.setData([42]);
    expect(stream.getData({ resolution: 500 })).toEqual([42]);
  });
});
