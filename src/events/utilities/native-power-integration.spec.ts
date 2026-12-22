import { Activity } from '../../activities/activity';
import { ActivityTypes } from '../../activities/activity.types';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { setRecordingTimeline } from '../../activities/activity-recording-timeline';
import { Creator } from '../../creators/creator';
import { DataPower } from '../../data/data.power';
import { DataPowerAvg } from '../../data/data.power-avg';
import { DataPowerNormalized } from '../../data/data.power-normalized';
import { DataPowerIntensityFactor } from '../../data/data.power-intensity-factor';
import { DataPowerWork } from '../../data/data.power-work';
import { DataStartEvent } from '../../data/data.start-event';
import { DataStopEvent } from '../../data/data.stop-event';
import { DataTimerTime } from '../../data/data.timer-time';
import { DataElapsedTime } from '../../data/data.elapsed-time';
import { DataDuration } from '../../data/data.duration';
import { DataMovingTime } from '../../data/data.moving-time';
import { DataPause } from '../../data/data.pause';
import { DataTrainingStressScore } from '../../data/data.training-stress-score';
import { DataTrainingStressScoreMethod } from '../../data/data.training-stress-score-method';
import type { NativeSampleInput, NativeTimingEvidence } from '../../streams/native-stream';
import { Stream } from '../../streams/stream';
import { addGeneratedStat, isGeneratedStat } from '../../stats/generated-stat-ownership';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { ActivityUtilities } from './activity.utilities';
import { normalizeIntervals } from './normalized-intervals';
import { powerIntervals } from './power-intervals';
import { fileActiveDuration, fileFunctionalThresholdPower } from './tss/tss-evaluation';
import { resolvedScoringDuration } from './tss/scoring-duration';

const sequence = (count: number, period: number, start = 0) => Array.from({ length: count }, (_, index) => start + index * period);
const points = (times: readonly number[], value = 250): NativeSampleInput[] => times.map(time => ({ time, value }));
const generate = ActivityUtilities.generateMissingStreamsAndStatsForActivity.bind(ActivityUtilities);
const coverage = ActivityUtilities.getPowerCoverage.bind(ActivityUtilities);
const evaluate = ActivityUtilities.getTrainingStressScoreEvaluations.bind(ActivityUtilities);

function activity(durationMs: number, samples: readonly NativeSampleInput[], evidence?: NativeTimingEvidence, scoringSeconds = durationMs / 1000) {
  const leg = new Activity(new Date(0), new Date(Math.floor(durationMs)), ActivityTypes.Cycling, new Creator('Synthetic'));

  setRecordingTimeline(leg, { originFractionMs: 0, start: 0, end: durationMs });
  leg.addStream(Stream.fromSamples(DataPower.type, samples, evidence));
  leg.addStat(new DataTimerTime(scoringSeconds));
  fileFunctionalThresholdPower.set(leg, 250);

  return leg;
}

function rolling(leg: Activity) {
  const power = powerIntervals(leg);

  return normalizeIntervals(power.timing.intervals, power.timerStops);
}

it('uses native intervals throughout the 600-second mixed-rate work, NP and TSS calculations', () => {
  const times = [...sequence(1200, 250), ...sequence(300, 1000, 300000)];

  const explicit = activity(600000, times.map((time, index) => ({ time, value: 250,
    evidence: { interval: { direction: 'starting', durationMs: index < 1200 ? 250 : 1000 } } })));

  const loss = activity(600000, times.map(time => ({ time, value: 250, evidence: { acquisitionPosition: time / 250 } })),
    { acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 250, periodDenominator: 1 } });

  const ambiguous = activity(600000, points(times));
  const cases = [explicit, loss, ambiguous];

  cases.forEach(generate);
  expect(cases.map(item => coverage(item).coveredDurationSeconds)).toEqual([600, 375, 599.25]);
  expect(cases.map(item => coverage(item).observedWorkKilojoules)).toEqual([150, 93.75, 149.8125]);
  expect(cases.map(item => item.getStat(DataPowerWork.type)?.getValue())).toEqual([150, undefined, undefined]);
  expect(cases.map(item => item.getStat(DataPowerAvg.type)?.getValue())).toEqual([250, 250, 250]);
  expect(cases.map(item => item.getStat(DataPowerNormalized.type)?.getValue())).toEqual([250, 250, 250]);
  expect(cases.map(item => rolling(item).windowCount)).toEqual([571, 271, 541]);
  expect(evaluate(explicit).automatic).toMatchObject({ method: 'POWER', score: 16.7, estimated: false });
  expect(evaluate(loss).automatic.method).not.toBe('POWER');
  expect(evaluate(ambiguous).automatic).toMatchObject({ method: 'POWER', score: 16.7, estimated: true });
});

it('keeps variable-duration revolution power, explicit subdivisions, and their work equivalent', () => {
  const samples: NativeSampleInput[] = [
    { time: 0, value: 300, evidence: { interval: { direction: 'starting', durationMs: 800 } } },
    { time: 800, value: 400, evidence: { interval: { direction: 'starting', durationMs: 500 } } },
    { time: 1300, value: 250, evidence: { interval: { direction: 'starting', durationMs: 1200 } } }
  ];

  const a = activity(2500, samples);

  generate(a);
  expect(coverage(a)).toMatchObject({ coveredDurationSeconds: 2.5, observedWorkKilojoules: 0.74, observedAveragePowerWatts: 296 });
  expect(a.getStat(DataPowerWork.type)?.getValue()).toBe(0.74);
  expect(a.getStat(DataPowerNormalized.type)).toBeUndefined();
  const intervals = Array.from({ length: 16 }, (_, index) => samples.map(sample => ({ ...sample, time: sample.time + index * 2500 }))).flat();

  const split = intervals.flatMap(sample => {
    const durationMs = sample.evidence!.interval!.durationMs / 2;
    const evidence = { interval: { direction: 'starting' as const, durationMs } };

    return [{ ...sample, evidence }, { ...sample, time: sample.time + durationMs, evidence }];
  });

  const whole = activity(40000, intervals), subdivided = activity(40000, split);

  expect(coverage(whole)).toEqual(coverage(subdivided));
  expect(rolling(whole)).toEqual(rolling(subdivided));
  expect(rolling(whole).windowCount).toBe(11);
  expect(rolling(whole).value).toBeCloseTo(296, 10);
});

it.each([{ count: 6000, endpoint: 59996, stop: false, windows: 31 }, { count: 5999, endpoint: 59996, stop: false, windows: 30 },
  { count: 6000, endpoint: 59996, stop: true, windows: 30 }, { count: 6000, endpoint: 59995, stop: false, windows: 30 }])(
  'guards the last 100 Hz rolling window: $count observations, end=$endpoint, timer stop=$stop', ({ count, endpoint, stop, windows }) => {
    const clock = { verified: true, startOffsetMs: 0, periodNumeratorMs: 10, periodDenominator: 1 };

    const samples = sequence(count, 10).map((time, position) => ({ time: time + (position % 3 === 1 ? 0.25 : position % 3 === 2 ? -0.25 : 0),
      value: position < 3000 ? 100 : 300, evidence: { acquisitionPosition: position } }));

    const a = activity(endpoint, samples, { acquisitionClock: clock, timestampPrecisionMs: 1 });

    if (stop) a.addEvent(new DataStopEvent(endpoint / 1000));
    generate(a);
    const expectedMeans = sequence(30, 1).map(offset => (100 * (30 - offset) + 300 * offset) / 30);

    if (windows === 31) expectedMeans.push((100 * 0.004 + 300 * 29.996) / 30);
    const expectedNp = Math.pow(expectedMeans.reduce((sum, mean) => sum + mean ** 4, 0) / windows, 0.25);
    const result = rolling(a);

    expect(result.windowCount).toBe(windows);
    expect(result.representedDurationMs).toBe(windows === 31 ? endpoint : 59000);
    expect(result.value).toBeCloseTo(expectedNp, 8);
    expect(a.getStat(DataPowerNormalized.type)?.getValue()).toBeCloseTo(expectedNp, 8);
    expect(coverage(a).coveredDurationSeconds).toBe(count === 5999 ? 59.99 : endpoint / 1000);
  });

it.each([30998, 30996, 30995, 30994])('evaluates a short supported final-window discrepancy of %s ms', duration => {
  const a = activity(duration, points(sequence(31, 1000)));
  const result = rolling(a);

  expect(result.windowCount).toBe(duration >= 30995 ? 2 : 1);
  expect(result.representedDurationMs).toBe(duration >= 30995 ? duration : 30000);
  expect(coverage(a).coveredDurationSeconds).toBe(duration / 1000);
});

it('requires a full first window and resets rolling state at invalid readings, missing support and timer restart', () => {
  const tooShort = activity(29996, points(sequence(30, 1000)));
  const zero = activity(30000, points(sequence(30, 1000), 0));
  const invalid = activity(60000, [...points(sequence(29, 1000)), { time: 29000, value: -1 }, ...points(sequence(30, 1000, 30000), 0)]);
  const restarted = activity(40000, points(sequence(40, 1000)));

  restarted.addEvent(new DataStopEvent(20));
  restarted.addEvent(new DataStartEvent(20));
  [tooShort, zero, invalid, restarted].forEach(generate);
  expect(tooShort.getStat(DataPowerNormalized.type)).toBeUndefined();
  expect(zero.getStat(DataPowerNormalized.type)?.getValue()).toBe(0);
  expect(coverage(zero)).toMatchObject({ coverageRatio: 1, observedAveragePowerWatts: 0, observedWorkKilojoules: 0 });
  expect(evaluate(zero).automatic).toMatchObject({ method: 'POWER', score: 0 });
  expect(rolling(invalid).windowCount).toBe(1);
  expect(invalid.getStat(DataPowerNormalized.type)?.getValue()).toBe(0);
  expect(coverage(invalid).coveredDurationSeconds).toBe(59);
  expect(restarted.getStat(DataPowerNormalized.type)).toBeUndefined();
  expect(coverage(restarted).coverageRatio).toBe(1);
});

it('integrates fractional timer positions without inheriting the last reading before resumption', () => {
  const a = activity(60000, points(sequence(61, 1000), 200), undefined, 40);

  a.addEvent(new DataStopEvent(20.5));
  a.addEvent(new DataStartEvent(40.5));
  generate(a);
  expect(coverage(a)).toMatchObject({ durationSeconds: 40, coveredDurationSeconds: 39.5, observedWorkKilojoules: 7.9, observedAveragePowerWatts: 200 });
  expect(a.getStat(DataPowerWork.type)).toBeUndefined();
  expect(a.getStat(DataPowerNormalized.type)).toBeUndefined();
});

it('preserves independent work, average, NP and imported score even without eligible native duration', () => {
  const a = activity(600000, [{ time: 0, value: 100 }]);

  a.addStat(new DataPowerWork(123));
  a.addStat(new DataPowerAvg(230));
  a.addStat(new DataPowerNormalized(250));
  a.addStat(new DataTrainingStressScore(42));
  generate(a);
  expect(coverage(a).coveredDurationSeconds).toBe(0);
  expect(a.getStat(DataPowerWork.type)?.getValue()).toBe(123);
  expect(a.getStat(DataPowerAvg.type)?.getValue()).toBe(230);
  expect(a.getStat(DataPowerNormalized.type)?.getValue()).toBe(250);
  expect(evaluate(a).automatic).toMatchObject({ method: 'IMPORTED', score: 42 });
});

it('preserves the unrounded 80% coverage gate with both larger scoring totals and unlocated pauses', () => {
  const exact = activity(600000, points(sequence(480, 1000)), undefined, 480);
  const short = activity(600000, points(sequence(480, 1000)), undefined, 600.00001);
  const located = activity(600000, points(sequence(480, 1000)), undefined, 480);

  located.addEvent(new DataStopEvent(480));
  [exact, short, located].forEach(generate);
  expect(evaluate(exact).automatic).toMatchObject({ method: 'POWER', estimated: true, score: 13.3 });
  expect(evaluate(short).automatic.method).not.toBe('POWER');
  expect(evaluate(located).automatic).toMatchObject({ method: 'POWER', estimated: false, score: 13.3 });
});


it('requires independent original observation counts for the guarded adjustment', () => {
  const samples = sequence(31, 1000).map((time, index) => ({ time, value: 250,
    origin: index === 15 ? 'calculated' as const : 'recorded' as const, evidence: { interval: { direction: 'starting' as const, durationMs: 1000 } } }));

  const a = activity(30996, samples);

  expect(coverage(a).coveredDurationSeconds).toBe(30.996);
  expect(rolling(a)).toMatchObject({ windowCount: 1, representedDurationMs: 30000 });
});

it('retains original omitted row evidence through native JSON, clone, precise crop and relative transfer', () => {
  const source = activity(6000, points([0, 2000, 4000, 6000]), { omittedMeasurements: [{ times: [1000, 3000, 5000] }] });
  const cropped = source.clone();

  cropped.cropPrecise({ start: 1000, end: 5000 });
  const target = activity(4000, []);

  target.transferStreamsFrom(cropped, { alignment: 'relative' });
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(target.toJSON())));

  for (const item of [cropped, target, restored]) {
    const stream = item.getStream(DataPower.type);

    if (!(stream instanceof Stream)) throw new Error('Expected native power stream');
    expect(stream.getNativeTimingEvidence()?.omittedMeasurements).toEqual([{ times: [0, 2000, 4000] }]);
    expect(stream.getSamples().map(sample => sample.time)).toEqual([1000, 3000]);
    expect(ActivityUtilities.getPowerCoverage(item)).toMatchObject({ coveredDurationSeconds: 2, observedWorkKilojoules: 0.5 });
  }
});


it('requires power coverage for generated NP preserved without its source stream', () => {
  const a = activity(60000, []);

  a.removeStream(DataPower.type);
  expect(evaluate(a).automatic.method).not.toBe('POWER');
  addGeneratedStat(a, new DataPowerNormalized(250));
  expect(ActivityUtilities.evaluateTrainingStressScoreWithCalibration(a, { functionalThresholdPower: 250 }).automatic.method).not.toBe('POWER');
  a.addStat(new DataPowerNormalized(250));
  expect(ActivityUtilities.evaluateTrainingStressScoreWithCalibration(a, { functionalThresholdPower: 250 }).automatic).toMatchObject({ method: 'POWER', estimated: false });
});


it.each([40800, 40800 - 1e-8])('evaluates the exact 80%% threshold before division and after native restoration (%s ms)', supported => {
  const a = activity(51000, [{ time: 0, value: 250, evidence: { interval: { direction: 'starting', durationMs: supported } } }]);

  generate(a);
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  fileFunctionalThresholdPower.set(restored, 250);

  for (const item of [a, restored]) {
    expect(coverage(item).durationSeconds).toBe(51);
    expect(coverage(item).coveredDurationSeconds).toBe(supported / 1000);
    expect(ActivityUtilities.evaluateTrainingStressScore(item).automatic.method === 'POWER').toBe(supported === 40800);
  }
});


it.each([{ endpoint: 51000, timer: 51, covered: 40800 }, { endpoint: 51000.125, timer: 51.000125, covered: 40800.1 },
  { endpoint: 60000.005, timer: 60.000005, covered: 48000.004 }, { endpoint: 50000.025, timer: 50.000025, covered: 40000.02 },
  { endpoint: 51234.5, timer: 51.2345, covered: 40987.6 }])('compares exact fractional 80% of $endpoint ms', ({ endpoint, timer, covered }) => {
  for (const adjustment of [0, -0.0000001, 0.0000001]) {
    const a = activity(endpoint, [{ time: 0, value: 250, evidence: { interval: { direction: 'starting', durationMs: covered + adjustment } } }], undefined, timer);

    generate(a);
    expect(evaluate(a).automatic.method === 'POWER').toBe(adjustment >= 0);
  }
});

it.each([0, -0.0000001])('preserves exact complete fractional work and estimation (%s ms shortfall)', adjustment => {
  const a = activity(60000.005, [{ time: 0, value: 250, evidence: { interval: { direction: 'starting', durationMs: 60000.005 + adjustment } } }], undefined, 60.000005);

  generate(a);
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  fileFunctionalThresholdPower.set(restored, 250);
  generate(restored);

  for (const item of [a, restored]) {
    expect(coverage(item).durationSeconds).toBe(60.000005);
    expect(item.getStat(DataPowerWork.type)?.getValue()).toBe(adjustment === 0 ? 15.00000125 : undefined);
    expect(evaluate(item).automatic).toMatchObject({ method: 'POWER', estimated: adjustment !== 0 });
  }
});

it('retains supplied intensity factor independently of generated native power TSS and native JSON', () => {
  const a = activity(60000, points(sequence(31, 2000)));

  a.addStat(new DataPowerIntensityFactor(0.84));
  generate(a);
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  fileFunctionalThresholdPower.set(restored, 250);
  generate(restored);

  for (const item of [a, restored]) {
    expect(evaluate(item).automatic).toMatchObject({ method: 'POWER', score: 1.7 });
    expect(item.getStat(DataPowerIntensityFactor.type)?.getValue()).toBe(0.84);
    expect(isGeneratedStat(item, DataPowerIntensityFactor.type)).toBe(false);
  }
});


it.each([47.84, 59.8])('preserves decimal duration-minus-pause fallback for %s covered seconds', covered => {
  const a = activity(60100, [{ time: 0, value: 250, evidence: { interval: { direction: 'starting', durationMs: covered * 1000 } } }], undefined, 0);

  a.addStat(new DataDuration(60.1));
  a.addStat(new DataPause(0.3));
  a.addEvent(new DataStopEvent(59.8));
  generate(a);
  expect(coverage(a).durationSeconds).toBe(59.8);
  expect(evaluate(a).automatic).toMatchObject({ method: 'POWER', score: 1.7, estimated: covered !== 59.8 });
  expect(a.getStat(DataPowerWork.type)?.getValue()).toBe(covered === 59.8 ? 14.95 : undefined);
});

it.each([{ endpoint: 51006, supported: 40804.8, scoring: 51.006, complete: false }, { endpoint: 51006.125, supported: 40804.9, scoring: 51.006125, complete: false },
  { endpoint: 51006.125, supported: 51006.125, scoring: 51.006125, complete: true }])('preserves native elapsed fallback and coverage across generation and reopen ($endpoint ms)', ({ endpoint, supported, scoring, complete }) => {
  const a = activity(endpoint, [{ time: 0, value: 250, evidence: { interval: { direction: 'starting', durationMs: supported } } }]);

  a.removeStat(DataTimerTime.type);
  expect(coverage(a).durationSeconds).toBe(scoring);
  generate(a);
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  fileFunctionalThresholdPower.set(restored, 250);

  for (const item of [a, restored]) {
    expect(isGeneratedStat(item, DataTimerTime.type)).toBe(true);
    expect(coverage(item).durationSeconds).toBe(scoring);
    expect(ActivityUtilities.evaluateTrainingStressScore(item).automatic).toMatchObject({ method: 'POWER', estimated: !complete, score: 1.4 });
    generate(item);
    expect(evaluate(item).automatic).toMatchObject({ method: 'POWER', estimated: !complete, score: 1.4 });
    expect(item.getStat(DataPowerWork.type)?.getValue()).toBe(complete ? 12.75153125 : undefined);
  }
});

it('keeps an independent moving-time fallback through synthesized timer generation', () => {
  const a = activity(60000, [{ time: 0, value: 250, evidence: { interval: { direction: 'starting', durationMs: 40800 } } }]);

  a.addEvent(new DataStopEvent(51));
  a.removeStat(DataTimerTime.type);
  a.addStat(new DataMovingTime(51));
  generate(a);
  expect(coverage(a).durationSeconds).toBe(51);
  expect(ActivityUtilities.evaluateTrainingStressScore(a).automatic).toMatchObject({ method: 'POWER', score: 1.4, estimated: true });
});

it('keeps scoped omitted rows local and intact through crop, transfer and native reopen', () => {
  const samples = [0, 2000, 4000, 6000, 8000, 10000].map(time => ({ time, value: 250, evidence: { segmentId: time <= 4000 ? 1 : 2 } }));

  const source = activity(10000, samples, { recordingSegments: [{ id: 1, start: 0, end: 4000 }, { id: 2, start: 6000, end: 10000 }],
    omittedMeasurements: [{ segmentId: 1, times: [1000, 3000] }, { segmentId: 2, times: [7000, 9000] }] });

  const cropped = source.clone();

  cropped.cropPrecise({ start: 1000, end: 9000 });
  const target = activity(8000, []);

  target.transferStreamsFrom(cropped, { alignment: 'relative' });
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(target.toJSON())));

  for (const item of [cropped, target, restored]) {
    const stream = item.getStream(DataPower.type);

    if (!(stream instanceof Stream)) throw new Error('Expected native power stream');
    expect(stream.getNativeTimingEvidence()?.omittedMeasurements).toEqual([{ segmentId: 1, times: [0, 2000] }, { segmentId: 2, times: [6000, 8000] }]);
    expect(ActivityUtilities.getPowerCoverage(item)).toEqual(ActivityUtilities.getPowerCoverage(cropped));
  }
});

it.each([false, true])('crops precise elapsed timing independently of synthesized statistics (generated first=%s)', generatedFirst => {
  const a = activity(51006.125, [{ time: 0, value: 250, evidence: { interval: { direction: 'starting', durationMs: 51006.125 } } }]);

  a.removeStat(DataTimerTime.type);

  if (generatedFirst) generate(a);
  a.cropPrecise({ start: 0, end: 50000 });
  expect(coverage(a)).toMatchObject({ durationSeconds: 50, coveredDurationSeconds: 50, observedWorkKilojoules: 12.5 });
  expect(a.getStat(DataPowerWork.type)?.getValue()).toBe(12.5);
  expect(evaluate(a).automatic).toMatchObject({ method: 'POWER', score: 1.4, estimated: false });
});

it.each([false, true])('retains exact fractional crop timer and complete work (located pause=%s)', paused => {
  const a = activity(65000, [{ time: 0, value: 250, evidence: { interval: { direction: 'starting', durationMs: 65000 } } }], undefined, paused ? 59.999993 : 65);

  if (paused) {
    a.addEvent(new DataStopEvent(40));
    a.addEvent(new DataStartEvent(45.000007));
  }

  a.cropPrecise({ start: 250, end: 60250.005 });
  const timer = paused ? 54.999998 : 60.000005;

  expect(a.getStat(DataTimerTime.type)?.getValue()).toBe(timer);
  expect(coverage(a)).toMatchObject({ durationSeconds: timer, coveredDurationSeconds: timer, coverageRatio: 1 });
  expect(a.getStat(DataPowerWork.type)?.getValue()).toBeCloseTo(timer * 0.25, 10);
  expect(evaluate(a).automatic).toMatchObject({ method: 'POWER', estimated: false });
});

it('retains the exact 80% threshold after a fractional precise crop', () => {
  const a = activity(65000, [{ time: 0, value: 250, evidence: { interval: { direction: 'starting', durationMs: 48250.0032 } } }]);

  a.cropPrecise({ start: 250, end: 60250.004 });
  expect(coverage(a)).toMatchObject({ durationSeconds: 60.000004, coveredDurationSeconds: 48.0000032 });
  expect(evaluate(a).automatic).toMatchObject({ method: 'POWER', estimated: true, score: 1.7 });
});


it.each(['timer', 'duration-pause', 'moving'] as const)('does not turn unresolved %s summaries into precise crop time', mode => {
  const a = activity(65000, [{ time: 0, value: 250, evidence: { interval: { direction: 'starting', durationMs: 65000 } } }]);

  a.removeStat(DataTimerTime.type);

  if (mode === 'timer') a.addStat(new DataTimerTime(55));
  else if (mode === 'duration-pause') {
    a.addStat(new DataDuration(65));
    a.addStat(new DataPause(10));
  } else a.addStat(new DataMovingTime(55));

  for (const events of [[], [new DataStartEvent(0)], [new DataStopEvent(20), new DataStartEvent(25)]]) {
    const source = a.clone();

    source.setAllEvents(events);
    const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(source.toJSON())));

    for (const candidate of [source, restored]) {
      candidate.cropPrecise!({ start: 0, end: 60000 });
      expect(candidate.getStat(DataTimerTime.type)).toBeUndefined();
      expect(candidate.getStat(DataPowerWork.type)).toBeUndefined();
      expect(fileActiveDuration.get(candidate)).toBeNull();
      expect(evaluate(candidate).automatic.method).not.toBe('POWER');
      const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(candidate.toJSON())));

      expect(fileActiveDuration.get(reopened)).toBeNull();
      expect(reopened.getStat(DataPowerWork.type)).toBeUndefined();
    }
  }
});

it.each(['timer', 'duration-pause'] as const)('reconciles an independently supplied %s total with genuinely located pauses', mode => {
  const a = activity(65000, [{ time: 0, value: 250, evidence: { interval: { direction: 'starting', durationMs: 65000 } } }]);

  a.removeStat(DataTimerTime.type);

  if (mode === 'timer') a.addStat(new DataTimerTime(55));
  else {
    a.addStat(new DataDuration(65));
    a.addStat(new DataPause(10));
  }

  a.setAllEvents([new DataStartEvent(0), new DataStopEvent(20), new DataStartEvent(30)]);
  a.cropPrecise({ start: 0, end: 60000 });
  expect(a.getStat(DataTimerTime.type)?.getValue()).toBe(50);
  expect(a.getStat(DataPowerWork.type)?.getValue()).toBe(12.5);
  expect(evaluate(a).automatic).toMatchObject({ method: 'POWER', estimated: false });
});

it('retains a verified entirely paused crop and an unresolved file-specific duration independently', () => {
  const paused = activity(65000, [{ time: 0, value: 250, evidence: { interval: { direction: 'starting', durationMs: 65000 } } }], undefined, 0);
  const contradictory = activity(65000, [{ time: 0, value: 250, evidence: { interval: { direction: 'starting', durationMs: 65000 } } }]);

  paused.addEvent(new DataStopEvent(0));
  fileActiveDuration.set(paused, 0);
  contradictory.addEvent(new DataStartEvent(0));
  fileActiveDuration.set(contradictory, null);
  paused.cropPrecise({ start: 0, end: 60000 });
  contradictory.cropPrecise({ start: 0, end: 60000 });
  expect(paused.getStat(DataTimerTime.type)?.getValue()).toBe(0);
  expect(fileActiveDuration.get(paused)).toBe(0);
  expect(coverage(paused).coveredDurationSeconds).toBe(0);
  expect(fileActiveDuration.get(contradictory)).toBeNull();
  expect(contradictory.getStat(DataTimerTime.type)).toBeUndefined();
});


it.each([false, true])('uses a newly supplied timer instead of a previous crop duration (located=%s)', located => {
  const a = activity(70000, [{ time: 0, value: 250, evidence: { interval: { direction: 'starting', durationMs: 70000 } } }]);

  a.cropPrecise({ start: 0, end: 65000 });
  expect(fileActiveDuration.get(a)).toBe(65);
  a.setTimer(new DataTimerTime(55));

  if (located) a.setAllEvents([new DataStopEvent(20), new DataStartEvent(30)]);
  a.cropPrecise({ start: 0, end: 60000 });
  expect(fileActiveDuration.get(a)).toBe(located ? 50 : null);
  expect(a.getStat(DataTimerTime.type)?.getValue()).toBe(located ? 50 : undefined);
  expect(a.getStat(DataPowerWork.type)?.getValue()).toBe(located ? 12.5 : undefined);
});

it.each([0, 5, 10])('reconciles an independently supplied elapsed/pause pair with %s seconds of located pause', stopped => {
  const a = activity(65000, [{ time: 0, value: 250, evidence: { interval: { direction: 'starting', durationMs: 65000 } } }]);

  a.removeStat(DataTimerTime.type);
  a.addStat(new DataElapsedTime(65));
  a.addStat(new DataPause(10));

  if (stopped) a.setAllEvents([new DataStopEvent(20), new DataStartEvent(20 + stopped)]);
  generate(a);
  expect(isGeneratedStat(a, DataDuration.type)).toBe(true);
  expect(isGeneratedStat(a, DataTimerTime.type)).toBe(true);
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  for (const candidate of [a, reopened]) {
    candidate.cropPrecise!({ start: 0, end: 60000 });
    expect(fileActiveDuration.get(candidate)).toBe(stopped === 10 ? 50 : null);
    expect(candidate.getStat(DataPowerWork.type)?.getValue()).toBe(stopped === 10 ? 12.5 : undefined);
  }
});

it('reconciles the exact 65.1 minus 10.2 second elapsed/pause summary before cropping', () => {
  const a = activity(65100, [{ time: 0, value: 250, evidence: { interval: { direction: 'starting', durationMs: 65100 } } }]);

  a.removeStat(DataTimerTime.type);
  a.addStat(new DataElapsedTime(65.1));
  a.addStat(new DataPause(10.2));
  a.setAllEvents([new DataStopEvent(20.8), new DataStartEvent(31)]);
  generate(a);
  a.cropPrecise({ start: 0, end: 64100 });
  expect(a.getTimer()?.getValue()).toBe(53.9);
  expect(a.getStat(DataPowerWork.type)?.getValue()).toBe(13.475);
});


it.each([false, true])('preserves legacy-crop timing history and honors a subsequently supplied timer (changed=%s)', changed => {
  const a = activity(70000, points(sequence(71, 1000)), undefined, 70);

  generate(a);
  ActivityUtilities.cropTime(a, new Date(0), new Date(65000));
  expect(a.getTimer()?.getValue()).toBe(70);
  expect(fileActiveDuration.get(a)).toBe(65);
  expect(a.toJSON().recording?.timingReconstruction).toEqual(expect.arrayContaining([{ type: DataTimerTime.type, value: 70 }]));

  if (changed) a.setTimer(new DataTimerTime(55));
  const clone = a.clone();
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  for (const candidate of [a, clone, reopened]) {
    candidate.cropPrecise!({ start: 0, end: 60000 });
    expect(fileActiveDuration.get(candidate)).toBe(changed ? null : 60);
    expect(candidate.getTimer()?.getValue()).toBe(changed ? undefined : 60);
    expect(candidate.getStat(DataPowerWork.type)?.getValue()).toBe(changed ? undefined : 15);
  }
});

it('does not mistake a new timer object with the former legacy value for a historical timing summary', () => {
  const a = activity(70000, points(sequence(71, 1000)), undefined, 70);

  ActivityUtilities.cropTime(a, new Date(0), new Date(65000));
  a.setTimer(new DataTimerTime(70));
  a.cropPrecise({ start: 0, end: 60000 });
  expect(fileActiveDuration.get(a)).toBeNull();
});

it.each([false, true])('uses current pause evidence after removing a precise crop timer (located=%s)', located => {
  const a = activity(70000, [{ time: 0, value: 250, evidence: { interval: { direction: 'starting', durationMs: 70000 } } }]);

  a.cropPrecise({ start: 0, end: 65000 });
  a.removeStat(DataTimerTime.type);
  a.addStat(new DataPause(10));

  if (located) a.setAllEvents([new DataStopEvent(20), new DataStartEvent(30)]);
  a.recalculate();
  expect(isGeneratedStat(a, DataTimerTime.type)).toBe(true);
  a.cropPrecise({ start: 0, end: 60000 });
  expect(fileActiveDuration.get(a)).toBe(located ? 50 : null);
  expect(a.getStat(DataPowerWork.type)?.getValue()).toBe(located ? 12.5 : undefined);
});


it.each(['timer', 'pause'] as const)('uses newly supplied %s evidence following legacy timing retention when pauses are located', field => {
  const a = activity(70000, points(sequence(71, 1000)), undefined, 70);

  generate(a);
  ActivityUtilities.cropTime(a, new Date(0), new Date(65000));

  if (field === 'timer') a.setTimer(new DataTimerTime(55));
  else a.addStat(new DataPause(10));
  a.setAllEvents([new DataStopEvent(20), new DataStartEvent(30)]);
  a.cropPrecise({ start: 0, end: 60000 });
  expect(a.getTimer()?.getValue()).toBe(50);
  expect(a.getStat(DataPowerWork.type)?.getValue()).toBe(12.5);
});


it('does not subtract a prior crop pause from its already active duration', () => {
  const a = activity(75000, [{ time: 0, value: 250, evidence: { interval: { direction: 'starting', durationMs: 75000 } } }], undefined, 65);

  a.setAllEvents([new DataStopEvent(20), new DataStartEvent(30)]);
  a.cropPrecise({ start: 0, end: 70000 });
  expect(a.getDuration()?.getValue()).toBe(60);
  expect(isGeneratedStat(a, DataDuration.type)).toBe(true);
  a.removeStat(DataTimerTime.type);
  a.recalculate();
  a.cropPrecise({ start: 0, end: 60000 });
  expect(a.getTimer()?.getValue()).toBe(50);
  expect(a.getStat(DataPowerWork.type)?.getValue()).toBe(12.5);
});

it.each(['timer', 'duration-pause', 'elapsed-pause'] as const)('reconciles original located support identically through direct and mixed crops (%s)', mode => {
  for (const pause of [[2, 12], [20, 30], [55, 65], [65, 75], [0, 10], []]) {
    const a = activity(75000, points(sequence(76, 1000)), undefined, pause.length ? 65 : 75);

    if (mode !== 'timer') {
      a.removeStat(DataTimerTime.type);
      a.addStat(mode === 'duration-pause' ? new DataDuration(75) : new DataElapsedTime(75));
      a.addStat(new DataPause(pause.length ? 10 : 0));
    }

    a.setAllEvents(pause.length ? [new DataStopEvent(pause[0]), new DataStartEvent(pause[1])] : [new DataStartEvent(0)]);
    generate(a);
    const overlap = pause.length ? Math.max(0, Math.min(60, pause[1]) - Math.max(10, pause[0])) : 0;
    const expected = 50 - overlap;

    for (const legacyCount of [0, 1, 2]) {
      const clone = a.clone();

      if (legacyCount === 2) ActivityUtilities.cropTime(clone, new Date(2000), new Date(73000));

      if (legacyCount) ActivityUtilities.cropTime(clone, new Date(5000), new Date(70000));
      const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(clone.toJSON())));

      for (const candidate of [clone, restored]) {
        candidate.cropPrecise!({ start: legacyCount ? 5000 : 10000, end: legacyCount ? 55000 : 60000 });
        expect(candidate.getTimer()?.getValue()).toBe(expected);
        expect(candidate.getStat(DataPowerWork.type)?.getValue()).toBe(expected / 4);
        expect(fileActiveDuration.get(candidate)).toBe(expected);
      }
    }
  }
});

it.each(['timer', 'duration-pause', 'elapsed-pause'] as const)('does not make a formerly contradictory timer valid by shortening the legacy window (%s)', mode => {
  const a = activity(75000, points(sequence(76, 1000)), undefined, 65);

  if (mode !== 'timer') {
    a.removeStat(DataTimerTime.type);
    a.addStat(mode === 'duration-pause' ? new DataDuration(75) : new DataElapsedTime(75));
    a.addStat(new DataPause(10));
  }

  generate(a);
  ActivityUtilities.cropTime(a, new Date(0), new Date(65000));
  expect(fileActiveDuration.get(a)).toBeNull();

  if (mode === 'timer') expect(a.getTimer()?.getValue()).toBe(65);
  a.recalculate();

  if (mode === 'timer') expect(a.getTimer()?.getValue()).toBe(65);
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  for (const candidate of [a, restored]) {
    candidate.cropPrecise!({ start: 0, end: 60000 });
    expect(fileActiveDuration.get(candidate)).toBeNull();
    expect(candidate.getStat(DataPowerWork.type)).toBeUndefined();
  }
});

it('preserves destination legacy timing proof across an unrelated partial-aligned recording transfer', () => {
  const a = activity(75000, points(sequence(76, 1000)), undefined, 75);
  const source = activity(64000, points(sequence(65, 1000)), undefined, 64);

  ActivityUtilities.cropTime(a, new Date(0), new Date(65000));
  a.transferStreamsFrom(source, { alignment: 'relative' });
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  for (const candidate of [a, restored]) {
    candidate.cropPrecise!({ start: 0, end: 60000 });
    expect(candidate.getTimer()?.getValue()).toBe(60);
    expect(candidate.getStat(DataPowerWork.type)?.getValue()).toBe(15);
  }
});

it.each([[[]], [[20, 25]], [[25, 35]]])('refreshes crop-generated timing and power after replacing located pauses (%j)', (stops: number[]) => {
  const source = activity(90000, points(sequence(91, 1000)));

  source.removeStat(DataTimerTime.type);
  generate(source);
  source.cropPrecise({ start: 0, end: 80000 });
  const events = (range: number[]) => range.length ? [new DataStopEvent(range[0]), new DataStartEvent(range[1])] : [];

  source.editAndRecalculate(() => source.setAllEvents(events([20, 25])));
  expect(source.getTimer()?.getValue()).toBe(75);
  expect(source.getStat(DataPowerWork.type)?.getValue()).toBe(18.75);
  expect(evaluate(source).automatic).toMatchObject({ method: 'POWER', score: 2.1, estimated: false });
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(source.toJSON())));
  const paused = stops.length ? stops[1] - stops[0] : 0;

  for (const candidate of [source, source.clone(), restored]) {
    candidate.editAndRecalculate!(() => candidate.setAllEvents(events(stops)));
    expect(candidate.getTimer()?.getValue()).toBe(80 - paused);
    expect(candidate.getDuration()?.getValue()).toBe(80 - paused);
    expect(candidate.getStat(DataPause.type)?.getValue()).toBe(paused);
    expect(candidate.getStat(DataPowerWork.type)?.getValue()).toBe((80 - paused) / 4);

    for (const type of [DataTimerTime.type, DataDuration.type, DataElapsedTime.type, DataPause.type]) expect(isGeneratedStat(candidate, type)).toBe(true);

    candidate.cropPrecise!({ start: 0, end: 70000 });
    expect(candidate.getTimer()?.getValue()).toBe(70 - paused);
    expect(candidate.getStat(DataPowerWork.type)?.getValue()).toBe((70 - paused) / 4);
  }
});

it('keeps precise crop summaries historical through a subsequent legacy crop', () => {
  const a = activity(90000, points(sequence(91, 1000)), undefined, 80);

  a.setAllEvents([new DataStopEvent(20), new DataStartEvent(30)]);
  a.cropPrecise({ start: 0, end: 80000 });
  expect(a.getTimer()?.getValue()).toBe(70);
  ActivityUtilities.cropTime(a, new Date(5000), new Date(70000));
  expect(a.getTimer()?.getValue()).toBe(70);
  expect(fileActiveDuration.get(a)).toBe(55);
  a.cropPrecise({ start: 0, end: 60000 });
  expect(a.getTimer()?.getValue()).toBe(50);
  expect(a.getStat(DataPowerWork.type)?.getValue()).toBe(12.5);
});

it('refreshes a generated zero active crop when all-paused timer state is removed', () => {
  const a = activity(90000, points(sequence(91, 1000)));

  a.removeStat(DataTimerTime.type);
  a.addEvent(new DataStopEvent(0));
  a.cropPrecise({ start: 0, end: 80000 });
  expect(a.getTimer()?.getValue()).toBe(0);
  expect(fileActiveDuration.get(a)).toBe(0);
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  for (const candidate of [a, reopened]) {
    candidate.editAndRecalculate!(() => candidate.setAllEvents([]));
    expect(candidate.getTimer()?.getValue()).toBe(80);
    expect(fileActiveDuration.get(candidate)).toBe(80);
    expect(candidate.getStat(DataPowerWork.type)?.getValue()).toBe(20);
  }
});

it('retains independently replaced timing across a pause edit and can regenerate a removed timer', () => {
  const a = activity(90000, points(sequence(91, 1000)));

  a.removeStat(DataTimerTime.type);
  a.cropPrecise({ start: 0, end: 80000 });
  const timer = new DataTimerTime(70);

  a.setTimer(timer);
  a.editAndRecalculate(() => a.setAllEvents([new DataStopEvent(20), new DataStartEvent(25)]));
  expect(a.getTimer()).toBe(timer);
  expect(isGeneratedStat(a, DataTimerTime.type)).toBe(false);
  expect(a.getDuration()?.getValue()).toBe(75);
  expect(fileActiveDuration.get(a)).toBe(75);
  const contradictory = a.clone();

  contradictory.cropPrecise({ start: 0, end: 70000 });
  expect(fileActiveDuration.get(contradictory)).toBeNull();
  a.removeStat(DataTimerTime.type);
  a.recalculate();
  expect(a.getTimer()?.getValue()).toBe(75);
  expect(isGeneratedStat(a, DataTimerTime.type)).toBe(true);
  expect(a.getStat(DataPowerWork.type)?.getValue()).toBe(18.75);
});

it.each([false, true])('refreshes current legacy crop proof after timer edits and independent replacement=%s', supplied => {
  const a = activity(90000, points(sequence(91, 1000)));

  generate(a);
  ActivityUtilities.cropTime(a, new Date(0), new Date(80000));
  const historical = a.getTimer();
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  for (const candidate of [a, a.clone(), restored]) {
    fileFunctionalThresholdPower.set(candidate, 250);
    const timer = supplied ? new DataTimerTime(75) : candidate.getTimer();

    if (supplied) candidate.setTimer(timer!);
    candidate.editAndRecalculate!(() => candidate.setAllEvents([new DataStopEvent(20), new DataStartEvent(25)]));
    expect(candidate.getTimer()).toBe(timer);
    expect(fileActiveDuration.get(candidate)).toBe(75);
    expect(candidate.getStat(DataPowerWork.type)?.getValue()).toBe(18.75);
    expect(evaluate(candidate).automatic).toMatchObject({ method: 'POWER', score: 2.1, estimated: false });
    candidate.cropPrecise!({ start: 0, end: 70000 });
    expect(candidate.getTimer()?.getValue()).toBe(65);
    expect(candidate.getStat(DataPowerWork.type)?.getValue()).toBe(16.25);
  }

  expect(historical?.getValue()).toBe(90);
});

it.each([75, 74])('preserves new independent current-window summaries on an unresolved crop (supplied timer=%s)', supplied => {
  const a = activity(90000, points(sequence(91, 1000)), undefined, 85);

  a.cropPrecise({ start: 0, end: 80000 });
  expect(fileActiveDuration.get(a)).toBeNull();
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  for (const candidate of [a, a.clone(), restored]) {
    fileFunctionalThresholdPower.set(candidate, 250);
    const timer = new DataTimerTime(supplied), work = new DataPowerWork(9.75);
    candidate.setTimer(timer);
    candidate.addStat(work);
    candidate.editAndRecalculate!(() => candidate.setAllEvents([new DataStopEvent(20), new DataStartEvent(25)]));
    expect(candidate.getTimer()).toBe(timer);
    expect(candidate.getStat(DataPowerWork.type)).toBe(work);
    expect(fileActiveDuration.get(candidate)).toBe(supplied === 75 ? 75 : null);
    expect(isGeneratedStat(candidate, DataTimerTime.type)).toBe(false);
    expect(isGeneratedStat(candidate, DataPowerWork.type)).toBe(false);
    expect(evaluate(candidate).automatic.method === 'POWER').toBe(supplied === 75);
    const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(candidate.toJSON())));

    expect(reopened.getTimer()?.getValue()).toBe(supplied);
    expect(reopened.getStat(DataPowerWork.type)?.getValue()).toBe(9.75);
    expect(fileActiveDuration.get(reopened)).toBe(supplied === 75 ? 75 : null);
  }
});

it.each([false, true])('rejects mismatched reconstructed active duration after native restoration (legacy=%s)', legacy => {
  const a = activity(90000, points(sequence(91, 1000)));

  if (legacy) ActivityUtilities.cropTime(a, new Date(0), new Date(80000));
  else a.cropPrecise({ start: 0, end: 80000 });
  const json = JSON.parse(JSON.stringify(a.toJSON()));

  expect(fileActiveDuration.get(EventImporterJSON.getActivityFromJSON(json))).toBe(80);
  const summaryOptions = new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } });

  expect(fileActiveDuration.get(EventImporterJSON.getActivityFromJSON(json, summaryOptions))).toBe(80);
  json.recording.fileActiveDuration = 75;
  expect(() => EventImporterJSON.getActivityFromJSON(json, summaryOptions)).toThrow('Reconstructed timer disagrees with active recording support');
  expect(() => EventImporterJSON.getActivityFromJSON(json)).toThrow('Reconstructed timer disagrees with active recording support');
  a.setTimer(new DataTimerTime(75));
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  expect(restored.getTimer()?.getValue()).toBe(75);
  expect(fileActiveDuration.get(restored)).toBe(80);
});

it.each([false, true])('honors a reconciled zero active crop before duration fallback (imported score=%s)', imported => {
  const a = activity(90000, points(sequence(91, 1000)), undefined, 85);

  a.cropPrecise({ start: 0, end: 80000 });
  expect(fileActiveDuration.get(a)).toBeNull();
  const np = new DataPowerNormalized(250);
  const score = new DataTrainingStressScore(42.5);

  a.addStat(np);
  a.addStat(new DataDuration(80));
  a.addStat(new DataPause(80));

  if (imported) {
    a.addStat(score);
    a.addStat(new DataTrainingStressScoreMethod('IMPORTED'));
  }

  a.editAndRecalculate(() => a.setAllEvents([new DataStopEvent(0)]));
  expect(fileActiveDuration.get(a)).toBe(0);
  expect(a.getStat(DataPowerNormalized.type)).toBe(np);
  expect(a.getTimer()?.getValue()).toBe(0);
  expect(a.getStat(DataPowerWork.type)?.getValue()).toBeUndefined();
  expect(evaluate(a).automatic).toMatchObject({ method: imported ? 'IMPORTED' : null, score: imported ? 42.5 : null });
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  fileFunctionalThresholdPower.set(reopened, 250);
  expect(fileActiveDuration.get(reopened)).toBe(0);
  expect(evaluate(reopened).automatic).toMatchObject({ method: imported ? 'IMPORTED' : null, score: imported ? 42.5 : null });

  if (!imported) {
    a.setTimer(new DataTimerTime(10));
    expect(resolvedScoringDuration(a)).toBe(10);
    expect(a.getStat(DataPowerNormalized.type)).toBe(np);
    expect(isGeneratedStat(a, DataPowerNormalized.type)).toBe(false);
    expect(fileFunctionalThresholdPower.get(a)).toBe(250);
    expect(ActivityUtilities.evaluateTrainingStressScore(a).automatic).toMatchObject({ method: 'POWER', score: 0.3 });
  }
});

it.each([
  ['relative', 'none'], ['relative', 'current'], ['relative', 'current-mismatch'], ['relative', 'legacy'],
  ['absolute', 'none'], ['absolute', 'current'], ['absolute', 'current-mismatch'], ['absolute', 'legacy']
] as const)('transfers %s timing including %s moving-time authority and preserves a second crop', (alignment, mode) => {
  const target = activity(90000, points(sequence(91, 1000)));

  target.addStat(new DataMovingTime(90));
  ActivityUtilities.cropTime(target, new Date(0), new Date(80000));
  const source = activity(mode === 'legacy' ? 90000 : 80000, points(sequence(mode === 'legacy' ? 91 : 81, 1000)), undefined, 75);

  if (mode !== 'none') source.removeStat(DataTimerTime.type);

  if (mode === 'legacy') {
    source.addStat(new DataMovingTime(90));
    generate(source);
    ActivityUtilities.cropTime(source, new Date(0), new Date(80000));
  } else if (mode === 'current' || mode === 'current-mismatch') source.addStat(new DataMovingTime(mode === 'current' ? 75 : 74));

  if (alignment === 'relative') {
    source.startDate = new Date(5000);
    source.endDate = new Date(85000);
  }

  source.setAllEvents([new DataStopEvent(20), new DataStartEvent(25)]).recalculate();
  target.transferStreamsFrom(source, { alignment });
  expect(target.getStat(DataMovingTime.type)?.getValue()).toBe(mode === 'legacy' ? 90 : mode === 'current' ? 75 : mode === 'current-mismatch' ? 74 : undefined);
  expect(target.getStat(DataPowerWork.type)?.getValue()).toBe(mode === 'current-mismatch' ? undefined : 18.75);
  expect(evaluate(target).automatic).toMatchObject({ method: 'POWER', score: 2.1, estimated: false });
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(target.toJSON())));

  for (const candidate of [target, restored]) {
    candidate.cropPrecise!({ start: 0, end: 70000 });
    expect(candidate.getTimer()?.getValue()).toBe(mode === 'current-mismatch' ? undefined : 65);
    expect(candidate.getStat(DataPowerWork.type)?.getValue()).toBe(mode === 'current-mismatch' ? undefined : 16.25);
    expect(fileActiveDuration.get(candidate)).toBe(mode === 'current-mismatch' ? null : 65);
  }
});

it.each(['relative', 'absolute'] as const)('keeps independently imported NP and score across %s whole transfer timing reconciliation', alignment => {
  const target = activity(90000, points(sequence(91, 1000)));

  target.addStat(new DataMovingTime(90));
  ActivityUtilities.cropTime(target, new Date(0), new Date(80000));
  const np = new DataPowerNormalized(234), score = new DataTrainingStressScore(42.5);

  target.addStat(np);
  target.addStat(score);
  target.addStat(new DataTrainingStressScoreMethod('IMPORTED'));
  const source = activity(80000, points(sequence(81, 1000)), undefined, 75);

  source.setAllEvents([new DataStopEvent(20), new DataStartEvent(25)]);
  target.transferStreamsFrom(source, { alignment });
  expect(target.getStat(DataMovingTime.type)).toBeUndefined();
  expect(target.getStat(DataPowerNormalized.type)).toBe(np);
  expect(target.getStat(DataTrainingStressScore.type)).toBe(score);
  expect(evaluate(target).automatic).toMatchObject({ method: 'IMPORTED', score: 42.5 });
});

it('keeps ordinary recorded power support independent of an unrelated length source default', () => {
  const a = activity(60000, sequence(61, 1000).map(time => ({ time, value: 200, origin: 'recorded', evidence: { sourceId: 'fit:record:power' } })),
    { sourceId: 'fit:length' });

  generate(a);
  expect(a.getStat(DataPowerWork.type)?.getValue()).toBe(12);
  expect(a.getStat(DataPowerAvg.type)?.getValue()).toBe(200);
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  expect(powerIntervals(reopened).coveredDurationMs).toBe(60000);
  expect(reopened.getStat(DataPowerWork.type)?.getValue()).toBe(12);
});

it.each(['ordinary', 'terminal', 'pause', 'restart', 'retained-shared'])('preserves the original terminal rolling-window decision through transfer (%s)', kind => {
  const stop = 30999, duration = ['ordinary', 'terminal'].includes(kind) ? stop : 36000;
  const evidence: NativeTimingEvidence | undefined = kind === 'retained-shared' ? { discontinuities: [{ start: stop, end: stop, sharedEndpoint: true }] } : undefined;
  const samples = sequence(31, 1000).map((time, index) => ({ time, value: index < 30 ? 100 : 400 }));
  const source = activity(duration, samples, evidence);

  if (kind !== 'ordinary' && kind !== 'retained-shared') source.addEvent(new DataStopEvent(stop / 1000));

  if (kind === 'restart' || kind === 'pause') source.addEvent(new DataStartEvent((stop + (kind === 'pause' ? 2000 : 0)) / 1000));
  generate(source);
  const first = new Activity(new Date(0), new Date(45000), ActivityTypes.Cycling, new Creator('Test'));
  const second = new Activity(new Date(0), new Date(50000), ActivityTypes.Cycling, new Creator('Test'));
  first.transferStreamsFrom(source, { alignment: { offsetMs: 2000.125 } });
  second.transferStreamsFrom(EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(first.toJSON()))), { alignment: { offsetMs: 3000 } });
  const cropped = second.clone();
  cropped.cropPrecise({ start: 5000.125, end: 5000.125 + duration });
  const expected = rolling(source);

  expect(expected.windowCount).toBe(kind === 'ordinary' ? 2 : 1);

  for (const result of [first, second, cropped]) {
    const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(result.toJSON())));
    const analysis = powerIntervals(restored);
    const normalized = normalizeIntervals(analysis.timing.intervals, analysis.timerStops);

    expect(normalized.windowCount).toBe(expected.windowCount);
    expect(normalized.value).toBeCloseTo(expected.value!, 8);
    expect(restored.getStat(DataPowerNormalized.type)?.getValue()).toBeCloseTo(expected.value!, 8);
    expect(analysis.timing.sourceTiming?.inheritedTimerStopsMs?.length ?? 0).toBe(kind === 'ordinary' || kind === 'retained-shared' ? 0 : 1);
  }
});

it.each([0, 1, 5, 6])('invalidates only an eligible terminal rolling window after a held timer-list edit (%s ms shortfall)', shortfall => {
  const end = 31000 - shortfall;
  const leg = activity(end, sequence(31, 1000).map((time, index) => ({ time, value: index < 30 ? 100 : 400 })));
  leg.addStream(Stream.fromSamples('Heart Rate', points(sequence(31, 1000), 125)));
  leg.addStream(Stream.fromSamples('Distance', sequence(31, 1000).map(time => ({ time, value: time / 500 }))));
  generate(leg);
  const prior = leg.getStat<number>(DataPowerNormalized.type)!.getValue();
  const unaffected = ['Distance', 'Average Speed', DataMovingTime.type, 'Average Heart Rate', DataPowerWork.type];
  const values = unaffected.map(type => leg.getStat(type)?.getValue());
  const retained = EventImporterJSON.getActivityFromJSON(leg.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Power', 'Heart Rate'] } }));

  if (!(retained instanceof Activity)) throw new TypeError('Expected native Activity');
  const changed = shortfall > 0 && shortfall <= 5;
  const stop = new DataStopEvent(end / 1000);

  retained.getAllEvents().push(stop);
  expect(retained.hasStaleCalculations()).toBe(changed);
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(retained.toJSON())));

  if (!(reopened instanceof Activity)) throw new TypeError('Expected native Activity');

  expect(reopened.hasStaleCalculations()).toBe(changed);
  reopened.recalculate();
  expect(reopened.getStat(DataPowerNormalized.type)?.getValue()).toBeCloseTo(changed ? 100 : prior, 8);
  expect(unaffected.map(type => reopened.getStat(type)?.getValue())).toEqual(values);
  expect(reopened.hasStaleCalculations()).toBe(false);
  reopened.editAndRecalculate(() => reopened.setAllEvents([]));
  expect(reopened.getStat(DataPowerNormalized.type)?.getValue()).toBeCloseTo(prior, 8);
  expect(unaffected.map(type => reopened.getStat(type)?.getValue())).toEqual(values);
});

it('retires the affected power scoring cache and rolls back a terminal timer edit without touching available HR or work', () => {
  const leg = activity(30999, sequence(31, 1000).map((time, index) => ({ time, value: index < 30 ? 100 : 400 })));
  leg.addStream(Stream.fromSamples('Heart Rate', points(sequence(31, 1000), 125)));
  generate(leg);
  const before = leg.toJSON(), original = evaluate(leg);
  const stop = new DataStopEvent(30.999);
  const work = leg.getStat(DataPowerWork.type), heart = leg.getStat('Average Heart Rate');

  expect(() => leg.editAndRecalculate(() => {
    leg.addEvent(stop);
    throw new Error('rollback');
  })).toThrow('rollback');
  expect(leg.toJSON()).toEqual(before);
  expect(evaluate(leg)).toBe(original);
  leg.addEvent(stop);
  expect(leg.getStat(DataPowerNormalized.type)).toBeUndefined();
  expect(leg.getStat(DataPowerIntensityFactor.type)).toBeUndefined();
  expect(leg.getStat(DataTrainingStressScore.type)).toBeUndefined();
  expect(evaluate(leg).automatic.score).toBeNull();
  expect(leg.getStat(DataPowerWork.type)).toBe(work);
  expect(leg.getStat('Average Heart Rate')).toBe(heart);
  leg.recalculate();
  expect(leg.getStat(DataPowerNormalized.type)?.getValue()).toBe(100);
  expect(evaluate(leg).automatic.method).toBe('POWER');
  expect(leg.getStat(DataPowerWork.type)).toBe(work);
  expect(leg.getStat('Average Heart Rate')).toBe(heart);
});

it.each([[30.999, 29.9], [29.9, 30.999]])('retains a pending duration edit on a power-only recording from %s to %s seconds', (from, to) => {
  const build = (stop: number) => {
    const result = new Activity(new Date(0), new Date(31000), ActivityTypes.Cycling, new Creator('Test'));
    result.addStream(Stream.fromSamples(DataPower.type, sequence(31, 1000).map(time => ({ time, value: time < 30000 ? 100 : 400 }))));
    result.setAllEvents([new DataStopEvent(stop)]);
    generate(result);

    return result;
  };

  const held = build(from), fresh = build(to);
  const fields = [DataPowerNormalized.type, DataPowerWork.type, DataPowerAvg.type];
  held.getAllEvents()[0].setValue(to);
  expect(held.hasStaleCalculations()).toBe(true);
  const wire = held.toJSON();
  expect(wire.recording?.calculationState?.pendingTimerSupport).toBeDefined();

  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(wire)));

  if (!(reopened instanceof Activity)) throw new Error('Expected library activity');
  expect(reopened.hasStaleCalculations()).toBe(true);

  for (const result of [held, held.clone(), reopened]) {
    result.recalculate();
    expect(fields.map(type => result.getStat(type)?.getValue())).toEqual(fields.map(type => fresh.getStat(type)?.getValue()));
    expect(result.hasStaleCalculations()).toBe(false);
  }
});

it.each([false, true])('serializes current reconstructed support while retaining pending calculation evidence (legacy=%s)', legacy => {
  const leg = new Activity(new Date(0), new Date(36000), ActivityTypes.Cycling, new Creator('Test'));
  leg.addStream(Stream.fromSamples(DataPower.type, sequence(36, 1000).map(time => ({ time, value: time < 32000 ? 100 : 400 }))));
  leg.setAllEvents([new DataStopEvent(32.999)]);
  generate(leg);

  if (legacy) ActivityUtilities.cropTime(leg, new Date(2000), new Date(34000));
  else leg.cropPrecise({ start: 2000, end: 34000 });
  const prior = fileActiveDuration.get(leg);
  const timer = leg.getTimer(), normalized = leg.getStat(DataPowerNormalized.type);
  const fresh = leg.clone();
  fresh.setAllEvents([new DataStopEvent(29.9)]);
  fresh.recalculate();
  leg.getAllEvents()[0].setValue(29.9);
  const wire = leg.toJSON();
  expect(wire.recording?.fileActiveDuration).toBe(29.9);
  expect(wire.recording?.calculationState?.pendingTimerSupport).toBeDefined();
  expect(fileActiveDuration.get(leg)).toBe(prior);
  expect(leg.getTimer()).toBe(timer);
  expect(leg.getStat(DataPowerNormalized.type)).toBe(normalized);

  for (const candidate of [EventImporterJSON.getActivityFromJSON(wire), EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(wire))), leg.clone(), leg]) {
    if (!(candidate instanceof Activity)) throw new Error('Expected native Activity');
    expect(candidate.hasStaleCalculations()).toBe(true);
    candidate.recalculate();
    expect(candidate.hasStaleCalculations()).toBe(false);
    expect(fileActiveDuration.get(candidate)).toBe(29.9);
    expect(candidate.getTimer()?.getValue()).toBe(fresh.getTimer()?.getValue());
    expect(candidate.getStat(DataPowerNormalized.type)?.getValue()).toBe(fresh.getStat(DataPowerNormalized.type)?.getValue());
  }

  const invalid = JSON.parse(JSON.stringify(wire));
  invalid.recording.fileActiveDuration = prior;
  expect(() => EventImporterJSON.getActivityFromJSON(invalid)).toThrow('Reconstructed timer disagrees with active recording support');
});

it.each([false, true])('resolves a reverted reconstructed timer independently of the pending flag (legacy=%s)', legacy => {
  const leg = new Activity(new Date(0), new Date(36000), ActivityTypes.Cycling, new Creator('Test'));
  leg.addStream(Stream.fromSamples(DataPower.type, points(sequence(36, 1000), 100)));
  leg.setAllEvents([new DataStopEvent(32.999)]);
  generate(leg);

  if (legacy) ActivityUtilities.cropTime(leg, new Date(2000), new Date(34000));
  else leg.cropPrecise({ start: 2000, end: 34000 });
  const initial = leg.getAllEvents()[0].getValue(), summary = leg.getTimer()?.getValue();
  leg.getAllEvents()[0].setValue(29.9);
  const wire = JSON.parse(JSON.stringify(leg.toJSON()));
  const clone = leg.clone();
  expect(clone.getTimer()?.getValue()).toBe(summary);
  expect(resolvedScoringDuration(clone)).toBe(29.9);

  for (const candidate of [clone, EventImporterJSON.getActivityFromJSON(wire), leg]) {
    if (!(candidate instanceof Activity)) throw new Error('Expected native Activity');
    candidate.getAllEvents()[0].setValue(initial);
    expect(candidate.getTimer()?.getValue()).toBe(summary);
    expect(resolvedScoringDuration(candidate)).toBe(30.999);
    expect(candidate.toJSON().recording?.fileActiveDuration).toBe(30.999);
    const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(candidate.toJSON())));

    expect(resolvedScoringDuration(reopened)).toBe(30.999);
    candidate.recalculate();
    expect(candidate.hasStaleCalculations()).toBe(false);
    expect(candidate.getTimer()?.getValue()).toBe(summary);
  }
});

it('uses the current located duration when cropping a pending timer edit without a JSON round trip', () => {
  const leg = new Activity(new Date(0), new Date(36000), ActivityTypes.Cycling, new Creator('Test'));
  leg.addStream(Stream.fromSamples(DataPower.type, points(sequence(36, 1000), 100)));
  leg.setAllEvents([new DataStopEvent(32.999)]);
  generate(leg);
  leg.cropPrecise({ start: 2000, end: 34000 });
  leg.getAllEvents()[0].setValue(29.9);
  const restored = EventImporterJSON.getActivityFromJSON(leg.toJSON());

  for (const candidate of [leg, restored, leg.clone()]) {
    if (!(candidate instanceof Activity)) throw new Error('Expected native Activity');
    candidate.cropPrecise({ start: 1000, end: 31500 });
    expect(candidate.getTimer()?.getValue()).toBe(28.9);
    expect(resolvedScoringDuration(candidate)).toBe(28.9);
    expect(candidate.getStat(DataPowerWork.type)?.getValue()).toBe(2.89);
    expect(candidate.toJSON().recording?.fileActiveDuration).toBe(28.9);
    expect(candidate.hasStaleCalculations()).toBe(false);
  }
});

it.each([false, true])('whole transfers of pending cropped timing refresh only generated timing fields (supplied timer=%s)', supplied => {
  const leg = new Activity(new Date(0), new Date(36000), ActivityTypes.Cycling, new Creator('Test'));
  leg.addStream(Stream.fromSamples(DataPower.type, points(sequence(36, 1000), 100)));
  leg.setAllEvents([new DataStopEvent(32.999)]);
  generate(leg);
  leg.cropPrecise({ start: 2000, end: 34000 });

  if (supplied) leg.setTimer(new DataTimerTime(26));
  leg.getAllEvents()[0].setValue(29.9);
  const saved = leg.toJSON();

  for (const source of [leg, leg.clone(), EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(saved)))]) {
    const before = source.toJSON(), target = new Activity(new Date(0), new Date(32000), ActivityTypes.Cycling, new Creator('Target'));
    target.transferStreamsFrom(source, { alignment: 'relative' });
    expect(target.getTimer()?.getValue()).toBe(supplied ? 26 : 29.9);
    expect(target.getDuration()?.getValue()).toBe(29.9);
    expect(target.getStat(DataPause.type)?.getValue()).toBe(2.1);
    expect(resolvedScoringDuration(target)).toBe(supplied ? 26 : 29.9);
    expect(target.getStat(DataPowerWork.type)?.getValue()).toBe(supplied ? undefined : 2.99);
    expect(target.hasStaleCalculations()).toBe(false);
    expect(source.toJSON()).toEqual(before);
  }

  expect(leg.toJSON()).toEqual(saved);
});

it.each([0, 1, 6])('retains the effective terminal-window witness after selecting out power with start offset %s ms', start => {
  const source = new Activity(new Date(0), new Date(31000), ActivityTypes.Cycling, new Creator('Test'));
  source.addStream(Stream.fromSamples(DataPower.type, sequence(31, 1000, start).map(time => ({ time, value: time < 30000 ? 100 : 400 }))));
  generate(source);
  const wire = JSON.parse(JSON.stringify(source.toJSON()));
  const expected = start === 1 ? [{ start: 1, end: 31000, scheduledEnd: 31001 }] : [];
  expect(wire.recording.calculationState.powerRollingTails).toEqual(expected.length ? expected : undefined);
  const selection = new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } });
  const selected = EventImporterJSON.getActivityFromJSON(wire, selection);

  if (!(selected instanceof Activity)) throw new Error('Expected library activity');
  expect(selected.toJSON().recording?.calculationState?.powerRollingTails).toEqual(expected);
  const normalized = selected.getStat(DataPowerNormalized.type)?.getValue();
  const legacy = JSON.parse(JSON.stringify(wire));
  delete legacy.recording.calculationState.powerRollingTails;
  const recovered = EventImporterJSON.getActivityFromJSON(legacy, selection);

  if (!(recovered instanceof Activity)) throw new Error('Expected library activity');
  expect(recovered.toJSON().recording?.calculationState?.powerRollingTails).toEqual(expected);

  for (const result of [selected, selected.clone(), recovered]) {
    result.editAndRecalculate(() => result.setAllEvents([new DataStopEvent(31)]));
    const reopened = EventImporterJSON.getActivityFromJSON(result.toJSON());

    for (const target of [result, reopened]) {
      expect(target.getStat(DataPowerNormalized.type)?.getValue()).toBe(start === 1 ? undefined : normalized);
      expect(target.hasStreamData(DataPower.type)).toBe(false);
    }
  }
});

it('rejects contradictory rolling tail evidence and safely treats older detached evidence as unknown', () => {
  const source = new Activity(new Date(0), new Date(31000), ActivityTypes.Cycling, new Creator('Test'));
  source.addStream(Stream.fromSamples(DataPower.type, sequence(31, 1000, 1).map(time => ({ time, value: time < 30000 ? 100 : 400 }))));
  generate(source);
  const wire = JSON.parse(JSON.stringify(source.toJSON()));
  const invalid = JSON.parse(JSON.stringify(wire));
  invalid.recording.calculationState.powerRollingTails = [{ start: 2, end: 31000, scheduledEnd: 31002 }];
  expect(() => EventImporterJSON.getActivityFromJSON(invalid)).toThrow('Invalid native rolling power evidence');
  expect(() => EventImporterJSON.getActivityFromJSON(invalid, new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } }))).toThrow('Invalid native rolling power evidence');
  invalid.recording.calculationState.powerRollingTails = [];
  expect(() => EventImporterJSON.getActivityFromJSON(invalid)).toThrow('Invalid native rolling power evidence');
  expect(() => EventImporterJSON.getActivityFromJSON(invalid, new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } }))).toThrow('Invalid native rolling power evidence');
  const independent = JSON.parse(JSON.stringify(wire));
  independent.recording.generatedStatTypes = independent.recording.generatedStatTypes.filter((type: string) => type !== DataPowerNormalized.type);
  expect(() => EventImporterJSON.getActivityFromJSON(independent)).toThrow('Native rolling power evidence requires generated normalized power');
  delete wire.streams;
  delete wire.recording.calculationState.powerRollingTails;
  const old = EventImporterJSON.getActivityFromJSON(wire);

  if (!(old instanceof Activity)) throw new Error('Expected library activity');
  old.editAndRecalculate(() => old.setAllEvents([new DataStopEvent(31)]));
  expect(old.getStat(DataPowerNormalized.type)).toBeUndefined();
});
