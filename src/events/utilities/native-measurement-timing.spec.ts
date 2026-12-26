import { Activity } from '../../activities/activity';
import { ActivityTypes } from '../../activities/activity.types';
import { setRecordingTimeline } from '../../activities/activity-recording-timeline';
import { activeRecordingSegments } from '../../activities/active-recording-timeline';
import { Creator } from '../../creators/creator';
import { DataStartEvent } from '../../data/data.start-event';
import { DataStopEvent } from '../../data/data.stop-event';
import { DataTimerTime } from '../../data/data.timer-time';
import type { NativeSampleInput, NativeTimingEvidence } from '../../streams/native-stream';
import { Stream } from '../../streams/stream';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { retainImportedNativeSamples } from './imported-source-evidence';
import { nativeMeasurementTiming, visitPotentialForwardPointSupport, type NativeMeasurementTiming } from './native-measurement-timing';
import * as continuity from './native-continuity';

const sequence = (count: number, period: number, start = 0) => Array.from({ length: count }, (_, index) => start + index * period);
const points = (times: readonly number[], value = 250): NativeSampleInput[] => times.map(time => ({ time, value }));
const duration = (timing: NativeMeasurementTiming) => timing.intervals.reduce((sum, interval) => sum + interval.end - interval.start, 0);
const work = (timing: NativeMeasurementTiming) => timing.intervals.reduce((sum, interval) => sum + interval.sample.value! * (interval.end - interval.start) / 1000000, 0);

function activity(durationMs: number, samples: readonly NativeSampleInput[], evidence?: NativeTimingEvidence, start = 0) {
  const leg = new Activity(new Date(0), new Date(Math.floor(durationMs)), ActivityTypes.Cycling, new Creator('Synthetic'));
  setRecordingTimeline(leg, { originFractionMs: 0, start, end: durationMs });
  const stream = Stream.fromSamples('Power', samples, evidence);
  leg.addStream(stream);

  return { leg, stream };
}

function calculate(leg: Activity, stream: Stream) {
  return nativeMeasurementTiming(leg, stream, activeRecordingSegments(leg), value => value >= 0);
}

function completeWindows(timing: NativeMeasurementTiming): number {
  const runs = new Map<number, number>();

  for (const interval of timing.intervals) runs.set(interval.run, (runs.get(interval.run) ?? 0) + interval.end - interval.start);

  return Array.from(runs.values()).reduce((sum, span) => sum + Math.max(0, Math.floor((span - 30000) / 1000) + 1), 0);
}

it.each([[9750, 9750], [9800, 9800], [9900, 9900], [10000, 10000], [10500, 10000], [60000, 10000]])('bounds a 4 Hz ordinary terminal at %s ms', (endpoint, expected) => {
  const { leg, stream } = activity(endpoint, points(sequence(40, 250)));

  expect(duration(calculate(leg, stream))).toBe(expected);
});

it('requires independent terminal context, including exact fractional short context', () => {
  const short = activity(3000.003, points([0.003, 1000.003, 2000.003]), undefined, 0.003);
  const singleInterval = activity(2000, points([0, 1000]));
  const unclear = activity(3000.004, points([0.003, 1000.003, 2000.004]), undefined, 0.003);

  expect(duration(calculate(short.leg, short.stream))).toBeCloseTo(3000, 8);
  expect(calculate(singleInterval.leg, singleInterval.stream).intervals.every(interval => interval.end <= 1000)).toBe(true);
  expect(calculate(unclear.leg, unclear.stream).intervals.every(interval => interval.end <= 2000.004)).toBe(true);
});

it('uses the verified rational 6 Hz acquisition clock without moving recorded timestamps', () => {
  const clock = { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 6 };

  const samples = sequence(180, 1).map(position => ({ time: Math.round(position * 1000 / 6), value: 250, evidence: { acquisitionPosition: position } }));
  const { leg, stream } = activity(30000, samples, { acquisitionClock: clock, timestampPrecisionMs: 1, nominalFrequencyHz: 6 });
  const timing = calculate(leg, stream);

  expect(timing.intervals.length).toBe(180);
  expect(timing.intervals[179].end).toBe(30000);
  expect(timing.intervals[179].sample.time).toBe(29833);
  expect(timing.intervals.every((interval, index) => !index || interval.start === timing.intervals[index - 1].end)).toBe(true);
  expect(duration(timing)).toBeCloseTo(30000, 7);
  expect(timing.sourceTiming?.acquisitionClock).toEqual(clock);
});

it('preserves verified sparse support and counts missing acquisition positions distinctly from source counters', () => {
  const samples = [0, 4, 9].map(position => ({ time: position * 1000, value: 100, evidence: { acquisitionPosition: position, sourceCounter: position * 100 } }));
  const clock = { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 1 };
  const counters = [{ time: 1000, value: 123 }, { time: 2000, value: 179 }];
  const { leg, stream } = activity(10000, samples, { acquisitionClock: clock, counterObservations: counters });
  const timing = calculate(leg, stream);

  expect(duration(timing)).toBe(3000);
  expect(timing.issues.filter(issue => issue.kind === 'missing').map(issue => issue.missingCount)).toEqual([3, 4]);
  expect(timing.sourceTiming?.counterObservations).toEqual(counters);
  expect(timing.intervals.map(interval => interval.sample.evidence?.sourceCounter)).toEqual([0, 400, 900]);
});

it('retains the declared clock and diagnoses contradictory observed positions conservatively', () => {
  const samples = sequence(6, 1000).map((time, position) => ({ time, value: 100, evidence: { acquisitionPosition: position } }));
  const clock = { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 4 };
  const { leg, stream } = activity(6000, samples, { acquisitionClock: clock, timestampPrecisionMs: 1 });
  const timing = calculate(leg, stream);

  expect(timing.sourceTiming?.acquisitionClock).toEqual(clock);
  expect(timing.issues.filter(issue => issue.kind === 'source-conflict')).toHaveLength(5);
  expect(timing.intervals.every(interval => interval.end - interval.start <= 250)).toBe(true);
  expect(stream.getSamples().map(sample => sample.time)).toEqual(samples.map(sample => sample.time));
});

it('distinguishes a nominal 4 Hz setting from a slower physical recording', () => {
  const { leg, stream } = activity(10000, points(sequence(10, 1000)), { nominalFrequencyHz: 4 });
  const timing = calculate(leg, stream);

  expect(timing.sourceTiming?.nominalFrequencyHz).toBe(4);
  expect(timing.sourceTiming?.acquisitionClock).toBeUndefined();
  expect(timing.issues.some(issue => issue.kind === 'source-conflict')).toBe(true);
  expect(duration(timing)).toBe(2500);
});

it('requires fresh support after a fractional pause and excludes the endpoint from forward duration', () => {
  const { leg, stream } = activity(60000, points(sequence(61, 1000), 200));
  leg.setAllEvents([new DataStopEvent(20.5), new DataStartEvent(40.5)]);
  const timing = calculate(leg, stream);

  expect(timing.activeDurationMs).toBe(40000);
  expect(duration(timing)).toBe(39500);
  expect(work(timing)).toBeCloseTo(7.9, 8);
  expect(timing.intervals.some(interval => interval.sample.time === 40000 || interval.sample.time === 60000)).toBe(false);
  expect(timing.intervals.find(interval => interval.sample.time === 41000)?.start).toBe(41000);
});

it('keeps stream structural breaks out of active duration and separates adjacent restarted runs', () => {
  const clock = { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 1 };
  const { leg, stream } = activity(8000, points(sequence(9, 1000)), { acquisitionClock: clock, discontinuities: [{ start: 2500, end: 3500 }, { start: 5000, end: 5000 }] });
  leg.addStat(new DataTimerTime(1));
  const timing = calculate(leg, stream);

  expect(timing.activeDurationMs).toBe(8000);
  expect(duration(timing)).toBe(6500);
  expect(timing.intervals.find(interval => interval.end === 5000)?.run).not.toBe(timing.intervals.find(interval => interval.start === 5000)?.run);
});

it('keeps omission, supplied zero, invalidity and missing positions distinct', () => {
  const samples: NativeSampleInput[] = [{ time: 0, value: 100 }, { time: 0, value: 200 }, { time: 0, value: null },
    { time: 1000, value: 200 }, { time: 1000, value: 0 }, { time: 2000, value: 200 }, { time: 2000, value: null, validity: 'invalid' },
    { time: 3000, value: null }, { time: 4000, value: 100 }];

  const clock = { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 1 };
  const { leg, stream } = activity(5000, samples, { acquisitionClock: clock });
  const timing = calculate(leg, stream);

  expect(timing.intervals.map(interval => [interval.start, interval.end, interval.sample.value])).toEqual([[0, 1000, 200], [1000, 2000, 0], [4000, 5000, 100]]);
  expect(timing.issues.map(issue => issue.kind)).toEqual(['invalid', 'missing']);
});

it('preserves explicit support and removes ambiguous overlapping time', () => {
  const samples: NativeSampleInput[] = [{ time: 0, value: 100, evidence: { interval: { direction: 'starting', durationMs: 3000 } } },
    { time: 1500, value: 200, evidence: { interval: { direction: 'starting', durationMs: 2000 } } }];

  const { leg, stream } = activity(4000, samples);
  const timing = calculate(leg, stream);

  expect(timing.intervals.map(interval => [interval.start, interval.end, interval.sample.value])).toEqual([[0, 1500, 100], [3000, 3500, 200]]);
  expect(timing.issues).toContainEqual({ kind: 'overlap', start: 1500, end: 3000 });
});

it('gives explicit measurements precedence over overlapping inferred support', () => {
  const clock = { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 1 };
  const samples: NativeSampleInput[] = [...points([0, 1000], 100), { time: 1500, value: 200, evidence: { interval: { direction: 'starting', durationMs: 1000 } } }, ...points([2000, 3000], 100)];
  const { leg, stream } = activity(4000, samples, { acquisitionClock: clock });
  const timing = calculate(leg, stream);

  expect(duration(timing)).toBe(4000);
  expect(timing.intervals.filter(interval => interval.sample.value === 200).map(({ start, end }) => [start, end])).toEqual([[1500, 2500]]);
});

it('preserves the approved three interpretations of a 600s mixed-rate effort', () => {
  const times = [...sequence(1200, 250), ...sequence(300, 1000, 300000)];
  const explicit = activity(600000, times.map((time, index) => ({ time, value: 250, evidence: { interval: { direction: 'starting', durationMs: index < 1200 ? 250 : 1000 } } })));

  const losses = activity(600000, times.map(time => ({ time, value: 250, evidence: { acquisitionPosition: time / 250 } })),
    { acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 250, periodDenominator: 1 } });

  const ambiguous = activity(600000, points(times));
  const results = [explicit, losses, ambiguous].map(({ leg, stream }) => calculate(leg, stream));

  expect(results.map(duration)).toEqual([600000, 375000, 599250]);
  expect(results.map(result => Math.round(work(result) * 100) / 100)).toEqual([150, 93.75, 149.81]);
  expect(results.map(completeWindows)).toEqual([571, 271, 541]);
  expect(results[2].issues.filter(issue => issue.kind === 'unresolved-timing')).toEqual([{ kind: 'unresolved-timing', start: 300250, end: 301000 }]);
});

it('consistently supports a long R2 delivery burst in the approved 600s control and retains original identity', () => {
  const times = sequence(601, 1000);
  const start = 100;

  for (let offset = 1; offset <= 12; offset++) times[start + offset] = 112100 + offset - 1;
  const samples = times.map((time, index) => ({ time, value: index === start ? 900 : 150 }));
  const { leg, stream } = activity(600000, samples);
  const timing = calculate(leg, stream);

  expect(duration(timing)).toBe(600000);
  expect(work(timing)).toBeCloseTo(90.75, 8);
  expect(completeWindows(timing)).toBe(571);
  expect(timing.issues.filter(issue => issue.kind === 'recovered-delivery')).toHaveLength(1);
  expect(timing.intervals.find(interval => interval.sample.time === 112100)).toMatchObject({ start: 101000, end: 102000 });
  expect(stream.getSamples().map(sample => sample.time)).toEqual(times);
});

it('keeps full-record repetition diagnostic and corroborates independently changing original GPS pairs', () => {
  const times = [...sequence(11, 1000), 13100, 13101, 13102, ...sequence(12, 1000, 14000)];
  const samples = times.map((time, index) => ({ time, value: 100, evidence: { sourceRecordId: index, sourceSnapshotId: index >= 11 && index <= 13 ? 11 : index } }));
  const { leg, stream } = activity(26000, samples, { sourceId: 'suunto:Power' });
  retainImportedNativeSamples(leg, 'suunto:GPSLatitude', [11000, 12000].map((time, index) => ({ id: index, time, value: index, validity: 'valid', origin: 'recorded', evidence: { sourceRecordId: 50 + index } })));
  retainImportedNativeSamples(leg, 'suunto:GPSLongitude', [11000, 12000].map((time, index) => ({ id: index, time, value: 2, validity: 'valid', origin: 'recorded', evidence: { sourceRecordId: 50 + index } })));
  const timing = calculate(leg, stream);

  expect(duration(timing)).toBe(26000);
  expect(timing.issues.find(issue => issue.kind === 'repeated-snapshot')).toMatchObject({ observationCount: 3, independentlyChangingGps: true });
});

it('does not extrapolate a newly uncertain terminal from the previous rate', () => {
  const single = activity(20000, points([...sequence(11, 1000), 10250]));
  const matching = activity(20000, points([...sequence(11, 1000), 10250, 10500]));
  const singleResult = calculate(single.leg, single.stream);
  const matchingResult = calculate(matching.leg, matching.stream);

  expect(singleResult.intervals.some(interval => interval.sample.time === 10250)).toBe(false);
  expect(matchingResult.intervals.find(interval => interval.sample.time === 10500)).toMatchObject({ start: 10500, end: 10750 });
});

it('refines exact verified explicit intervals and retains an invalid acquisition position as a break', () => {
  const clock = { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 6 };

  const samples = sequence(181, 1).map(position => ({ time: Math.round(position * 1000 / 6), value: 250,
    evidence: { acquisitionPosition: position, interval: { direction: 'ending' as const, durationMs: 1000 / 6 } } }));

  const explicit = activity(30000, samples, { acquisitionClock: clock, timestampPrecisionMs: 1 });
  const timing = calculate(explicit.leg, explicit.stream);

  expect(timing.intervals.length).toBe(180);
  expect(timing.intervals[179].end).toBe(30000);
  expect(timing.intervals.every((interval, index) => !index || interval.start === timing.intervals[index - 1].end)).toBe(true);
  expect(timing.issues.filter(issue => issue.kind === 'overlap')).toEqual([]);

  const invalid = activity(1000, sequence(7, 1).map(position => ({ time: Math.round(position * 1000 / 6),
    value: position === 2 ? null : 100, validity: position === 2 ? 'invalid' : 'valid', evidence: { acquisitionPosition: position } })),
    { acquisitionClock: clock, timestampPrecisionMs: 1 });

  const invalidTiming = calculate(invalid.leg, invalid.stream);

  expect(invalidTiming.intervals.find(interval => interval.sample.evidence?.acquisitionPosition === 1)?.end).toBe(1000 / 3);
  expect(invalidTiming.issues).toContainEqual({ kind: 'invalid', start: 1000 / 3, end: 1000 / 3 });
});

it('does not reuse a longer old rate for terminal support following a genuine rate transition', () => {
  const times = [...sequence(12, 1000), ...sequence(5, 250, 11250)];
  const { leg, stream } = activity(20000, points(times));
  const timing = calculate(leg, stream);

  expect(timing.intervals.find(interval => interval.sample.time === 12250)).toMatchObject({ start: 12250, end: 12500 });
});


it('uses corroborated acquisition positions without treating an unverified declaration as authoritative', () => {
  const samples = sequence(4, 1000).map((time, index) => ({ time, value: 100, evidence: { acquisitionPosition: index * 4 } }));
  const { leg, stream } = activity(4000, samples, { nominalFrequencyHz: 4 });
  const timing = calculate(leg, stream);

  expect(duration(timing)).toBe(1000);
  expect(timing.issues.filter(issue => issue.kind === 'missing').map(issue => issue.missingCount)).toEqual([3, 3, 3]);
  expect(timing.sourceTiming?.acquisitionClock).toBeUndefined();
});

it('separates structural recording groups without creating an artificial timer pause', () => {
  const samples = [...sequence(4, 1000).map(time => ({ time, value: 100, evidence: { segmentId: 'first' } })),
    ...sequence(4, 1000, 5000).map(time => ({ time, value: 200, evidence: { segmentId: 'second' } }))];

  const { leg, stream } = activity(9000, samples, { recordingSegments: [{ id: 'first', start: 0, end: 3000 }, { id: 'second', start: 5000, end: 8000 }] });
  const timing = calculate(leg, stream);

  expect(timing.activeDurationMs).toBe(9000);
  expect(duration(timing)).toBe(7000);
  expect(timing.intervals.some(interval => interval.sample.time === 3000)).toBe(false);
  expect(timing.intervals.find(interval => interval.start === 5000)?.run).not.toBe(timing.intervals[0].run);
});

it('preserves a zero-duration timer restart and all-paused boundaries', () => {
  const { leg, stream } = activity(4000, points(sequence(5, 1000)));
  leg.setAllEvents([new DataStopEvent(2), new DataStartEvent(2)]);
  const restarted = calculate(leg, stream);

  expect(duration(restarted)).toBe(4000);
  expect(restarted.intervals.find(interval => interval.end === 2000)?.run).not.toBe(restarted.intervals.find(interval => interval.start === 2000)?.run);
  leg.setAllEvents([new DataStopEvent(0)]);
  expect(calculate(leg, stream)).toMatchObject({ activeDurationMs: 0, intervals: [] });
});

it('preserves unknown time after an explicitly missing terminal observation', () => {
  const { leg, stream } = activity(5000, [...points(sequence(4, 1000)), { time: 3500, value: null }]);
  const timing = calculate(leg, stream);

  expect(duration(timing)).toBe(3500);
  expect(timing.issues).toContainEqual({ kind: 'missing', start: 3500, end: 3500 });
});

it('does not use generated point samples as independent period context', () => {
  const { leg, stream } = activity(3000, [{ time: 0, value: 100 }, { time: 1000, value: 100, origin: 'calculated' }, { time: 2000, value: 100 }]);
  const timing = calculate(leg, stream);

  expect(duration(timing)).toBe(0);
  expect(stream.getSamples()).toHaveLength(3);
});

it('keeps a longer confirmed loss and subsequent recovered delivery independently supported', () => {
  const times = [...sequence(41, 1000), ...sequence(9, 1000, 44000), 55100, 55101, 55102, ...sequence(20, 1000, 56000)];
  const { leg, stream } = activity(75000, points(times));
  const timing = calculate(leg, stream);

  expect(duration(timing)).toBe(72000);
  expect(timing.issues.filter(issue => issue.kind === 'missing')).toEqual([{ kind: 'missing', start: 40000, end: 44000, missingCount: 3, periodMs: 1000 }]);
  expect(timing.issues.filter(issue => issue.kind === 'recovered-delivery')).toEqual([{ kind: 'recovered-delivery', start: 52000, end: 56000, periodMs: 1000, observationCount: 4 }]);
  expect(timing.intervals.find(interval => interval.sample.time === 55100)).toMatchObject({ start: 53000, end: 54000 });
});

it('separates a local unresolved loss from the sustained later rate transition', () => {
  const times = [...sequence(41, 250), 10500, 10750, ...sequence(61, 1000, 11000)];
  const { leg, stream } = activity(71000, points(times));
  const timing = calculate(leg, stream);

  expect(duration(timing)).toBe(70000);
  expect(timing.issues.filter(issue => issue.kind === 'rate-transition')).toEqual([{ kind: 'rate-transition', start: 11000, end: 12000, periodMs: 250, nextPeriodMs: 1000 }]);
  expect(timing.intervals.find(interval => interval.start === 12000)?.end).toBe(13000);
});

it.each([false, true])('resolves verified acquisition positions before rounded timestamp ownership (explicit=%s)', explicit => {
  const clock = { verified: true, startOffsetMs: 0, periodNumeratorMs: 250, periodDenominator: 1 };

  const samples = sequence(8, 1).map(position => ({ time: Math.round(position / 4) * 1000, value: position + 100,
    evidence: { acquisitionPosition: position, interval: explicit ? { direction: 'starting' as const, durationMs: 250 } : undefined } }));

  const { leg, stream } = activity(2000, samples, { acquisitionClock: clock, timestampPrecisionMs: 1000 });
  const timing = calculate(leg, stream);

  expect(duration(timing)).toBe(2000);
  expect(timing.intervals.map(interval => interval.sample.value)).toEqual(samples.map(sample => sample.value));
  expect(timing.intervals.map(interval => interval.start)).toEqual(sequence(8, 250));
  expect(stream.getSamples().map(sample => sample.time)).toEqual(samples.map(sample => sample.time));
});

it('keeps final supplied ownership only for genuine ties on the resolved acquisition clock', () => {
  const clock = { verified: true, startOffsetMs: 0, periodNumeratorMs: 250, periodDenominator: 1 };

  const samples = [{ time: 0, value: 100, evidence: { acquisitionPosition: 0 } }, { time: 0, value: 200, evidence: { acquisitionPosition: 1 } },
    { time: 0, value: 0, evidence: { acquisitionPosition: 1 } }, { time: 0, value: null, evidence: { acquisitionPosition: 1 } }];

  const { leg, stream } = activity(500, samples, { acquisitionClock: clock, timestampPrecisionMs: 1000 });
  const timing = calculate(leg, stream);

  expect(timing.intervals.map(interval => [interval.start, interval.sample.value])).toEqual([[0, 100], [250, 0]]);
  expect(stream.getSamples()).toHaveLength(4);
});

it('rejects recovered support across a contrary acquisition-position gap inside the delivery block', () => {
  const times = [...sequence(11, 1000), 13100, 13101, 13102, ...sequence(15, 1000, 14000)];
  const samples = times.map((time, index) => ({ time, value: 200, evidence: { acquisitionPosition: index < 12 ? index : index + 1 } }));
  const { leg, stream } = activity(28000, samples, { nominalFrequencyHz: 1 });
  const timing = calculate(leg, stream);

  expect(timing.issues.find(issue => issue.kind === 'recovered-delivery')).toBeUndefined();
  expect(timing.issues.filter(issue => issue.kind === 'missing').map(issue => issue.missingCount)).toEqual([1]);
  expect(duration(timing)).toBeLessThan(28000);
  expect(timing.intervals.find(interval => interval.sample.time === 13100)?.end).toBeLessThan(13101);
});

it('places a structural boundary on the verified acquisition clock rather than the rounded timestamp', () => {
  const clock = { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 6 };

  const samples = sequence(12, 1).map(position => ({ time: Math.round(position * 1000 / 6), value: 250,
    evidence: { acquisitionPosition: position, discontinuityBefore: position === 1 } }));

  const { leg, stream } = activity(2000, samples, { acquisitionClock: clock, timestampPrecisionMs: 1 });
  const timing = calculate(leg, stream);

  expect(duration(timing)).toBeCloseTo(2000, 7);
  expect(timing.intervals[0].end).toBe(1000 / 6);
  expect(timing.intervals[1].start).toBe(1000 / 6);
  expect(timing.intervals[0].run).not.toBe(timing.intervals[1].run);
});

it('preserves confirmed loss during a partially missing long compressed delivery', () => {
  const times = sequence(601, 1000);

  for (let offset = 1; offset <= 12; offset++) times[100 + offset] = 112100 + offset - 1;
  const { leg, stream } = activity(600000, points(times.filter((_, index) => index !== 101)));
  const timing = calculate(leg, stream);

  expect(timing.issues.filter(issue => issue.kind === 'rate-transition')).toEqual([]);
  expect(timing.issues.filter(issue => issue.kind === 'missing').map(issue => issue.missingCount)).toEqual([1]);
  expect(duration(timing)).toBeLessThan(600000);
});


it.each([false, true])('separates a source-confirmed missing position and later independent clock (sparse positions=%s)', sparse => {
  const times = [...sequence(41, 250), 10500, 10750, ...sequence(61, 1000, 11000)];
  const samples = times.map((time, index) => ({ time, value: 250, evidence: { acquisitionPosition: !sparse || index === 40 || index === 41 ? index + (index > 40 ? 1 : 0) : undefined } }));
  const { leg, stream } = activity(71000, samples);
  const timing = calculate(leg, stream);

  expect(duration(timing)).toBe(70000);
  expect(timing.issues.filter(issue => issue.kind === 'missing').map(issue => issue.missingCount)).toEqual([1]);
  expect(timing.issues.filter(issue => issue.kind === 'rate-transition')).toEqual([{ kind: 'rate-transition', start: 11000, end: 12000, periodMs: 250, nextPeriodMs: 1000 }]);
});

it.each([4, 5, 3])('reconciles sparse known acquisition positions across the whole recovered candidate: %s positions', count => {
  const times = [...sequence(11, 1000), 13100, 13101, 13102, ...sequence(15, 1000, 14000)];
  const samples = times.map((time, index) => ({ time, value: 250, evidence: { acquisitionPosition: index === 10 ? 10 : index === 14 ? 10 + count : undefined } }));
  const { leg } = activity(28000, samples, { nominalFrequencyHz: 1 });
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(leg.toJSON())));

  for (const item of [leg, reopened]) {
    const stream = item.getStream('Power');

    if (!(stream instanceof Stream)) throw new Error('Expected native stream');
    const timing = nativeMeasurementTiming(item, stream);

    expect(timing.issues.some(issue => issue.kind === 'recovered-delivery')).toBe(count === 4);
    expect(duration(timing) === 28000).toBe(count === 4);
    expect(timing.issues.filter(issue => issue.kind === 'missing').map(issue => issue.missingCount)).toEqual(count === 5 ? [1] : []);
    expect(timing.issues.some(issue => issue.kind === 'source-conflict')).toBe(count === 3);
  }
});

it('does not reallocate a recovery across loss evidence spanning its unlabelled endpoints', () => {
  const times = [...sequence(11, 1000), 13100, 13101, 13102, ...sequence(15, 1000, 14000)];
  const samples = times.map((time, index) => ({ time, value: 250, evidence: { acquisitionPosition: index === 9 ? 9 : index === 15 ? 16 : undefined } }));
  const { leg, stream } = activity(28000, samples, { nominalFrequencyHz: 1 });
  const timing = calculate(leg, stream);

  expect(timing.issues.some(issue => issue.kind === 'recovered-delivery')).toBe(false);
  expect(timing.issues.filter(issue => issue.kind === 'missing').map(issue => issue.missingCount)).toEqual([1]);
  expect(duration(timing)).toBeLessThan(28000);
});

function repeatedTransitionTimes(repeats: number): number[] {
  const times = sequence(41, 1000);

  for (let block = 0; block < repeats; block++) {
    times.push(times[times.length - 1] + 2000);

    for (let fast = 0; fast < 12; fast++) times.push(times[times.length - 1] + 250);

    for (let slow = 0; slow < 12; slow++) times.push(times[times.length - 1] + 1000);
  }

  return times;
}

it.each([20, 40])('keeps independently supported clocks in repeated gaps and transitions (%s blocks)', repeats => {
  const times = repeatedTransitionTimes(repeats);
  const { leg, stream } = activity(times[times.length - 1] + 1000, points(times));
  const timing = calculate(leg, stream);

  expect(timing.issues.filter(issue => issue.kind === 'rate-transition')).toHaveLength(repeats * 2);
  expect(duration(timing)).toBe(41000 + repeats * 14500);
});


it('bounds delivery searches when a recording repeatedly changes between two independently supported rates', () => {
  const original = continuity.deliveryBlock;
  let reads = 0;
  const observedClocks = new WeakMap<readonly number[], readonly number[]>();

  const spy = jest.spyOn(continuity, 'deliveryBlock').mockImplementation((times, start, period, stopBefore) => {
    let observed = observedClocks.get(times);

    if (!observed) {
      observed = Array.from(times);

      for (let index = 0; index < times.length; index++) {
        Object.defineProperty(observed, index, { get: () => {
          reads++;

          return times[index];
        } });
      }

      observedClocks.set(times, observed);
    }

    return original(observed, start, period, stopBefore);
  });

  const measure = (repeats: number) => {
    reads = 0;
    const times = repeatedTransitionTimes(repeats);
    const { leg, stream } = activity(times[times.length - 1] + 1000, points(times));

    calculate(leg, stream);

    return reads;
  };

  try {
    const small = measure(80), large = measure(160), largest = measure(320);

    expect(small).toBeGreaterThan(0);
    expect(large).toBeLessThan(small * 2.2);
    expect(largest).toBeLessThan(large * 2.2);
  } finally {
    spy.mockRestore();
  }
});


it('separates an earlier faster clock from two later losses with sparse acquisition positions', () => {
  const times = [...sequence(41, 1000), ...sequence(160, 250, 40250)].filter(time => time !== 50000 && time !== 60250);
  const samples = times.map(time => ({ time, value: 250, evidence: { acquisitionPosition: time === 60000 ? 120 : time === 60500 ? 122 : undefined } }));
  const { leg, stream } = activity(80000, samples);
  const timing = calculate(leg, stream);

  expect(duration(timing)).toBe(79500);
  expect(timing.issues.filter(issue => issue.kind === 'rate-transition')).toEqual([{ kind: 'rate-transition', start: 40000, end: 40250, periodMs: 1000, nextPeriodMs: 250 }]);
  expect(timing.issues.filter(issue => issue.kind === 'missing').map(issue => issue.missingCount)).toEqual([1, 1]);
  expect(timing.intervals.find(interval => interval.sample.time === 49750)?.end).toBe(50000);
  expect(timing.intervals.find(interval => interval.sample.time === 60000)?.end).toBe(60250);
});

it('retains a longer inferred period ending at an omitted row before an explicit interval', () => {
  const { leg, stream } = activity(12000, [
    ...points([0, 2000, 4000]),
    { time: 8000, value: 250, evidence: { interval: { direction: 'starting', durationMs: 2000 } } },
    ...points([10000])
  ], { omittedMeasurements: [{ times: [6000] }] });

  const timing = calculate(leg, stream);
  const reach = new Map<number, number>();

  visitPotentialForwardPointSupport(timing, { start: 0, end: 12000 }, false, (_start, end, sample) => reach.set(sample.time, end));
  expect(timing.intervals.find(interval => interval.sample.time === 4000)?.end).toBe(6000);
  expect(reach.get(4000)).toBe(6000);
});

it.each([16, 17, 18])('requires an entire recovery block between settled clock contexts (%s observations)', count => {
  const times = sequence(count, 1000);
  times[8] = 8990;
  const { leg, stream } = activity(count * 1000, points(times));
  const timing = calculate(leg, stream);
  const reach = new Map<number, { start: number; end: number }>();
  visitPotentialForwardPointSupport(timing, { start: 0, end: count * 1000 }, false, (start, end, sample) => reach.set(sample.time, { start, end }));

  expect(timing.issues.some(issue => issue.kind === 'recovered-delivery')).toBe(count === 18);

  if (count < 18) {
    expect(reach.get(7000)).toEqual({ start: 7000, end: 8990 });
    expect(reach.get(8990)).toEqual({ start: 8990, end: 9000 });
  } else {
    expect(timing.intervals.find(interval => interval.sample.time === 8990)).toMatchObject({ start: 8000, end: 9000 });
    expect(reach.get(8990)).toEqual({ start: 7000, end: 10000 });
  }
});
