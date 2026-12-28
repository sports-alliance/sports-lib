import { FitBaseType, FitEncoder } from 'fit-file-parser/encoder';
import { Activity } from '../../activities/activity';
import { ActivityTypes } from '../../activities/activity.types';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { Creator } from '../../creators/creator';
import { DataHeartRate } from '../../data/data.heart-rate';
import { DataPower } from '../../data/data.power';
import { DataPowerNormalized } from '../../data/data.power-normalized';
import { DataPowerIntensityFactor } from '../../data/data.power-intensity-factor';
import { DataSpeedAvg } from '../../data/data.speed-avg';
import { DataTrainingStressScore } from '../../data/data.training-stress-score';
import { DataTrainingStressScoreMethod, TrainingStressScoreMethod } from '../../data/data.training-stress-score-method';
import { isGeneratedStat } from '../../stats/generated-stat-ownership';
import { DataFTP } from '../../data/data.ftp';
import { DataTimerTime } from '../../data/data.timer-time';
import { DataDuration } from '../../data/data.duration';
import { DataPause } from '../../data/data.pause';
import { DataStartEvent } from '../../data/data.start-event';
import { DataStopEvent } from '../../data/data.stop-event';
import { EventImporterFIT } from '../adapters/importers/fit/fit-importer';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { Stream } from '../../streams/stream';
import { ActivityUtilities } from './activity.utilities';

const field = (number: number, value: number, baseType = FitBaseType.Uint8) => ({ number, value, baseType,
  size: baseType === FitBaseType.Uint32 ? 4 : baseType === FitBaseType.Uint16 ? 2 : 1 });
const start = FitEncoder.toFitTimestamp(new Date('2026-01-01T10:00:00Z'));
const evaluate = ActivityUtilities.evaluateTrainingStressScore.bind(ActivityUtilities);
async function file(hr: (second: number) => number | undefined, options: { power?: boolean; np?: number; imported?: number } = {}) {
  const encoder = new FitEncoder();
  encoder.writeMessage(0, [field(0, 4, FitBaseType.Enum), field(1, 1, FitBaseType.Uint16), field(4, start, FitBaseType.Uint32)]);
  encoder.writeMessage(3, [field(4, 700, FitBaseType.Uint16)], 5);
  for (let second = 0; second <= 3600; second++) encoder.writeMessage(20, [
    field(253, start + second, FitBaseType.Uint32), field(6, 3000, FitBaseType.Uint16), ...(hr(second) === undefined ? [] : [field(3, hr(second)!)]),
    ...(options.power ? [field(7, second < 1800 ? 500 : 125, FitBaseType.Uint16)] : [])], 1);
  encoder.writeMessage(18, [field(253, start + 3600, FitBaseType.Uint32), field(2, start, FitBaseType.Uint32),
    field(5, options.power ? 2 : 11, FitBaseType.Enum), field(7, 3600000, FitBaseType.Uint32),
    field(8, 3600000, FitBaseType.Uint32), field(11, 210, FitBaseType.Uint16),
    ...(options.power ? [field(45, 250, FitBaseType.Uint16)] : []),
    ...(options.np === undefined ? [] : [field(34, options.np, FitBaseType.Uint16)]),
    ...(options.imported === undefined ? [] : [field(35, options.imported * 10, FitBaseType.Uint16)])], 2);
  encoder.writeMessage(216, [field(0, 18, FitBaseType.Uint16), field(1, 0, FitBaseType.Uint16),
    field(11, 190), field(12, 55), field(13, 165)], 3);
  const bytes = encoder.close();
  return (await EventImporterFIT.getFromArrayBuffer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    new ActivityParsingOptions({ generateUnitStreams: false }))).getFirstActivity();
}

describe('HR observation coverage', () => {
  it.each([0, 1800, 3600])('does not infer HR load from one reading at %s amid explicit invalid HR', async second => {
    const activity = await file(time => time === second ? 165 : 0);
    expect(evaluate(activity).automatic).toMatchObject({ method: 'MET', score: 9 });
    expect(evaluate(activity).hr.reasons).toContain('calculation-unavailable');
  });
  it('does not bridge two isolated positive readings across explicitly invalid HR', async () => {
    const activity = await file(time => time === 0 || time === 3600 ? 165 : 0);
    expect(evaluate(activity).automatic).toMatchObject({ method: 'MET', score: 9 });
  });
  it.each([0, 1800, 3600])('retains compatibility display backfill without letting one source reading at %s establish coverage', async second => {
    const activity = await file(time => time === second ? 165 : undefined);
    const displayed = activity.getStreamData(DataHeartRate.type).slice();
    expect(displayed.filter(value => value === 165).length).toBeGreaterThan(1);
    for (let repeat = 0; repeat < 2; repeat++) {
      expect(evaluate(activity).automatic).toMatchObject({ method: 'MET', score: 9 });
      ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
      expect(activity.getStreamData(DataHeartRate.type)).toEqual(displayed);
    }
  });
  it.each([[55, 0], [165, 100]])('preserves fully observed HR %s and legitimate zero TSS', async (hr, score) => {
    expect(evaluate(await file(() => hr)).automatic).toMatchObject({ method: 'HR', score });
  });
  it('integrates valid interior recording gaps without extrapolating outside the observed bounds', async () => {
    const activity = await file(time => time >= 600 && time <= 3000 && time % 60 === 0 ? 165 : undefined);
    expect(evaluate(activity).automatic).toMatchObject({ method: 'HR', score: 66.7 });
  });
});

describe('explicit calculated NP reevaluation', () => {
  const pauseFirstHalf = (activity: Awaited<ReturnType<typeof file>>) => {
    activity.setAllEvents([new DataStopEvent(0), new DataStartEvent(1800), new DataStopEvent(3600)]);
    activity.addStat(new DataTimerTime(1800)); activity.addStat(new DataDuration(1800)); activity.addStat(new DataPause(1800));
  };
  it.each([
    { type: ActivityTypes.Cycling, bareFTP: false, calibrated: false },
    { type: ActivityTypes.Cycling, bareFTP: true, calibrated: false },
    { type: ActivityTypes.Walking, bareFTP: false, calibrated: true },
    { type: ActivityTypes.Motorsports, bareFTP: false, calibrated: true }
  ])('refreshes existing calculated power summaries independently of TSS eligibility %#', ({ type, bareFTP, calibrated }) => {
    const activity = new Activity(new Date(0), new Date(60000), type, new Creator('Synthetic'),
      new ActivityParsingOptions({ tss: { overrides: calibrated ? { functionalThresholdPower: 250 } : {} } }));
    if (bareFTP) activity.addStat(new DataFTP(250));
    const power = activity.createStream(DataPower.type); power.setData(Array(61).fill(200)); activity.addStream(power);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
    expect(activity.getStat(DataPowerNormalized.type)?.getValue()).toBe(200);
    expect(evaluate(activity).automatic.method === 'POWER').toBe(type === ActivityTypes.Walking);
    expect(activity.getStat(DataPowerNormalized.type)?.getValue()).toBe(200);
    power.setData(Array(power.getData().length).fill(100));
    expect(evaluate(activity).automatic.method === 'POWER').toBe(type === ActivityTypes.Walking);
    expect(activity.getStat(DataPowerNormalized.type)?.getValue()).toBe(100);
    expect(activity.getStat(DataPowerIntensityFactor.type)?.getValue()).toBe(calibrated ? 0.4 : undefined);
    activity.removeStream(DataPower.type);
    evaluate(activity);
    expect(activity.getStat(DataPowerNormalized.type)).toBeUndefined();
    expect(activity.getStat(DataPowerIntensityFactor.type)).toBeUndefined();
  });
  it('invalidates cached calculated score after a timer edit and recomputes NP on explicit evaluation', async () => {
    const activity = await file(() => undefined, { power: true });
    const before = ActivityUtilities.getTrainingStressScoreEvaluations(activity);
    expect(before.automatic.score).toBe(282.8);
    pauseFirstHalf(activity);
    expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic).toMatchObject({ method: null, score: null, reasons: ['calculation-unavailable'] });
    expect(activity.getStat(DataPowerNormalized.type)).toBeUndefined();
    expect(evaluate(activity).automatic).toMatchObject({ method: 'POWER', score: 12.5 });
    expect(activity.getStat(DataPowerNormalized.type)?.getValue()).toBe(125);
    expect(activity.getStat(DataPowerIntensityFactor.type)?.getValue()).toBe(0.5);
    expect(evaluate(activity).automatic.score).toBe(12.5);
  });
  it('retains genuine device NP even when recorded power/timer inputs change', async () => {
    const activity = await file(() => undefined, { power: true, np: 200 });
    pauseFirstHalf(activity);
    expect(evaluate(activity).automatic).toMatchObject({ method: 'POWER', score: 32 });
    expect(activity.getStat(DataPowerNormalized.type)?.getValue()).toBe(200);
  });
  it('accepts an explicitly replaced NP stat and does not serialize private provenance', async () => {
    const activity = await file(() => undefined, { power: true });
    activity.addStat(new DataPowerNormalized(200));
    expect(evaluate(activity).automatic.score).toBe(64);
    expect(Object.keys(activity.toJSON())).not.toContain('calculatedNormalizedPower');
  });
  it('drops stale calculated NP and IF when no complete power window remains', async () => {
    const activity = await file(() => 165, { power: true });
    activity.removeStream(DataPower.type);
    expect(evaluate(activity).automatic).toMatchObject({ method: 'HR', score: 100 });
    expect(activity.getStat(DataPowerNormalized.type)).toBeUndefined();
    expect(activity.getStat(DataPowerIntensityFactor.type)).toBeUndefined();
  });
  it.each([0, 42.5])('preserves imported score %s and invalidates generated power summaries on a timer edit', async imported => {
    const activity = await file(() => undefined, { power: true, imported });
    expect(activity.getStat(DataPowerNormalized.type)?.getValue()).toBeGreaterThan(400);
    pauseFirstHalf(activity);
    expect(evaluate(activity).automatic).toMatchObject({ method: 'IMPORTED', score: imported });
    expect(activity.getStat(DataPowerNormalized.type)).toBeUndefined();
    activity.recalculate!();
    expect(activity.getStat(DataPowerNormalized.type)?.getValue()).toBe(125);
    expect(evaluate(activity).automatic).toMatchObject({ method: 'IMPORTED', score: imported });
  });
  it.each([0, 42.5])('preserves imported score %s and independently supplied NP during a timer edit', async imported => {
    const activity = await file(() => undefined, { power: true, np: 200, imported });
    const np = activity.getStat(DataPowerNormalized.type);

    pauseFirstHalf(activity);
    expect(evaluate(activity).automatic).toMatchObject({ method: 'IMPORTED', score: imported });
    expect(activity.getStat(DataPowerNormalized.type)).toBe(np);
    activity.recalculate!();
    expect(activity.getStat(DataPowerNormalized.type)).toBe(np);
  });
  it('recomputes caller-owned power streams after explicit replacement, preserving a new zero result', () => {
    const activity = new Activity(new Date(0), new Date(3600000), ActivityTypes.Cycling, new Creator('Synthetic'),
      new ActivityParsingOptions({ tss: { overrides: { functionalThresholdPower: 250 } } }));
    const power = activity.createStream(DataPower.type); power.setData(Array(3601).fill(250)); activity.addStream(power);
    expect(evaluate(activity).automatic.score).toBe(100);
    power.setData(Array(power.getData().length).fill(0));
    expect(evaluate(activity).automatic).toMatchObject({ method: 'POWER', score: 0 });
  });
});


it.each([undefined, 222])('keeps normalized power and IF when initializing an evaluation cache after reopening (%s)', supplied => {
  const activity = new Activity(new Date(0), new Date(31000), ActivityTypes.Cycling, new Creator('Synthetic'),
    new ActivityParsingOptions({ tss: { overrides: { functionalThresholdPower: 250 } } }));

  for (const [type, value] of [[DataPower.type, 200], ['Speed', 3.5]] as const) activity.addStream(Stream.fromSamples(type,
    Array.from({ length: 31 }, (_, second) => ({ time: second * 1000, value }))));

  if (supplied !== undefined) activity.addStat(new DataPowerNormalized(supplied));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
  expect(activity.getStat(DataPowerIntensityFactor.type)?.getValue()).toBeCloseTo((supplied ?? 200) / 250, 2);

  for (const selection of [undefined, ['Speed'], ['Heart Rate'], [DataPower.type]]) {
    const selected = EventImporterJSON.getActivityFromJSON(activity.toJSON(), selection ? new ActivityParsingOptions({ streams: { includeTypes: selection } }) : undefined);

    if (!(selected instanceof Activity)) throw new Error('Expected activity');

    for (const result of [selected, selected.clone(), EventImporterJSON.getActivityFromJSON(selected.toJSON())]) {
      const prior = result.toJSON(), np = result.getStat(DataPowerNormalized.type), factor = result.getStat(DataPowerIntensityFactor.type);
      const cached = ActivityUtilities.getTrainingStressScoreEvaluations(result);
      expect(result.getStat(DataPowerNormalized.type)).toBe(np);
      expect(result.getStat(DataPowerIntensityFactor.type)).toBe(factor);
      expect(result.toJSON()).toEqual(prior);
      ActivityUtilities.evaluateTrainingStressScoreWithCalibration(result, { functionalThresholdPower: 250 });
      expect(ActivityUtilities.getTrainingStressScoreEvaluations(result)).toBe(cached);
      expect(result.toJSON()).toEqual(prior);

      if (!result.hasStreamData(DataPower.type)) {
        evaluate(result);
        expect(result.getStat(DataPowerNormalized.type)).toBe(np);
        expect(result.getStat(DataPowerIntensityFactor.type)).toBe(factor);
      }
    }
  }
});

it('reads a reopened power result without writing summaries and still observes a held timer edit', () => {
  const options = () => new ActivityParsingOptions({ tss: { overrides: { functionalThresholdPower: 200 } } });
  const source = new Activity(new Date(0), new Date(31000), ActivityTypes.Cycling, new Creator('Synthetic'), options());
  source.addStream(Stream.fromSamples(DataPower.type, Array.from({ length: 31 }, (_, second) => ({ time: second * 1000, value: 200 }))));
  source.addEvent(new DataStopEvent(31));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(source);
  const activity = EventImporterJSON.getActivityFromJSON(source.toJSON());

  if (!(activity instanceof Activity)) throw new Error('Expected activity');
  activity.parseOptions = options();
  const before = activity.toJSON();
  const np = activity.getStat(DataPowerNormalized.type);
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic).toMatchObject({ method: 'POWER', score: 0.9 });
  expect(activity.getStat(DataPowerNormalized.type)).toBe(np);
  expect(activity.toJSON()).toEqual(before);
  activity.getAllEvents()[0].setValue(29.9);
  expect(activity.hasStaleCalculations()).toBe(true);
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic.score).toBeNull();
  expect(evaluate(activity).automatic.score).toBeNull();
  expect(activity.getStat(DataPowerNormalized.type)).toBeUndefined();
});


it('populates missing power statistics after a stream-only native round trip', () => {
  const source = new Activity(new Date(0), new Date(60000), ActivityTypes.Cycling, new Creator('Synthetic'));
  source.addStream(Stream.fromSamples(DataPower.type, Array.from({ length: 60 }, (_, second) => ({ time: second * 1000, value: 200 }))));
  ActivityUtilities.generateMissingStreams(source);
  expect(source.getStat(DataPowerNormalized.type)).toBeUndefined();
  const saved = source.toJSON();

  for (const result of [source.clone(), EventImporterJSON.getActivityFromJSON(saved), EventImporterJSON.getActivityFromJSON(saved,
    new ActivityParsingOptions({ streams: { includeTypes: [DataPower.type] } }))]) {
    result.parseOptions = new ActivityParsingOptions({ tss: { overrides: { functionalThresholdPower: 250 } } });
    expect(ActivityUtilities.getTrainingStressScoreEvaluations(result).automatic.method).toBe('POWER');
    expect(result.getStat(DataPowerNormalized.type)?.getValue()).toBe(200);
    expect(result.getStat(DataPowerIntensityFactor.type)?.getValue()).toBe(0.8);
  }
});

it.each([45, 80])('does not expose stale calibrated power after retiming a held stop to %s seconds', stop => {
  const activity = new Activity(new Date(0), new Date(90000), ActivityTypes.Cycling, new Creator('Synthetic'),
    new ActivityParsingOptions({ tss: { overrides: { functionalThresholdPower: 250 } } }));

  activity.addStream(Stream.fromSamples(DataPower.type, Array.from({ length: 90 }, (_, second) => ({ time: second * 1000, value: second < 70 ? 125 : 500 }))));
  activity.addEvent(new DataStopEvent(90));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
  const cached = ActivityUtilities.getTrainingStressScoreEvaluations(activity), held = activity.getAllEvents()[0];
  expect(cached.automatic.score).toBe(1.9);
  held.setValue(stop);
  const pending = activity.toJSON();
  expect(activity.hasStaleCalculations()).toBe(true);
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic.score).toBeNull();

  for (const calibration of [{}, { functionalThresholdPower: 250 }]) expect(ActivityUtilities.evaluateTrainingStressScoreWithCalibration(activity, calibration).automatic.score).toBeNull();
  expect(activity.toJSON()).toEqual(pending);
  held.setValue(90);
  expect(activity.hasStaleCalculations()).toBe(false);
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity)).toBe(cached);
  expect(ActivityUtilities.evaluateTrainingStressScoreWithCalibration(activity, {})).toBe(cached);
  held.setValue(stop);
  activity.recalculate();
  const expected = stop === 45 ? null : 0.9;

  expect(activity.getStat(DataTrainingStressScore.type)?.getValue() ?? null).toBe(expected);
  expect(ActivityUtilities.evaluateTrainingStressScoreWithCalibration(activity, { functionalThresholdPower: 250 }).automatic.score).toBe(expected);
});

it('does not expose cached swim scoring across a pending held timer change', () => {
  const activity = new Activity(new Date(0), new Date(90000), ActivityTypes.Swimming, new Creator('Synthetic'),
    new ActivityParsingOptions({ tss: { overrides: { thresholdSwimSpeed: 1 } } }));

  activity.addStat(new DataSpeedAvg(1));
  activity.addEvent(new DataStopEvent(90));
  const cached = evaluate(activity), held = activity.getAllEvents()[0];
  expect(cached.automatic.method).toBe('SWIM_PACE');
  held.setValue(80);
  const before = activity.toJSON();
  expect(ActivityUtilities.evaluateTrainingStressScoreWithSwimThreshold(activity, 1).automatic.score).toBeNull();
  expect(activity.toJSON()).toEqual(before);
  held.setValue(90);
  expect(ActivityUtilities.evaluateTrainingStressScoreWithSwimThreshold(activity, 1).automatic.score).toBe(cached.automatic.score);
});


it('keeps independently supplied power summaries and FTP on a score cache miss', () => {
  const source = new Activity(new Date(0), new Date(60000), ActivityTypes.Cycling, new Creator('Synthetic'));
  source.addStat(new DataPowerNormalized(210));
  source.addStat(new DataFTP(313));
  source.addStat(new DataPowerIntensityFactor(.73));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(source);
  const saved = source.toJSON();

  for (const selected of [undefined, ['Heart Rate']]) {
    const result = EventImporterJSON.getActivityFromJSON(saved, selected ? new ActivityParsingOptions({ streams: { includeTypes: selected } }) : undefined);
    result.parseOptions = new ActivityParsingOptions({ tss: { overrides: { functionalThresholdPower: 250 } } });
    const before = result.toJSON(), ftp = result.getStat(DataFTP.type), np = result.getStat(DataPowerNormalized.type), factor = result.getStat(DataPowerIntensityFactor.type);
    const cached = ActivityUtilities.getTrainingStressScoreEvaluations(result);
    expect(cached.automatic).toMatchObject({ method: 'POWER', score: 1.2 });
    expect(result.getStat(DataFTP.type)).toBe(ftp);
    expect(result.getStat(DataPowerNormalized.type)).toBe(np);
    expect(result.getStat(DataPowerIntensityFactor.type)).toBe(factor);
    expect(result.toJSON()).toEqual(before);
    expect(ActivityUtilities.evaluateTrainingStressScoreWithCalibration(result, { functionalThresholdPower: 225 }).automatic.score).toBe(1.2);
    const replacement = new DataFTP(300);
    result.addStat(replacement);
    expect(ActivityUtilities.getTrainingStressScoreEvaluations(result)).toBe(cached);
    expect(result.getStat(DataFTP.type)).toBe(replacement);
    result.addStat(new DataTrainingStressScore(0));
    const reopened = EventImporterJSON.getActivityFromJSON(result.toJSON());
    expect(ActivityUtilities.getTrainingStressScoreEvaluations(reopened).automatic).toMatchObject({ method: 'IMPORTED', score: 0 });
    expect(reopened.getStat(DataFTP.type)?.getValue()).toBe(300);
  }
});

it('populates missing initial power statistics without persisting the private FTP override', () => {
  const activity = new Activity(new Date(0), new Date(60000), ActivityTypes.Cycling, new Creator('Synthetic'),
    new ActivityParsingOptions({ tss: { overrides: { functionalThresholdPower: 250 } } }));

  activity.addStream(Stream.fromSamples(DataPower.type, Array.from({ length: 60 }, (_, second) => ({ time: second * 1000, value: 200 }))));
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic).toMatchObject({ method: 'POWER', score: 1.1 });
  expect(activity.getStat(DataPowerNormalized.type)?.getValue()).toBe(200);
  expect(activity.getStat(DataPowerIntensityFactor.type)?.getValue()).toBe(.8);
  expect(activity.getStat(DataFTP.type)).toBeUndefined();
});

it('uses measured fallback for a supplied zero NP without replacing the retained summary on a read', () => {
  const activity = new Activity(new Date(0), new Date(60000), ActivityTypes.Cycling, new Creator('Synthetic'),
    new ActivityParsingOptions({ tss: { overrides: { functionalThresholdPower: 250 } } }));

  const placeholder = new DataPowerNormalized(0);
  activity.addStat(placeholder);
  activity.addStream(Stream.fromSamples(DataPower.type, Array.from({ length: 60 }, (_, second) => ({ time: second * 1000, value: 200 }))));
  const before = activity.toJSON();
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic).toMatchObject({ method: 'POWER', score: 1.1 });
  expect(activity.getStat(DataPowerNormalized.type)).toBe(placeholder);
  expect(activity.getStat(DataPowerIntensityFactor.type)).toBeUndefined();
  expect(activity.toJSON()).toEqual(before);

  expect(evaluate(activity).automatic).toMatchObject({ method: 'POWER', score: 1.1 });
  expect(activity.getStat(DataPowerNormalized.type)?.getValue()).toBe(200);
  expect(activity.getStat(DataPowerIntensityFactor.type)?.getValue()).toBe(.8);
});


it('retains a supported generated zero NP and IF through a cache miss after reopening', () => {
  const options = () => new ActivityParsingOptions({ tss: { overrides: { functionalThresholdPower: 250 } } });
  const activity = new Activity(new Date(0), new Date(60000), ActivityTypes.Cycling, new Creator('Synthetic'), options());
  activity.addStream(Stream.fromSamples(DataPower.type, Array.from({ length: 60 }, (_, second) => ({ time: second * 1000, value: 0 }))));
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic).toMatchObject({ method: 'POWER', score: 0 });
  expect(activity.getStat(DataPowerNormalized.type)?.getValue()).toBe(0);
  expect(activity.getStat(DataPowerIntensityFactor.type)?.getValue()).toBe(0);
  const reopened = EventImporterJSON.getActivityFromJSON(activity.toJSON());
  reopened.parseOptions = options();
  const before = reopened.toJSON(), np = reopened.getStat(DataPowerNormalized.type), factor = reopened.getStat(DataPowerIntensityFactor.type);
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(reopened).automatic).toMatchObject({ method: 'POWER', score: 0 });
  expect(reopened.getStat(DataPowerNormalized.type)).toBe(np);
  expect(reopened.getStat(DataPowerIntensityFactor.type)).toBe(factor);
  expect(reopened.toJSON()).toEqual(before);
});


it.each([TrainingStressScoreMethod.POWER, TrainingStressScoreMethod.HR, TrainingStressScoreMethod.PACE])('retains a detached calculated %s score through unrelated edits and normal method priority', method => {
  const options = new ActivityParsingOptions({ generateUnitStreams: false, tss: { overrides: { functionalThresholdPower: 250, lactateThresholdHR: 160, functionalThresholdPace: 4 } } });
  const source = new Activity(new Date(0), new Date(90000), ActivityTypes.Running, new Creator('Synthetic'), options);
  source.addStream(Stream.fromSamples('Temperature', Array.from({ length: 91 }, (_, index) => ({ time: index * 1000, value: 20 }))));

  if (method === TrainingStressScoreMethod.POWER) source.addStream(Stream.fromSamples(DataPower.type, Array.from({ length: 91 }, (_, index) => ({ time: index * 1000, value: 175 }))));
  else if (method === TrainingStressScoreMethod.HR) source.addStream(Stream.fromSamples(DataHeartRate.type, Array.from({ length: 91 }, (_, index) => ({ time: index * 1000, value: 152 }))));
  else source.addStream(Stream.fromSamples('Speed', Array.from({ length: 91 }, (_, index) => ({ time: index * 1000, value: 4 }))));
  source.recalculate();
  const score = source.getStat(DataTrainingStressScore.type)?.getValue();
  expect(source.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(method);
  const selected = EventImporterJSON.getActivityFromJSON(source.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Temperature'] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  selected.parseOptions = options;
  selected.editAndRecalculate(() => selected.replaceStreamData('Temperature', Array(91).fill(21)));
  expect(selected.getStat(DataTrainingStressScore.type)?.getValue()).toBe(score);
  expect(selected.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(method);
  expect(isGeneratedStat(selected, DataTrainingStressScore.type)).toBe(true);
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(selected).automatic).toMatchObject({ score, method, provenance: 'calculated' });

  const restored = EventImporterJSON.getActivityFromJSON(selected.toJSON());
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(restored).automatic).toMatchObject({ score, method, provenance: 'calculated' });

  selected.editAndRecalculate(() => selected.addStream(Stream.fromSamples(method === TrainingStressScoreMethod.POWER ? DataHeartRate.type : DataPower.type,
    Array.from({ length: 91 }, (_, index) => ({ time: index * 1000, value: method === TrainingStressScoreMethod.POWER ? 152 : 175 })))));
  expect(selected.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(TrainingStressScoreMethod.POWER);

  if (method === TrainingStressScoreMethod.POWER) expect(selected.getStat(DataTrainingStressScore.type)?.getValue()).toBe(score);
});


it('retains a detached grade-dependent pace score through an HR edit until HR actually becomes eligible', () => {
  const options = new ActivityParsingOptions({ generateUnitStreams: false, tss: { overrides: { functionalThresholdPace: 4 } } });
  const activity = new Activity(new Date(0), new Date(90000), ActivityTypes.Running, new Creator('Synthetic'), options);
  const rows = (value: number) => Array.from({ length: 91 }, (_, index) => ({ time: index * 1000, value }));
  activity.addStreams([Stream.fromSamples('Speed', rows(3)), Stream.fromSamples('Grade Smooth', rows(9)), Stream.fromSamples(DataHeartRate.type, rows(150))]);
  activity.recalculate();
  const original = activity.getStat(DataTrainingStressScore.type)?.getValue();
  expect(activity.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(TrainingStressScoreMethod.PACE);
  const selected = EventImporterJSON.getActivityFromJSON(activity.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Speed', DataHeartRate.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  selected.parseOptions = options;
  selected.editAndRecalculate(() => selected.replaceStreamData(DataHeartRate.type, Array(91).fill(152)));
  expect(selected.getStat(DataTrainingStressScore.type)?.getValue()).toBe(original);
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(selected).automatic).toMatchObject({ score: original, method: TrainingStressScoreMethod.PACE });
  selected.parseOptions = new ActivityParsingOptions({ generateUnitStreams: false, tss: { overrides: { functionalThresholdPace: 4, lactateThresholdHR: 160 } } });
  selected.recalculate();
  expect(selected.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(TrainingStressScoreMethod.HR);
});


it.each(['direct', 'clone', 'abort', 'unrelated'])('observes calibration after successfully retaining a detached pace score (%s)', stage => {
  const options = (threshold: number) => new ActivityParsingOptions({ generateUnitStreams: false, tss: { overrides: { functionalThresholdPace: threshold } } });
  const source = new Activity(new Date(0), new Date(90000), ActivityTypes.Running, new Creator('Synthetic'), options(4));
  const rows = (value: number) => Array.from({ length: 91 }, (_, index) => ({ time: index * 1000, value }));
  source.addStreams([Stream.fromSamples('Speed', rows(3)), Stream.fromSamples('Grade Smooth', rows(9)), Stream.fromSamples('Temperature', rows(20))]);
  source.recalculate();
  const original = source.getStat(DataTrainingStressScore.type)?.getValue();
  const selected = EventImporterJSON.getActivityFromJSON(source.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Speed', 'Temperature'] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  expect(source.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(TrainingStressScoreMethod.PACE);
  selected.parseOptions = options(4);
  selected.recalculate();
  expect(selected.getStat(DataTrainingStressScore.type)?.getValue()).toBe(original);

  const result = stage === 'clone' ? selected.clone() : selected;

  if (stage === 'abort') {
    const before = result.toJSON();

    expect(() => result.editAndRecalculate(() => {
      result.replaceStreamData('Temperature', Array(91).fill(21));
      throw new Error('abort');
    })).toThrow('abort');
    expect(result.toJSON()).toEqual(before);
  }

  if (stage === 'unrelated') result.editAndRecalculate(() => result.replaceStreamData('Temperature', Array(91).fill(21)));
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(result).automatic.score).toBe(original);
  expect(JSON.stringify(result.toJSON())).not.toContain('functionalThresholdPace');
  result.parseOptions = options(5);
  result.recalculate();
  expect(result.getStat(DataTrainingStressScore.type)).toBeUndefined();
  expect(result.getStat(DataTrainingStressScoreMethod.type)).toBeUndefined();
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(result).automatic.score).toBeNull();
});


it('retires a generated pace score when complete original movement establishes that speed support is absent', () => {
  const options = new ActivityParsingOptions({ generateUnitStreams: false, tss: { overrides: { functionalThresholdPace: 3 } } });
  const source = new Activity(new Date(0), new Date(90000), ActivityTypes.Running, new Creator('Synthetic'), options);
  source.addStreams([
    new Stream('Speed', Array(91).fill(3)), new Stream('Temperature', Array(91).fill(20)),
    Stream.fromSamples('Latitude', Array.from({ length: 360 }, (_, index) => ({ time: index * 250 + 1, value: 0 }))),
    Stream.fromSamples('Longitude', Array.from({ length: 360 }, (_, index) => ({ time: index * 250, value: index * .00001 })))
  ]);
  source.recalculate();
  const score = source.getStat(DataTrainingStressScore.type)?.getValue();
  expect(source.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(TrainingStressScoreMethod.PACE);
  const wire = source.toJSON(), calculation = wire.recording!.calculationState!;
  calculation.generatedStreams.push('Speed');
  calculation.movementSources = calculation.movementSources?.filter(type => type !== 'Speed');

  const restore = (includeTypes?: string[]) => {
    const result = EventImporterJSON.getActivityFromJSON(wire, includeTypes ? new ActivityParsingOptions({ streams: { includeTypes } }) : undefined);

    if (!(result instanceof Activity)) throw new Error('Expected native activity');
    result.parseOptions = options;

    return result;
  };

  const detached = restore(['Speed', 'Temperature']);
  detached.editAndRecalculate(() => detached.replaceStreamData('Temperature', Array(91).fill(21)));
  detached.recalculate();
  expect(detached.getStat(DataTrainingStressScore.type)?.getValue()).toBe(score);

  const complete = restore();
  const before = complete.toJSON();
  expect(() => complete.editAndRecalculate(() => {
    complete.replaceStreamData('Temperature', Array(91).fill(21));
    throw new Error('abort');
  })).toThrow('abort');
  expect(complete.toJSON()).toEqual(before);
  complete.recalculate();
  expect(complete.hasStreamData('Speed')).toBe(false);
  expect(complete.getStat(DataTrainingStressScore.type)).toBeUndefined();
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(complete).automatic.score).toBeNull();

  const selected = EventImporterJSON.getActivityFromJSON(complete.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Temperature'] } }));
  expect(selected.getStat(DataTrainingStressScore.type)).toBeUndefined();
  const independent = restore();
  independent.addStat(new DataTrainingStressScore(0));
  independent.addStat(new DataTrainingStressScoreMethod(TrainingStressScoreMethod.IMPORTED));
  independent.recalculate();
  expect(independent.getStat(DataTrainingStressScore.type)?.getValue()).toBe(0);
  expect(independent.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(TrainingStressScoreMethod.IMPORTED);
});


it.each([
  ['Heart Rate', 90, false, true, 'THRESHOLD'], ['Heart Rate', 90, true, false, 'BANISTER'],
  ['Power', 89, false, true, undefined], ['Power', 90, false, false, undefined]
] as const)('retains the calculated %s status through narrowing and independent edits (%s observations, %s full HR calibration)', (sensor, count, complete, estimated, algorithm) => {
  const options = new ActivityParsingOptions({ generateUnitStreams: false, tss: { overrides: { functionalThresholdPower: 250, lactateThresholdHR: 160,
    ...(complete && { maxHeartRate: 190, restingHeartRate: 50 }) } } });

  const source = new Activity(new Date(0), new Date(90000), ActivityTypes.Running, new Creator('Synthetic'), options);

  const observations = (n: number, value: number) => Array.from({ length: n }, (_, index) => ({ time: index * 1000, value,
    evidence: { interval: { direction: 'starting' as const, durationMs: 1000 } } }));

  source.addStreams([Stream.fromSamples('Temperature', observations(90, 20)), Stream.fromSamples(sensor, observations(count, sensor === 'Power' ? 175 : 152))]);
  source.recalculate();
  const original = ActivityUtilities.getTrainingStressScoreEvaluations(source).automatic;
  expect(original).toMatchObject({ estimated, method: sensor === 'Power' ? 'POWER' : 'HR' });
  expect(original.hrAlgorithm).toBe(algorithm);
  const wire = source.toJSON(), status = wire.recording!.trainingStressScoreStatus!;
  expect(status).toEqual({ version: 1, method: original.method, score: original.score, estimated,
    ...(sensor === 'Power' && !estimated && { powerCoverage: 'supported-measurement' }) });
  expect(JSON.stringify(wire)).not.toMatch(/hrAlgorithm|functionalThresholdPower|lactateThresholdHR|maxHeartRate|restingHeartRate/);

  const optionsForSelection = new ActivityParsingOptions({ streams: { includeTypes: ['Temperature'] } });
  const selected = EventImporterJSON.getActivityFromJSON(wire, optionsForSelection);

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  const copy = selected.clone();
  const before = copy.toJSON();
  expect(() => copy.editAndRecalculate(() => {
    copy.replaceStreamData('Temperature', Array(91).fill(22));
    throw new Error('abort');
  })).toThrow('abort');
  expect(copy.toJSON()).toEqual(before);
  copy.editAndRecalculate(() => copy.replaceStreamData('Temperature', Array(91).fill(23)));
  copy.recalculate();
  const reopened = EventImporterJSON.getActivityFromJSON(copy.toJSON());
  const transferred = selected.clone();

  transferred.transferStreamsFrom(selected.clone());

  for (const result of [selected, copy, reopened, transferred]) {
    const saved = result.toJSON();
    const evaluation = ActivityUtilities.getTrainingStressScoreEvaluations(result).automatic;
    expect(evaluation).toMatchObject({ score: original.score, method: original.method, estimated });
    expect(evaluation.hrAlgorithm).toBe(algorithm);
    expect(result.toJSON()).toEqual(saved);
    expect(saved.recording?.trainingStressScoreStatus).toEqual(status);
  }

  if (algorithm) {
    const earlierTagged = source.toJSON();
    earlierTagged.recording!.trainingStressScoreStatus!.hrAlgorithm = algorithm;
    const reopenedTagged = EventImporterJSON.getActivityFromJSON(earlierTagged, optionsForSelection);
    expect(ActivityUtilities.getTrainingStressScoreEvaluations(reopenedTagged).automatic.hrAlgorithm).toBe(algorithm);
    expect(reopenedTagged.toJSON().recording?.trainingStressScoreStatus).toEqual(status);
    expect(JSON.stringify(reopenedTagged.toJSON())).not.toMatch(/hrAlgorithm/);
  }

  for (const change of [{ score: status.score + 1 }, { method: status.method === 'HR' ? 'POWER' : 'HR' }, { version: 2 },
    { estimated: undefined }, { hrAlgorithm: algorithm === 'THRESHOLD' ? 'BANISTER' : 'THRESHOLD' }, { hrAlgorithm: 'UNKNOWN' }]) {
    const corrupted = source.toJSON();
    Object.assign(corrupted.recording!.trainingStressScoreStatus!, change);
    expect(() => EventImporterJSON.getActivityFromJSON(corrupted, optionsForSelection)).toThrow('Invalid native training stress score status');
  }

  const independentMethod = selected.clone();
  independentMethod.addStat(new DataTrainingStressScoreMethod(original.method!));
  expect(independentMethod.toJSON().recording?.trainingStressScoreStatus).toBeUndefined();

  if (sensor === 'Heart Rate') {
    const replacement = selected.clone();
    replacement.parseOptions = options;
    replacement.editAndRecalculate(() => replacement.addStream(Stream.fromSamples('Power', observations(90, 175))));
    expect(replacement.toJSON().recording?.trainingStressScoreStatus).toMatchObject({ method: 'POWER', estimated: false });
    expect(ActivityUtilities.getTrainingStressScoreEvaluations(replacement).automatic.hrAlgorithm).toBeUndefined();
  }

  const former = source.toJSON();
  delete former.recording!.trainingStressScoreStatus;
  const historical = EventImporterJSON.getActivityFromJSON(former, optionsForSelection);
  expect(historical.toJSON().recording?.trainingStressScoreStatus).toBeUndefined();
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(historical).automatic.hrAlgorithm).toBeUndefined();

  selected.addStat(new DataTrainingStressScore(original.score!));
  expect(selected.toJSON().recording?.trainingStressScoreStatus).toBeUndefined();
});

it.each([
  ['Power', 175, 'POWER'], ['Heart Rate', 152, 'HR'], ['Speed', 4, 'PACE']
] as const)('preserves independent score ownership when replacing or withdrawing the method for %s', (sensor, value, method) => {
  const options = new ActivityParsingOptions({ generateUnitStreams: false, tss: { overrides: {
    functionalThresholdPower: 250, lactateThresholdHR: 160, functionalThresholdPace: 4
  } } });

  const source = new Activity(new Date(0), new Date(90000), ActivityTypes.Running, new Creator('Synthetic'), options);
  source.addStreams([new Stream(sensor, Array(91).fill(value)), new Stream('Temperature', Array(91).fill(20))]);
  source.recalculate();
  const original = ActivityUtilities.getTrainingStressScoreEvaluations(source);
  expect(original.automatic.method).toBe(method);
  const savedScore = original.automatic.score!;
  const before = source.toJSON();
  expect(() => source.editAndRecalculate(() => {
    source.addStat(new DataTrainingStressScore(0));
    expect(source.getStat(DataTrainingStressScoreMethod.type)).toBeUndefined();
    expect(ActivityUtilities.getTrainingStressScoreEvaluations(source).automatic).toMatchObject({ score: 0, method: 'IMPORTED' });
    throw new Error('abort');
  })).toThrow('abort');
  expect(source.toJSON()).toEqual(before);
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(source)).toBe(original);

  const scoreOnly = source.clone();
  const score = scoreOnly.getStat(DataTrainingStressScore.type);
  scoreOnly.removeStat(DataTrainingStressScoreMethod.type);
  expect(scoreOnly.getStat(DataTrainingStressScore.type)).toBe(score);
  expect(isGeneratedStat(scoreOnly, DataTrainingStressScore.type)).toBe(true);
  scoreOnly.parseOptions = options;
  scoreOnly.recalculate();
  expect(scoreOnly.getStat(DataTrainingStressScore.type)?.getValue()).toBe(savedScore);
  expect(scoreOnly.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(method);
  expect(isGeneratedStat(scoreOnly, DataTrainingStressScore.type)).toBe(true);
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(scoreOnly).automatic.provenance).toBe('calculated');

  for (const supplied of [0, savedScore, savedScore + 1]) {
    const independent = source.clone(), stat = new DataTrainingStressScore(supplied);
    independent.addStat(stat);
    expect(independent.getStat(DataTrainingStressScoreMethod.type)).toBeUndefined();
    expect(independent.toJSON().recording?.trainingStressScoreStatus).toBeUndefined();
    expect(ActivityUtilities.getTrainingStressScoreEvaluations(independent).automatic).toMatchObject({ score: supplied, method: 'IMPORTED', provenance: 'imported' });
    independent.recalculate();
    expect(independent.getStat(DataTrainingStressScore.type)).toBe(stat);
    expect(independent.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe('IMPORTED');

    const detached = EventImporterJSON.getActivityFromJSON(independent.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Temperature'] } }));

    for (const target of [independent.clone(), detached]) {
      if (!(target instanceof Activity)) throw new Error('Expected native activity');
      target.parseOptions = options;
      target.editAndRecalculate(() => target.replaceStreamData('Temperature', Array(91).fill(21)));
      expect(target.getStat(DataTrainingStressScore.type)?.getValue()).toBe(supplied);
      expect(isGeneratedStat(target, DataTrainingStressScore.type)).toBe(false);
      expect(ActivityUtilities.getTrainingStressScoreEvaluations(target).automatic).toMatchObject({ score: supplied, method: 'IMPORTED' });
    }
  }

  const marked = source.clone();
  marked.addStat(new DataTrainingStressScore(0));
  marked.addStat(new DataTrainingStressScoreMethod(method));
  marked.parseOptions = options;
  marked.recalculate();
  expect(marked.getStat(DataTrainingStressScore.type)?.getValue()).toBe(savedScore);
  expect(isGeneratedStat(marked, DataTrainingStressScore.type)).toBe(true);

  const mutated = source.clone();
  ActivityUtilities.getTrainingStressScoreEvaluations(mutated);
  mutated.getStat<number>(DataTrainingStressScore.type)!.setValue(0);
  expect(ActivityUtilities.evaluateTrainingStressScoreWithCalibration(mutated, {}).automatic).toMatchObject({ score: 0, method: 'IMPORTED' });
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(mutated).automatic).toMatchObject({ score: 0, method: 'IMPORTED' });
  mutated.recalculate();
  expect(mutated.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe('IMPORTED');
  expect(isGeneratedStat(mutated, DataTrainingStressScore.type)).toBe(false);
});
