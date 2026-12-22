import { Activity } from '../../activities/activity';
import { ActivityTypes } from '../../activities/activity.types';
import { activeRecordingSegments } from '../../activities/active-recording-timeline';
import { setRecordingTimeline } from '../../activities/activity-recording-timeline';
import { Creator } from '../../creators/creator';
import { DataHeartRate } from '../../data/data.heart-rate';
import { DataPowerDown } from '../../data/data.power-down';
import { DataPower } from '../../data/data.power';
import { DataStartEvent } from '../../data/data.start-event';
import { DataStopAllEvent } from '../../data/data.stop-all-event';
import { DataStopEvent } from '../../data/data.stop-event';
import { DataTimerTime } from '../../data/data.timer-time';
import { Stream } from '../../streams/stream';
import { transformRecording, type RecordingWindow } from '../../streams/recording-transform';
import { isNativeStream } from '../../streams/stream-views';
import { firstOverlappingSegment, measurementSupport, mergeRecordingWindows, ordinaryDurationOwners, recordingGapInteriors, inRecordingGapInterior } from './native-measurement-support';

const activity = (durationMs: number, startMs = 0) => new Activity(new Date(startMs), new Date(startMs + durationMs), ActivityTypes.Cycling, new Creator('Synthetic'));
const duration = (segments: readonly RecordingWindow[]) => segments.reduce((sum, segment) => sum + segment.end - segment.start, 0);

it('uses precise active bounds and only leg-owned located timer events', () => {
  const leg = activity(6000);
  setRecordingTimeline(leg, { originFractionMs: 0, start: 0.125, end: 6000.625 });
  leg.setAllEvents([
    new DataStopEvent(-1), new DataStopEvent(0.00005), new DataStartEvent(1), new DataStopEvent(2.000125),
    new DataStopAllEvent(2.5), new DataStartEvent(4.000175), new DataStartEvent(4.5),
    new DataPowerDown(5), new DataStopEvent(Infinity), new DataStartEvent(7)
  ]);
  const segments = activeRecordingSegments(leg);

  expect(segments).toEqual([{ start: 0.125, end: 2000.125 }, { start: 4000.175, end: 6000.625 }]);
  expect(duration(segments)).toBeCloseTo(4000.45, 10);

  const stream = Stream.fromSamples(DataPower.type, [{ time: 4000.1749999, value: 100 }, { time: 4000.175, value: 200 },
    { time: 6000.625, value: 300 }]);

  expect(stream.getSamples().map(sample => measurementSupport(sample, segments, 4100.175)))
    .toEqual([[], [{ start: 4000.175, end: 4100.175 }], []]);
});

it('retains the full active span independently of aggregate timer duration and stream recording breaks', () => {
  const leg = activity(6000);
  leg.addStat(new DataTimerTime(1));
  leg.addEvent(new DataPowerDown(1));
  leg.addStream(Stream.fromSamples(DataPower.type, [{ time: 0, value: 100 }, {
    time: 5000, value: 100, evidence: { discontinuityBefore: true }
  }], { sourceId: 'suunto:Power', discontinuities: [{ start: 1000, end: 5000 }] }));

  expect(activeRecordingSegments(leg)).toEqual([{ start: 0, end: 6000 }]);
});

it('keeps a historical timer position independent of stream discontinuities', () => {
  const leg = activity(6000);
  const suppliedResume = 4000.175 / 1000;
  leg.setAllEvents([new DataStopEvent(2), new DataStartEvent(suppliedResume)]);

  const first = Stream.fromSamples(DataPower.type, [{ time: 4000.175, value: 100 }],
    { sourceId: 'suunto:Power', discontinuities: [{ start: 2000, end: 4000.175 }] });

  const second = Stream.fromSamples(DataHeartRate.type, [{ time: 4000.1750000000006, value: 130 }],
    { sourceId: 'suunto:HR', discontinuities: [{ start: 2000, end: 4000.1750000000006 }] });

  expect(4000.1750000000006 / 1000).toBe(suppliedResume);
  expect(activeRecordingSegments(leg)).toEqual([{ start: 0, end: 2000 }, { start: 4000.1750000000006, end: 6000 }]);
  leg.addStream(first);
  expect(activeRecordingSegments(leg)).toEqual([{ start: 0, end: 2000 }, { start: 4000.1750000000006, end: 6000 }]);
  leg.addStream(second);
  expect(activeRecordingSegments(leg)).toEqual([{ start: 0, end: 2000 }, { start: 4000.1750000000006, end: 6000 }]);
});

it('preserves all-paused, repeated starts and a stable same-time restart boundary', () => {
  const leg = activity(5000);
  leg.addEvent(new DataStopAllEvent(0));
  leg.addEvent(new DataStopEvent(1));
  leg.addStat(new DataTimerTime(5));
  expect(activeRecordingSegments(leg)).toEqual([]);

  leg.setAllEvents([new DataStartEvent(1), new DataStopEvent(2), new DataStartEvent(2), new DataStartEvent(3)]);
  const segments = activeRecordingSegments(leg);
  expect(segments).toEqual([{ start: 0, end: 2000 }, { start: 2000, end: 5000 }]);

  const stream = Stream.fromSamples(DataPower.type, [{ time: 1500, value: 100 }, { time: 2000, value: 200 }, { time: 5000, value: 300 }]);
  expect(stream.getSamples().map(sample => measurementSupport(sample, segments, sample.time + 1000)))
    .toEqual([[{ start: 1500, end: 2000 }], [{ start: 2000, end: 3000 }], []]);

  // Inverse tie order remains a stop, so the subsequent point is ineligible.
  leg.setAllEvents([new DataStartEvent(2), new DataStopEvent(2)]);
  expect(activeRecordingSegments(leg)).toEqual([{ start: 0, end: 2000 }]);
});

it('requires a fresh ordinary point after a fractional pause and excludes the terminal point from forward support', () => {
  const leg = activity(60000);
  const stream = Stream.fromSamples(DataPower.type, Array.from({ length: 61 }, (_, second) => ({ time: second * 1000, value: 200 })));
  leg.addStream(stream);
  leg.setAllEvents([new DataStopEvent(20.5), new DataStartEvent(40.5)]);
  const segments = activeRecordingSegments(leg);
  const samples = ordinaryDurationOwners(stream.getSamples(), sample => sample.validity);
  const eligible = samples.map(sample => measurementSupport(sample, segments, sample.time + 1000));

  expect(duration(segments)).toBe(40000);
  expect(eligible[20]).toEqual([{ start: 20000, end: 20500 }]);
  expect(eligible[40]).toEqual([]);
  expect(eligible[41]).toEqual([{ start: 41000, end: 42000 }]);
  expect(eligible[60]).toEqual([]);
  const covered = duration(eligible.flat());
  expect(covered).toBe(39500);
  expect(200 * covered / 1000000).toBe(7.9);
});

it('resolves exact ordinary ties without losing native observations or treating omission as zero or invalidity', () => {
  const stream = Stream.fromSamples(DataPower.type, [
    { time: 0, value: 200 }, { time: 0, value: 240 }, { time: 0, value: null },
    { time: 1000, value: 200 }, { time: 1000, value: 0 }, { time: 1000, value: null },
    { time: 2000, value: 200 }, { time: 2000, value: null, validity: 'invalid' }, { time: 2000, value: null },
    { time: 3000, value: null }, { time: 4000, value: 240 }, { time: 4000, value: 240 },
    { time: 4000.0001, value: 250 }
  ]);

  const source = stream.getSamples();
  const owners = ordinaryDurationOwners(source, sample => sample.validity);
  const segments = activeRecordingSegments(activity(5000));

  expect(owners.map(({ id, value, validity }) => [id, value, validity])).toEqual([
    [1, 240, 'valid'], [4, 0, 'valid'], [7, null, 'invalid'], [9, null, 'missing'], [11, 240, 'valid'], [12, 250, 'valid']
  ]);
  expect(owners.slice(0, 4).map(sample => measurementSupport(sample, segments, sample.time + 1000))).toEqual([
    [{ start: 0, end: 1000 }], [{ start: 1000, end: 2000 }], [], []
  ]);
  expect(stream.getSamples()).toEqual(source);
});

it('cannot infer support without an eligible finite point endpoint or use an explicitly invalid interval', () => {
  const stream = Stream.fromSamples(DataPower.type, [{ time: 0, value: 200 }, { time: 1000, value: 200, validity: 'invalid',
    evidence: { interval: { direction: 'starting', durationMs: 1000 } } }]);

  const segments = activeRecordingSegments(activity(2000));
  const [point, invalid] = stream.getSamples();

  expect(measurementSupport(point, segments)).toEqual([]);
  expect(measurementSupport(point, segments, Infinity)).toEqual([]);
  expect(measurementSupport(invalid, segments, 2000)).toEqual([]);
});

it('leaves conflicting duplicate HR evidence available for the separate HR policy', () => {
  const hr = Stream.fromSamples(DataHeartRate.type, [{ time: 1000, value: 130 }, { time: 1000, value: 150 },
    { time: 1000, value: 0, validity: 'invalid' }, { time: 1000, value: 140 }]);

  const leg = activity(2000);
  leg.addStream(hr);
  activeRecordingSegments(leg);

  expect(hr.getSamples().map(({ value, validity }) => [value, validity])).toEqual([[130, 'valid'], [150, 'valid'], [0, 'invalid'], [140, 'valid']]);
});

it.each(['starting', 'ending'] as const)('uses the original %s interval rather than an inferred point period and divides its support between legs', direction => {
  const source = Stream.fromSamples(DataPower.type, [{ time: direction === 'starting' ? 29500 : 30500, value: 200,
    evidence: { interval: { direction, durationMs: 1000 } } }]);

  const first = activity(30000);
  const second = activity(30000, 30000);
  const left = transformRecording(source, { shift: 0, window: { start: 0, end: 30000 } }, 31, 30000);
  const right = transformRecording(source, { shift: -30000, window: { start: 30000, end: 60000 } }, 31, 30000);
  first.addStream(left);
  second.addStream(right);

  if (!isNativeStream(left) || !isNativeStream(right)) throw new Error('Expected retained native intervals');
  const firstSample = left.getSamples()[0], secondSample = right.getSamples()[0];
  const firstSupport = measurementSupport(firstSample, activeRecordingSegments(first), firstSample.time + 1);
  const secondSupport = measurementSupport(secondSample, activeRecordingSegments(second), secondSample.time + 1);

  expect(firstSupport).toEqual([{ start: 29500, end: 30000 }]);
  expect(secondSupport).toEqual([{ start: 0, end: 500 }]);
  expect(duration(firstSupport) + duration(secondSupport)).toBe(1000);
  expect(firstSample.evidence?.interval?.durationMs).toBe(1000);
  expect(secondSample.evidence?.interval?.durationMs).toBe(1000);
});

it('retains long explicit support but only its uninterrupted active pieces', () => {
  const leg = activity(6000);
  leg.setAllEvents([new DataStopEvent(2), new DataStartEvent(3)]);
  const segments = activeRecordingSegments(leg);
  const source = Stream.fromSamples(DataPower.type, [{ time: 1000, value: 200, evidence: { interval: { direction: 'starting', durationMs: 4000 } } }]);

  expect(measurementSupport(source.getSamples()[0], segments, 1001)).toEqual([{ start: 1000, end: 2000 }, { start: 3000, end: 5000 }]);
  expect(duration(segments)).toBe(5000);
});

it('assigns a shared ordinary boundary point only to the succeeding leg for forward duration', () => {
  const source = Stream.fromSamples(DataPower.type, [{ time: 30000, value: 200 }]);
  const first = activity(30000), second = activity(30000, 30000);
  const left = transformRecording(source, { shift: 0, window: { start: 0, end: 30000 } }, 31, 30000);
  const right = transformRecording(source, { shift: -30000, window: { start: 30000, end: 60000 } }, 31, 30000);

  if (!isNativeStream(left) || !isNativeStream(right)) throw new Error('Expected native observations');
  expect(measurementSupport(left.getSamples()[0], activeRecordingSegments(first), 31000)).toEqual([]);
  expect(measurementSupport(right.getSamples()[0], activeRecordingSegments(second), 1000)).toEqual([{ start: 0, end: 1000 }]);
});


it('unions positive gaps while preserving their strict interiors and outer point breaks', () => {
  const original = [{ start: 2, end: 6 }, { start: 2, end: 2 }, { start: 4, end: 8 }, { start: 5, end: 5 },
    { start: 8, end: 8 }, { start: 1, end: 1 }, { start: 2, end: 2 }, { start: 8, end: 9 }, { start: 9, end: 9 }, { start: 10, end: 11 }];

  const breaks = mergeRecordingWindows([...original]);

  expect(breaks).toEqual([{ start: 1, end: 1 }, { start: 2, end: 2 }, { start: 2, end: 9 }, { start: 9, end: 9 }, { start: 10, end: 11 }]);
  expect(breaks[firstOverlappingSegment(breaks, 1.5)]).toEqual({ start: 2, end: 2 });
  expect(breaks[firstOverlappingSegment(breaks, 5)]).toEqual({ start: 2, end: 9 });
  expect(original).toContainEqual({ start: 5, end: 5 });
  expect(mergeRecordingWindows([{ start: 2, end: 6 }, { start: 6, end: 8 }])).toEqual([{ start: 2, end: 8 }]);
  expect(mergeRecordingWindows([{ start: 3, end: 3 }, { start: 1, end: 1 }])).toEqual([{ start: 1, end: 1 }, { start: 3, end: 3 }]);
});


it('separates strict original gap interiors from a touching duration union', () => {
  const ranges = [{ start: 0, end: 1000, originalBounds: { start: -250, end: 1000 } }, { start: 1000, end: 2000 }, { start: 1000, end: 1000 }];
  const interiors = recordingGapInteriors(ranges);

  expect(interiors.ranges).toEqual([{ start: 0, end: 1000 }, { start: 1000, end: 2000 }]);
  expect(inRecordingGapInterior(interiors, -100)).toBe(false);
  expect(inRecordingGapInterior(interiors, 0)).toBe(true);
  expect(inRecordingGapInterior(interiors, 999)).toBe(true);
  expect(inRecordingGapInterior(interiors, 1000)).toBe(false);
  expect(recordingGapInteriors([...ranges, { start: 950, end: 1050 }]).ranges).toEqual([{ start: 0, end: 2000 }]);

  const clipped = { start: 2500, end: 2500, originalBounds: { start: 2000, end: 3000 } };
  const retained = recordingGapInteriors([clipped, { start: 1, end: 2000, originalBounds: { start: 1, end: 4000 } }]);

  expect(inRecordingGapInterior(retained, 2000)).toBe(true);
  expect(inRecordingGapInterior(retained, 2500)).toBe(true);
  expect(inRecordingGapInterior(retained, 3000)).toBe(false);
  expect(mergeRecordingWindows([clipped, { start: 0, end: 0 }])).toEqual([{ start: 0, end: 0 }]);
});

it('retains shared timer endpoints while giving a colliding structural point priority', () => {
  const shared = { start: 3000, end: 3000, sharedEndpoint: true as const };
  const structural = { start: 3000, end: 3000 };

  expect(mergeRecordingWindows([shared, shared])).toEqual([shared]);
  expect(mergeRecordingWindows([shared, structural])).toEqual([structural]);
  expect(mergeRecordingWindows([structural, shared])).toEqual([structural]);
});
