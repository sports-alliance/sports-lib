import { Stream } from './stream';
import type { NativeStreamInterface, StreamInterface } from './stream.interface';
import { IBIStream } from './ibi-stream';
import { NativeSampleInput, NativeTimingEvidence } from './native-stream';
import { Activity } from '../activities/activity';
import { ActivityTypes } from '../activities/activity.types';
import { Creator } from '../creators/creator';
import { ActivityUtilities } from '../events/utilities/activity.utilities';
import { normalizeStrokeRateSemanticsForActivity } from '../activities/activity-stream-metric-semantics';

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

  it('owns independent supplemental timing arrays even with caller-defined species', () => {
    const source = [{ time: 50, value: 7 }, { time: 25, value: 6 }];
    const injected = [{ time: 999, value: 999 }];
    Object.defineProperty(source, 'constructor', { value: { [Symbol.species]: function () { return injected; } } });
    const stream = Stream.fromSamples('Power', [{ time: 0, value: 100 }], { counterObservations: source });

    expect(stream.getNativeTimingEvidence()?.counterObservations).toEqual([{ time: 25, value: 6 }, { time: 50, value: 7 }]);
    expect(Object.isFrozen(injected)).toBe(false);
    expect(Object.isFrozen(source)).toBe(false);
    source[0].value = 999;
    expect(stream.clone().getNativeTimingEvidence()?.counterObservations).toEqual([{ time: 25, value: 6 }, { time: 50, value: 7 }]);
  });

  it('owns original recording segment extents in source order independently of pauses and clones', () => {
    const segments = [{ id: 1, start: 40, end: 50 }, { id: 0, start: 0, end: 10 }];
    const injected = [{ id: 99, start: 0, end: 200 }];
    Object.defineProperty(segments, 'constructor', { value: { [Symbol.species]: function () { return injected; } } });
    const stream = Stream.fromSamples('Power', [{ time: 0, value: 100, evidence: { segmentId: 0 } }], { recordingSegments: segments });
    const timing = stream.getNativeTimingEvidence()!;
    expect(Object.isFrozen(timing.recordingSegments)).toBe(true);
    expect(Object.isFrozen(timing.recordingSegments![0])).toBe(true);
    expect(Object.isFrozen(injected)).toBe(false);
    expect(Object.isFrozen(segments)).toBe(false);
    segments[0].start = 49;
    expect(stream.clone().getNativeTimingEvidence()?.recordingSegments).toEqual([{ id: 1, start: 40, end: 50 }, { id: 0, start: 0, end: 10 }]);
    expect(timing.discontinuities).toBeUndefined();
    expect(() => Stream.fromSamples('Power', [], { recordingSegments: [{ id: 0, start: 10, end: 0 }] })).toThrow(RangeError);
  });

  it('owns compact Track/lap identities and preserves independently copied exceptional source evidence', () => {
    const source = [{ sourceTrackId: 0, sourceLapId: 0, segmentId: 0 }, { sourceTrackId: 2, sourceLapId: 1, segmentId: 1 },
      { sourceTrackId: 2, sourceLapId: 1, segmentId: 1, sourceId: 'other', coordinateQuality: { hdop: 2 } }];

    const stream = Stream.fromImportedSamples('Latitude', { times: [0, 1000, 2000], values: [0, 1, 2], evidence: source }, { sourceId: 'tcx:Trackpoint/Position/LatitudeDegrees' }, 3);
    const before = stream.getSamples();
    expect(before.map(sample => [sample.evidence?.sourceTrackId, sample.evidence?.sourceLapId, sample.evidence?.segmentId])).toEqual([[0, 0, 0], [2, 1, 1], [2, 1, 1]]);
    expect(before[2].evidence?.coordinateQuality).toEqual({ hdop: 2 });
    expect(Object.isFrozen(before[0].evidence)).toBe(true);
    expect(Object.isFrozen(before[2].evidence?.coordinateQuality)).toBe(true);
    source[0].sourceTrackId = 99;
    source[2].coordinateQuality!.hdop = 99;
    expect(stream.clone().getSamples()).toEqual(before);
    expect(() => Stream.fromSamples('Latitude', [{ time: 0, value: 1, evidence: { sourceTrackId: -1 } }])).toThrow(RangeError);
  });

  it('keeps bounded importer observations outside the compatibility grid through clones and cache release', () => {
    const stream = Stream.fromImportedSamples('Power', { times: [-510, -490, 0, 1000, 2000.125, 10000], values: [1, 2, 3, 4, 5, 6] }, {}, 3, undefined, undefined, 2001);
    expect(stream.getSamples().map(sample => sample.time)).toEqual([-510, -490, 0, 1000, 2000.125, 10000]);
    expect(stream.getData()).toEqual([3,4,5]);
    const copy = stream.clone();
    stream.releaseCachedViews();
    expect(stream.getData()).toEqual([3,4,5]);
    expect(copy.getData()).toEqual([3,4,5]);
    expect(copy.getSamples()).toEqual(stream.getSamples());
    copy.setData([9]);
    expect(copy.getData()).toEqual([9]);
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

  it('owns getter-backed evidence and pause arrays independently across release and cloning', () => {
    let duration = 500;
    const interval = { get direction() { return 'ending' as const; }, get durationMs() { return duration; } };
    Object.defineProperties(interval, { direction: { enumerable: false }, durationMs: { enumerable: false } });

    const clock = { get verified() { return true; }, get startOffsetMs() { return 0; },
      get periodNumeratorMs() { return 1000; }, get periodDenominator() { return 2; } };

    for (const key of Object.keys(clock)) Object.defineProperty(clock, key, { enumerable: false });
    const extra = { start: 1000, end: 2000 };
    const pooled = [{ start: 10000, end: 11000 }, extra];
    const pauses = [{ start: 10000, end: 11000 }];
    Object.defineProperty(pauses, 'constructor', { value: { [Symbol.species]: function () { return pooled; } } });

    const stream = Stream.fromSamples('Power', [
      { time: 0, value: 10, evidence: { interval } }, { time: 3000, value: 40 }
    ], { acquisitionClock: clock, discontinuities: pauses });

    expect(stream.getSamples()[0].evidence?.interval).toEqual({ direction: 'ending', durationMs: 500 });
    expect(stream.getNativeTimingEvidence()?.acquisitionClock).toEqual({
      verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 2
    });
    expect(Object.isFrozen(pooled)).toBe(false);
    expect(stream.getData({ resolution: 1000, fill: 'linear' })).toEqual([10, 20, 30, 40]);
    duration = 2000;
    extra.start = 10000;
    extra.end = 11000;
    stream.releaseCachedViews();
    expect(stream.getData({ resolution: 1000, fill: 'linear' })).toEqual([10, 20, 30, 40]);
    expect(stream.getRecordingRevision()).toBe(0);
    expect(stream.clone().getSamples()).toEqual(stream.getSamples());
    expect(stream.clone().getNativeTimingEvidence()).toEqual(stream.getNativeTimingEvidence());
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

  it('rejects holes in explicitly supplied beat-ending times instead of inferring recorded timing', () => {
    const times = new Array<number>(2);
    times[0] = 900;
    expect(() => new IBIStream([800, 900], times)).toThrow(RangeError);
  });

  it('retains the recording revision and evidence when cloning an edited beat array to another type', () => {
    const ibi = new IBIStream([800, 900], [900, 5000]);
    ibi.setData([700, 800]);
    const renamed = ibi.clone('Heart Rate');

    expect(renamed.getSamples()).toEqual(ibi.getSamples());
    expect(renamed.getRecordingRevision()).toBe(ibi.getRecordingRevision());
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

describe('M1 maintainer review regressions', () => {
  it('honors subclass display reads in ranges, time helpers and derived consumers', () => {
    class DoubleDisplay extends Stream {
      override getData(onlyNumeric = false, filterInfinity = false): (number | null)[] {
        const values = super.getData(onlyNumeric, filterInfinity);

        return values.map(value => value === null ? null : value * 2);
      }
    }

    const activity = new Activity(new Date(0), new Date(2000), ActivityTypes.Cycling, new Creator('Synthetic'));
    const stream = new DoubleDisplay('Power', [11, null, 13]);
    activity.addStream(stream);
    expect(activity.getStreamData('Power')).toEqual([22, null, 26]);
    expect(activity.getStreamData('Power', new Date(0), new Date(2000))).toEqual([22, null, 26]);
    expect(activity.getSquashedStreamData('Power')).toEqual([22, 26]);
    expect(stream.getData(true, true)).toEqual([22, 26]);
    expect(activity.getStreamDataByDuration('Power')).toEqual([
      { time: 0, value: 22 }, { time: 1000, value: null }, { time: 2000, value: 26 }
    ]);
    expect(activity.getStreamDataByTime('Power')).toEqual(activity.getStreamDataByDuration('Power'));
    expect(stream.getSamples().map(sample => sample.value)).toEqual([11, 13]);
    expect(stream.getSampledData({ resolution: 1000 })).toEqual([11, null, 13]);
  });

  it('uses the overridden display for supported statistics and refuses silent override loss on attachment', () => {
    class DoubleDisplay extends Stream {
      override getData(onlyNumeric = false, filterInfinity = false): (number | null)[] {
        const values = super.getData(onlyNumeric, filterInfinity);

        return values.map(value => value === null ? null : value * 2);
      }
    }

    const a = new Activity(new Date(0), new Date(2000), ActivityTypes.Cycling, new Creator('Synthetic'));
    const b = new Activity(new Date(0), new Date(3000), ActivityTypes.Cycling, new Creator('Synthetic'));
    const speed = new DoubleDisplay('Speed', [null, 10, 20], { direction: 'ending', durations: [null, 1, 1] });
    a.addStream(speed);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
    expect(a.getStat('Average Speed')?.getValue()).toBe(30);
    expect(a.getStat('Maximum Speed')?.getValue()).toBe(40);
    expect(() => b.addStream(speed)).toThrow();
    expect(a.getStreamData(speed)).toEqual([null, 20, 40]);

    class IndependentDisplay extends DoubleDisplay {
      override clone(type = this.type): Stream {
        const result = new IndependentDisplay(type, this.getUnfilteredData().slice(), this.getUnfilteredIntervalSupport());
        result.revision = this.revision;

        return result;
      }
    }

    a.removeStream(speed);
    const shared = new IndependentDisplay('Speed', [null, 10, null, 20], { direction: 'ending', durations: [null, 1, null, 2] });
    a.addStream(shared);
    b.addStream(shared);
    expect(b.getStream('Speed')).not.toBe(shared);
    expect(b.getStreamData(shared)).toEqual([null, 20, null, 40]);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(b);
    expect(b.getStat('Average Speed')?.getValue()).toBeCloseTo(100 / 3, 1);
    expect(b.getStat('Maximum Speed')?.getValue()).toBe(40);
    shared.setData([null, 100, 200]);
    expect(b.getStreamData(shared)).toEqual([null, 20, null, 40]);
  });

  it('generates smoothed altitude for a legacy display subclass without cloning its custom state', () => {
    class DoubleAltitude extends Stream {
      override getData(onlyNumeric = false, filterInfinity = false): (number | null)[] {
        return super.getData(onlyNumeric, filterInfinity).map(value => value === null ? null : value * 2);
      }
    }

    const activity = new Activity(new Date(0), new Date(2000), ActivityTypes.Cycling, new Creator('Synthetic'));
    const altitude = new DoubleAltitude('Altitude', [10, null, 20]);
    activity.addStream(altitude);
    expect(() => ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity)).not.toThrow();
    expect(activity.getStream('Altitude')).toBe(altitude);
    expect(altitude.getUnfilteredData()).toEqual([10, null, 20]);
    expect(altitude.getData()).toEqual([20, null, 40]);
    expect(activity.hasStreamData('Altitude Smooth')).toBe(true);
    expect(activity.getStream('Altitude Smooth').getData(true, true)).toHaveLength(2);
  });

  it('derives named streams without calling a subclass same-type clone', () => {
    class SameTypeDisplay extends Stream {
      override getData(onlyNumeric = false, filterInfinity = false): (number | null)[] {
        return super.getData(onlyNumeric, filterInfinity).map(value => value === null ? null : value * 2);
      }

      override clone(): Stream {
        return new SameTypeDisplay(this.type, this.getUnfilteredData().slice());
      }
    }

    const make = (type: ActivityTypes) => new Activity(new Date(0), new Date(2000), type, new Creator('Synthetic'));
    const cycling = make(ActivityTypes.Cycling);
    const altitude = new SameTypeDisplay('Altitude', [10, null, 20]);
    cycling.addStream(altitude);
    expect(() => ActivityUtilities.generateMissingStreamsAndStatsForActivity(cycling)).not.toThrow();
    expect(cycling.getStream('Altitude')).toBe(altitude);
    expect(cycling.hasStreamData('Altitude Smooth')).toBe(true);
    const swimming = make(ActivityTypes.Swimming);
    const cadence = new SameTypeDisplay('Cadence', [30, null, 35]);
    swimming.addStream(cadence);
    normalizeStrokeRateSemanticsForActivity(swimming);
    expect(swimming.hasStreamData('Cadence')).toBe(false);
    expect(swimming.getStreamData('Stroke Rate')).toEqual([30, null, 35]);
    const second = make(ActivityTypes.Cycling);
    second.addStream(altitude);
    expect(second.getStream('Altitude')).not.toBe(altitude);
    expect(second.getStreamData(altitude)).toEqual([20, null, 40]);
  });

  it('protects raw IBI subclass display on second attachment while preserving independent explicit timing', () => {
    class BeatDisplay extends IBIStream {
      override getData(onlyNumeric = false, filterInfinity = false): (number | null)[] {
        return super.getData(onlyNumeric, filterInfinity).map(value => value === null ? null : value * 2);
      }
    }

    const make = () => new Activity(new Date(0), new Date(2000), ActivityTypes.Cycling, new Creator('Synthetic'));
    const a = make(), b = make();
    const unsafe = new BeatDisplay([800, 900], [900, 2000]);
    a.addStream(unsafe);
    expect(a.getStreamData('IBI')).toEqual([1600, 1800]);
    expect(() => b.addStream(unsafe)).toThrow(/clone/);
    expect(b.hasStreamData('IBI')).toBe(false);

    class IndependentBeats extends BeatDisplay {
      override clone(): IBIStream {
        return new IndependentBeats(this.getUnfilteredData().slice(), this.getSampleTimes() ?? undefined);
      }
    }

    const shared = new IndependentBeats([800, 900], [900, 2000]);
    a.removeStream(unsafe);
    a.addStream(shared);
    b.addStream(shared);
    const local = b.getStream('IBI');
    expect(local).not.toBe(shared);
    expect(b.getStreamData(shared)).toEqual([1600, 1800]);
    expect(local.toJSON().sampleTimes).toEqual([900, 2000]);
    shared.setData([650]);
    expect(b.getStreamData(shared)).toEqual([1600, 1800]);
    expect(local.toJSON().sampleTimes).toEqual([900, 2000]);
  });

  it('shapes legacy observations without promoting an activity fill into recording occupancy', () => {
    const activity = new Activity(new Date(0), new Date(2000), ActivityTypes.Cycling, new Creator('Synthetic'));
    const heartRate = new Stream('Heart Rate', [111, null, 133]);
    activity.addStreams([heartRate, new Stream('Cadence', [null, 90, null])]);
    ActivityUtilities.addMissingDataToStreams(activity);
    expect(heartRate.getData()).toEqual([111, 111, 133]);
    ActivityUtilities.shapeStream('Heart Rate', activity, values => values);
    expect(activity.getStream('Heart Rate')).toBe(heartRate);
    expect(heartRate.getUnfilteredData()).toEqual([111, null, 133]);
    activity.removeStream('Cadence');
    ActivityUtilities.addMissingDataToStreams(activity);
    expect(heartRate.getData()).toEqual([111, null, 133]);
    expect(activity.generateTimeStream().getData()).toEqual([0, null, 2]);
  });

  it.each([false, true])('preserves structural native recording identity, revision and filter through regeneration (display capability=%s)', preparesDisplay => {
    const backing = Stream.fromSamples('Heart Rate', [{ time: 0, value: 111 }, { time: 2000, value: 133 }]);

    const structural: NativeStreamInterface = {
      type: backing.type,
      useFilter(filter) {
        backing.useFilter(filter);

        return this;
      },
      clearFilters() {
        backing.clearFilters();

        return this;
      },
      hasFilter: () => backing.hasFilter(),
      getData: backing.getData.bind(backing),
      setData(values) {
        backing.setData(values);

        return this;
      },
      getUnfilteredData: () => backing.getUnfilteredData(),
      getSamples: backing.getSamples.bind(backing),
      forEachSample: backing.forEachSample.bind(backing),
      getNativeSampling: () => backing.getNativeSampling(),
      getNativeTimingEvidence: () => backing.getNativeTimingEvidence(),
      getRecordingRevision: () => backing.getRecordingRevision() + 1,
      releaseCachedViews: () => backing.releaseCachedViews(),
      clone: () => backing.clone(),
      setDataAtIndex(index, value) {
        backing.setDataAtIndex(index, value);

        return this;
      },
      getStreamDataByTime: backing.getStreamDataByTime.bind(backing),
      getStreamDataByDuration: backing.getStreamDataByDuration.bind(backing),
      isExportable: () => backing.isExportable(),
      toJSON: () => backing.toJSON()
    };

    const activity = new Activity(new Date(0), new Date(2000), ActivityTypes.Cycling, new Creator('Synthetic'));

    if (preparesDisplay) {
      structural.setCompatibilityFill = values => backing.setCompatibilityFill(values);
      structural.getUnfilledCompatibilityData = () => backing.getUnfilledCompatibilityData();
      structural.getUnfilteredCompatibilityData = () => backing.getUnfilteredCompatibilityData();
    }

    structural.useFilter({ filterData: values => values.map(value => value === null ? null : value + 1) });
    activity.addStreams([structural, new Stream('Cadence', [null, 90, null])]);
    const observations = structural.getSamples();

    for (let repeat = 0; repeat < 2; repeat++) {
      ActivityUtilities.addMissingDataToStreams(activity);
      expect(activity.getStream('Heart Rate')).toBe(structural);
      expect(activity.getStreamData(structural)).toEqual(preparesDisplay ? [112, 112, 134] : [112, null, 134]);
      expect(structural.getRecordingRevision()).toBe(1);
      expect(structural.hasFilter()).toBe(true);
      expect(structural.getSamples()).toEqual(observations);
    }

    structural.clearFilters();
    activity.removeStream('Cadence');
    ActivityUtilities.addMissingDataToStreams(activity);
    expect(activity.getStreamData(structural)).toEqual([111, null, 133]);
    expect(structural.getRecordingRevision()).toBe(1);
  });

  it.each([false, true])('owns sparse constructor and replacement input independently of caller array species (replace=%s)', replace => {
    const pooled = [44, 45, 46];
    const values: (number | null)[] = new Array(3);
    values[0] = 12;
    values[2] = 14;
    Object.defineProperty(values, 'constructor', { value: {
      [Symbol.species]: function () { return pooled; }
    } });
    const stream = replace ? new Stream('Power', [1]).setData(values) : new Stream('Power', values);
    const revision = stream.getRecordingRevision();
    pooled[0] = 99;
    const view = stream.getData();
    expect(view).toStrictEqual(values);
    expect(1 in view).toBe(false);
    expect(Object.isFrozen(pooled)).toBe(false);
    expect(stream.getRecordingRevision()).toBe(revision);
    expect(stream.getSamples().map(sample => sample.value)).toEqual([12, 14]);
  });

  it('preserves filtered legacy public Time without admitting filter-derived fill occupancy', () => {
    const activity = new Activity(new Date(0), new Date(2000), ActivityTypes.Cycling, new Creator('Synthetic'));
    const power = new Stream('Power', [100, null, 200]);
    const hr = new Stream('Heart Rate', [110, null, 120]);
    activity.addStreams([power, hr]);
    power.useFilter({ filterData: () => [null, 999, null] });
    expect(activity.generateTimeStream(['Power']).getData()).toEqual([null, 1, null]);
    ActivityUtilities.addMissingDataToStreams(activity);
    expect(hr.getData()).toEqual([110, null, 120]);
    power.clearFilters();
    expect(activity.generateTimeStream(['Power']).getData()).toEqual([0, null, 2]);
  });

  it('keeps observations and unfiltered fill through repeated activity regeneration', () => {
    const activity = new Activity(new Date(0), new Date(5000), ActivityTypes.Cycling, new Creator('Synthetic'));

    const stream = Stream.fromSamples('Heart Rate', [
      { id: 'first', time: 100, value: 100, evidence: { sourceId: 'source' } },
      { id: 'second', time: 100, value: 120, origin: 'edited' },
      { id: 'last', time: 2100, value: 140 }
    ]);

    const original = stream.getSamples();
    activity.addStream(stream);
    activity.addStream(new Stream('Power', [100, 100, 100, 100, null, null]));
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
    const display = stream.getData().slice();
    expect(display.slice(0, 4)).toEqual([120, 120, 140, 140]);
    expect(stream.getSamples()).toEqual(original);
    expect(stream.getUnfilteredData()).toEqual([120, null, 140]);
    expect(stream.getRecordingRevision()).toBe(0);

    stream.useFilter({
      filterData: values => {
        values[0] = 999;

        return values;
      }
    });
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
    expect(stream.getData()[0]).toBe(999);
    expect(stream.getSamples()).toEqual(original);
    stream.clearFilters();
    expect(stream.getData()).toEqual(display);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
    expect(stream.getData()).toEqual(display);
    expect(stream.getSamples()).toEqual(original);
    expect(stream.getRecordingRevision()).toBe(0);
  });

  it('preserves original evidence in filtered cloning, native shaping and stroke conversion', () => {
    const activity = new Activity(new Date(0), new Date(4000), ActivityTypes.Swimming, new Creator('Synthetic'));

    const cadence = Stream.fromSamples('Cadence', [
      { id: 'one', time: 100, value: 40, evidence: { sourceCounter: 1 } },
      { id: 'two', time: 100, value: 50, origin: 'edited' },
      { id: 'three', time: 2200, value: 60 }
    ]);

    const original = cadence.getSamples();
    activity.addStream(cadence);
    cadence.useFilter({
      filterData: values => {
        values[0] = 999;

        return values;
      }
    });
    ActivityUtilities.cloneStream(activity, 'Cadence', 'Altitude');
    const clone = activity.getStream('Altitude');
    expect(clone).toBeInstanceOf(Stream);

    if (!(clone instanceof Stream)) throw new Error('Expected native stream clone');
    expect(clone.getSamples()).toEqual(original);
    expect(clone.getData()[0]).toBe(50);
    ActivityUtilities.shapeStream('Altitude', activity, values => values.map(value => value * 2));
    expect(clone.getSamples()).toEqual(original);
    expect(clone.getData()[0]).toBe(100);
    expect(cadence.getSamples()).toEqual(original);
    normalizeStrokeRateSemanticsForActivity(activity);
    const stroke = activity.getStream('Stroke Rate');

    if (!(stroke instanceof Stream)) throw new Error('Expected native stroke stream');
    expect(stroke.getSamples()).toEqual(original);
    expect(stroke.getData()[0]).toBe(50);
  });

  it.each([false, true])('separates invalid finite power from zero and occupancy with independent support=%s', explicit => {
    for (const [invalidTime, missingTime] of [
      [1000, 2000],
      [1125, 2000]
    ]) {
      const activity = new Activity(new Date(0), new Date(3000), ActivityTypes.Cycling, new Creator('Synthetic'));

      const stream = Stream.fromSamples('Power', [
        { time: 0, value: 0, evidence: explicit ? { interval: { direction: 'starting', durationMs: 1000 } } : undefined },
        { time: invalidTime, value: 999, validity: 'invalid' },
        { time: missingTime, value: null }
      ]);

      activity.addStream(stream);
      expect(stream.getSamples()[1]).toMatchObject({ value: 999, validity: 'invalid' });
      expect(stream.getData()).toEqual([0, null, null]);
      expect(activity.generateTimeStream().getData()).toEqual([0, null, null, null]);
      expect(ActivityUtilities.getPowerCoverage(activity)).toMatchObject({
        coveredDurationSeconds: explicit ? 1 : 0,
        observedAveragePowerWatts: explicit ? 0 : null
      });
      stream.useFilter({
        filterData: values => {
          values[1] = 999;

          return values;
        }
      });
      expect(activity.generateTimeStream().getData()).toEqual([0, null, null, null]);
      expect(ActivityUtilities.getPowerCoverage(activity).coveredDurationSeconds).toBe(explicit ? 1 : 0);
    }
  });

  it('rejects invalid grid edits and raw IBI edits before changes to data or caches', () => {
    const stream = new Stream('Power', [1, 2, 3]);
    const cached = stream.getData();
    const revision = stream.getRecordingRevision();

    for (const index of [-1, 1.5, Infinity, NaN, 0xffffffff])
      expect(() => stream.setDataAtIndex(index, 9)).toThrow(RangeError);
    expect(stream.getData()).toBe(cached);
    expect(stream.getRecordingRevision()).toBe(revision);
    const ibi = new IBIStream([800, 900], [900, 2000]);
    const original = ibi.getSamples();
    const raw = ibi.getData();
    const activity = new Activity(new Date(0), new Date(3000), ActivityTypes.Running, new Creator('Synthetic'));
    activity.addStream(ibi);
    expect(() => ibi.setDataAtIndex(0, 900)).toThrow();
    expect(() => activity.addDataToStream('IBI', new Date(1000), 1000)).toThrow();
    expect(ibi.getSamples()).toEqual(original);
    expect(ibi.getSampleTimes()).toEqual([900, 2000]);
    expect(ibi.getData()).toBe(raw);
    expect(ibi.getRecordingRevision()).toBe(0);
  });

  it('isolates activity ownership and fill dependencies when the same native stream is attached twice', () => {
    const a = new Activity(new Date(0), new Date(3000), ActivityTypes.Cycling, new Creator('Synthetic'));
    const b = new Activity(new Date(0), new Date(3000), ActivityTypes.Cycling, new Creator('Synthetic'));

    const shared = Stream.fromSamples('Heart Rate', [
      { time: 100, value: 118 },
      { time: 2100, value: 122 },
      { time: 3000, value: 124 }
    ]);

    const originals = shared.getSamples();
    a.addStream(shared);
    a.addStream(new Stream('Power', [null, 200, null, null]));
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
    expect(a.getStreamData('Heart Rate')).toEqual([118, 118, 122, 124]);
    b.addStreams([shared]);
    const independent = b.getStream('Heart Rate');
    expect(independent).toBeInstanceOf(Stream);
    expect(independent).not.toBe(shared);

    if (!(independent instanceof Stream)) throw new Error('Expected independent native stream');
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(b);
    expect(b.getStreamData('Heart Rate')).toEqual([118, null, 122, 124]);
    expect(a.getStreamData('Heart Rate')).toEqual([118, 118, 122, 124]);
    independent.useFilter({ filterData: values => {
      values[0] = 999;

      return values;
    } });
    expect(b.getStreamData('Heart Rate')[0]).toBe(999);
    expect(a.getStreamData('Heart Rate')[0]).toBe(118);
    independent.clearFilters();
    a.removeStream('Power');
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
    expect(a.getStreamData('Heart Rate')).toEqual([118, null, 122, 124]);
    expect(b.getStreamData('Heart Rate')).toEqual([118, null, 122, 124]);
    expect(shared.getSamples()).toEqual(originals);
    expect(independent.getSamples()).toEqual(originals);
    expect(shared.getRecordingRevision()).toBe(0);
    expect(independent.getRecordingRevision()).toBe(0);
    independent.setData([130]);
    expect(independent.getRecordingRevision()).toBe(1);
    expect(shared.getRecordingRevision()).toBe(0);
    expect(shared.getSamples()).toEqual(originals);
  });

  it.each(['native', 'legacy'] as const)('resolves attached %s references locally and protects activity membership', kind => {
    const a = new Activity(new Date(0), new Date(3000), ActivityTypes.Cycling, new Creator('Synthetic'));
    const b = new Activity(new Date(0), new Date(3000), ActivityTypes.Cycling, new Creator('Synthetic'));

    const shared = kind === 'native' ? Stream.fromSamples('Heart Rate', [
      { id: 'one', time: 100, value: 119 },
      { id: 'two', time: 2100, value: 122 }
    ]) : new Stream('Heart Rate', [119, null, 122, null]);

    const original = shared.getSamples();
    a.addStream(shared);
    a.addStream(new Stream('Power', [null, 200, null, null]));
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
    expect(a.getStreamData(shared)).toEqual([119, 119, 122, null]);
    b.getAllStreams().push(shared);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(b);
    expect(b.hasStreamData('Heart Rate')).toBe(false);
    expect(a.getStreamData(shared)).toEqual([119, 119, 122, null]);

    if (kind === 'native') b.addStream(shared);
    else b.addStreams([shared]);
    const local = b.getStream('Heart Rate');
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(b);
    shared.useFilter({ filterData: values => {
      values[0] = 999;

      return values;
    } });
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
    b.getAllStreams().push(shared);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(b);
    expect(a.getStreamData(shared)).toEqual([999, 119, 122, null]);
    expect(b.getStreamData(shared)).toEqual([119, null, 122, null]);
    expect(b.getStreamData(shared)).toEqual(b.getStreamData('Heart Rate'));
    expect(b.getStreamData(shared, new Date(1000), new Date(2000))).toEqual([null, 122]);
    expect(b.hasStreamData(shared)).toBe(true);
    expect(b.hasStreamData(shared, new Date(1000), new Date(2000))).toBe(true);
    expect(b.getAllStreams().filter(stream => stream.type === 'Heart Rate')).toEqual([local]);
    expect(shared.getSamples()).toEqual(original);
    expect(shared.getRecordingRevision()).toBe(0);

    // A detached temporary stream with the same type is still an explicit read target.
    const temporary = new Stream('Heart Rate', [42, 43]);
    expect(b.getStreamData(temporary)).toEqual([42, 43]);
    expect(b.getStreamData(temporary, new Date(0), new Date(1000))).toEqual([42, 43]);
    b.removeStream(shared);
    expect(b.hasStreamData('Heart Rate')).toBe(false);
    expect(b.hasStreamData(shared)).toBe(false);
    expect(b.hasStreamData(local)).toBe(false);
    expect(() => b.getStreamData(shared)).toThrow();
    expect(a.getStreamData(shared)).toEqual([999, 119, 122, null]);
    b.addStream(shared);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(b);
    expect(b.getStreamData(shared)).toEqual([119, null, 122, null]);
    const reattached = b.getStream('Heart Rate');
    b.clearStreams();
    expect(b.hasStreamData(shared)).toBe(false);
    expect(b.hasStreamData(reattached)).toBe(false);
    expect(b.getStreamData(temporary)).toEqual([42, 43]);
    // Internal clear/re-add normalization can reattach the very same local stream.
    b.addStreams([reattached]);
    expect(b.getStreamData(shared)).toEqual([119, null, 122, null]);
    b.removeStream('Heart Rate');
    expect(b.hasStreamData(shared)).toBe(false);
  });

  it('removes legacy phantom occupancy and filling when a contributing sensor is removed', () => {
    const activity = new Activity(new Date(0), new Date(3000), ActivityTypes.Cycling, new Creator('Synthetic'));
    const hr = new Stream('Heart Rate', [119, null, 122, null]);
    activity.addStreams([hr, new Stream('Power', [null, 200, null, null])]);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
    expect(hr.getData()).toEqual([119, 119, 122, null]);
    expect(activity.generateTimeStream().getData()).toEqual([0, 1, 2, null]);
    activity.removeStream('Power');
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
    expect(hr.getData()).toEqual([119, null, 122, null]);
    expect(hr.getUnfilteredData()).toEqual([119, null, 122, null]);
    expect(activity.generateTimeStream().getData()).toEqual([0, null, 2, null]);
  });

  it('uses null for all absent native display values in direct and time-based activity reads', () => {
    for (const [samples, expected] of [
      [[{ time: 100, value: 118 }, { time: 2100, value: 122 }], [118, 118, 122, null]],
      [[{ time: 100, value: null, validity: 'invalid' }, { time: 2100, value: 999, validity: 'invalid' }], [null, null, null, null]]
    ] as const) {
      const activity = new Activity(new Date(10000), new Date(13000), ActivityTypes.Cycling, new Creator('Synthetic'));
      const stream = Stream.fromSamples('Heart Rate', samples);
      activity.addStreams([stream, new Stream('Power', [100, 200, null, null])]);
      ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
      const duration = expected.map((value, index) => ({ time: index * 1000, value }));
      const time = expected.map((value, index) => ({ time: 10000 + index * 1000, value }));
      expect(stream.getData()).toEqual(expected);
      expect(activity.getStreamData('Heart Rate')).toEqual(expected);
      expect(stream.getStreamDataByDuration()).toEqual(duration);
      expect(activity.getStreamDataByDuration('Heart Rate')).toEqual(duration);
      expect(stream.getStreamDataByTime(activity.startDate)).toEqual(time);
      expect(activity.getStreamDataByTime('Heart Rate')).toEqual(time);
    }
  });

  it('accepts a legacy structural stream without requiring constructor identity', () => {
    const backing = new Stream('Power', [100, 200, null]);

    const structural: StreamInterface = {
      type: backing.type,
      useFilter(filter) {
        backing.useFilter(filter);

        return this;
      },
      clearFilters() {
        backing.clearFilters();

        return this;
      },
      hasFilter: () => backing.hasFilter(),
      getData: (onlyNumeric, filterInfinity) => backing.getData(onlyNumeric, filterInfinity),
      setData(values) {
        backing.setData(values);

        return this;
      },
      getStreamDataByTime: (date, onlyNumeric, filterInfinity) => backing.getStreamDataByTime(date, onlyNumeric, filterInfinity),
      getStreamDataByDuration: (offset, onlyNumeric, filterInfinity) => backing.getStreamDataByDuration(offset, onlyNumeric, filterInfinity),
      isExportable: () => backing.isExportable(),
      toJSON: () => backing.toJSON()
    };

    const a = new Activity(new Date(0), new Date(3000), ActivityTypes.Cycling, new Creator('Synthetic'));
    const b = new Activity(new Date(0), new Date(3000), ActivityTypes.Cycling, new Creator('Synthetic'));
    a.addStream(structural);
    b.addStreams([structural]);
    expect(a.getStreamData(structural)).toEqual([100, 200, null]);
    a.addDataToStream('Power', new Date(1000), 300);
    expect(a.getStreamData('Power')).toEqual([100, 300, null]);
    expect(b.getStreamData('Power')).toEqual([100, 200, null]);
    ActivityUtilities.cloneStream(a, 'Power', 'Altitude');
    expect(a.getStreamData('Altitude')).toEqual([100, 300, null]);
    a.removeStream(structural);
    expect(a.hasStreamData('Power')).toBe(false);
  });

  it('retains explicit beat timing when attaching or shaping a pre-native structural IBI stream', () => {
    const backing = new IBIStream([800, 900], [900, 5000]);

    const legacy = {
      type: backing.type,
      useFilter() { return this; },
      clearFilters() { return this; },
      hasFilter: () => false,
      getData: () => backing.getData(),
      setData(values: (number | null)[]) {
        backing.setData(values);

        return this;
      },
      getStreamDataByTime: backing.getStreamDataByTime.bind(backing),
      getStreamDataByDuration: backing.getStreamDataByDuration.bind(backing),
      getSampleTimes: () => backing.getSampleTimes(),
      isExportable: () => backing.isExportable(),
      toJSON: () => backing.toJSON()
    };

    const a = new Activity(new Date(0), new Date(5000), ActivityTypes.Cycling, new Creator('Synthetic'));
    const b = new Activity(new Date(0), new Date(5000), ActivityTypes.Cycling, new Creator('Synthetic'));
    a.addStream(legacy);
    b.addStreams([legacy]);
    expect(b.getStream('IBI').toJSON()).toEqual(legacy.toJSON());
    expect(b.getStreamDataByDuration('IBI')).toEqual(a.getStreamDataByDuration('IBI'));
    expect(() => a.addDataToStream('IBI', new Date(1000), 999)).toThrow();
    expect(backing.getSampleTimes()).toEqual([900, 5000]);
    ActivityUtilities.shapeStream('IBI', a, values => values.map(value => value * 2));
    const projected = a.getStream('IBI');

    if (!(projected instanceof Stream)) throw new Error('Expected native IBI recording');
    expect(projected.getSamples()).toEqual(backing.getSamples());
    expect(projected.getData()).toEqual([null, 1600, null, null, null, 1800]);
    expect(b.getStreamDataByDuration('IBI')).toEqual(backing.getStreamDataByDuration());
  });

  it('protects every public compatibility view after internal calculations and regeneration', () => {
    const activity = new Activity(new Date(0), new Date(3000), ActivityTypes.Cycling, new Creator('Synthetic'));
    const stream = new Stream('Heart Rate', [118, null, 122, null]);
    activity.addStreams([stream, new Stream('Power', [null, 200, null, null])]);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
    const original = stream.getUnfilteredData();
    const unfilled = stream.getUnfilledCompatibilityData();
    const display = stream.getUnfilteredCompatibilityData();
    const data = activity.getStreamData('Heart Rate');

    for (const view of [original, unfilled, display, data]) {
      expect(Object.isFrozen(view)).toBe(true);
      expect(Reflect.set(view, 0, 999)).toBe(false);
      expect(Reflect.deleteProperty(view, '1')).toBe(false);
    }

    stream.setDataAtIndex(0, 117);
    expect(original).toEqual([118, null, 122, null]);
    expect(display).toEqual([118, 118, 122, null]);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
    expect(stream.getData()).toEqual([117, 117, 122, null]);
  });

  it('uses the actual aggregate contributors and prevents interpolation across mixed buckets', () => {
    const stream = Stream.fromSamples('Power', [
      { time: 0, value: 10 },
      { time: 300, value: null, validity: 'invalid' },
      { time: 900, value: 20 },
      { time: 3000, value: 40 }
    ]);

    expect(stream.getData({ resolution: 1000, aggregation: 'first', fill: 'previous', maxFillGap: 100 })).toEqual([
      10,
      null,
      null,
      40
    ]);
    expect(stream.getData({ resolution: 1000, aggregation: 'last', fill: 'previous', maxFillGap: 100 })).toEqual([
      20,
      20,
      null,
      40
    ]);
    expect(stream.getData({ resolution: 1000, aggregation: 'min', fill: 'linear' })).toEqual([10, null, null, 40]);
    expect(stream.getData({ resolution: 1000, aggregation: 'average', fill: 'linear' })).toEqual([15, null, null, 40]);
    expect(stream.getData({ resolution: 1000, aggregation: 'max', fill: 'linear' })[1]).toBeCloseTo(80 / 3);
    expect(stream.getData({ resolution: 1000, aggregation: 'max', fill: 'linear' })[2]).toBeCloseTo(100 / 3);

    const rightMixed = Stream.fromSamples('Power', [
      { time: 0, value: 10 },
      { time: 2100, value: 30 },
      { time: 2200, value: null, validity: 'invalid' },
      { time: 2900, value: 40 }
    ]);

    expect(rightMixed.getData({ resolution: 1000, aggregation: 'first', fill: 'linear' })).toEqual([10, 20, 30]);
    expect(rightMixed.getData({ resolution: 1000, aggregation: 'last', fill: 'linear' })).toEqual([10, null, 40]);
  });

  it.each([
    ['discontinuity', 'missing'], ['discontinuity', 'invalid'],
    ['segment', 'missing'], ['segment', 'invalid']
  ] as const)('suppresses previous fill before structural markers even without a later anchor (%s, %s)', (kind, validity) => {
    const start: NativeSampleInput = { time: 0, value: 10, evidence: { segmentId: 'old' } };

    const marker: NativeSampleInput = {
      time: 3000, value: null, validity,
      evidence: kind === 'segment' ? { segmentId: 'new' } : { discontinuityBefore: true }
    };

    const anchor: NativeSampleInput = { time: 4000, value: 50 };
    const stream = Stream.fromSamples('Power', [start, marker, anchor]);
    const terminal = Stream.fromSamples('Power', [start, marker]);
    const options = { resolution: 1000, fill: 'previous' as const };

    expect(stream.getData(options)).toEqual([10, null, null, null, 50]);
    expect(stream.getData({ ...options, end: 4000 })).toEqual([10, null, null, null]);
    expect(stream.getData({ ...options, end: 3000 })).toEqual([10, 10, 10]);
    expect(terminal.getData(options)).toEqual([10, null, null, null]);
    expect(terminal.getData({ ...options, end: 5000 })).toEqual([10, null, null, null, null]);
    expect(stream.getData({ ...options, end: 4000, fill: 'linear' })).toEqual([10, null, null, null]);
    stream.releaseCachedViews();
    terminal.releaseCachedViews();
    expect(stream.getData({ ...options, end: 4000 })).toEqual([10, null, null, null]);
    expect(terminal.getData(options)).toEqual([10, null, null, null]);
  });

  it.each(['missing', 'invalid'] as const)('retains previous fill within a bounded range without a structural break (%s)', validity => {
    const stream = Stream.fromSamples('Power', [
      { time: 0, value: 10 }, { time: 3000, value: null, validity }, { time: 4000, value: 50 }
    ]);

    const options = { resolution: 1000, fill: 'previous' as const };
    const markerValue = validity === 'invalid' ? null : 10;
    expect(stream.getData(options)).toEqual([10, 10, 10, markerValue, 50]);
    expect(stream.getData({ ...options, end: 4000 })).toEqual([10, 10, 10, markerValue]);
  });

  it('restarts previous and linear filling at the new segment and pause endpoint', () => {
    const observations: NativeSampleInput[] = [
      { time: 0, value: 10 },
      { time: 2000, value: 20, evidence: { discontinuityBefore: true } },
      { time: 4000, value: 40 }
    ];

    const segmented = Stream.fromSamples('Power', observations);
    expect(segmented.getData({ resolution: 1000, fill: 'previous' })).toEqual([10, null, 20, 20, 40]);
    expect(segmented.getData({ resolution: 1000, fill: 'linear' })).toEqual([10, null, 20, 30, 40]);

    const paused = Stream.fromSamples(
      'Power',
      observations.map(({ time, value }) => ({ time, value })),
      { discontinuities: [{ start: 1000, end: 2000 }] }
    );

    expect(paused.getData({ resolution: 1000, fill: 'previous' })).toEqual([10, null, 20, 20, 40]);
    expect(paused.getData({ resolution: 1000, fill: 'linear' })).toEqual([10, null, 20, 30, 40]);

    const tied = Stream.fromSamples('Power', [
      { time: 0, value: 10 },
      { time: 0, value: null, validity: 'invalid' },
      { time: 0, value: 20 },
      { time: 2000, value: 40 }
    ]);

    expect(tied.getData({ resolution: 1000, aggregation: 'first', fill: 'previous' })).toEqual([10, null, 40]);
    expect(tied.getData({ resolution: 1000, aggregation: 'last', fill: 'previous' })).toEqual([20, 20, 40]);
  });
});

it('retains exact fractional source activity bounds only when supplied', () => {
  const ordinary = Stream.fromSamples('Power', [{ time: 100, value: 200 }], { sourceId: 'fit:synthetic' });
  expect(Object.prototype.hasOwnProperty.call(ordinary.getNativeTimingEvidence(), 'activityBounds')).toBe(false);
  const bounds = { start: 0.75, end: 8481.75 };
  const ibi = new IBIStream([771], [771.75], false, { sourceId: 'suunto:RR', activityBounds: bounds });
  bounds.start = 500;
  expect(ibi.getNativeTimingEvidence()?.activityBounds).toEqual({ start: 0.75, end: 8481.75 });
  expect(Object.isFrozen(ibi.getNativeTimingEvidence()?.activityBounds)).toBe(true);
  expect(ibi.clone().getNativeTimingEvidence()).toEqual(ibi.getNativeTimingEvidence());
});
