import { Activity } from '../../activities/activity';
import { ActivityTypes } from '../../activities/activity.types';
import { activeRecordingSegments } from '../../activities/active-recording-timeline';
import { recordingTimeline, setRecordingTimeline } from '../../activities/activity-recording-timeline';
import { Creator } from '../../creators/creator';
import { DataAltitude } from '../../data/data.altitude';
import { DataGrade } from '../../data/data.grade';
import { DataGradeAdjustedSpeed } from '../../data/data.grade-adjusted-speed';
import { DataGradeSmooth } from '../../data/data.grade-smooth';
import { DataSpeed } from '../../data/data.speed';
import { DataStartEvent } from '../../data/data.start-event';
import { DataStopEvent } from '../../data/data.stop-event';
import { beginChartGrade, registerChartAdjustment, type NativeSample, type NativeSampleInput, type NativeTimingEvidence } from '../../streams/native-stream';
import { transformRecording } from '../../streams/recording-transform';
import { Stream } from '../../streams/stream';
import { chartGradePair } from '../../streams/stream-internal';
import { ActivityUtilities } from './activity.utilities';
import { prepareGeneratedGrade, type GeneratedGradeTiming } from './generated-grade-timing';
import { nativeGradeFromDistance } from './native-terrain';
import { nativeAdjustedSpeedFromGrade, streamMeasurementTiming } from './native-terrain-overlap';

const leg = (end = 4000) => new Activity(new Date(0), new Date(end), ActivityTypes.Running, new Creator('Synthetic'));

function terrain(period = 1000, gap = 0, originFractionMs = 0) {
  const close = 2 * period, resume = close + gap, end = resume + 2 * period;
  const activity = leg(Math.floor(end + originFractionMs));
  setRecordingTimeline(activity, { originFractionMs, start: 0, end });

  if (gap >= 1000) activity.setAllEvents([new DataStopEvent(close / 1000), new DataStartEvent(resume / 1000)]);
  const times = [0, period, close, ...(gap ? [resume] : []), resume + period, end];
  const heights = [100, 101, 103, ...(gap ? [103] : []), 102, 100];
  const source = Stream.fromSamples(DataAltitude.type, times.map((time, i) => ({ time, id: `h${i}`, value: heights[i] })));
  const speed = Stream.fromSamples(DataSpeed.type, times.map((time, i) => ({ time, value: i === 1 ? 0 : 3.75 })));

  const distance = {
    bounds: { start: 0, end }, geographic: false, sourceInterval: true,
    steps: [0, period, resume, resume + period].map((start, id) => ({ id, start, end: start + period, meters: 10, breakBefore: id === 2 }))
  };

  const inputs = { source, smooth: false };
  const ordinary = nativeGradeFromDistance(activity, inputs, distance, true);
  let reuse: GeneratedGradeTiming | undefined;
  const pair = nativeGradeFromDistance(activity, inputs, distance, true, true, timing => { reuse = timing; });

  if (!reuse) throw new Error('Expected generated chart timing');

  return { activity, speed, pair, ordinary, reuse, inputs, distance };
}

function snapshot(stream: Stream) {
  return { samples: stream.getSamples(), data: stream.getData(), support: stream.getIntervalSupport(),
    sparse: stream.getClosingDisplayPoints(), legacy: stream.toJSON(), native: stream.toJSON({ format: 'native' }) };
}

it.each([
  { period: 1000, gap: 0, origin: 0 },
  { period: 1000.125, gap: 0, origin: 0.25 },
  { period: 1000.125, gap: 0.125, origin: 0.375 },
  { period: 1000, gap: 3000, origin: 0 }
])('reuses the exact forward timing across sections with period $period, gap $gap and origin $origin', ({ period, gap, origin }) => {
  const { activity, speed, pair, ordinary, reuse } = terrain(period, gap, origin);
  const [raw, smooth] = pair, active = activeRecordingSegments(activity);
  expect(raw.getNativeSampling()).toBe(smooth.getNativeSampling());
  expect(ordinary[0].getNativeSampling()).not.toBe(ordinary[1].getNativeSampling());
  expect(raw.getNativeTimingEvidence()).not.toBe(smooth.getNativeTimingEvidence());
  expect(raw.getData()).not.toEqual(smooth.getData());
  expect(pair.map(snapshot)).toStrictEqual(ordinary.map(snapshot));

  const timing = reuse(activity, smooth, active);
  expect(timing).toStrictEqual(streamMeasurementTiming(activity, smooth, active));
  expect(timing?.intervals.map(interval => interval.run)).toEqual([0, 0, 1, 1]);
  expect(timing?.activeDurationMs).toBe(period * 4 + (gap < 1000 ? gap : 0));
  expect(timing?.issues).toEqual(gap ? [] : [{ kind: 'discontinuity', start: 2 * period, end: 2 * period }]);
  timing?.intervals.forEach((interval, index) => expect(interval.sample).toBe(timing.observations[index].sample));

  const checked = jest.fn(reuse);
  const adjusted = nativeAdjustedSpeedFromGrade(activity, speed, smooth, checked);
  expect(checked).toHaveBeenCalledTimes(1);
  expect(adjusted.preparation?.grade?.timing).toBe(checked.mock.results[0].value);
  expect(adjusted.supported).toBe(true);
  expect(snapshot(adjusted.stream)).toStrictEqual(snapshot(nativeAdjustedSpeedFromGrade(activity, speed, ordinary[1]).stream));
});

it('keeps ordinary, empty and unsmoothed generation on the independent path', () => {
  const { activity, inputs, distance } = terrain();
  const offer = jest.fn();
  nativeGradeFromDistance(activity, inputs, distance, true, false, offer);
  expect(nativeGradeFromDistance(activity, inputs, distance, false, true, offer)).toHaveLength(1);
  expect(nativeGradeFromDistance(activity, inputs, null, true, true, offer).map(stream => stream.getSamples())).toEqual([[], []]);
  expect(offer).not.toHaveBeenCalled();
});

it('rejects a different owner, revision, recording, active range or fractional origin and resolves edits normally', () => {
  const { activity, speed, pair: [raw, smooth], reuse } = terrain();
  const active = activeRecordingSegments(activity);
  const supplied = Stream.fromSamples(smooth.type, smooth.getSamples(), smooth.getNativeTimingEvidence());
  expect(reuse(leg(), smooth, active)).toBeUndefined();
  expect(reuse(activity, raw, active)).toBeUndefined();
  expect(reuse(activity, supplied, active)).toBeUndefined();
  expect(reuse(activity, smooth.clone(), active)).toBeUndefined();
  expect(reuse(activity, smooth, [])).toBeUndefined();
  expect(reuse(activity, smooth, [{ start: 0.125, end: 4000 }])).toBeUndefined();
  setRecordingTimeline(activity, { start: 0, end: 4000, originFractionMs: 0.25 });
  expect(reuse(activity, smooth, active)).toBeUndefined();
  setRecordingTimeline(activity, { start: 0, end: 4000, originFractionMs: 0 });
  expect(reuse(activity, smooth, active)).toBeDefined();

  smooth.updateSample('h0', 5);
  expect(reuse(activity, smooth, active)).toBeUndefined();

  for (const stream of [supplied, smooth]) {
    const adjusted = nativeAdjustedSpeedFromGrade(activity, speed, stream, reuse);
    expect(adjusted.preparation?.grade?.timing).toStrictEqual(streamMeasurementTiming(activity, stream));
    expect(snapshot(adjusted.stream)).toStrictEqual(snapshot(nativeAdjustedSpeedFromGrade(activity, speed, stream).stream));
  }
});

const row = (id: number, time: number): NativeSample => ({ id, time, value: 10, validity: 'valid', origin: 'calculated',
  evidence: { interval: { direction: 'starting', durationMs: 1000 } } });

it.each([
  ['tied owner', row(1, 0)],
  ['overlapping support', row(1, 999.875)],
  ['past the leg end', row(1, 3000.125)],
  ['missing value', { ...row(1, 1000), value: null, validity: 'missing' }],
  ['absent evidence', { ...row(1, 1000), evidence: undefined }],
  ['segment', { ...row(1, 1000), evidence: { ...row(1, 1000).evidence, segmentId: 1 } }],
  ['clipped support', { ...row(1, 1000), evidence: { interval: { direction: 'starting', durationMs: 1000, support: { startOffsetMs: 0, endOffsetMs: 900 } } } }],
  ['backward support', { ...row(1, 1000), evidence: { interval: { direction: 'ending', durationMs: 1000 } } }]
] satisfies [string, NativeSample][])('defers %s to the full measurement resolver', (_reason, second) => {
  const activity = leg(), active = activeRecordingSegments(activity), bounds = recordingTimeline(activity);
  const grade = Stream.fromSamples(DataGradeSmooth.type, [row(0, 0), second], { activityBounds: bounds });
  const reuse = prepareGeneratedGrade(activity, grade, 2, bounds, active);
  expect(reuse(activity, grade, active)).toBeUndefined();
  const speed = Stream.fromSamples(DataSpeed.type, [0, 1000, 2000].map(time => ({ time, value: 3 })));
  const adjusted = nativeAdjustedSpeedFromGrade(activity, speed, grade, reuse);
  expect(adjusted.preparation?.grade?.timing).toStrictEqual(streamMeasurementTiming(activity, grade, active));
});

describe('compact chart adjustments', () => {
  const bounds = { start: -1000, end: 20000 };

  const make = (samples: NativeSampleInput[], timing: NativeTimingEvidence = { activityBounds: bounds }) =>
    Stream.fromSamples(DataGradeAdjustedSpeed.type, samples, timing);

  function expectCompact(stream: Stream) {
    // Both paths share a default interval. Only the compact path skips the
    // per-batch scalar evidence store normally created for these samples.
    expect(stream).toHaveProperty('native.defaultOverride.origin', 'calculated');
    expect(stream).not.toHaveProperty('native.scalarEvidence', expect.anything());
  }

  afterEach(() => { jest.restoreAllMocks(); });

  it.each([0, 3000])('compacts the chart producer only and preserves projected support with gap %i', async gap => {
    const { activity, speed, pair, ordinary, reuse } = terrain(1000, gap);
    const projection = jest.spyOn(await import('../../streams/stream-internal'), 'projectIntervalSupport');
    const chart = nativeAdjustedSpeedFromGrade(activity, speed, pair[1], reuse).stream;
    const [overlaps] = projection.mock.calls[0];
    expect(overlaps).toHaveLength(4);
    expect(new Set(overlaps.map(sample => sample.evidence?.interval)).size).toBe(4);
    const full = nativeAdjustedSpeedFromGrade(activity, speed, ordinary[1]).stream;
    expectCompact(chart);
    expect(full).toHaveProperty('native.scalarEvidence', expect.anything());
    expect(snapshot(chart)).toStrictEqual(snapshot(full));
    expect(chart.getSamples().map(sample => sample.time)).toEqual([0, 1000, 2000 + gap, 3000 + gap]);
    expect(chart.getIntervalSupport()?.durations).toEqual([1, 1, ...Array(gap / 1000).fill(null), 1, 1, null]);
  });

  it.each([
    [0], [0, 1000, 2000], [100, 1300, 2500], [1, 1, 1, 1001], [0.125, 1200.125, 3500.25],
    [-15, 1000, 1000, 1010], [-0, 1, 2.25], [0, 1000, 2000, 9000, 10000]
  ].map(times => ({ times })))('preserves independent values and exact times $times for one construction', ({ times }) => {
    const samples = times.map((time, index) => ({ ...row(index, time), value: index === 0 ? -0 : index / 3 }));
    const timing = { activityBounds: { ...bounds }, discontinuities: [{ start: 3000, end: 9000 }] };
    const full = make(samples, timing);
    registerChartAdjustment(samples);
    const compact = make(samples, timing);
    expectCompact(compact);
    const replay = make(samples, timing);
    expect(replay).toHaveProperty('native.scalarEvidence', expect.anything());
    expect(compact.getNativeSampling()).toStrictEqual(full.getNativeSampling());
    expect(compact.getSamples().map(sample => sample.time)).toStrictEqual(times);
    expect(compact.getSamples({ start: 0, end: 2500 })).toStrictEqual(full.getSamples({ start: 0, end: 2500 }));
    expect(Object.isFrozen(compact.getSamples()[0].evidence?.interval)).toBe(true);
    samples[0].value = 42;
    samples[0].time = 11000;
    Object.assign(samples[0].evidence!.interval!, { durationMs: 200 });
    timing.discontinuities[0].start = 2500;
    timing.activityBounds.end = 22000;
    expect(compact.getSamples()).toStrictEqual(full.getSamples());
    expect(compact.getNativeTimingEvidence()).toStrictEqual(full.getNativeTimingEvidence());
    expect(compact.getSamples()[0].value).toBe(-0);
  });

  it.each([{ times: [-0, 1000, 2000] }, { times: [-1000, -0, 1000] }])('keeps ordinary sampling for signed zero on a regular grid $times', ({ times }) => {
    const samples = times.map((time, index) => row(index, time));
    const full = make(samples);
    registerChartAdjustment(samples);
    const chart = make(samples);
    expect(chart.getNativeSampling()).toStrictEqual(full.getNativeSampling());
    expect(chart.getSamples()).toStrictEqual(full.getSamples());
    expect(chart).toHaveProperty('native.scalarEvidence', expect.anything());
  });

  it('uses the exact values and times checked during irregular construction', () => {
    let timeReads = 0, valueReads = 0;

    const last = {
      ...row(2, 0),
      get time() { return ++timeReads === 1 ? 2500.125 : 3000; },
      get value() { return ++valueReads === 1 ? 3.75 : Infinity; }
    };

    const samples = [row(0, 0), row(1, 1000), last];
    registerChartAdjustment(samples);
    const compact = make(samples);
    expectCompact(compact);
    expect(compact.getSamples()[2]).toMatchObject({ time: 2500.125, value: 3.75 });
    expect([timeReads, valueReads]).toEqual([1, 1]);
  });

  it.each([
    { id: 100 }, { id: undefined }, { value: -1 }, { id: 'alternate' }, { origin: 'recorded' }, { origin: 'edited' },
    { validity: 'invalid', value: NaN }, { validity: 'missing', value: null }, { evidence: undefined },
    { evidence: { interval: { direction: 'starting', durationMs: 500 } } },
    { evidence: { interval: { direction: 'ending', durationMs: 1000 } } },
    { evidence: { interval: { direction: 'starting', durationMs: 1000 }, sourceValue: 1 } },
    { evidence: { interval: { direction: 'starting', durationMs: 1000, support: { startOffsetMs: 0, endOffsetMs: 900 } } } }
  ] satisfies Partial<NativeSampleInput>[])('keeps general storage for competing sample evidence %p', change => {
    const samples = [row(0, 0), { ...row(1, 1000), ...change }, row(2, 2000)];
    const full = make(samples);
    registerChartAdjustment(samples);
    const fallback = make(samples);
    expect(fallback).toHaveProperty('native.scalarEvidence', expect.anything());
    expect(fallback.getSamples()).toStrictEqual(full.getSamples());
    samples[1] = row(1, 1000);
    expect(make(samples)).toHaveProperty('native.scalarEvidence', expect.anything());
  });

  it.each(['hidden', 'inherited'])('preserves %s source evidence and validates timestamp edits', kind => {
    const withEvidence = (key: string, value: string | boolean) => {
      const samples = [row(0, 0), row(1, 1000)];
      const evidence = samples[1].evidence!;

      if (kind === 'hidden') Object.defineProperty(evidence, key, { value });
      else Object.setPrototypeOf(evidence, { [key]: value });
      registerChartAdjustment(samples);

      return make(samples);
    };

    const fallback = withEvidence('sourceId', 'sensor');
    expect(fallback.getSamples()[1].evidence?.sourceId).toBe('sensor');
    expect(fallback).toHaveProperty('native.scalarEvidence', expect.anything());
    expect(() => withEvidence('timestampEdited', true)).toThrow(/timestamp edit/);
  });

  it.each([
    { sensorId: 'other' }, { sourceId: 'source' }, { timestampPrecisionMs: 1 }, { omittedMeasurements: [] },
    { acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 1 } }
  ] satisfies NativeTimingEvidence[])('keeps the ordinary constructor for additional timing %p', extra => {
    const samples = [row(0, 0)];
    const timing = { activityBounds: bounds, ...extra };
    registerChartAdjustment(samples);
    expect(make(samples, timing)).toHaveProperty('native.scalarEvidence', expect.anything());
  });

  it.each([
    [{ id: 0 }, /identity/], [{ id: 3.1 }, /identity/], [{ time: NaN }, /finite and ordered/], [{ time: -1 }, /finite and ordered/],
    [{ value: Infinity }, /validity/], [{ value: NaN }, /validity/], [{ value: null }, /validity/],
    [{ evidence: { timestampEdited: true } }, /timestamp edit/],
    [{ evidence: { interval: { direction: 'starting', durationMs: -1 } } }, /native interval/]
  ] satisfies [Partial<NativeSampleInput>, RegExp][])('retains validation errors for %p', (change, message) => {
    const samples = [row(0, 0), { ...row(1, 1000), ...change }];
    registerChartAdjustment(samples);
    expect(() => make(samples)).toThrow(message);
    samples[1] = row(1, 1000);
    expect(make(samples)).toHaveProperty('native.scalarEvidence', expect.anything());
  });

  it('leaves empty batches empty and rejects unknown runtime metadata', () => {
    const empty: NativeSample[] = [];
    registerChartAdjustment(empty);
    expect(make(empty).getSamples()).toEqual([]);

    for (const key of ['origin', 'validity']) {
      const samples = [row(0, 0)];
      Reflect.set(samples[0], key, 'unsupported');
      registerChartAdjustment(samples);
      expect(() => make(samples)).toThrow(/validity or origin/);
    }
  });

  it('consumes the internal offer on timing errors, segment checks and unrelated stream types', async () => {
    expect(await import('../../index')).not.toHaveProperty('registerChartAdjustment');
    const samples = [row(0, 0)];
    registerChartAdjustment(samples);
    expect(() => make(samples, { activityBounds: { start: 1, end: 0 } })).toThrow(/activity bounds/);
    expect(make(samples)).toHaveProperty('native.scalarEvidence', expect.anything());
    const segmented = { activityBounds: bounds, recordingSegments: [{ id: 1, ...bounds }] };
    registerChartAdjustment(samples);
    expect(make(samples, segmented)).toHaveProperty('native.scalarEvidence', expect.anything());
    const mismatched = [{ ...samples[0], evidence: { ...samples[0].evidence, segmentId: 2 } }];
    registerChartAdjustment(mismatched);
    expect(() => make(mismatched, segmented)).toThrow(/segment ownership/);
    registerChartAdjustment(samples);
    expect(Stream.fromSamples(DataSpeed.type, samples, { activityBounds: bounds })).toHaveProperty('native.scalarEvidence', expect.anything());
    expect(make(samples)).toHaveProperty('native.scalarEvidence', expect.anything());
  });
});

it('stores the exact smooth value validated during paired construction', () => {
  // A fractional timestamp skips the separate compatibility weight projection.
  const source = row(0, 0.125);
  let reads = 0;
  const smooth = { ...source, get value() { return ++reads === 1 ? 7 : NaN; } };

  const [first, second] = chartGradePair.create!(DataGrade.type, DataGradeSmooth.type,
    [source], [smooth], { activityBounds: { start: 0, end: 2000 } }, 3, 2001);

  expect(first.getNativeSampling()).toBe(second.getNativeSampling());
  expect(second.getSamples()[0]).toMatchObject({ value: 7, validity: 'valid' });
  expect(reads).toBe(1);
});

it('keeps differing native evidence independent and still rejects invalid identities and values', () => {
  const raw = [row(0, 0), row(1, 1000)];

  const create = (second: NativeSample) => chartGradePair.create!(DataGrade.type, DataGradeSmooth.type,
    raw, [{ ...raw[0], value: -0 }, second], { activityBounds: { start: 0, end: 2000 } }, 3, 2001);

  for (const second of [{ ...raw[1], time: 999.875 }, { ...raw[1], id: 'alternate' }, row(1, 1000),
    { ...raw[1], origin: 'recorded' }, { ...raw[1], value: null, validity: 'missing' }] satisfies NativeSample[]) {
    const [first, other] = create(second);
    expect(first.getNativeSampling()).not.toBe(other.getNativeSampling());
    expect(other.getSamples()[0].value).toBe(-0);
    expect(other.getSamples()[1]).toEqual(second);
  }

  expect(() => create({ ...raw[1], id: 0 })).toThrow(/identity/);
  expect(() => create({ ...raw[1], value: Infinity })).toThrow(/validity/);
});

it.each([0, 1])('preserves independent edits, transfer, cropping and native JSON for chart grade column %i', index => {
  const { activity, pair, ordinary } = terrain();
  const current = pair[index], sibling = pair[1 - index];
  const before = snapshot(current), other = snapshot(sibling);
  expect(current.getIntervalSupport()?.durations).toEqual([1, 1, 1, 1, null]);
  expect(current.getIntervalSupport()?.durations).not.toBe(sibling.getIntervalSupport()?.durations);
  const copy = current.clone(), reopened = Stream.fromNativeJSON(JSON.parse(JSON.stringify(before.native)));
  const crop = (source: Stream) => transformRecording(source, { window: { start: 500.125, end: 3000 }, shift: -500.125 }, 4, 2500);
  expect(crop(copy).toJSON({ format: 'native' })).toStrictEqual(crop(ordinary[index]).toJSON({ format: 'native' }));

  const receiver = leg();
  activity.addStreams(pair);
  receiver.addStreams(activity.getAllStreams());
  const transferred = receiver.getStream(current.type);
  expect(transferred).not.toBe(current);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
  activity.editAndRecalculate(() => current.updateSample('h1', 42));
  expect(activity.hasStaleCalculations()).toBe(false);
  expect(current.getRecordingRevision()).toBe(1);
  expect(current.getSamples()[1].value).toBe(42);
  expect(snapshot(sibling)).toStrictEqual(other);
  expect(snapshot(copy)).toStrictEqual(before);
  expect(snapshot(reopened)).toStrictEqual(before);
  expect(transferred.toJSON({ format: 'native' })).toStrictEqual(before.native);
});

it('shares protected one-second grade evidence for one ordered batch while retaining precise IDs and durations', () => {
  const samples: NativeSample[] = [];
  const shared = beginChartGrade(samples);
  samples.push({ ...row(2, 0.125), value: -0, evidence: shared },
    { ...row(4, 1000.125), evidence: { interval: { direction: 'starting', durationMs: 1250 } } },
    { ...row(8, 2250.125), evidence: shared });
  const timing = { activityBounds: { start: 0, end: 4000 } };
  const chart = Stream.fromSamples(DataGrade.type, samples, timing);
  const ordinary = Stream.fromSamples(DataGrade.type, samples, timing);
  const [first, middle, last] = chart.getSamples();
  expect(snapshot(chart)).toStrictEqual(snapshot(ordinary));
  expect(first.value).toBe(-0);
  expect(first.evidence).toBe(last.evidence);
  expect(first.evidence).not.toBe(middle.evidence);
  expect(first.evidence).not.toBe(shared);
  expect(Object.isFrozen(first.evidence)).toBe(true);
  expect(Object.isFrozen(first.evidence?.interval)).toBe(true);
  const replay = ordinary.getSamples();
  expect(replay[0].evidence).not.toBe(replay[2].evidence);

  const independent: NativeSample[] = [];
  const next = beginChartGrade(independent);
  independent.push({ ...samples[0], evidence: next }, { ...samples[2], evidence: next });
  const another = Stream.fromSamples(DataGrade.type, independent, timing);
  expect(another.getSamples()[0].evidence).not.toBe(first.evidence);
  samples[1] = { ...samples[1], value: 42 };
  expect(chart.getSamples()[1]).toStrictEqual(middle);
  expect(ordinary.getSamples()[1]).toStrictEqual(middle);
});

it.each([
  { id: 'alternate' }, { id: undefined }, { id: -1 }, { id: -0 }, { time: 0 },
  { validity: 'missing', value: null }, { origin: 'recorded' },
  { evidence: { interval: { direction: 'starting', durationMs: 1000 }, sourceValue: 3 } },
  { evidence: { interval: { direction: 'starting', durationMs: 800, support: { startOffsetMs: 0, endOffsetMs: 400 } } } }
] satisfies Partial<NativeSampleInput>[])('preserves ordinary grade storage semantics for %p', change => {
  const samples: NativeSampleInput[] = [];
  const shared = beginChartGrade(samples);
  samples.push({ ...row(2, 0), evidence: shared }, { ...row(4, 1000), evidence: shared, ...change });
  const chart = Stream.fromSamples(DataGrade.type, samples);
  const ordinary = Stream.fromSamples(DataGrade.type, samples);
  expect(snapshot(chart)).toStrictEqual(snapshot(ordinary));
});

it.each([
  [{ id: 2 }, /identity/], [{ id: 2.5 }, /identity/], [{ id: Infinity }, /identity/],
  [{ time: -1 }, /finite and ordered/], [{ time: NaN }, /finite and ordered/],
  [{ value: Infinity }, /validity/], [{ evidence: { timestampEdited: true } }, /timestamp edit/]
] satisfies [Partial<NativeSampleInput>, RegExp][])('retains the grade constructor error for %p', (change, message) => {
  const samples: NativeSampleInput[] = [];
  const shared = beginChartGrade(samples);
  samples.push({ ...row(2, 0), evidence: shared }, { ...row(4, 1000), evidence: shared, ...change });
  expect(() => Stream.fromSamples(DataGrade.type, samples)).toThrow(message);
  expect(() => Stream.fromSamples(DataGrade.type, samples)).toThrow(message);
});

it('retains hidden and inherited evidence in an ordered grade batch', () => {
  const samples: NativeSample[] = [];
  const shared = beginChartGrade(samples);
  const hidden = Object.defineProperty({ ...shared }, 'sensorId', { value: 'hidden' });
  const inherited = Object.assign(Object.create({ sourceId: 'inherited' }), shared);
  samples.push({ ...row(2, 0), evidence: shared }, { ...row(4, 1000), evidence: hidden },
    { ...row(6, 2000), evidence: inherited }, { ...row(8, 3000), evidence: shared });
  const chart = Stream.fromSamples(DataGrade.type, samples);
  const ordinary = Stream.fromSamples(DataGrade.type, samples);
  expect(snapshot(chart)).toStrictEqual(snapshot(ordinary));
  expect(chart.getSamples()[1].evidence?.sensorId).toBe('hidden');
  expect(chart.getSamples()[2].evidence?.sourceId).toBe('inherited');
});

it.each([
  { period: 1000, gap: 0, origin: 0 },
  { period: 1000.125, gap: 0.125, origin: 0.375 },
  { period: 1000, gap: 3000, origin: 0 }
])('reads compact grade intervals forward across $period ms intervals and a $gap ms gap', ({ period, gap, origin }) => {
  const { activity, pair: [, smooth], reuse } = terrain(period, gap, origin);
  const active = activeRecordingSegments(activity);
  const full = reuse(activity, smooth, active)!;
  const cursor = reuse.chart!(activity, smooth, active)!;
  const probes = [-1, ...full.intervals.flatMap(({ start, end }) => [start, (start + end) / 2, end])];

  for (const time of probes) {
    const expected = full.intervals.find(interval => interval.end > time);
    expect(cursor(time)).toStrictEqual(expected && { start: expected.start, end: expected.end, run: expected.run, sample: { value: expected.sample.value } });
  }

  expect(reuse.chart!(leg(), smooth, active)).toBeUndefined();
  expect(reuse.chart!(activity, smooth.clone(), active)).toBeUndefined();
  expect(reuse.chart!(activity, smooth, [])).toBeUndefined();
  smooth.updateSample('h0', 5);
  expect(reuse.chart!(activity, smooth, active)).toBeUndefined();
});

it.each([
  { times: [0, 1000, 2000, 3000, 4000], compact: true },
  { times: [0, 3100], compact: false },
  { times: [0], compact: false }
])('keeps exact adjusted display, closing points and preparation for speed times $times', ({ times, compact }) => {
  const activity = leg(), bounds = recordingTimeline(activity), active = activeRecordingSegments(activity);
  const grade = Stream.fromSamples(DataGradeSmooth.type, [row(0, 0), row(1, 1000), row(2, 2000), row(3, 3000)], { activityBounds: bounds });
  const speed = Stream.fromSamples(DataSpeed.type, times.map((time, index) => ({ time, value: index === 1 ? 0 : 3.75 })));
  const reuse = prepareGeneratedGrade(activity, grade, 4, bounds, active);
  const before = snapshot(grade);
  const ordinary = nativeAdjustedSpeedFromGrade(activity, speed, grade, reuse);
  const chart = nativeAdjustedSpeedFromGrade(activity, speed, grade, reuse, true);
  expect(snapshot(chart.stream)).toStrictEqual(snapshot(ordinary.stream));
  expect(chart.supported).toBe(ordinary.supported);
  expect(chart.preparation?.speed?.timing).toStrictEqual(ordinary.preparation?.speed?.timing);
  expect(ordinary.preparation?.grade).toBeDefined();

  if (compact) expect(chart.preparation?.grade).toBeUndefined();
  else expect(chart.preparation?.grade?.timing).toStrictEqual(ordinary.preparation?.grade?.timing);
  expect(snapshot(grade)).toStrictEqual(before);
});

it.each([0, 1, 3, 5, 4.5])('refuses compact timing with an incorrect grade count %s', count => {
  const { activity, speed, pair: [, smooth] } = terrain();
  const active = activeRecordingSegments(activity);
  const reuse = prepareGeneratedGrade(activity, smooth, count, recordingTimeline(activity), active);
  expect(reuse.chart!(activity, smooth, active)).toBeUndefined();
  const chart = nativeAdjustedSpeedFromGrade(activity, speed, smooth, reuse, true);
  expect(chart.preparation?.grade?.timing).toStrictEqual(streamMeasurementTiming(activity, smooth, active));
  expect(snapshot(chart.stream)).toStrictEqual(snapshot(nativeAdjustedSpeedFromGrade(activity, speed, smooth).stream));
});

it.each([
  row(1, 0), row(1, 999.875), row(1, 3000.125),
  { ...row(1, 1000), value: null, validity: 'missing' },
  { ...row(1, 1000), evidence: { interval: { direction: 'ending', durationMs: 1000 } } },
  { ...row(1, 1000), evidence: { interval: { direction: 'starting', durationMs: 1000, support: { startOffsetMs: 0, endOffsetMs: 500 } } } }
] satisfies NativeSample[])('rejects uncertain compact grade rows %p and keeps general timing', second => {
  const activity = leg(), active = activeRecordingSegments(activity), bounds = recordingTimeline(activity);
  const grade = Stream.fromSamples(DataGradeSmooth.type, [row(0, 0), second], { activityBounds: bounds });
  const speed = Stream.fromSamples(DataSpeed.type, [0, 1000, 2000, 3000, 4000].map(time => ({ time, value: 3 })));
  const reuse = prepareGeneratedGrade(activity, grade, 2, bounds, active);
  expect(reuse.chart!(activity, grade, active)).toBeUndefined();
  const chart = nativeAdjustedSpeedFromGrade(activity, speed, grade, reuse, true);
  expect(chart.preparation?.grade?.timing).toStrictEqual(streamMeasurementTiming(activity, grade, active));
  expect(snapshot(chart.stream)).toStrictEqual(snapshot(nativeAdjustedSpeedFromGrade(activity, speed, grade).stream));
});

it('offers shared evidence from the numeric terrain producer and keeps chart legs independent', () => {
  const activity = leg(4500);
  const times = [0, 1000, 2500, 3500, 4500];
  const source = Stream.fromSamples(DataAltitude.type, times.map((time, index) => ({ id: index * 2, time, value: 100 + index })));

  const distance = { bounds: { start: 0, end: 4500 }, geographic: false, sourceInterval: true,
    steps: times.slice(0, -1).map((start, index) => ({ id: index, start, end: times[index + 1], meters: 10 })) };

  const produce = (chartOnly: boolean) => nativeGradeFromDistance(activity, { source, smooth: false }, distance, true, chartOnly);
  const pair = produce(true), other = produce(true), full = produce(false);
  expect(pair.map(snapshot)).toStrictEqual(full.map(snapshot));
  const [first, middle, last] = pair[0].getSamples();
  expect(first.evidence).toBe(last.evidence);
  expect(first.evidence).not.toBe(middle.evidence);
  expect(middle.evidence?.interval?.durationMs).toBe(1500);
  expect(first.evidence).not.toBe(other[0].getSamples()[0].evidence);
});
