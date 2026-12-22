import { Activity } from '../../../activities/activity';
import { ActivityTypes } from '../../../activities/activity.types';
import { ActivityParsingOptions } from '../../../activities/activity-parsing-options';
import { Creator } from '../../../creators/creator';
import { DataTimerTime } from '../../../data/data.timer-time';
import { DataSpeed } from '../../../data/data.speed';
import { DataPower } from '../../../data/data.power';
import { DataHeartRate } from '../../../data/data.heart-rate';
import { DataTrainingStressScore } from '../../../data/data.training-stress-score';
import { DataTrainingStressScoreMethod } from '../../../data/data.training-stress-score-method';
import { DataStartEvent } from '../../../data/data.start-event';
import { DataStopEvent } from '../../../data/data.stop-event';
import { Stream } from '../../../streams/stream';
import { ActivityUtilities } from '../activity.utilities';
import { nativeMeasurementTiming } from '../native-measurement-timing';
import { type TrainingStressScoreCalibration } from './tss-evaluation';

function workout(type = ActivityTypes.Running, seconds = 3600): Activity {
  const activity = new Activity(new Date(0), new Date(seconds * 1000), type, new Creator('Test'));
  activity.addStat(new DataTimerTime(seconds));
  const speed = activity.createStream(DataSpeed.type);
  speed.setData(Array(seconds + 1).fill(3));
  activity.addStream(speed);
  return activity;
}
function evaluate(activity: Activity, calibration: TrainingStressScoreCalibration = { thresholdRunningSpeed: 3 }) {
  const cached = ActivityUtilities.getTrainingStressScoreEvaluations(activity);
  const before = JSON.stringify(activity.toJSON());
  const result = ActivityUtilities.evaluateTrainingStressScoreWithCalibration(activity, calibration);
  expect(JSON.stringify(activity.toJSON())).toBe(before);
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity)).toBe(cached);
  return result;
}

describe('independent running pace preference', () => {
  it('provides a pace candidate without changing Automatic power priority or input data', () => {
    const activity = workout();
    const power = activity.createStream(DataPower.type); power.setData(Array(3601).fill(200)); activity.addStream(power);
    const result = evaluate(activity, { thresholdRunningSpeed: 3, functionalThresholdPower: 200 });
    expect(result.automatic).toMatchObject({ score: 100, method: 'POWER' });
    expect(result.runningPace).toMatchObject({ preference: 'RUNNING_PACE', score: 100, method: 'PACE' });
  });

  it.each([ActivityTypes.Running, ActivityTypes.TrailRunning, ActivityTypes.TrackAndField])('uses the existing pace eligibility: %s', type => {
    expect(evaluate(workout(type)).runningPace).toMatchObject({ score: 100, method: 'PACE' });
  });

  it.each([ActivityTypes.Walking, ActivityTypes.NordicWalking, ActivityTypes.Hiking, ActivityTypes.Trekking,
    ActivityTypes.Cycling, ActivityTypes.Swimming])('does not enable running pace for %s', type => {
    expect(evaluate(workout(type)).runningPace).toMatchObject({ score: null, reasons: expect.arrayContaining(['unsupported-sport']) });
  });

  it('prefers an independent file/parse threshold over the consumer fallback', () => {
    const activity = workout();
    activity.parseOptions = new ActivityParsingOptions({ tss: { overrides: { functionalThresholdPace: 3 } } });
    expect(evaluate(activity, { thresholdRunningSpeed: 4 }).runningPace?.score).toBe(100);
  });

  it.each([0, 42.3])('preserves imported TSS %s for the new preference', score => {
    const activity = workout(); activity.addStat(new DataTrainingStressScore(score));
    expect(evaluate(activity).runningPace).toMatchObject({ score, method: 'IMPORTED', provenance: 'imported' });
  });

  it('falls back to HR when running pace inputs are unavailable', () => {
    const activity = workout();
    const hr = activity.createStream(DataHeartRate.type); hr.setData(Array(3601).fill(100)); activity.addStream(hr);
    const result = evaluate(activity, { lactateThresholdHR: 165 });
    expect(result.runningPace).toMatchObject({ score: 40, method: 'HR', reasons: expect.arrayContaining(['missing-pace-inputs']) });
  });

  it('retains rejection of speed coverage without a complete rolling window', () => {
    const activity = workout(ActivityTypes.Running, 40);
    activity.getStream(DataSpeed.type).setData(Array.from({length: 41}, (_, i) => i === 20 ? null : 3));
    expect(evaluate(activity).runningPace).toMatchObject({ score: null, reasons: expect.arrayContaining(['calculation-unavailable']) });
  });

  it('retains timer pauses and recorded stationary zero', () => {
    const activity = workout();
    activity.addStat(new DataTimerTime(2400));
    activity.addEvent(new DataStartEvent(0)); activity.addEvent(new DataStopEvent(1200));
    activity.addEvent(new DataStartEvent(2400)); activity.addEvent(new DataStopEvent(3600));
    activity.getStream(DataSpeed.type).setData(Array.from({length: 3601}, (_, i) => i >= 1200 && i < 2400 ? 30 : 3));
    expect(evaluate(activity).runningPace?.score).toBe(66.7);
    const stopped = workout(); stopped.getStream(DataSpeed.type).setData(Array(3601).fill(0));
    expect(evaluate(stopped).runningPace).toMatchObject({ score: 0, method: 'PACE' });
  });

  it('keeps strict grade requirements when heuristic fallbacks are disabled', () => {
    const activity = workout();
    activity.parseOptions = new ActivityParsingOptions({ tss: { enableHeuristicFallbacks: false } });
    expect(evaluate(activity).runningPace).toMatchObject({ score: null, reasons: expect.arrayContaining(['missing-pace-inputs']) });
  });

  it.each([0, -1, NaN, Infinity])('rejects invalid threshold speed %s', thresholdRunningSpeed => {
    const activity = workout(); ActivityUtilities.getTrainingStressScoreEvaluations(activity);
    expect(() => evaluate(activity, { thresholdRunningSpeed })).toThrow('positive finite');
  });
});

it.each(['Grade', 'Grade Smooth', 'Vertical Speed'])('invalidates generated running pace scoring after a direct %s edit', type => {
  const activity = workout(ActivityTypes.Running, 60);
  activity.getStream(DataSpeed.type).setData(Array(61).fill(4));
  activity.parseOptions = new ActivityParsingOptions({ tss: { overrides: { functionalThresholdPace: 4 } } });
  const rows = (value: number) => Array.from({ length: 60 }, (_, index) => ({ id: index, time: index * 1000, value }));
  const source = Stream.fromSamples(type, rows(0));
  activity.addStream(source);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
  expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBe(1.7);

  source.replaceSamples(rows(type === 'Vertical Speed' ? .4 : 10));
  expect(activity.hasStaleCalculations()).toBe(true);
  expect(activity.getStat(DataTrainingStressScore.type)).toBeUndefined();
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity).runningPace?.score).toBeNull();
  activity.recalculate();
  expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBe(4.6);

  activity.addStat(new DataTrainingStressScore(0));
  source.replaceSamples(rows(0));
  expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBe(0);
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity).runningPace?.provenance).toBe('imported');
});

it.each(['Grade', 'Grade Smooth', 'Vertical Speed'])('requires interval support for newly inserted %s observations', type => {
  for (const enableHeuristicFallbacks of [true, false]) for (const explicitIntervals of [true, false]) {
    const activity = workout(ActivityTypes.Running, 60);
    activity.getStream(DataSpeed.type).setData(Array(61).fill(4));
    activity.parseOptions = new ActivityParsingOptions({ tss: { enableHeuristicFallbacks, overrides: { functionalThresholdPace: 4 } } });
    const rows = (value: number) => Array.from({ length: 60 }, (_, index) => ({ time: index * 1000, value }));
    const source = Stream.fromSamples(type, rows(0));
    activity.addStream(source);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
    expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBe(1.7);
    const previousIds = new Set(source.getSamples().map(sample => sample.id));
    const replacement = rows(type === 'Vertical Speed' ? .4 : 10);

    source.replaceSamples(explicitIntervals ? replacement.map(row => ({ ...row,
      evidence: { interval: { direction: 'starting', durationMs: 1000 } } })) : replacement);
    expect(source.getSamples().every(sample => !previousIds.has(sample.id) && sample.origin === 'edited' && sample.evidence?.timestampEdited)).toBe(true);
    expect(nativeMeasurementTiming(activity, source).intervals).toHaveLength(explicitIntervals ? 60 : 0);
    expect(activity.hasStaleCalculations()).toBe(true);
    expect(activity.getStat(DataTrainingStressScore.type)).toBeUndefined();
    activity.recalculate();
    const expected = explicitIntervals ? 4.6 : enableHeuristicFallbacks ? 1.7 : undefined;

    expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBe(expected);
  }
});

it.each([ActivityTypes.Cycling, ActivityTypes.Walking])('preserves independent non-running score calculations in %s after terrain edits', sport => {
  for (const type of ['Grade', 'Grade Smooth', 'Vertical Speed']) for (const edit of ['value', 'bulk']) for (const imported of [undefined, 0, 42]) {
    const activity = workout(sport, 60);
    const options = sport === ActivityTypes.Cycling ? { functionalThresholdPower: 250 } : { lactateThresholdHR: 160 };
    activity.parseOptions = new ActivityParsingOptions({ tss: { overrides: options } });
    const rows = (value: number) => Array.from({ length: 61 }, (_, index) => ({ id: index, time: index * 1000, value }));
    const source = Stream.fromSamples(type, rows(0));
    activity.addStream(source);
    activity.addStream(Stream.fromSamples(sport === ActivityTypes.Cycling ? DataPower.type : DataHeartRate.type, rows(sport === ActivityTypes.Cycling ? 250 : 160)));

    if (imported !== undefined) activity.addStat(new DataTrainingStressScore(imported));
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
    const previous = ActivityUtilities.getTrainingStressScoreEvaluations(activity);
    const score = activity.getStat(DataTrainingStressScore.type)?.getValue();
    const method = activity.getStat(DataTrainingStressScoreMethod.type)?.getValue();

    expect(score).toBe(imported ?? 1.7);
    expect(previous.automatic.provenance).toBe(imported === undefined ? 'calculated' : 'imported');

    if (imported === undefined) expect(method).toBe(sport === ActivityTypes.Cycling ? 'POWER' : 'HR');

    if (edit === 'value') source.updateSample(0, 9);
    else source.replaceSamples(rows(9));

    expect(activity.hasStaleCalculations()).toBe(true);
    expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity)).toEqual(previous);
    expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBe(score);
    expect(activity.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(method);
    expect(activity.toJSON().stats[DataTrainingStressScore.type]).toBe(score);
    expect(activity.clone().getStat(DataTrainingStressScore.type)?.getValue()).toBe(score);
    activity.recalculate();
    expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBe(score);

  }
});
