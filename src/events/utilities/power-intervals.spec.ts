import { Activity } from '../../activities/activity';
import { ActivityTypes } from '../../activities/activity.types';
import { Creator } from '../../creators/creator';
import { Stream } from '../../streams/stream';
import { DataPower } from '../../data/data.power';
import { DataPowerMin } from '../../data/data.power-min';
import { DataPowerMax } from '../../data/data.power-max';
import { Lap } from '../../laps/lap';
import { LapTypes } from '../../laps/lap.types';
import { DataPowerAvg } from '../../data/data.power-avg';
import { DataPowerWork } from '../../data/data.power-work';
import { DataPowerNormalized } from '../../data/data.power-normalized';
import { DataStopEvent } from '../../data/data.stop-event';
import { DataStopAllEvent } from '../../data/data.stop-all-event';
import { DataStartEvent } from '../../data/data.start-event';
import { DataTimerTime } from '../../data/data.timer-time';
import { DataFTP } from '../../data/data.ftp';
import { ActivityUtilities } from './activity.utilities';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { powerCoverageWithin, powerIntervals } from './power-intervals';
import { fileFunctionalThresholdPower } from './tss/tss-evaluation';
import { compareProducts } from '../../streams/recording-clock';

const create = (watts: (number | null)[], duration = watts.length) => {
  const activity = new Activity(
    new Date(0),
    new Date(duration * 1000),
    ActivityTypes.Cycling,
    new Creator('Synthetic')
  );
  activity.addStream(new Stream(DataPower.type, watts));
  activity.addStat(new DataTimerTime(duration));
  fileFunctionalThresholdPower.set(activity, 250);
  return activity;
};
const generate = ActivityUtilities.generateMissingStreamsAndStatsForActivity.bind(ActivityUtilities);
const evaluate = ActivityUtilities.getTrainingStressScoreEvaluations.bind(ActivityUtilities);
const coverage = ActivityUtilities.getPowerCoverage.bind(ActivityUtilities);

describe('observed power support', () => {
  it('keeps missing power distinct from coasting, without fabricating whole-workout work or FTP', () => {
    const values = [...Array(800).fill(200), ...Array(400).fill(null)];
    const a = create(values);
    generate(a);
    expect(a.getStreamData(DataPower.type)).toEqual(values);
    expect(coverage(a)).toMatchObject({
      coveredDurationSeconds: 800,
      observedWorkKilojoules: 160,
      observedAveragePowerWatts: 200,
      coverageRatio: 2 / 3
    });
    expect(a.getStat(DataPowerAvg.type)?.getValue()).toBe(200);
    expect(a.getStat(DataPowerWork.type)).toBeUndefined();
    expect(evaluate(a).automatic.method).not.toBe('POWER');
    expect(ActivityUtilities.calculateMeanMaxPower(a, [1200]).getValue()).toEqual([]);
    const coasting = create(values.map(v => v ?? 0));
    generate(coasting);
    expect(coverage(coasting).coverageRatio).toBe(1);
    expect(coasting.getStat(DataPowerAvg.type)?.getValue()).toBeCloseTo(400 / 3);
    expect(coasting.getStat(DataPowerWork.type)?.getValue()).toBe(160);
    expect(evaluate(coasting).automatic).toMatchObject({ method: 'POWER', estimated: false });
  });

  it('clips endpoint and fractional timer intervals without bridging pauses', () => {
    const a = create(Array(61).fill(200), 60);
    a.addEvent(new DataStopEvent(20.5));
    a.addEvent(new DataStartEvent(40.5));
    a.addStat(new DataTimerTime(40));
    const result = powerIntervals(a);
    expect(result.coverage).toMatchObject({
      durationSeconds: 40,
      coveredDurationSeconds: 39.5,
      observedWorkKilojoules: 7.9,
      coverageRatio: 39.5 / 40
    });
    expect(ActivityUtilities.calculateMeanMaxPower(a, [20, 21]).toJSON()).toEqual({ PowerCurve: [{ duration: 20, power: 200 }] });
    expect(a.getStreamData(DataPower.type)).toEqual(Array(61).fill(200));
  });

  it('marks partial computed power TSS estimated, but does not reinterpret supplied NP', () => {
    const a = create([...Array(960).fill(200), ...Array(240).fill(null)]);
    generate(a);
    expect(evaluate(a).automatic).toMatchObject({ method: 'POWER', estimated: true, score: 21.3 });
    a.addStat(new DataPowerNormalized(210));
    expect(ActivityUtilities.evaluateTrainingStressScore(a).automatic).toMatchObject({
      method: 'POWER',
      estimated: false
    });
    const sparse = create([...Array(30).fill(200), ...Array(1170).fill(null)]);
    generate(sparse);
    expect(sparse.getStat(DataPowerNormalized.type)?.getValue()).toBe(200);
    expect(evaluate(sparse).automatic.method).not.toBe('POWER');
  });

  it('preserves supplied average, work, NP and FTP through generation and JSON', () => {
    const a = create([...Array(30).fill(200), ...Array(1170).fill(null)]);
    a.addStat(new DataPowerAvg(123));
    a.addStat(new DataPowerWork(456));
    a.addStat(new DataPowerNormalized(234));
    a.addStat(new DataFTP(250));
    generate(a);
    const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON()))) as Activity;
    generate(restored);
    expect(restored.getStat(DataPowerAvg.type)?.getValue()).toBe(123);
    expect(restored.getStat(DataPowerWork.type)?.getValue()).toBe(456);
    expect(restored.getStat(DataPowerNormalized.type)?.getValue()).toBe(234);
    expect(restored.getStat(DataFTP.type)?.getValue()).toBe(250);
  });

  it('invalidates no supplied summary when callers replace a calculated stat', () => {
    const a = create(Array(1200).fill(200));
    generate(a);
    a.addStat(new DataPowerAvg(200));
    a.addStat(new DataPowerWork(240));
    a.getStream(DataPower.type).setData(Array(1200).fill(null));
    generate(a);
    expect(a.getStat(DataPowerAvg.type)?.getValue()).toBe(200);
    expect(a.getStat(DataPowerWork.type)?.getValue()).toBe(240);
  });
});

it('measures coverage without changing streams, stats or the JSON format', () => {
  const a = create([200, null, 0, 300], 4);
  const before = JSON.stringify(a.toJSON());
  expect(coverage(a)).toMatchObject({ coverageRatio: 0.75, observedWorkKilojoules: 0.5 });
  expect(JSON.stringify(a.toJSON())).toBe(before);
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(before)) as Activity;
  expect(restored.getStreamData(DataPower.type)).toEqual([200, null, 0, 300]);
  expect(coverage(restored)).toEqual(coverage(a));
});

describe('power summaries at fractional lap boundaries', () => {
  it.each([
    { start: 0.5, end: 1.5, first: 300, expected: [100, 300, 200] },
    { start: 0.5, end: 1, first: 300, expected: [300, 300, 300] },
    { start: 0.5, end: 0.75, first: 300, expected: [300, 300, 300] },
    { start: 0.5, end: 1.5, first: 0, expected: [0, 100, 50] },
    { start: 0.5, end: 1.5, first: null, expected: [100, 100, 100] },
    { start: 0, end: 1, first: 300, expected: [300, 300, 300] },
    { start: 1, end: 2, first: 300, expected: [100, 100, 100] },
    { start: 0.5, end: 0.5, first: 300, expected: [undefined, undefined, undefined] },
    { start: 0.5, end: 3, first: 300, expected: [0, 300, 120] },
    { start: -0.5, end: 1.5, first: 300, expected: [undefined, undefined, undefined] }
  ])('keeps extrema consistent with supported power: $start–$end s, first=$first', ({ start, end, first, expected }) => {
    const values = [first, 100, 50, 0];
    let a = create(values, 3);
    a.addLap(new Lap(new Date(start * 1000), new Date(end * 1000), 1, LapTypes.Manual));
    a.getStream(DataPower.type).useFilter({ filterData: data => data.map(value => value === null ? 999 : value * 2) });
    for (let cycle = 0; cycle < 3; cycle++) {
      generate(a);
      expect([DataPowerMin.type, DataPowerMax.type, DataPowerAvg.type]
        .map(type => a.getLaps()[0].getStat(type)?.getValue())).toEqual(expected);
      expect(a.getStream(DataPower.type).toJSON().data).toEqual(values);
      a = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON()))) as Activity;
    }
  });

  it('preserves supplied lap power statistics at a fractional boundary', () => {
    const a = create([300, 100, 50, 0], 3);
    const lap = new Lap(new Date(500), new Date(1500), 1, LapTypes.Manual);
    lap.addStat(new DataPowerMin(20));
    lap.addStat(new DataPowerMax(400));
    lap.addStat(new DataPowerAvg(250));
    a.addLap(lap);
    generate(a);
    expect([DataPowerMin.type, DataPowerMax.type, DataPowerAvg.type]
      .map(type => lap.getStat(type)?.getValue())).toEqual([20, 400, 250]);
  });

  it.each([
    { resume: 1, expected: [100, 100, 100] },
    { resume: 0.75, expected: [100, 100, 100] }
  ])('counts the leading reading only when it supports active lap time, resume=$resume', ({ resume, expected }) => {
    const a = create([300, 100, 50, 0], 3);
    a.addEvent(new DataStopEvent(0.25));
    a.addEvent(new DataStartEvent(resume));
    a.addLap(new Lap(new Date(500), new Date(1500), 1, LapTypes.Manual));
    generate(a);
    expect([DataPowerMin.type, DataPowerMax.type, DataPowerAvg.type]
      .map(type => a.getLaps()[0].getStat(type)?.getValue())).toEqual(expected);
  });
});

it('rejects coverage below 80% and never counts paused readings or the endpoint as active work', () => {
  const low = create([...Array(959).fill(200), ...Array(241).fill(null)]);
  generate(low);
  expect(evaluate(low).automatic.method).not.toBe('POWER');
  const paused = create([...Array(20).fill(100), ...Array(20).fill(900), ...Array(21).fill(200)], 60);
  paused.addEvent(new DataStopEvent(20));
  paused.addEvent(new DataStartEvent(40));
  paused.addStat(new DataTimerTime(40));
  expect(coverage(paused)).toMatchObject({
    durationSeconds: 40,
    coveredDurationSeconds: 40,
    observedWorkKilojoules: 6,
    observedAveragePowerWatts: 150
  });
});

it('keeps pauses, missing readings and coasting distinct after repeated JSON restoration', () => {
  let a = create([200, null, 0, 900, 900, 300, 300, 300], 7);
  a.addEvent(new DataStopEvent(3));
  a.addEvent(new DataStartEvent(5));
  a.addStat(new DataTimerTime(5));
  const expected = coverage(a);
  expect(expected).toMatchObject({ coveredDurationSeconds: 4, coverageRatio: 0.8, observedWorkKilojoules: 0.8 });
  for (let repeat = 0; repeat < 2; repeat++) {
    a = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON()))) as Activity;
    expect(coverage(a)).toEqual(expected);
    expect(ActivityUtilities.calculateMeanMaxPower(a, [2, 3]).toJSON()).toEqual({ PowerCurve: [{ duration: 2, power: 300 }] });
  }
  // Coverage always uses current streams, including caller edits after restoration.
  a.getStream(DataPower.type).setData([200, 200, 0, 900, 900, 300, 300, 300]);
  expect(coverage(a)).toMatchObject({ coverageRatio: 1, observedWorkKilojoules: 1 });
});

it('keeps absent data unavailable and honors a larger supplied timer duration', () => {
  const a = create(Array(60).fill(null));
  generate(a);
  expect(coverage(a)).toMatchObject({ coverageRatio: 0, observedAveragePowerWatts: null });
  expect(a.getStat(DataPowerAvg.type)).toBeUndefined();
  expect(a.getStat(DataPowerWork.type)).toBeUndefined();
  const b = create(Array(60).fill(200));
  b.addStat(new DataTimerTime(61));
  generate(b);
  expect(coverage(b).coverageRatio).toBeCloseTo(60 / 61);
  expect(b.getStat(DataPowerWork.type)).toBeUndefined();
});

it.each([
  (data: (number | null)[]) => data.map(value => value ?? 200),
  (data: (number | null)[]) => data.filter(value => value !== null),
  (data: (number | null)[]) => data.map(value => value === null ? null : value * 2)
])('measures original observations independently of a stream filter', filterData => {
  const a = create([200, null, 0, 300], 4);
  const stream = a.getStream(DataPower.type);
  const expected = coverage(a);
  const expectedWindows = ActivityUtilities.calculateMeanMaxPower(a, [1, 2]).toJSON();
  const before = JSON.stringify(stream.toJSON());
  stream.useFilter({ filterData });
  expect(coverage(a)).toEqual(expected);
  expect(ActivityUtilities.calculateMeanMaxPower(a, [1, 2]).toJSON()).toEqual(expectedWindows);
  expect(JSON.stringify(stream.toJSON())).toBe(before);
  expect(stream.hasFilter()).toBe(true);
  expect(stream.getData()).toEqual(filterData([200, null, 0, 300]));
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON()))) as Activity;
  expect(coverage(restored)).toEqual(coverage(a));
});

it('uses deliberately shaped legacy power for scoring and summaries without changing recording evidence', () => {
  const a = create(Array(3601).fill(125), 3600);
  const original = a.getStream(DataPower.type);
  ActivityUtilities.shapeStream(DataPower.type, a, values => values.map(value => value * 2));
  expect(a.getStreamData(DataPower.type)[0]).toBe(250);
  expect(coverage(a)).toMatchObject({ observedAveragePowerWatts: 250, coveredDurationSeconds: 3600 });
  const json = JSON.parse(JSON.stringify(a.toJSON()));
  generate(a);
  expect(a.getStat(DataPowerAvg.type)?.getValue()).toBe(250);
  expect(a.getStat(DataPowerMax.type)?.getValue()).toBe(250);
  expect(evaluate(a).automatic).toMatchObject({ method: 'POWER', score: 100 });
  const restored = EventImporterJSON.getActivityFromJSON(json);

  if (!(restored instanceof Activity)) throw new Error('Expected a restored activity');
  fileFunctionalThresholdPower.set(restored, 250);
  generate(restored);
  expect(coverage(restored)).toEqual(coverage(a));
  expect(ActivityUtilities.evaluateTrainingStressScore(restored).automatic.score).toBe(100);
  expect(a.getStream(DataPower.type)).toBe(original);

  if (!(original instanceof Stream)) throw new Error('Expected the original recording');
  expect(original.getUnfilteredData()[0]).toBe(125);
});

it.each([false, true])('keeps power coverage independent of filter and shape-created occupancy (native=%s)', native => {
  const a = create([125, null, 125, 125], 3);

  const stream = native ? Stream.fromSamples(DataPower.type, [
    { time: 0, value: 125, evidence: { acquisitionPosition: 0 } },
    { time: 2000, value: 125, evidence: { acquisitionPosition: 2 } },
    { time: 3000, value: 125, evidence: { acquisitionPosition: 3 } }
  ], { acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 1 } }) : new Stream(DataPower.type, [125, null, 125, 125]);

  a.removeStream(DataPower.type);
  a.addStream(stream);
  ActivityUtilities.shapeStream(DataPower.type, a, values => values.map(value => value * 2));
  stream.useFilter({ filterData: values => values.map(value => value ?? 1000) });
  expect(stream.getData()).toEqual([250, 1000, 250, 250]);
  expect(stream.getUnfilteredData()).toEqual([125, null, 125, 125]);
  expect(stream.toJSON().data).toEqual([250, null, 250, 250]);
  expect(coverage(a)).toMatchObject({ coveredDurationSeconds: 2, observedAveragePowerWatts: native ? 125 : 250 });
});

it('does not let filtered gap filling create power work, long efforts or eligible power TSS', () => {
  const values = [...Array(30).fill(200), ...Array(1170).fill(null)];
  const a = create(values);
  const stream = a.getStream(DataPower.type);
  stream.useFilter({ filterData: data => data.map(value => value ?? 200) });
  generate(a);
  expect(coverage(a).coverageRatio).toBe(0.025);
  expect(a.getStat(DataPowerWork.type)).toBeUndefined();
  expect(a.getStat(DataFTP.type)?.getValue()).toBe(250); // Independent calibration remains valid.
  expect(ActivityUtilities.calculateMeanMaxPower(a, [1200]).getValue()).toEqual([]);
  expect(evaluate(a).automatic.method).not.toBe('POWER');
  expect(stream.toJSON().data).toEqual(values);
  expect(stream.hasFilter()).toBe(true);
});

it.each([
  (data: (number | null)[]) => data.map(value => value ?? 1000),
  (data: (number | null)[]) => data.filter(value => value !== null),
  (data: (number | null)[]) => data.map(value => value === null ? null : value / 10)
])('uses original power for activity and lap extrema consistently with their averages', filterData => {
  const values = [200, null, 0, 400, 100, 900];
  const a = create(values, 5);
  a.addLap(new Lap(new Date(0), new Date(3000), 1, LapTypes.Manual));
  a.addLap(new Lap(new Date(3000), new Date(5000), 2, LapTypes.Manual));
  const stream = a.getStream(DataPower.type);
  stream.useFilter({ filterData });
  generate(a);
  const summaries = (activity: Activity) => [activity, ...activity.getLaps()].map(target =>
    [DataPowerMin.type, DataPowerMax.type, DataPowerAvg.type].map(type => target.getStat(type)?.getValue()));
  // The shared boundary belongs to the second lap; the endpoint affects extrema, not duration.
  const expected = [[0, 900, 175], [0, 200, 100], [100, 900, 250]];
  expect(summaries(a)).toEqual(expected);
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON()))) as Activity;
  generate(restored);
  expect(summaries(restored)).toEqual(expected);
  expect(stream.toJSON().data).toEqual(values);
  expect(stream.hasFilter()).toBe(true);
});

it.each([DataStopEvent, DataStopAllEvent])('does not join efforts across a stop/resume at the same timestamp', Stop => {
  let a = create(Array(40).fill(200), 40);
  a.addEvent(new Stop(20));
  a.addEvent(new DataStartEvent(20));
  const before = JSON.stringify(a.toJSON());
  for (let pass = 0; pass < 2; pass++) {
    expect(ActivityUtilities.calculateMeanMaxPower(a, [20, 30, 40]).toJSON()).toEqual({
      PowerCurve: [{ duration: 20, power: 200 }]
    });
    expect(coverage(a)).toMatchObject({ coveredDurationSeconds: 40, observedWorkKilojoules: 8, coverageRatio: 1 });
    expect(JSON.stringify(a.toJSON())).toBe(before);
    a = EventImporterJSON.getActivityFromJSON(JSON.parse(before)) as Activity;
  }
});

it('does not infer FTP by joining two shorter efforts separated by a same-timestamp restart', () => {
  const a = create(Array(1200).fill(200), 1200);
  fileFunctionalThresholdPower.delete(a);
  a.addEvent(new DataStopEvent(600));
  a.addEvent(new DataStartEvent(600));
  generate(a);
  expect(a.getStat(DataFTP.type)).toBeUndefined();
  expect(a.getStat(DataPowerNormalized.type)?.getValue()).toBe(200);
});

it('keeps the existing spike rule within each active segment', () => {
  const a = create([0, 200, 0], 3);
  expect(ActivityUtilities.calculateMeanMaxPower(a, [1]).toJSON()).toEqual({ PowerCurve: [{ duration: 1, power: 0 }] });
  a.addEvent(new DataStopEvent(1));
  a.addEvent(new DataStartEvent(1));
  expect(ActivityUtilities.calculateMeanMaxPower(a, [1]).toJSON()).toEqual({ PowerCurve: [{ duration: 1, power: 200 }] });
  expect(a.getStreamData(DataPower.type)).toEqual([0, 200, 0]);
});

it.each([0, 20, 40])('does not split efforts on a repeated start or an endpoint restart at %s', second => {
  const a = create(Array(40).fill(200), 40);
  if (second !== 20) a.addEvent(new DataStopEvent(second));
  a.addEvent(new DataStartEvent(second));
  expect(ActivityUtilities.calculateMeanMaxPower(a, [40]).toJSON()).toEqual({ PowerCurve: [{ duration: 40, power: 200 }] });
});

it.each([false, true])('excludes paused and filled power from activity and lap extrema (native=%s)', native => {
  const values = Array(61).fill(200);
  values[25] = 950;
  values[32] = 3;
  values[60] = 310;
  const a = create(values, 60);

  if (native) {
    a.removeStream(DataPower.type);
    a.addStream(Stream.fromSamples(DataPower.type, values.map((value, index) => ({ time: index * 1000, value }))));
  }

  a.addEvent(new DataStopEvent(20.5));
  a.addEvent(new DataStartEvent(40.5));
  a.addStat(new DataTimerTime(40));
  a.addLap(new Lap(new Date(0), new Date(20500), 1, LapTypes.Manual));
  a.addLap(new Lap(new Date(20500), new Date(40500), 2, LapTypes.Manual));
  a.addLap(new Lap(new Date(40500), new Date(60000), 3, LapTypes.Manual));
  a.getStream(DataPower.type).useFilter({ filterData: data => data.map(() => 999) });
  generate(a);
  expect(coverage(a)).toMatchObject({ coveredDurationSeconds: 39.5, observedWorkKilojoules: 7.9 });
  const stats = [a, ...a.getLaps()].map(row => [DataPowerMin.type, DataPowerMax.type, DataPowerAvg.type].map(type => row.getStat(type)?.getValue()));

  expect(stats).toEqual([[200, 310, 200], [200, 200, 200], [undefined, undefined, undefined], [200, 310, 200]]);
});

it('retains eligible tied extrema and a supported explicit interval whose endpoint is paused', () => {
  const a = create([], 60);

  a.removeStream(DataPower.type);
  a.addStream(Stream.fromSamples(DataPower.type, [
    { time: 0, value: 200 }, { time: 1000, value: 950 }, { time: 1000, value: 0 }, { time: 1000, value: null },
    { time: 2000, value: 200 }, { time: 3000, value: 999 }, { time: 3000, value: null, validity: 'invalid' },
    { time: 30000, value: 400, evidence: { interval: { direction: 'ending', durationMs: 11000 } } },
    { time: 32000, value: 950 }, { time: 41000, value: 200 }, { time: 42000, value: 200 }, { time: 43000, value: 200 }, { time: 60000, value: 310 }
  ]));
  a.addEvent(new DataStopEvent(20.5));
  a.addEvent(new DataStartEvent(40.5));
  a.addStat(new DataTimerTime(40));
  a.addLap(new Lap(new Date(19000), new Date(20500), 1, LapTypes.Manual));
  a.addLap(new Lap(new Date(21000), new Date(40000), 2, LapTypes.Manual));
  generate(a);
  expect(a.getStat(DataPowerMin.type)?.getValue()).toBe(0);
  expect(a.getStat(DataPowerMax.type)?.getValue()).toBe(999);
  expect(a.getLaps()[0].getStat(DataPowerMax.type)?.getValue()).toBe(400);
  expect(a.getLaps()[1].getStat(DataPowerMax.type)).toBeUndefined();
});

it('places extrema on a verified acquisition clock rather than its rounded timestamps', () => {
  const a = create([], 2);

  a.removeStream(DataPower.type);
  a.addStream(Stream.fromSamples(DataPower.type, [0, 1, 2, 3, 4, 5, 6, 7].map(position => ({ time: Math.round(position / 4) * 1000,
    value: 100 + position * 10, evidence: { acquisitionPosition: position } })),
  { acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 250, periodDenominator: 1 }, timestampPrecisionMs: 1000 }));
  a.addLap(new Lap(new Date(0), new Date(750), 1, LapTypes.Manual));
  a.addLap(new Lap(new Date(750), new Date(2000), 2, LapTypes.Manual));
  generate(a);
  expect(a.getLaps().map(lap => [lap.getStat(DataPowerMin.type)?.getValue(), lap.getStat(DataPowerMax.type)?.getValue()])).toEqual([[100, 120], [130, 170]]);
});

it('does not use a point at the activity endpoint when the timer is stopped', () => {
  const a = create([...Array(60).fill(200), 950], 60);

  a.addEvent(new DataStopEvent(40));
  a.addStat(new DataTimerTime(40));
  generate(a);
  expect(a.getStat(DataPowerMax.type)?.getValue()).toBe(200);
});

it.each([{ supplied: undefined, denominator: 60, expectedScore: 1.7, estimated: true },
  { supplied: 55, denominator: 55, expectedScore: 1.5, estimated: false }, { supplied: 65, denominator: 65, expectedScore: 1.8, estimated: true },
  { supplied: 50, denominator: 55, expectedScore: 1.4, estimated: false }])('uses max(T,S) with supplied or fallback duration ($supplied)', ({ supplied, denominator, expectedScore, estimated }) => {
  const a = create(Array(61).fill(250), 60);

  a.removeStat(DataTimerTime.type);

  if (supplied !== undefined) a.addStat(new DataTimerTime(supplied));
  a.addEvent(new DataStopEvent(20));
  a.addEvent(new DataStartEvent(25));
  expect(coverage(a)).toMatchObject({ durationSeconds: denominator, coveredDurationSeconds: 55, coverageRatio: 55 / denominator });
  generate(a);
  expect(coverage(a)).toMatchObject({ durationSeconds: denominator, coveredDurationSeconds: 55, coverageRatio: 55 / denominator });
  expect(a.getStat(DataTimerTime.type)?.getValue()).toBe(supplied ?? 60);
  expect(a.getStat(DataPowerWork.type)?.getValue()).toBe(supplied === 55 ? 13.75 : undefined);
  expect(evaluate(a).automatic).toMatchObject({ method: 'POWER', score: expectedScore, estimated });
});


it('keeps the original 197 W duplicate for extrema and uses the final 192 W owner for duration', () => {
  const a = create([], 3);

  a.removeStream(DataPower.type);
  a.addStream(Stream.fromSamples(DataPower.type, [{ time: 0, value: 100 }, { time: 1000, value: 197 }, { time: 1000, value: 192 },
    { time: 2000, value: 100 }, { time: 3000, value: 100 }]));
  a.addLap(new Lap(new Date(1000), new Date(2000), 1, LapTypes.Manual));
  generate(a);
  expect(a.getStat(DataPowerMax.type)?.getValue()).toBe(197);
  expect(a.getStat(DataPowerWork.type)?.getValue()).toBe(0.392);
  expect(a.getLaps()[0].getStat(DataPowerMax.type)?.getValue()).toBe(197);
  expect(a.getLaps()[0].getStat(DataPowerAvg.type)?.getValue()).toBe(192);
});


it('preserves explicit original interval duplicates for active extrema without double-counting their support', () => {
  const a = create([], 3);

  a.removeStream(DataPower.type);
  a.addStream(Stream.fromSamples(DataPower.type, [{ time: 0, value: 100 }, { time: 1000, value: 197 }, { time: 1000, value: 192 },
    { time: 2000, value: 100 }].map(sample => ({ ...sample, evidence: { interval: { direction: 'starting', durationMs: 1000 } } }))));
  a.addLap(new Lap(new Date(1500), new Date(2000), 1, LapTypes.Manual));
  generate(a);
  expect(a.getStat(DataPowerMax.type)?.getValue()).toBe(197);
  expect(a.getStat(DataPowerWork.type)?.getValue()).toBe(0.392);
  expect(a.getLaps()[0].getStat(DataPowerMax.type)?.getValue()).toBe(197);
  expect(a.getLaps()[0].getStat(DataPowerAvg.type)?.getValue()).toBe(192);
});


it('shares exact disjoint native support duration with located timers and clipped lap coverage', () => {
  const a = create([], 8);

  a.removeStream(DataPower.type);
  a.addStream(Stream.fromSamples(DataPower.type, Array.from({ length: 8 }, (_, index) => ({ time: index * 1000, value: 250, evidence: { interval: { direction: 'starting' as const, durationMs: 1000 } } }))));
  generate(a);
  a.cropPrecise({ start: 0, end: 7000 });
  a.editAndRecalculate(() => a.setAllEvents([new DataStopEvent(1.6666666666666665), new DataStartEvent(2.6666666666666665)]));
  const power = powerIntervals(a);

  expect(power.coveredDurationMs).toBe(6000);
  expect(power.coverage.coverageRatio).toBe(1);
  expect(powerCoverageWithin(power, { start: 0, end: 7000 }).coverageRatio).toBe(1);
  expect(a.getStat(DataPowerWork.type)?.getValue()).toBe(1.5);
});

it('retains the exact 80% power gate across separated fractional runs', () => {
  const a = create([], 42);

  a.removeStream(DataPower.type);
  a.addStream(Stream.fromSamples(DataPower.type, Array.from({ length: 33 }, (_, index) => ({ time: index * 1000, value: 250, evidence: { interval: { direction: 'starting' as const, durationMs: 1000 } } }))));
  generate(a);
  a.cropPrecise({ start: 0, end: 41000 });
  a.editAndRecalculate(() => a.setAllEvents([new DataStopEvent(.857142857142857), new DataStartEvent(1.857142857142857)]));
  expect(powerIntervals(a).coverage.coverageRatio).toBe(.8);
  expect(evaluate(a).automatic.method).toBe('POWER');
});


it.each([-.000001, 0, .000001])('compares exact reconstructed 80%% scoring time in its original native units (%s ms)', delta => {
  const a = create([], 43);
  const end = 550000 / 13, supported = 440000 / 13 + delta;

  a.removeStream(DataPower.type);
  a.addStream(Stream.fromSamples(DataPower.type, [{ time: 0, value: 250, evidence: { interval: { direction: 'starting', durationMs: supported } } }]));
  generate(a);
  a.cropPrecise({ start: 0, end });
  expect(evaluate(a).automatic.method === 'POWER').toBe(delta >= 0);
  expect(a.getStat(DataPowerWork.type)).toBeUndefined();
});

it.each([550000 / 13, 40000.333333333336])('retains complete native work and clears it when a new independent scoring timer disagrees (%s ms)', end => {
  const a = create([], 43);

  a.removeStream(DataPower.type);
  a.addStream(Stream.fromSamples(DataPower.type, [{ time: 0, value: 250, evidence: { interval: { direction: 'starting', durationMs: end } } }]));
  generate(a);
  a.cropPrecise({ start: 0, end });
  expect(a.getStat(DataPowerWork.type)?.getValue()).toBeCloseTo(end * 250 / 1000000, 10);
  expect(evaluate(a).automatic).toMatchObject({ method: 'POWER', estimated: false });
  const timer = a.getTimer()!.getValue();

  const independentTimers = [timer - .000001, timer + .000001];

  if (compareProducts(end, 1, timer, 1000) !== 0) independentTimers.push(timer);

  for (const supplied of independentTimers) {
    const variant = a.clone();

    variant.setTimer(new DataTimerTime(supplied));
    variant.recalculate();
    expect(variant.getStat(DataPowerWork.type)).toBeUndefined();
    variant.addStat(new DataPowerWork(9.75));
    variant.recalculate();
    expect(variant.getStat(DataPowerWork.type)?.getValue()).toBe(9.75);
  }
});
