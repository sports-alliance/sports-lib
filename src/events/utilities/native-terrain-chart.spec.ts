import { Activity } from '../../activities/activity';
import { ActivityTypes } from '../../activities/activity.types';
import { activeRecordingSegments } from '../../activities/active-recording-timeline';
import { recordingTimeline, setRecordingTimeline } from '../../activities/activity-recording-timeline';
import { Creator } from '../../creators/creator';
import { DataAltitude } from '../../data/data.altitude';
import { DataGrade } from '../../data/data.grade';
import { DataGradeSmooth } from '../../data/data.grade-smooth';
import { DataSpeed } from '../../data/data.speed';
import { DataStartEvent } from '../../data/data.start-event';
import { DataStopEvent } from '../../data/data.stop-event';
import type { NativeSample } from '../../streams/native-stream';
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
