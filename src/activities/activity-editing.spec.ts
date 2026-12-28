import { Activity } from './activity';
import { ActivityTypes } from './activity.types';
import { Creator } from '../creators/creator';
import { Stream } from '../streams/stream';
import { currentEdit, streamSnapshot } from '../streams/recording-edits';
import { getStreamSelectionFromOptions, pruneActivityStreamsBySelection } from '../streams/stream.selection';
import { Lap } from '../laps/lap';
import { LapTypes } from '../laps/lap.types';
import { Event } from '../events/event';
import { FileType } from '../events/adapters/file-type.enum';
import { EventUtilities } from '../events/utilities/event.utilities';
import { ActivityUtilities } from '../events/utilities/activity.utilities';
import { ActivityParsingOptions } from './activity-parsing-options';
import { DataPowerAvg } from '../data/data.power-avg';
import { DataPowerMin } from '../data/data.power-min';
import { DataPowerMax } from '../data/data.power-max';
import { DataPowerNormalized } from '../data/data.power-normalized';
import { DataFTP } from '../data/data.ftp';
import { DataPowerCurve } from '../data/data.power-curve';
import { DataHeartRateAvg } from '../data/data.heart-rate-avg';
import { DataPower } from '../data/data.power';
import { DataPowerWork } from '../data/data.power-work';
import { DataStartEvent } from '../data/data.start-event';
import { DataStopEvent } from '../data/data.stop-event';
import { DataTimerTime } from '../data/data.timer-time';
import { EventImporterJSON } from '../events/adapters/importers/json/importer.json';
import { DataDuration } from '../data/data.duration';
import { DataElapsedTime } from '../data/data.elapsed-time';
import { DataMovingTime } from '../data/data.moving-time';
import { DataPause } from '../data/data.pause';
import { setReconstructedTiming, TIMING_STAT_TYPES } from '../events/utilities/tss/scoring-duration';
import { DataTrainingStressScore } from '../data/data.training-stress-score';
import { DataTrainingStressScoreMethod, TrainingStressScoreMethod } from '../data/data.training-stress-score-method';
import { DataPowerIntensityFactor } from '../data/data.power-intensity-factor';
import { DataDurabilityEvidence, type DurabilityEvidenceValue } from '../data/data.durability-evidence';
import { DataDistance } from '../data/data.distance';
import { DataSpeedAvg } from '../data/data.speed-avg';
import { DataSpeed } from '../data/data.speed';
import { DataLatitudeDegrees } from '../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../data/data.longitude-degrees';
import { fileFunctionalThresholdPower } from '../events/utilities/tss/tss-evaluation';
import { addGeneratedStat, isGeneratedStat } from '../stats/generated-stat-ownership';
import { retainTimerTime, timerEventTime } from './timer-event-clock';

function workout(seconds=1201, offset=0) {
  const start=new Date(offset),end=new Date(offset+seconds*1000), creator=new Creator('Synthetic');
  const activity=new Activity(start,end,ActivityTypes.Cycling,creator,new ActivityParsingOptions({generateUnitStreams:false}));
  const power=Stream.fromSamples('Power',Array.from({length:seconds+1},(_,id)=>({id,time:id*1000,value:200})));
  activity.addStreams([power,new Stream('Heart Rate',Array(seconds+1).fill(140))]);
  const lap=new Lap(start,end,1,LapTypes.Manual);
  activity.addLap(lap);
  const event=new Event('Synthetic',start,end,FileType.FIT);
  event.addActivity(activity);
  EventUtilities.generateStatsForAll(event);

  return {activity,power,lap,event};
}

it('invalidates generated power and lap/event summaries and refreshes the 200→300 W case once',()=>{
  const {activity,power,lap,event}=workout();
  const heart=activity.getStat(DataHeartRateAvg.type), timer=activity.getStat(DataDuration.type);
  const eventHeart = event.getStat(DataHeartRateAvg.type), eventTimer = event.getStat(DataDuration.type);
  expect(activity.getStat(DataPowerAvg.type)?.getValue()).toBe(200);
  expect(activity.getStat(DataFTP.type)?.getValue()).toBe(190);
  expect(activity.powerCurve).toBe(activity.getStat(DataPowerCurve.type));
  const generation=jest.spyOn(ActivityUtilities,'generateMissingStreamsAndStatsForActivity');

  try {
    activity.editAndRecalculate(()=>power.replaceSamples(power.getSamples().map(sample=>({...sample,value:300}))));
    expect(generation).toHaveBeenCalledTimes(1);
    expect(activity.hasStaleCalculations()).toBe(false);
    expect(event.hasStaleCalculations()).toBe(false);

    for(const type of [DataPowerAvg.type,DataPowerMin.type,DataPowerMax.type,DataPowerNormalized.type])expect(activity.getStat(type)?.getValue()).toBe(300);
    expect(activity.getStat(DataFTP.type)?.getValue()).toBe(285);
    expect(lap.getStat(DataPowerAvg.type)?.getValue()).toBe(300);
    expect(event.getStat(DataPowerAvg.type)?.getValue()).toBe(300);
    expect(activity.powerCurve).toBe(activity.getStat(DataPowerCurve.type));
    expect(event.powerCurve?.toJSON()).toEqual(activity.powerCurve?.toJSON());
    expect(event.powerCurve).not.toBe(activity.powerCurve);
    expect(activity.getStat(DataHeartRateAvg.type)).toBe(heart);
    expect(activity.getStat(DataDuration.type)).toBe(timer);
    expect(event.getStat(DataHeartRateAvg.type)).toBe(eventHeart);
    expect(event.getStat(DataDuration.type)).toBe(eventTimer);
  } finally { generation.mockRestore(); }
});

it('refreshes only currently attached events and ignores edits to removed recordings', () => {
  const { activity, event, power } = workout(30);
  const retained = event.getStat(DataPowerAvg.type);
  const other = new Event('Other', new Date(0), new Date(30000), FileType.FIT);
  other.addActivity(activity);
  EventUtilities.generateStatsForAll(other);
  event.removeActivity(activity);
  activity.editAndRecalculate(() => power.replaceSamples(power.getSamples().map(sample => ({ ...sample, value: 300 }))));
  expect(other.getStat(DataPowerAvg.type)?.getValue()).toBe(300);
  expect(event.getStat(DataPowerAvg.type)).toBe(retained);
  activity.removeStream(power);
  activity.recalculate();
  power.updateSample(0, 100);
  expect(activity.hasStaleCalculations()).toBe(false);
});

it('direct edits invalidate generated results while a same-valued caller replacement remains authoritative',()=>{
  const {activity,power,lap,event}=workout(30);
  const authority=new DataPowerAvg(200);
  activity.addStat(authority);
  power.updateSample(0,0);
  expect(activity.hasStaleCalculations()).toBe(true);
  expect(event.hasStaleCalculations()).toBe(true);
  expect(activity.getStat(DataPowerAvg.type)).toBe(authority);
  expect(activity.getStat(DataPowerMin.type)).toBeUndefined();
  expect(lap.getStat(DataPowerAvg.type)).toBeUndefined();
  expect(event.getStat(DataPowerAvg.type)).toBeUndefined();
  expect(activity.powerCurve).toBeUndefined();
  activity.recalculate();
  expect(activity.getStat(DataPowerAvg.type)).toBe(authority);
  expect(activity.getStat(DataPowerMin.type)?.getValue()).toBe(0);
  expect(activity.hasStaleCalculations()).toBe(false);
});

it('restores held recordings, aliases, views and summary references when an edit or regeneration fails',()=>{
  const {activity,power,lap,event}=workout(30);
  const prior=power.getSamples(), grid=power.getData(), buckets=power.getSampledData({resolution:500});
  const stats=activity.getStats(), average=activity.getStat(DataPowerAvg.type), lapAverage=lap.getStat(DataPowerAvg.type), eventAverage=event.getStat(DataPowerAvg.type), curve=activity.powerCurve;
  const order=activity.getAllStreams(), revision=power.getRecordingRevision(), cached=ActivityUtilities.getTrainingStressScoreEvaluations(activity);

  function expectRestored(){
    expect(activity.getStream(DataPower.type)).toBe(power);
    expect(activity.getAllStreams()).toEqual(order);
    expect(activity.getStreamData(power)).toBe(grid);
    expect(power.getSamples()).toEqual(prior);
    expect(power.getSampledData({resolution:500})).toBe(buckets);
    expect(power.getRecordingRevision()).toBe(revision);
    expect(activity.getStats()).toBe(stats);
    expect(activity.getStat(DataPowerAvg.type)).toBe(average);
    expect(lap.getStat(DataPowerAvg.type)).toBe(lapAverage);
    expect(event.getStat(DataPowerAvg.type)).toBe(eventAverage);
    expect(activity.powerCurve).toBe(curve);
    expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity)).toBe(cached);
    expect(activity.hasStaleCalculations()).toBe(false);
  }

  expect(()=>activity.editAndRecalculate(()=>{power.updateSample(0,500);activity.replaceStreamData(DataPower.type,[100]);throw new Error('second edit failed');})).toThrow('second edit failed');
  expectRestored();
  const bad=[1,2];Object.defineProperty(bad,1,{get(){throw new Error('copy failed');}});
  expect(()=>activity.replaceStreamData(DataPower.type,bad)).toThrow('copy failed');
  expectRestored();
  const original=ActivityUtilities.generateMissingStreamsAndStatsForActivity;
  const spy=jest.spyOn(ActivityUtilities,'generateMissingStreamsAndStatsForActivity').mockImplementation(value=>{original.call(ActivityUtilities,value);throw new Error('regeneration failed');});

  try {
    expect(()=>activity.editAndRecalculate(()=>power.updateSample(0,500))).toThrow('regeneration failed');
    expectRestored();
  } finally { spy.mockRestore(); }
});

it('restores earlier snapshots when a later recording snapshot fails before the edit and permits retry', () => {
  const { activity, power, lap, event } = workout(30);
  const heart = activity.getStream('Heart Rate');

  if (!(heart instanceof Stream)) throw new Error('Expected library recording');
  const grid = power.getData(), buckets = power.getSampledData({ resolution: 500 }), revision = power.getRecordingRevision();
  const average = activity.getStat(DataPowerAvg.type), lapAverage = lap.getStat(DataPowerAvg.type), parentAverage = event.getStat(DataPowerAvg.type);
  const before = activity.toJSON(), parent = event.toJSON(), failure = new Error('snapshot refused');
  const edit = jest.fn(() => power.updateSample(0, 0));
  expect(activity.getAllStreams().indexOf(power)).toBeLessThan(activity.getAllStreams().indexOf(heart));
  Object.defineProperty(heart, streamSnapshot, { configurable: true, value() { power.releaseCachedViews(); throw failure; } });
  const generation = jest.spyOn(ActivityUtilities, 'generateMissingStreamsAndStatsForActivity');

  try {
    let thrown: unknown;

    try { activity.editAndRecalculate(edit); } catch (error) { thrown = error; }

    expect(thrown).toBe(failure);
    expect(edit).not.toHaveBeenCalled();
    expect(generation).not.toHaveBeenCalled();
    expect(currentEdit()).toBeUndefined();
    expect(power.getData()).toBe(grid);
    expect(power.getSampledData({ resolution: 500 })).toBe(buckets);
    expect(power.getRecordingRevision()).toBe(revision);
    expect(activity.getStat(DataPowerAvg.type)).toBe(average);
    expect(lap.getStat(DataPowerAvg.type)).toBe(lapAverage);
    expect(event.getStat(DataPowerAvg.type)).toBe(parentAverage);
    expect(activity.toJSON()).toEqual(before);
    expect(event.toJSON()).toEqual(parent);

    Reflect.deleteProperty(heart, streamSnapshot);
    activity.editAndRecalculate(edit);
    expect(edit).toHaveBeenCalledTimes(1);
    expect(generation).toHaveBeenCalledTimes(1);
    expect(activity.getStat(DataPowerMin.type)?.getValue()).toBe(0);
    expect(EventImporterJSON.getActivityFromJSON(activity.toJSON()).getStat(DataPowerMin.type)?.getValue()).toBe(0);
  } finally { Reflect.deleteProperty(heart, streamSnapshot); generation.mockRestore(); }
});

it('rolls back activity and both parent results when the second parent regeneration fails and retries once', () => {
  const { activity, power, lap, event } = workout(30);
  const other = new Event('Second', activity.startDate, activity.endDate, FileType.FIT);
  other.addActivity(activity);
  EventUtilities.generateStatsForAll(other);
  const targets = [activity, lap, event, other];
  const references = targets.map(target => ({ stats: target.getStats(), average: target.getStat(DataPowerAvg.type), maximum: target.getStat(DataPowerMax.type) }));
  const grid = power.getData(), buckets = power.getSampledData({ resolution: 500 }), revision = power.getRecordingRevision();
  const curve = activity.powerCurve, firstCurve = event.powerCurve, secondCurve = other.powerCurve;
  const before = activity.toJSON(), firstBefore = event.toJSON(), secondBefore = other.toJSON();
  const failure = new Error('second parent regeneration refused'), original = EventUtilities.reGenerateStatsForEvent;
  let shouldFail = true, firstMaximum: number | undefined;

  const regenerate = jest.spyOn(EventUtilities, 'reGenerateStatsForEvent').mockImplementation(parent => {
    const result = original.call(EventUtilities, parent);

    if (parent === other && shouldFail) {
      firstMaximum = event.getStat<number>(DataPowerMax.type)?.getValue();
      throw failure;
    }

    return result;
  });

  const generation = jest.spyOn(ActivityUtilities, 'generateMissingStreamsAndStatsForActivity');
  const edit = () => { power.updateSample(0, 0); power.updateSample(1, 500); };

  try {
    let thrown: unknown;

    try { activity.editAndRecalculate(edit); } catch (error) { thrown = error; }

    expect(thrown).toBe(failure);
    expect(firstMaximum).toBe(500);
    expect(generation).toHaveBeenCalledTimes(1);
    expect(regenerate.mock.calls.map(([parent]) => parent)).toEqual([event, other]);
    expect(currentEdit()).toBeUndefined();
    expect(power.getData()).toBe(grid);
    expect(power.getSampledData({ resolution: 500 })).toBe(buckets);
    expect(power.getRecordingRevision()).toBe(revision);
    expect(activity.powerCurve).toBe(curve);
    expect(event.powerCurve).toBe(firstCurve);
    expect(other.powerCurve).toBe(secondCurve);
    targets.forEach((target, index) => {
      expect(target.getStats()).toBe(references[index].stats);
      expect(target.getStat(DataPowerAvg.type)).toBe(references[index].average);
      expect(target.getStat(DataPowerMax.type)).toBe(references[index].maximum);
    });
    expect(activity.toJSON()).toEqual(before);
    expect(event.toJSON()).toEqual(firstBefore);
    expect(other.toJSON()).toEqual(secondBefore);

    shouldFail = false;
    generation.mockClear();
    regenerate.mockClear();
    activity.editAndRecalculate(edit);
    expect(generation).toHaveBeenCalledTimes(1);
    expect(regenerate.mock.calls.map(([parent]) => parent)).toEqual([event, other]);
    targets.forEach(target => expect(target.getStat(DataPowerMax.type)?.getValue()).toBe(500));
    expect(activity.getStat(DataPowerMin.type)?.getValue()).toBe(0);
    expect(EventImporterJSON.getEventFromJSON(event.toJSON()).getFirstActivity().getStat(DataPowerMax.type)?.getValue()).toBe(500);
    expect(EventImporterJSON.getEventFromJSON(other.toJSON()).getStat(DataPowerMax.type)?.getValue()).toBe(500);
  } finally { regenerate.mockRestore(); generation.mockRestore(); }
});

it('keeps independently attached recordings and detached references independent',()=>{
  const {activity,power}=workout(30);
  const other=new Activity(new Date(0),new Date(30000),ActivityTypes.Cycling,new Creator('Other'));
  other.addStream(power);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(other);
  const owned=other.getStream(DataPower.type), otherAverage=other.getStat(DataPowerAvg.type);
  power.updateSample(0,300);
  expect(activity.hasStaleCalculations()).toBe(true);
  expect(other.hasStaleCalculations()).toBe(false);
  expect(other.getStat(DataPowerAvg.type)).toBe(otherAverage);
  expect(owned.getData()[0]).toBe(200);
  activity.removeStream(power);
  activity.recalculate();
  power.updateSample(0,400);
  expect(activity.hasStaleCalculations()).toBe(false);
  expect(other.hasStaleCalculations()).toBe(false);
});


it('refreshes calibrated power scoring and durability while preserving source calibration and explicit zero summaries', () => {
  const { activity, power } = workout();
  fileFunctionalThresholdPower.set(activity, 250);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
  const ftp = activity.getStat(DataFTP.type), priorScore = activity.getStat(DataTrainingStressScore.type);
  const priorEvidence = activity.getStat(DataDurabilityEvidence.type)?.getValue();
  const distance = new DataDistance(0);
  activity.addStat(distance);

  expect(ftp?.getValue()).toBe(250);
  expect(priorScore?.getValue()).toBeGreaterThan(0);
  power.replaceSamples(power.getSamples().map(sample => ({ ...sample, value: 300 })));
  expect(activity.getStat(DataTrainingStressScore.type)).toBeUndefined();
  expect(activity.getStat(DataDurabilityEvidence.type)).toBeUndefined();
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic.score).toBeNull();
  activity.recalculate();
  expect(activity.getStat(DataFTP.type)).toBe(ftp);
  expect(activity.getStat(DataDistance.type)).toBe(distance);
  expect(Number(activity.getStat(DataTrainingStressScore.type)?.getValue())).toBeGreaterThan(Number(priorScore?.getValue()));
  expect(activity.getStat(DataPowerIntensityFactor.type)?.getValue()).toBe(1.2);
  const factor = new DataPowerIntensityFactor(0.7);
  activity.addStat(factor);
  activity.recalculate();
  activity.recalculate();
  expect(activity.getStat(DataPowerIntensityFactor.type)).toBe(factor);
  expect(activity.getStat(DataDistance.type)).toBe(distance);
  expect(activity.getStat(DataDurabilityEvidence.type)?.getValue()).not.toEqual(priorEvidence);
});

it.each(['activity', 'event', 'legacy', 'legacy-event'])('rejects unfinished coordinated %s snapshots and preserves rollback', target => {
  const { activity, power, event } = workout(40), other = workout(40);
  const before = activity.toJSON(), parent = event.toJSON(), originalOther = other.activity.toJSON();
  const warning = jest.fn();

  const snapshot = () => {
    if (target === 'legacy') return activity.toJSON({ format: 'legacy', onWarning: warning });

    if (target === 'legacy-event') return event.toJSON({ format: 'legacy', onWarning: warning });

    return target === 'activity' ? activity.toJSON() : event.toJSON();
  };

  expect(() => activity.editAndRecalculate(() => {
    power.updateSample(0, 350);

    return snapshot();
  })).toThrow('Cannot serialize during an unfinished coordinated edit');
  expect(warning).not.toHaveBeenCalled();
  expect(activity.toJSON()).toEqual(before);
  expect(event.toJSON()).toEqual(parent);
  expect(activity.hasStaleCalculations()).toBe(false);

  const unrelated = activity.editAndRecalculate(() => {
    power.updateSample(0, 350);

    return other.activity.toJSON();
  });

  expect(unrelated).toEqual(originalOther);
  expect(other.activity.toJSON()).toEqual(originalOther);
  expect(activity.hasStaleCalculations()).toBe(false);
  expect(EventImporterJSON.getActivityFromJSON(activity.toJSON()).getStat(DataPowerMax.type)?.getValue()).toBe(350);
  expect(EventImporterJSON.getEventFromJSON(event.toJSON()).getFirstActivity().getStat(DataPowerMax.type)?.getValue()).toBe(350);
});

it('rolls back an edit that attempts to mutate a different activity and retains independent caller stats', () => {
  const { activity, power } = workout(40);
  const other = workout(40);
  const before = power.getData();
  const otherGrid = other.power.getData();
  const explicit = new DataPowerIntensityFactor(0.7);
  activity.addStat(explicit);
  expect(() => activity.editAndRecalculate(() => {
    power.updateSample(0, 350);
    other.activity.removeStream(other.power);
  })).toThrow('Cannot edit another activity');
  expect(power.getData()).toBe(before);
  expect(other.activity.getStream(DataPower.type)).toBe(other.power);
  expect(other.power.getData()).toBe(otherGrid);
  activity.editAndRecalculate(() => power.updateSample(0, 350));
  expect(activity.getStat(DataPowerIntensityFactor.type)).toBe(explicit);
});


it.each([false, true])('retains generated event ownership through successive edits of different metrics (overlap %s)', overlap => {
  const first = workout(60), second = workout(60, overlap ? 0 : 60000);
  const event = new Event('Two legs', new Date(0), second.activity.endDate, FileType.FIT);
  event.addActivities([first.activity, second.activity]);
  EventUtilities.generateStatsForAll(event);
  expect(event.getStat(DataPowerAvg.type)?.getValue()).toBe(200);
  expect(isGeneratedStat(event, DataPowerAvg.type)).toBe(true);
  const heart = first.activity.getStream('Heart Rate');

  first.activity.editAndRecalculate(() => heart.setData(Array(61).fill(150)));
  expect(event.getStat(DataPowerAvg.type)?.getValue()).toBe(200);
  first.activity.editAndRecalculate(() => first.power.replaceSamples(first.power.getSamples().map(sample => ({ ...sample, value: 300 }))));
  expect(event.getStat(DataPowerAvg.type)?.getValue()).toBe(overlap ? undefined : 250);
  expect(isGeneratedStat(event, DataPowerAvg.type)).toBe(!overlap);
  expect(first.activity.getStat(DataPowerAvg.type)?.getValue()).toBe(300);
  expect(second.activity.getStat(DataPowerAvg.type)?.getValue()).toBe(200);
  expect(event.powerCurve).toBe(event.getStat(DataPowerCurve.type));
  expect(event.powerCurve?.getValue()[0].power.getValue()).toBe(300);
  expect(event.hasStaleCalculations()).toBe(false);
});

it('restores decoded interval bounds on a failed and retried recording revision', () => {
  const start = new Date(0), end = new Date(3000);
  const activity = new Activity(start, end, ActivityTypes.Cycling, new Creator('Intervals'));
  const speed = new Stream(DataSpeed.type, [null, 10, null, 20], { direction: 'ending', durations: [null, 1, null, 2] });
  const lap = new Lap(start, end, 1, LapTypes.Manual);
  activity.addStream(speed);
  activity.addLap(lap);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
  const original = ActivityUtilities.generateMissingStreamsAndStatsForActivity;

  const generation = jest.spyOn(ActivityUtilities, 'generateMissingStreamsAndStatsForActivity').mockImplementation(value => {
    original.call(ActivityUtilities, value);
    throw new Error('late failure');
  });

  try {
    expect(() => activity.editAndRecalculate(() => speed.updateSample(1, null, 'invalid'))).toThrow('late failure');
  } finally { generation.mockRestore(); }

  activity.editAndRecalculate(() => speed.updateSample(1, 30));
  expect(activity.getStat(DataSpeedAvg.type)?.getValue()).toBeCloseTo(70 / 3);
  expect(lap.getStat(DataSpeedAvg.type)?.getValue()).toBeCloseTo(70 / 3);
});

it('regenerates distance-derived speed while independent GNSS distance remains available', () => {
  const activity = new Activity(new Date(0), new Date(3000), ActivityTypes.Cycling, new Creator('Distance'));
  const distance = new Stream(DataDistance.type, [0, 10, 20, 30]);
  activity.addStreams([new Stream(DataLatitudeDegrees.type, [1, 1.00001, 1.00002, 1.00003]), new Stream(DataLongitudeDegrees.type, [2, 2, 2, 2]), distance]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
  const gnss = activity.getStream('GNSS Distance');
  expect(activity.getStat(DataSpeedAvg.type)?.getValue()).toBe(10);
  activity.editAndRecalculate(() => distance.setData([0, 5, 10, 15]));
  expect(activity.getStream('GNSS Distance')).toBe(gnss);
  expect(activity.getStream(DataSpeed.type).getData()).toEqual([null, 5, 5, 5]);
  expect(activity.getStat(DataSpeedAvg.type)?.getValue()).toBe(5);
  const zero = new DataDistance(0), factor = new DataPowerIntensityFactor(0.7);
  activity.addStat(zero);
  activity.addStat(factor);
  activity.recalculate();
  activity.recalculate();
  expect(activity.getStat(DataDistance.type)).toBe(zero);
  expect(activity.getStat(DataPowerIntensityFactor.type)).toBe(factor);
});

it('preserves generated speed ownership and unrelated stream references during swim cadence normalization', () => {
  const start = new Date(0), end = new Date(3000);
  const activity = new Activity(start, end, ActivityTypes.OpenWaterSwimming, new Creator('Swim'));
  const distance = new Stream(DataDistance.type, [0, 3, 6, 9]);
  activity.addStreams([new Stream(DataLatitudeDegrees.type, [1, 1.00001, 1.00002, 1.00003]), new Stream(DataLongitudeDegrees.type, [2, 2, 2, 2]), distance]);
  const lap = new Lap(start, end, 1, LapTypes.Manual);
  activity.addLap(lap);
  const event = new Event('Swim', start, end, FileType.FIT);
  event.addActivity(activity);
  EventUtilities.generateStatsForAll(event);
  const speed = activity.getStream(DataSpeed.type), order = activity.getAllStreams();
  activity.editAndRecalculate(() => activity.addStream(new Stream('Cadence', [30, 30, 30, 30])));
  expect(activity.getStream(DataSpeed.type)).toBe(speed);

  for (const stream of order) expect(activity.getStream(stream.type)).toBe(stream);
  expect(activity.getStream('Stroke Rate').getData()).toEqual([30, 30, 30, 30]);
  activity.editAndRecalculate(() => distance.setData([0, 1, 2, 3]));

  for (const target of [activity, lap, event]) expect(target.getStat(DataSpeedAvg.type)?.getValue()).toBe(1);
  expect(activity.hasStaleCalculations()).toBe(false);
  expect(event.hasStaleCalculations()).toBe(false);
});

it('ends generated stream ownership when importer selection prunes it', () => {
  const activity = new Activity(new Date(0), new Date(3000), ActivityTypes.Cycling, new Creator('Distance'));
  const distance = new Stream(DataDistance.type, [0, 10, 20, 30]);
  activity.addStreams([new Stream(DataLatitudeDegrees.type, [1, 1.00001, 1.00002, 1.00003]), new Stream(DataLongitudeDegrees.type, [2, 2, 2, 2]), distance]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
  expect(activity.getStream(DataSpeed.type).getData()).toEqual([null, 10, 10, 10]);
  pruneActivityStreamsBySelection(activity, getStreamSelectionFromOptions(new ActivityParsingOptions({ streams: { includeTypes: [DataDistance.type] } })));
  expect(activity.getAllStreams()).toEqual([distance]);
  const replacement = new Stream(DataSpeed.type, [null, 3, 3, 3]);
  activity.addStream(replacement);
  activity.editAndRecalculate(() => distance.setData([0, 5, 10, 15]));
  expect(activity.getStream(DataSpeed.type)).toBe(replacement);
  expect(activity.getStat(DataSpeedAvg.type)?.getValue()).toBe(3);
});

it('rolls back first-generation batch membership when an independent clone fails', () => {
  class FailingClone extends Stream {
    override clone(): Stream { throw new Error('clone refused'); }
  }

  const source = new Activity(new Date(0), new Date(1000), ActivityTypes.Cycling, new Creator('Source'));
  const target = new Activity(new Date(0), new Date(1000), ActivityTypes.Cycling, new Creator('Target'));
  const occupied = new FailingClone('Heart Rate', [100]);
  const first = new Stream('Power', [200]);
  source.addStream(occupied);
  expect(() => target.addStreams([first, occupied])).toThrow('clone refused');
  expect(target.getAllStreams()).toEqual([]);
  expect(source.getStream('Heart Rate')).toBe(occupied);
  target.addStream(first);
  expect(target.getStream('Power')).toBe(first);
});

it('rejects recognizable async callbacks before invocation, and observes rejected returned promises', async () => {
  const { activity, power } = workout(30);
  const before = power.getData();
  let calls = 0;
  // Jest transpiles TypeScript async functions to ordinary functions. Exercise a native async callback as well.
  const callback = new Function('notify', 'return async function () { notify(); }')(() => { calls++; power.updateSample(0, 0); });

  expect(() => activity.editAndRecalculate(callback.bind(null))).toThrow('synchronous');
  expect(calls).toBe(0);
  expect(() => activity.editAndRecalculate(() => {
    power.updateSample(0, 0);
    activity.recalculate();
  })).toThrow('Nested coordinated edits');
  expect(power.getData()).toBe(before);
  expect(() => activity.editAndRecalculate(() => {
    power.updateSample(0, 0);

    return Promise.reject(new Error('callback rejection'));
  })).toThrow('synchronous');
  await Promise.resolve();
  expect(power.getData()).toBe(before);
  expect(activity.hasStaleCalculations()).toBe(false);
});


it('invalidates a previously evaluated score while leaving a new uncalculated recording ready for its first evaluation', () => {
  const activity = new Activity(new Date(0), new Date(60000), ActivityTypes.Cycling, new Creator('Score'));
  const power = new Stream(DataPower.type, Array(61).fill(200));
  activity.addStream(power);
  power.setDataAtIndex(0, 190);
  expect(activity.hasStaleCalculations()).toBe(false);
  ActivityUtilities.getTrainingStressScoreEvaluations(activity);
  power.setDataAtIndex(0, 180);
  expect(activity.hasStaleCalculations()).toBe(true);
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic.score).toBeNull();
  activity.recalculate();
  expect(activity.hasStaleCalculations()).toBe(false);
});


it('invalidates an independently evaluated result when replacing stream membership before full generation', () => {
  const activity = new Activity(new Date(0), new Date(60000), ActivityTypes.Cycling, new Creator('Precomputed'));
  activity.addStream(new Stream(DataPower.type, Array(61).fill(200)));
  fileFunctionalThresholdPower.set(activity, 250);
  ActivityUtilities.getTrainingStressScoreEvaluations(activity);
  expect(activity.getStat(DataPowerNormalized.type)?.getValue()).toBe(200);
  activity.removeStream(DataPower.type);
  activity.addStream(new Stream(DataPower.type, Array(61).fill(300)));
  expect(activity.hasStaleCalculations()).toBe(true);
  activity.recalculate();
  expect(activity.getStat(DataPowerAvg.type)?.getValue()).toBe(300);
  expect(activity.getStat(DataPowerNormalized.type)?.getValue()).toBe(300);
  expect(activity.getStat(DataPowerIntensityFactor.type)?.getValue()).toBe(1.2);
  expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBe(2.4);
});

it('rolls back explicit library-owned calculation instructions and held curve values', () => {
  const { activity, event, power } = workout(60);
  const start = activity.startDate, options = activity.parseOptions, curve = event.powerCurve;
  const events = activity.getAllEvents();
  const values = curve?.getValue();
  const point = values?.[0], originalWatts = point?.power.getValue();
  const priorOptions = options.tss?.overrides.functionalThresholdPower;
  expect(point).toBeDefined();
  expect(() => activity.editAndRecalculate(() => {
    power.updateSample(0, 350);
    start.setTime(100);

    if (options.tss) options.tss.overrides.functionalThresholdPower = 215;
    point?.power.setValue(12);
    throw new Error('restore instructions');
  })).toThrow('restore instructions');
  expect(activity.startDate).toBe(start);
  expect(+start).toBe(0);
  expect(activity.parseOptions).toBe(options);
  expect(options.tss?.overrides.functionalThresholdPower).toBe(priorOptions);
  expect(activity.getAllEvents()).toBe(events);
  expect(event.powerCurve).toBe(curve);
  expect(event.powerCurve?.getValue()).toBe(values);
  expect(point?.power.getValue()).toBe(originalWatts);
});


it('restores held mutable TSS and durability evidence after a late event recalculation failure', () => {
  const { activity, event, power } = workout(1201);
  const evaluation = ActivityUtilities.getTrainingStressScoreEvaluations(activity);
  const automatic = evaluation.automatic, reasons = automatic.reasons;
  const priorScore = automatic.score, priorReasons = reasons.slice();
  const durability = activity.getStat<DurabilityEvidenceValue>(DataDurabilityEvidence.type);
  const evidence = durability?.getValue();

  if (!evidence) throw new Error('Expected generated durability evidence');
  const eligibility = evidence.eligibility, priorCount = eligibility.validSampleCount;
  const eventAverage = event.getStat(DataPowerAvg.type);
  const regenerate = jest.spyOn(EventUtilities, 'reGenerateStatsForEvent').mockImplementation(() => { throw new Error('event calculation failed'); });

  try {
    expect(() => activity.editAndRecalculate(() => {
      power.updateSample(0, 300);
      automatic.score = 7;
      reasons.push('calculation-unavailable');
      eligibility.validSampleCount = 44;
    })).toThrow('event calculation failed');
    expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity)).toBe(evaluation);
    expect(evaluation.automatic).toBe(automatic);
    expect(automatic.score).toBe(priorScore);
    expect(automatic.reasons).toBe(reasons);
    expect(reasons).toEqual(priorReasons);
    expect(activity.getStat(DataDurabilityEvidence.type)).toBe(durability);
    expect(durability?.getValue()).toBe(evidence);
    expect(evidence.eligibility).toBe(eligibility);
    expect(eligibility.validSampleCount).toBe(priorCount);
    expect(event.getStat(DataPowerAvg.type)).toBe(eventAverage);
    expect(activity.hasStaleCalculations()).toBe(false);
  } finally { regenerate.mockRestore(); }
});


function burstWorkout() {
  const start = new Date(0), end = new Date(12000), activity = new Activity(start, end, ActivityTypes.Cycling, new Creator('Synthetic'));
  const watts = [...Array(8).fill(0), 800, 900, 950, 850, ...Array(36).fill(0)];
  const power = Stream.fromSamples(DataPower.type, watts.map((value, id) => ({ id, time: id * 250, value })));
  const lap = new Lap(start, end, 1, LapTypes.Manual), event = new Event('Synthetic', start, end, FileType.FIT);

  activity.addStream(power);
  activity.addLap(lap);
  event.addActivity(activity);
  EventUtilities.generateStatsForAll(event);

  return { activity, event, lap, power };
}

it('invalidates and regenerates the power curve, work, extrema and qualifying witness across timer-only edits', () => {
  const { activity, event, lap, power } = burstWorkout();
  const original = power.toJSON(), originalWitness = activity.getCalculationEvidence()?.powerCapacityWitness;

  expect(originalWitness?.curve[0]).toBe(875);
  expect(activity.getStat(DataPowerWork.type)?.getValue()).toBe(0.875);
  activity.setAllEvents([new DataStopEvent(2.25), new DataStartEvent(2.75)]);
  expect(activity.hasStaleCalculations()).toBe(true);
  expect(event.hasStaleCalculations()).toBe(true);
  expect(activity.powerCurve).toBeUndefined();
  expect(event.powerCurve).toBeUndefined();
  expect(lap.getStat(DataPowerMax.type)).toBeUndefined();
  expect(activity.getCalculationEvidence()?.powerCapacityWitness).toBeUndefined();
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(activity.toJSON())));

  reopened.recalculate!();
  expect(reopened.powerCurve?.getValue()[0].power.getValue()).toBe(212.5);
  activity.recalculate();
  expect(activity.powerCurve?.getValue()[0].power.getValue()).toBe(212.5);
  expect(event.powerCurve?.toJSON()).toEqual(activity.powerCurve?.toJSON());
  expect(event.powerCurve).not.toBe(activity.powerCurve);
  expect(ActivityUtilities.getPowerCoverage(activity).observedWorkKilojoules).toBe(0.4125);
  expect(activity.getStat(DataPowerWork.type)).toBeUndefined();
  expect(lap.getStat(DataPowerMax.type)?.getValue()).toBe(850);
  expect(activity.getCalculationEvidence()?.powerCapacityWitness).toBeUndefined();
  activity.editAndRecalculate(() => activity.setAllEvents([new DataStopEvent(9), new DataStartEvent(10)]));
  expect(activity.getCalculationEvidence()?.powerCapacityWitness?.curve[0]).toBe(875);
  activity.editAndRecalculate(() => activity.setAllEvents([]));
  expect(activity.getCalculationEvidence()?.powerCapacityWitness).toEqual(originalWitness);
  expect(activity.getStat(DataPowerWork.type)?.getValue()).toBe(0.875);
  expect(power.toJSON()).toEqual(original);
  expect(activity.hasStaleCalculations()).toBe(false);
  expect(event.hasStaleCalculations()).toBe(false);
});

it('invalidates timing-dependent generated results without a witness and preserves independent device fields', () => {
  const { activity, lap, event } = workout(60);
  const supplied = [new DataPowerAvg(220), new DataPowerWork(12.4), new DataPowerNormalized(230), new DataTimerTime(60), new DataTrainingStressScore(42)];

  fileFunctionalThresholdPower.set(activity, 250);
  supplied.forEach(stat => activity.addStat(stat));
  expect(activity.getCalculationEvidence()?.powerCapacityWitness).toBeUndefined();
  activity.addEvent(new DataStopEvent(20));
  activity.addEvent(new DataStartEvent(40));
  expect(activity.hasStaleCalculations()).toBe(true);
  expect(event.hasStaleCalculations()).toBe(true);
  expect(activity.getStat(DataPowerCurve.type)).toBeUndefined();
  expect(lap.getStat(DataPowerAvg.type)).toBeUndefined();
  supplied.forEach(stat => expect(activity.getStat(stat.getType())).toBe(stat));
  activity.recalculate();
  supplied.forEach(stat => expect(activity.getStat(stat.getType())).toBe(stat));
  expect(ActivityUtilities.getPowerCoverage(activity).coveredDurationSeconds).toBe(40);
  expect(activity.powerCurve?.getValue().some(point => point.duration.getValue() === 30)).toBe(false);
  expect(lap.getStat(DataPowerAvg.type)?.getValue()).toBe(200);
  expect(event.hasStaleCalculations()).toBe(false);
});

it('rolls back timer edits and recalculation failures with their original witness and parent results', () => {
  const { activity, event } = burstWorkout();
  const before = JSON.stringify(activity.toJSON()), parent = JSON.stringify(event.toJSON());
  const witness = activity.getCalculationEvidence()?.powerCapacityWitness;
  const curve = activity.powerCurve;

  expect(() => activity.editAndRecalculate(() => {
    activity.addEvent(new DataStopEvent(2.25));
    throw new Error('timer edit failed');
  })).toThrow('timer edit failed');
  expect(activity.getCalculationEvidence()?.powerCapacityWitness).toBe(witness);
  expect(activity.powerCurve).toBe(curve);
  expect(JSON.stringify(activity.toJSON())).toBe(before);
  expect(JSON.stringify(event.toJSON())).toBe(parent);
  const original = ActivityUtilities.generateMissingStreamsAndStatsForActivity;

  const spy = jest.spyOn(ActivityUtilities, 'generateMissingStreamsAndStatsForActivity').mockImplementation(value => {
    original.call(ActivityUtilities, value);
    throw new Error('regeneration failed');
  });

  try {
    expect(() => activity.editAndRecalculate(() => activity.setAllEvents([new DataStopEvent(2.25), new DataStartEvent(2.75)]))).toThrow('regeneration failed');
    expect(activity.getCalculationEvidence()?.powerCapacityWitness).toBe(witness);
    expect(activity.powerCurve).toBe(curve);
    expect(JSON.stringify(activity.toJSON())).toBe(before);
    expect(JSON.stringify(event.toJSON())).toBe(parent);
  } finally { spy.mockRestore(); }
});


it('clones an already recalculated timer timeline together with its generated curve and lap ownership', () => {
  const { activity, lap } = burstWorkout();
  const supplied = new DataPowerAvg(123);

  activity.addStat(supplied);
  activity.editAndRecalculate(() => activity.setAllEvents([new DataStopEvent(9), new DataStartEvent(10)]));
  const witness = activity.getCalculationEvidence()?.powerCapacityWitness;
  const source = activity.toJSON();
  const clone = activity.clone();
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(clone.toJSON())));

  expect(witness).toBeDefined();
  expect(isGeneratedStat(activity, DataPowerCurve.type)).toBe(true);
  expect(clone.getCalculationEvidence()?.powerCapacityWitness).toEqual(witness);
  expect(clone.powerCurve).toBe(clone.getStat(DataPowerCurve.type));
  expect(clone.getStat(DataPowerAvg.type)?.getValue()).toBe(123);
  expect(isGeneratedStat(clone, DataPowerAvg.type)).toBe(false);
  expect(isGeneratedStat(clone, DataPowerCurve.type)).toBe(true);
  expect(isGeneratedStat(clone.getLaps()[0], DataPowerMax.type)).toBe(isGeneratedStat(lap, DataPowerMax.type));
  expect(clone.toJSON()).toEqual(source);
  expect(restored.getCalculationEvidence!()?.powerCapacityWitness).toEqual(witness);
  expect(isGeneratedStat(restored, DataPowerCurve.type)).toBe(true);
  expect(clone.hasStaleCalculations()).toBe(false);
  expect(activity.toJSON()).toEqual(source);
});


it('detects an in-place timer edit from the independent pre-edit timeline', () => {
  const { activity, event, power } = workout(90);

  activity.editAndRecalculate(() => power.replaceSamples(power.getSamples().map(sample => ({ ...sample, value: sample.time >= 30000 && sample.time < 60000 ? 450 : 200 }))));
  activity.editAndRecalculate(() => activity.setAllEvents([new DataStopEvent(40), new DataStartEvent(59)]));
  expect(activity.powerCurve?.getValue()[0].power.getValue()).toBe(450);
  activity.editAndRecalculate(() => {
    activity.getStopEvents()[0].setValue(30);
    activity.getStartEvents()[0].setValue(60);
    activity.setAllEvents(activity.getAllEvents());
  });
  expect(activity.powerCurve?.getValue()[0].power.getValue()).toBe(200);
  expect(event.powerCurve?.toJSON()).toEqual(activity.powerCurve?.toJSON());
  expect(event.powerCurve).not.toBe(activity.powerCurve);
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(activity.toJSON())));

  expect(restored.powerCurve?.getValue()[0].power.getValue()).toBe(200);
  expect(activity.hasStaleCalculations()).toBe(false);
});

it('leaves ineffective timer markers alone in summary-only activities', () => {
  const { activity } = workout(90);
  const summary = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(activity.toJSON())), new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } }));

  const before = [summary.getStat(DataPowerWork.type), summary.getStat(DataPowerNormalized.type), summary.powerCurve,
    summary.getLaps()[0].getStat(DataPowerAvg.type)];

  expect(before.every(stat => stat !== undefined)).toBe(true);
  expect(summary.getAllStreams().some(stream => stream.type === DataPower.type)).toBe(false);
  summary.addEvent(new DataStartEvent(0));
  summary.addEvent(new DataStopEvent(100));
  expect(summary.hasStaleCalculations!()).toBe(false);
  summary.recalculate!();
  expect([summary.getStat(DataPowerWork.type), summary.getStat(DataPowerNormalized.type), summary.powerCurve,
    summary.getLaps()[0].getStat(DataPowerAvg.type)]).toEqual(before);
  summary.setAllEvents([new DataStartEvent(1), new DataStopEvent(100)]);
  expect(summary.hasStaleCalculations!()).toBe(false);
});

it('treats a same-time stop and restart as a real support split', () => {
  const { activity } = workout(90);

  expect(activity.powerCurve?.getValue().some(point => point.duration.getValue() === 60)).toBe(true);
  activity.editAndRecalculate(() => activity.setAllEvents([new DataStopEvent(45), new DataStartEvent(45)]));
  expect(activity.powerCurve?.getValue().some(point => point.duration.getValue() === 60)).toBe(false);
  expect(ActivityUtilities.getPowerCoverage(activity).coveredDurationSeconds).toBe(90);
});

it('restores activity, lap and event results when standalone timer insertion fails', () => {
  const { activity, event, lap } = burstWorkout();
  const before = JSON.stringify(activity.toJSON()), parent = JSON.stringify(event.toJSON());
  const witness = activity.getCalculationEvidence()?.powerCapacityWitness;
  const maximum = lap.getStat(DataPowerMax.type);

  Object.freeze(activity.getAllEvents());
  expect(() => activity.addEvent(new DataStopEvent(2.5))).toThrow();
  expect(JSON.stringify(activity.toJSON())).toBe(before);
  expect(JSON.stringify(event.toJSON())).toBe(parent);
  expect(activity.getCalculationEvidence()?.powerCapacityWitness).toBe(witness);
  expect(lap.getStat(DataPowerMax.type)).toBe(maximum);
  expect(activity.hasStaleCalculations()).toBe(false);
  expect(event.hasStaleCalculations()).toBe(false);
});


it('detaches incoming timer arrays and objects and refreshes an out-of-band edit on explicit recalculation', () => {
  const first = workout(90), second = workout(90);

  for (const { activity, power } of [first, second]) activity.editAndRecalculate(() => power.replaceSamples(power.getSamples().map(sample => ({ ...sample, value: sample.time >= 30000 && sample.time < 60000 ? 450 : 200 }))));
  const a = first.activity, b = second.activity;

  b.setAllEvents(a.getAllEvents()).recalculate();
  expect(b.getAllEvents()).not.toBe(a.getAllEvents());
  a.addEvent(new DataStopEvent(30)).recalculate();
  expect(b.getAllEvents()).toEqual([]);
  expect(b.powerCurve?.getValue()[0].power.getValue()).toBe(450);
  expect(b.getStat(DataPowerAvg.type)?.getValue()).toBeCloseTo(283.3333333333333);
  const precise = 40000.00000000001, stop = new DataStopEvent(precise / 1000);

  retainTimerTime(stop, precise);
  a.setAllEvents([stop, new DataStartEvent(59)]).recalculate();
  b.setAllEvents(a.getAllEvents()).recalculate();
  expect(a.getStopEvents()[0]).not.toBe(stop);
  expect(b.getStopEvents()[0]).not.toBe(a.getStopEvents()[0]);
  expect(timerEventTime(b.getStopEvents()[0], 0)).toBe(precise);
  a.getStopEvents()[0].setValue(30);
  a.getStartEvents()[0].setValue(60);
  a.recalculate();
  expect(a.powerCurve?.getValue()[0].power.getValue()).toBe(200);
  expect(first.event.powerCurve?.toJSON()).toEqual(a.powerCurve?.toJSON());
  expect(first.event.powerCurve).not.toBe(a.powerCurve);
  expect(b.powerCurve?.getValue()[0].power.getValue()).toBe(450);
  expect(timerEventTime(b.getStopEvents()[0], 0)).toBe(precise);
  expect(second.event.hasStaleCalculations()).toBe(false);
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(b.toJSON())));

  expect(restored.powerCurve?.getValue()[0].power.getValue()).toBe(450);
  expect(timerEventTime(restored.getStopEvents()[0], 0)).toBe(precise);
});

it('copies a precise timer object on each standalone addition', () => {
  const first = workout(90).activity, second = workout(90).activity;
  const precise = 30000.000000000004, stop = new DataStopEvent(precise / 1000);

  retainTimerTime(stop, precise);
  first.addEvent(stop);
  second.addEvent(stop);
  expect(first.getStopEvents()[0]).not.toBe(stop);
  expect(second.getStopEvents()[0]).not.toBe(first.getStopEvents()[0]);
  expect(timerEventTime(first.getStopEvents()[0], 0)).toBe(precise);
  expect(timerEventTime(second.getStopEvents()[0], 0)).toBe(precise);
  stop.setValue(50);
  first.editAndRecalculate(() => first.getStopEvents()[0].setValue(20));
  expect(timerEventTime(second.getStopEvents()[0], 0)).toBe(precise);
  second.recalculate();
  expect(timerEventTime(second.getStopEvents()[0], 0)).toBe(precise);
});


it('captures standalone generated power-score timing for later direct edits and native restoration', () => {
  const a = new Activity(new Date(0), new Date(180000), ActivityTypes.Cycling, new Creator('Synthetic'));
  const power = Stream.fromSamples(DataPower.type, Array.from({ length: 181 }, (_, id) => ({ id, time: id * 1000, value: id >= 60 && id < 90 ? 450 : 200 })));

  a.addStream(power);
  a.setAllEvents([new DataStopEvent(70), new DataStartEvent(89)]);
  fileFunctionalThresholdPower.set(a, 250);
  const first = ActivityUtilities.evaluateTrainingStressScore(a);

  expect(first.automatic.score).toBe(3.4);
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  fileFunctionalThresholdPower.set(restored, 250);

  for (const candidate of [a, restored]) {
    candidate.getStopEvents()[0].setValue(60);
    candidate.getStartEvents()[0].setValue(90);
    candidate.recalculate!();
    expect(candidate.getStat(DataPowerNormalized.type)?.getValue()).toBe(200);
    expect(candidate.getStat(DataPowerIntensityFactor.type)?.getValue()).toBe(0.8);
    expect(candidate.getStat(DataTrainingStressScore.type)?.getValue()).toBe(3.2);
  }
});

it('detects an out-of-band timer change before intermediate activity and event generation', () => {
  const { activity, event, power } = workout(90);

  activity.editAndRecalculate(() => power.replaceSamples(power.getSamples().map(sample => ({ ...sample, value: sample.time >= 30000 && sample.time < 60000 ? 450 : 200 }))));
  expect(activity.getStat(DataPowerWork.type)?.getValue()).toBe(25.5);
  activity.getAllEvents().push(new DataStopEvent(30), new DataStartEvent(60));
  EventUtilities.generateStatsForAll(event);
  expect(activity.powerCurve?.getValue()[0].power.getValue()).toBe(200);
  expect(activity.getStat(DataPowerWork.type)).toBeUndefined();
  expect(event.powerCurve?.toJSON()).toEqual(activity.powerCurve?.toJSON());
  expect(event.powerCurve).not.toBe(activity.powerCurve);
  activity.recalculate();
  expect(activity.powerCurve?.getValue()[0].power.getValue()).toBe(200);
  expect(ActivityUtilities.getPowerCoverage(activity).observedWorkKilojoules).toBe(12);
  expect(event.hasStaleCalculations()).toBe(false);
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(activity.toJSON())));

  expect(restored.powerCurve?.getValue()[0].power.getValue()).toBe(200);
});

it('rejects incompatible precise timer offsets on both setters without invalidating existing results', () => {
  const { activity, event } = workout(60);
  const sourceStop = new DataStopEvent(0), foreignResume = new DataStartEvent(0);

  retainTimerTime(sourceStop, 0.125);
  retainTimerTime(foreignResume, 60000.125);
  const before = JSON.stringify(activity.toJSON()), parent = JSON.stringify(event.toJSON());

  for (const timer of [sourceStop, foreignResume]) {
    expect(() => activity.addEvent(timer)).toThrow('Invalid native timer offset');
    expect(() => activity.setAllEvents([timer])).toThrow('Invalid native timer offset');
    expect(JSON.stringify(activity.toJSON())).toBe(before);
    expect(JSON.stringify(event.toJSON())).toBe(parent);
    expect(activity.hasStaleCalculations()).toBe(false);
  }
});

it.each(['push', 'splice', 'unshift', 'replace'] as const)('rolls back incompatible precise timer offsets inserted through held list %s', operation => {
  const { activity, event, lap } = workout(60);

  activity.setAllEvents([new DataStartEvent(0)]).recalculate();
  const held = activity.getAllEvents(), original = held[0];
  const curve = activity.powerCurve, maximum = lap.getStat(DataPowerMax.type);
  const inherited = new DataStopEvent(0), foreign = new DataStartEvent(60000.000000000095 / 1000);

  retainTimerTime(inherited, 0.125);
  retainTimerTime(foreign, 60000.000000000095);
  const before = JSON.stringify(activity.toJSON()), parent = JSON.stringify(event.toJSON());

  for (const invalid of [inherited, foreign]) {
    expect(() => activity.editAndRecalculate(() => {
      if (operation === 'push') held.push(invalid);
      else if (operation === 'splice') held.splice(0, 0, invalid);
      else if (operation === 'unshift') held.unshift(invalid);
      else held[0] = invalid;
    })).toThrow('Invalid native timer offset');
    expect(activity.getAllEvents()).toBe(held);
    expect(held).toEqual([original]);
    expect(held[0]).toBe(original);
    expect(activity.powerCurve).toBe(curve);
    expect(lap.getStat(DataPowerMax.type)).toBe(maximum);
    expect(JSON.stringify(activity.toJSON())).toBe(before);
    expect(JSON.stringify(event.toJSON())).toBe(parent);
    expect(activity.hasStaleCalculations()).toBe(false);
    expect(event.hasStaleCalculations()).toBe(false);
  }

  const stop = new DataStopEvent(30000.000000000073 / 1000);

  retainTimerTime(stop, 30000.000000000073);
  activity.editAndRecalculate(() => held.push(stop, new DataStartEvent(45), new DataStopEvent(90)));
  expect(timerEventTime(activity.getStopEvents()[0], 0)).toBe(30000.000000000073);
  expect(ActivityUtilities.getPowerCoverage(activity).coveredDurationSeconds).toBeCloseTo(45, 10);
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(activity.toJSON())));

  expect(timerEventTime(reopened.getStopEvents()[0], 0)).toBe(30000.000000000073);
  expect(ActivityUtilities.getPowerCoverage(reopened)).toEqual(ActivityUtilities.getPowerCoverage(activity));
});

it.each([
  ['relative', false], ['relative', true], ['absolute', false], ['absolute', true]
] as const)('refreshes generated parent timing after a %s whole transfer (streams=%s)', (alignment, streams) => {
  for (const moving of [75, 0, undefined]) {
    const target = new Activity(new Date(0), new Date(80000), ActivityTypes.Cycling, new Creator('Synthetic'));
    const offset = alignment === 'relative' ? 5000 : 0;
    const source = new Activity(new Date(offset), new Date(offset + 80000), ActivityTypes.Cycling, new Creator('Synthetic'));
    const event = new Event('Synthetic', target.startDate, target.endDate, FileType.FIT);

    for (const stat of [new DataDuration(60), new DataTimerTime(60), new DataElapsedTime(90), new DataMovingTime(60), new DataPause(30)]) target.addStat(stat);

    for (const stat of [new DataDuration(75), new DataTimerTime(75), new DataElapsedTime(80), new DataPause(5)]) source.addStat(stat);

    if (moving !== undefined) source.addStat(new DataMovingTime(moving));

    for (const activity of [target, source]) {
      activity.addEvent(new DataStartEvent(0));

      if (streams) activity.addStream(Stream.fromSamples(DataPower.type, Array.from({ length: 81 }, (_, index) => ({ time: index * 1000, value: 250 }))));
    }

    event.addActivity(target);
    EventUtilities.generateStatsForAll(event);
    expect(TIMING_STAT_TYPES.every(type => isGeneratedStat(event, type))).toBe(true);
    target.transferStreamsFrom(source, { alignment });
    const reopened = EventImporterJSON.getEventFromJSON(JSON.parse(JSON.stringify(event.toJSON())));

    expect(event.hasStaleCalculations()).toBe(false);

    for (const candidate of [event, reopened]) {
      expect(candidate.getStat(DataDuration.type)?.getValue()).toBe(75);
      expect(candidate.getStat(DataTimerTime.type)?.getValue()).toBe(75);
      expect(candidate.getStat(DataElapsedTime.type)?.getValue()).toBe(80);
      expect(candidate.getStat(DataPause.type)?.getValue()).toBe(5);
      expect(candidate.getStat(DataMovingTime.type)?.getValue()).toBe(moving);
    }

    const supplied = [new DataDuration(123), new DataTimerTime(124), new DataElapsedTime(125), new DataMovingTime(126), new DataPause(127)];

    for (const stat of supplied) event.addStat(stat);
    target.transferStreamsFrom(source, { alignment });
    expect(event.hasStaleCalculations()).toBe(false);

    for (const stat of supplied) {
      expect(event.getStat(stat.getType())).toBe(stat);
      expect(isGeneratedStat(event, stat.getType())).toBe(false);
    }
  }
});


it.each([3500, 15125])('recalculates generated elapsed-window timers without replacing reported time (%s ms)', length => {
  const make = (end: number, timer?: DataTimerTime, duration?: DataDuration) => {
    const activity = new Activity(new Date(0), new Date(end), ActivityTypes.Running, new Creator('Synthetic'));

    if (timer) activity.setTimer(timer);

    if (duration) activity.setDuration(duration);
    activity.addStream(Stream.fromSamples('Air Power', [2, 4, 8, 16, 32].map((value, index) => ({ time: index * 1000, value }))));
    activity.addStat(new DataTrainingStressScore(0));
    activity.recalculate();

    return activity;
  };

  for (const [timer, duration] of [[undefined, undefined], [new DataTimerTime(3), undefined], [undefined, new DataDuration(3)],
    [new DataTimerTime(3), new DataDuration(3)]] as const) {
    const activity = make(12000, timer, duration), fresh = make(length, timer, duration);
    const before = activity.toJSON();
    expect(() => activity.editAndRecalculate(() => {
      activity.endDate.setTime(length);
      throw new Error('abort');
    })).toThrow('abort');
    expect(activity.toJSON()).toEqual(before);
    activity.endDate.setTime(length);
    const pending = EventImporterJSON.getActivityFromJSON(activity.toJSON());

    if (!(pending instanceof Activity)) throw new Error('Expected native activity');
    pending.recalculate();
    activity.recalculate();

    for (const candidate of [pending, activity, activity.clone()]) {
      for (const type of [DataTimerTime.type, DataDuration.type]) {
        expect(candidate.getStat(type)?.getValue()).toBe(fresh.getStat(type)?.getValue());
        expect(isGeneratedStat(candidate, type)).toBe(isGeneratedStat(fresh, type));
      }

      expect(candidate.getStat(DataTrainingStressScore.type)?.getValue()).toBe(0);
      expect(isGeneratedStat(candidate, DataTrainingStressScore.type)).toBe(false);
    }

    if (timer) expect(activity.getTimer()).toBe(timer);

    if (duration) expect(activity.getDuration()).toBe(duration);
  }
});

it('keeps elapsed time and active time distinct on a changed recording clock', () => {
  const make = () => new Activity(new Date(0), new Date(12000), ActivityTypes.Running, new Creator('Synthetic'));
  const fallback = make();

  for (const stat of [new DataElapsedTime(12), new DataDuration(12), new DataTimerTime(12)]) addGeneratedStat(fallback, stat);
  fallback.recalculate();
  fallback.editAndRecalculate(() => { fallback.endDate = new Date(15125); });
  expect(fallback.getStat(DataElapsedTime.type)?.getValue()).toBe(15.125);
  expect(fallback.getTimer()?.getValue()).toBe(15.13);
  expect(fallback.getDuration()?.getValue()).toBe(15.125);
  fallback.setDuration(new DataDuration(3));
  fallback.removeStat(DataTimerTime.type);
  fallback.recalculate();
  fallback.editAndRecalculate(() => fallback.endDate.setTime(17725));
  expect(fallback.getDuration()?.getValue()).toBe(3);
  expect(fallback.getTimer()?.getValue()).toBe(3);
  expect(fallback.getStat(DataElapsedTime.type)?.getValue()).toBe(17.725);

  const paused = make();
  paused.setAllEvents([new DataStopEvent(0)]);
  setReconstructedTiming(paused, 0);
  addGeneratedStat(paused, new DataElapsedTime(12));
  paused.recalculate();
  paused.editAndRecalculate(() => paused.endDate.setTime(15125));
  expect(paused.getStat(DataElapsedTime.type)?.getValue()).toBe(15.125);
  expect(paused.getTimer()?.getValue()).toBe(0);
  expect(paused.getDuration()?.getValue()).toBe(0);
  expect(paused.getPause()?.getValue()).toBe(15.125);
});


function stoppedScoreActivity(suppliedTimer = false) {
  const options = new ActivityParsingOptions({ generateUnitStreams: false, tss: { overrides: { functionalThresholdPower: 250 } } });
  const activity = new Activity(new Date(0), new Date(90000), ActivityTypes.Cycling, new Creator('Synthetic'), options);
  activity.addStreams([new Stream(DataPower.type, Array(91).fill(250)), new Stream('Temperature', Array(91).fill(13))]);
  activity.addEvent(new DataStopEvent(85));

  if (suppliedTimer) activity.setTimer(new DataTimerTime(85));
  activity.recalculate();

  return activity;
}

it.each(['remove', 'replace'])('retires elapsed-dependent score after committing a paused endpoint change (%s)', action => {
  const activity = stoppedScoreActivity();
  const event = new Event('Synthetic', activity.startDate, activity.endDate, FileType.FIT);
  event.addActivity(activity);
  EventUtilities.reGenerateStatsForEvent(event);
  const normalized = activity.getStat(DataPowerNormalized.type);
  const evaluate = () => ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic;

  expect(evaluate().score).toBe(2.5);
  expect(event.getStat(DataTrainingStressScore.type)?.getValue()).toBe(2.5);
  activity.endDate.setTime(86000);
  expect(evaluate().score).toBeNull();

  if (action === 'remove') activity.removeStream('Temperature');
  else activity.getStream('Temperature').setData(Array(91).fill(14));
  expect(evaluate().score).toBeNull();
  expect(activity.getStat(DataTrainingStressScore.type)).toBeUndefined();
  expect(event.getStat(DataTrainingStressScore.type)).toBeUndefined();
  expect(activity.getStat(DataPowerNormalized.type)).toBe(normalized);
  activity.recalculate();
  expect(evaluate().score).toBe(2.4);
});

it('keeps elapsed-only retirement separate from supplied timer authority and imported zero', () => {
  const supplied = stoppedScoreActivity(true), own = stoppedScoreActivity();
  own.addStat(new DataTrainingStressScore(0));
  const event = new Event('Synthetic', own.startDate, own.endDate, FileType.FIT);
  event.addActivity(own);
  EventUtilities.reGenerateStatsForEvent(event);
  const eventScore = event.getStat(DataTrainingStressScore.type);

  expect(eventScore?.getValue()).toBe(0);

  for (const activity of [supplied, own]) {
    activity.endDate.setTime(86000);
    activity.removeStream('Temperature');
    const evaluation = ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic;

    expect(evaluation.score).toBe(activity === own ? 0 : 2.4);
    expect(evaluation.method).toBe(activity === own ? TrainingStressScoreMethod.IMPORTED : TrainingStressScoreMethod.POWER);
    activity.recalculate();
    expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBe(evaluation.score);
  }

  expect(event.getStat(DataTrainingStressScore.type)?.getValue()).toBe(0);
});

it('keeps the previous evaluation during undo and retires it independently of reattachment and selection', () => {
  const activity = stoppedScoreActivity(), previous = ActivityUtilities.getTrainingStressScoreEvaluations(activity);
  expect(() => activity.editAndRecalculate(() => {
    activity.endDate.setTime(86000);
    activity.removeStream('Temperature');
    throw new Error('rollback');
  })).toThrow('rollback');
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity)).toBe(previous);
  activity.addStat(new DataTrainingStressScore(previous.automatic.score!));
  ActivityUtilities.getTrainingStressScoreEvaluations(activity);
  activity.addStat(new DataTrainingStressScoreMethod(TrainingStressScoreMethod.POWER));
  const selected = EventImporterJSON.getActivityFromJSON(activity.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Temperature'] } }));

  selected.endDate.setTime(86000);
  selected.removeStream('Temperature');
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(selected).automatic.score).toBeNull();
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(selected.clone!()).automatic.score).toBeNull();
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(EventImporterJSON.getActivityFromJSON(selected.toJSON())).automatic.score).toBeNull();
});


it.each(['replacement', 'mutation', 'remove'])('holds actual scoring-duration changes across a %s and a native reopen', mode => {
  const activity = stoppedScoreActivity(true), initial = ActivityUtilities.getTrainingStressScoreEvaluations(activity);
  const original = activity.toJSON();
  expect(initial.automatic.score).toBe(2.4);
  expect(original.recording?.calculationState?.pendingScoringDuration).toBeUndefined();

  if (mode === 'replacement') activity.setTimer(new DataTimerTime(72));
  else if (mode === 'mutation') activity.getTimer()!.setValue(72);
  else activity.removeStat(DataTimerTime.type);
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic.score).toBeNull();
  const pending = activity.toJSON();
  expect(pending.recording?.calculationState).toMatchObject({ stale: true, pendingScoringDuration: { seconds: 85 } });

  const full = EventImporterJSON.getActivityFromJSON(pending, activity.parseOptions);
  const selected = EventImporterJSON.getActivityFromJSON(pending, new ActivityParsingOptions({ ...activity.parseOptions, streams: { includeTypes: ['Temperature'] } }));

  for (const candidate of [full, selected]) candidate.parseOptions = new ActivityParsingOptions({ ...candidate.parseOptions, tss: { overrides: { functionalThresholdPower: 250 } } });
  const clone = selected.clone!();

  for (const candidate of [full, selected, clone]) {
    expect(ActivityUtilities.getTrainingStressScoreEvaluations(candidate).automatic.score).toBeNull();
    const before = candidate.toJSON();
    candidate.setTimer(new DataTimerTime(85));
    expect(candidate.hasStaleCalculations!()).toBe(false);
    expect(candidate.toJSON().recording?.calculationState?.pendingScoringDuration).toBeUndefined();
    expect(ActivityUtilities.getTrainingStressScoreEvaluations(candidate).automatic.score).toBe(initial.automatic.score);
    expect(() => candidate.editAndRecalculate!(() => {
      candidate.getTimer()!.setValue(72);
      throw new Error('cancel');
    })).toThrow('cancel');
    expect(candidate.getTimer()?.getValue()).toBe(85);
    expect(ActivityUtilities.getTrainingStressScoreEvaluations(candidate).automatic.score).toBe(initial.automatic.score);
    expect(before.recording?.calculationState?.pendingScoringDuration?.seconds).toBe(85);
  }

  selected.setTimer(new DataTimerTime(72));
  selected.removeStream('Temperature');
  expect(selected.getStat(DataTrainingStressScore.type)).toBeUndefined();
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(selected).automatic.score).toBeNull();
});

it('separates formerly identical rounded scores and rejects malformed pending duration evidence', () => {
  const histories = [90, 89.95].map(seconds => {
    const activity = stoppedScoreActivity(true);
    activity.setTimer(new DataTimerTime(seconds));
    activity.recalculate();
    expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBe(2.5);
    activity.setTimer(new DataTimerTime(85));
    activity.setPause(new DataPause(5));

    return JSON.parse(JSON.stringify(activity.toJSON()));
  });

  expect(histories.map(wire => wire.recording.calculationState.pendingScoringDuration.seconds)).toEqual([90, 89.95]);
  expect(histories[0].stats).toEqual(histories[1].stats);

  for (const mutation of [
    (wire: typeof histories[0]) => { wire.recording.calculationState.pendingScoringDuration.seconds = 85; },
    (wire: typeof histories[0]) => { wire.recording.calculationState.pendingScoringDuration.nativeMs = 70000; },
    (wire: typeof histories[0]) => { wire.recording.calculationState.pendingScoringDuration = { seconds: 12, nativeMs: 12000 }; },
    (wire: typeof histories[0]) => { wire.recording.calculationState.stale = false; },
    (wire: typeof histories[0]) => { wire.recording.generatedStatTypes = wire.recording.generatedStatTypes.filter((type: string) => type !== DataTrainingStressScore.type); }
  ]) {
    const invalid = JSON.parse(JSON.stringify(histories[0]));
    mutation(invalid);
    expect(() => EventImporterJSON.getActivityFromJSON(invalid)).toThrow();
  }
});

it('retains the detached positive-duration HR score but retires other timing-dependent evaluations', () => {
  const activity = new Activity(new Date(0), new Date(90000), ActivityTypes.Running, new Creator('Synthetic'),
    new ActivityParsingOptions({ generateUnitStreams: false, tss: { overrides: { lactateThresholdHR: 160, metScore: 10 } } }));

  activity.addStreams([new Stream('Heart Rate', Array(91).fill(152)), new Stream('Temperature', Array(91).fill(13))]);
  activity.addEvent(new DataStopEvent(85));
  activity.recalculate();
  const prior = ActivityUtilities.getTrainingStressScoreEvaluations(activity);
  const selected = EventImporterJSON.getActivityFromJSON(activity.toJSON(), new ActivityParsingOptions({ ...activity.parseOptions, streams: { includeTypes: ['Temperature'] } }));
  selected.parseOptions = new ActivityParsingOptions({ ...selected.parseOptions, tss: { overrides: { lactateThresholdHR: 160, metScore: 10 } } });
  selected.setTimer(new DataTimerTime(72));
  selected.removeStream('Temperature');
  expect(selected.getStat(DataTrainingStressScore.type)?.getValue()).toBe(prior.automatic.score);
  selected.recalculate!();
  const current = ActivityUtilities.getTrainingStressScoreEvaluations(selected);
  expect(current.automatic.score).toBe(prior.automatic.score);
  expect(current.automatic.method).toBe(TrainingStressScoreMethod.HR);
  expect(prior.met.score).toBe(2.5);
  expect(current.met.score).toBe(2);
  expect(selected.toJSON().recording?.calculationState?.pendingScoringDuration).toBeUndefined();
});


it('withholds event copies of a calculated score while its duration edit is pending and restores them on undo', () => {
  const activity = stoppedScoreActivity(true), event = new Event('Synthetic', activity.startDate, activity.endDate, FileType.FIT);
  event.addActivity(activity);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataTrainingStressScore.type)?.getValue()).toBe(2.4);
  activity.setTimer(new DataTimerTime(72));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataTrainingStressScore.type)).toBeUndefined();
  expect(event.getStat(DataTrainingStressScoreMethod.type)).toBeUndefined();
  expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBe(2.4);
  activity.setTimer(new DataTimerTime(85));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataTrainingStressScore.type)?.getValue()).toBe(2.4);
  event.addStat(new DataTrainingStressScore(0));
  activity.setTimer(new DataTimerTime(70));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataTrainingStressScore.type)?.getValue()).toBe(0);
});


it.each([false, true])('keeps a reattached score pair pending across unrelated edits (intervening read %s)', interveningRead => {
  const activity = stoppedScoreActivity(true), initial = ActivityUtilities.getTrainingStressScoreEvaluations(activity);
  activity.addStat(new DataTrainingStressScore(initial.automatic.score!));

  if (interveningRead) ActivityUtilities.getTrainingStressScoreEvaluations(activity);

  activity.addStat(new DataTrainingStressScoreMethod(TrainingStressScoreMethod.POWER));
  const event = new Event('Synthetic', activity.startDate, activity.endDate, FileType.FIT);
  event.addActivity(activity);
  EventUtilities.reGenerateStatsForEvent(event);
  activity.setTimer(new DataTimerTime(72));
  activity.getStream('Temperature').setData(Array(91).fill(14));
  activity.removeStream('Temperature');
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic.score).toBeNull();
  expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBe(2.4);
  expect(activity.toJSON().recording?.calculationState?.pendingScoringDuration?.seconds).toBe(85);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataTrainingStressScore.type)).toBeUndefined();
  expect(event.getStat(DataTrainingStressScoreMethod.type)).toBeUndefined();

  for (const candidate of [activity.clone!(), EventImporterJSON.getActivityFromJSON(activity.toJSON(), activity.parseOptions),
    EventImporterJSON.getActivityFromJSON(activity.toJSON(), new ActivityParsingOptions({ ...activity.parseOptions, streams: { includeTypes: ['Temperature'] } }))]) {
    const parent = new Event('Synthetic', candidate.startDate, candidate.endDate, FileType.FIT);
    parent.addActivity(candidate);
    expect(candidate.toJSON().recording?.calculationState?.pendingScoringDuration?.seconds).toBe(85);
    expect(ActivityUtilities.getTrainingStressScoreEvaluations(candidate).automatic.score).toBeNull();
    EventUtilities.reGenerateStatsForEvent(parent);
    expect(parent.getStat(DataTrainingStressScore.type)).toBeUndefined();
    expect(() => candidate.editAndRecalculate!(() => {
      candidate.setTimer(new DataTimerTime(85));
      throw new Error('cancel');
    })).toThrow('cancel');
    expect(candidate.toJSON().recording?.calculationState?.pendingScoringDuration?.seconds).toBe(85);
  }

  activity.setTimer(new DataTimerTime(85));
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic.score).toBe(2.4);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataTrainingStressScore.type)?.getValue()).toBe(2.4);
  activity.setTimer(new DataTimerTime(72));
  activity.recalculate();
  EventUtilities.reGenerateStatsForEvent(event);
  expect(activity.toJSON().recording?.calculationState?.pendingScoringDuration).toBeUndefined();
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic.score).toBe(2);
  expect(event.getStat(DataTrainingStressScore.type)?.getValue()).toBe(2);
});

it.each([true, false])('keeps an unresolved score during committed clock changes (supplied timer %s)', suppliedTimer => {
  const activity = stoppedScoreActivity(suppliedTimer), initial = ActivityUtilities.getTrainingStressScoreEvaluations(activity);
  activity.addStat(new DataTrainingStressScore(initial.automatic.score!));
  activity.addStat(new DataTrainingStressScoreMethod(TrainingStressScoreMethod.POWER));
  const event = new Event('Synthetic', activity.startDate, activity.endDate, FileType.FIT);
  event.addActivity(activity);
  EventUtilities.reGenerateStatsForEvent(event);

  if (suppliedTimer) {
    activity.setTimer(new DataTimerTime(72));
    activity.getStopEvents()[0].setValue(72);
  } else activity.endDate.setTime(86000);
  activity.removeStream('Temperature');
  const expectedDuration = suppliedTimer ? 2 : 2.4;
  const pending = activity.toJSON();
  expect(pending.recording?.calculationState?.pendingScoringDuration?.seconds).toBe(suppliedTimer ? 85 : 90);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataTrainingStressScore.type)).toBeUndefined();
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic.score).toBeNull();
  const reopened = EventImporterJSON.getActivityFromJSON(pending, activity.parseOptions);
  reopened.parseOptions = new ActivityParsingOptions({ ...reopened.parseOptions, tss: { overrides: { functionalThresholdPower: 250 } } });
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(reopened).automatic.score).toBeNull();
  reopened.recalculate!();
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(reopened).automatic.score).toBe(expectedDuration);
  expect(reopened.toJSON().recording?.calculationState?.pendingScoringDuration).toBeUndefined();
});

it.each([false, true])('separates a standalone evaluation from a retained score after source edits (%s)', editSource => {
  const activity = stoppedScoreActivity(true), initial = ActivityUtilities.getTrainingStressScoreEvaluations(activity);
  activity.addStat(new DataTrainingStressScore(initial.automatic.score!));
  activity.addStat(new DataTrainingStressScoreMethod(TrainingStressScoreMethod.POWER));
  const event = new Event('Synthetic', activity.startDate, activity.endDate, FileType.FIT);
  event.addActivity(activity);
  EventUtilities.reGenerateStatsForEvent(event);
  activity.setTimer(new DataTimerTime(72));

  if (editSource) activity.getStream(DataPower.type).setData(Array(91).fill(300));
  const current = ActivityUtilities.evaluateTrainingStressScore(activity);

  expect(current.automatic.score).toBe(editSource ? 2.9 : 2);
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity)).toBe(current);
  expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBe(2.4);
  expect(activity.toJSON().recording?.calculationState?.pendingScoringDuration?.seconds).toBe(85);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataTrainingStressScore.type)).toBeUndefined();
  expect(event.getStat(DataTrainingStressScoreMethod.type)).toBeUndefined();

  const clone = activity.clone!();
  const restored = EventImporterJSON.getActivityFromJSON(activity.toJSON(), activity.parseOptions);
  const selected = EventImporterJSON.getActivityFromJSON(activity.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Temperature'] } }));

  expect(ActivityUtilities.getTrainingStressScoreEvaluations(clone).automatic.score).toBe(current.automatic.score);

  for (const candidate of [clone, restored, selected]) {
    const parent = new Event('Synthetic', candidate.startDate, candidate.endDate, FileType.FIT);
    parent.addActivity(candidate);
    EventUtilities.reGenerateStatsForEvent(parent);
    expect(parent.getStat(DataTrainingStressScore.type)).toBeUndefined();
    candidate.setTimer(new DataTimerTime(85));
    EventUtilities.reGenerateStatsForEvent(parent);
    expect(parent.getStat(DataTrainingStressScore.type)?.getValue()).toBe(editSource ? undefined : 2.4);
  }

  activity.recalculate();
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataTrainingStressScore.type)?.getValue()).toBe(current.automatic.score);
  expect(activity.toJSON().recording?.calculationState?.pendingScoringDuration).toBeUndefined();
});

it.each([false, true])('accepts a freshly evaluated exact score and method in either setter order (%s)', methodFirst => {
  const activity = stoppedScoreActivity(true), event = new Event('Synthetic', activity.startDate, activity.endDate, FileType.FIT);
  event.addActivity(activity);
  activity.setTimer(new DataTimerTime(72));
  const fresh = ActivityUtilities.evaluateTrainingStressScore(activity).automatic;
  expect(fresh.score).toBe(2);
  const score = new DataTrainingStressScore(fresh.score!), method = new DataTrainingStressScoreMethod(TrainingStressScoreMethod.POWER);
  activity.addStat(methodFirst ? method : score);
  ActivityUtilities.getTrainingStressScoreEvaluations(activity);
  activity.addStat(methodFirst ? score : method);
  expect(activity.toJSON().recording?.calculationState?.pendingScoringDuration).toBeUndefined();
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataTrainingStressScore.type)?.getValue()).toBe(2);
  const reopened = EventImporterJSON.getEventFromJSON(event.toJSON());
  EventUtilities.reGenerateStatsForEvent(reopened);
  expect(reopened.getStat(DataTrainingStressScore.type)?.getValue()).toBe(2);
  activity.removeStream('Temperature');
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataTrainingStressScore.type)?.getValue()).toBe(2);
});

it('cannot publish a legacy disposal evaluation as current after losing its original power input', () => {
  const activity = stoppedScoreActivity(true), old = ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic;
  activity.removeStream(DataPower.type);
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic.score).toBe(old.score);
  activity.addStat(new DataTrainingStressScore(old.score!));
  activity.addStat(new DataTrainingStressScoreMethod(TrainingStressScoreMethod.POWER));
  const event = new Event('Synthetic', activity.startDate, activity.endDate, FileType.FIT);
  event.addActivity(activity);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataTrainingStressScore.type)).toBeUndefined();
});

it('retires the reattached pace pair when the original exclusion policy changes', () => {
  const activity = new Activity(new Date(0), new Date(90000), ActivityTypes.Running, new Creator('Synthetic'),
    new ActivityParsingOptions({ generateUnitStreams: false, tss: { overrides: { functionalThresholdPace: 4 } } }));

  activity.addStat(new DataTimerTime(90));
  activity.addStream(Stream.fromSamples('Speed', Array.from({ length: 90 }, (_, index) => ({
    time: index * 1000, value: index >= 36 && index < 43 ? 12 : 4, evidence: { interval: { direction: 'starting', durationMs: 1000 } }
  }))));
  activity.recalculate();
  const prior = ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic;

  expect(prior.score).toBe(4.1);
  activity.addStat(new DataTrainingStressScore(prior.score!));
  activity.addStat(new DataTrainingStressScoreMethod(TrainingStressScoreMethod.PACE));
  const event = new Event('Synthetic', activity.startDate, activity.endDate, FileType.FIT);
  event.addActivity(activity);
  activity.setConfirmedPaceExclusions([{ start: 36000, end: 43000 }]);
  const fresh = ActivityUtilities.evaluateTrainingStressScore(activity).automatic;
  expect(fresh.score).toBe(2.5);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataTrainingStressScore.type)).toBeUndefined();
  const reopened = EventImporterJSON.getEventFromJSON(event.toJSON());
  EventUtilities.reGenerateStatsForEvent(reopened);
  expect(reopened.getStat(DataTrainingStressScore.type)).toBeUndefined();
  activity.recalculate();
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataTrainingStressScore.type)?.getValue()).toBe(2.5);
});

it.each([false, true])('retires a calculation if its original input changes between the two summary writes (method first %s)', methodFirst => {
  const activity = stoppedScoreActivity(true), initial = ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic;
  const score = new DataTrainingStressScore(initial.score!), method = new DataTrainingStressScoreMethod(TrainingStressScoreMethod.POWER);
  activity.addStat(methodFirst ? method : score);
  activity.removeStream(DataPower.type);
  const reopened = EventImporterJSON.getActivityFromJSON(activity.toJSON(), activity.parseOptions);

  for (const candidate of [activity, reopened, activity.clone()]) {
    candidate.addStat(methodFirst ? new DataTrainingStressScore(initial.score!) : new DataTrainingStressScoreMethod(TrainingStressScoreMethod.POWER));
    const event = new Event('Synthetic', candidate.startDate, candidate.endDate, FileType.FIT);
    event.addActivity(candidate);
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getStat(DataTrainingStressScore.type)).toBeUndefined();
    candidate.addStat(new DataTrainingStressScore(0));
    candidate.addStat(new DataTrainingStressScoreMethod(TrainingStressScoreMethod.IMPORTED));
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getStat(DataTrainingStressScore.type)?.getValue()).toBe(0);
  }
});

it.each([false, true])('retains the unresolved calculation duration through a save between score and method writes (before timing edit %s)', beforeTimingEdit => {
  let activity = stoppedScoreActivity(true);
  const initial = ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic;
  activity.addStat(new DataTrainingStressScore(initial.score!));

  if (beforeTimingEdit) {
    const interim = activity.toJSON();
    expect(interim.recording?.calculationState?.stale).toBe(false);
    expect(interim.recording?.calculationState?.pendingScoringDuration?.seconds).toBe(85);
    const loaded = EventImporterJSON.getActivityFromJSON(interim, activity.parseOptions);

    if (!(loaded instanceof Activity)) throw new Error('Expected native activity');
    activity = loaded;
  }

  activity.setTimer(new DataTimerTime(72));
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic.provenance).toBe('imported');
  const saved = activity.toJSON();
  expect(saved.recording?.calculationState?.pendingScoringDuration?.seconds).toBe(85);
  const reopened = EventImporterJSON.getActivityFromJSON(saved, activity.parseOptions);
  const event = new Event('Synthetic', reopened.startDate, reopened.endDate, FileType.FIT);
  event.addActivity(reopened);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataTrainingStressScore.type)?.getValue()).toBe(initial.score);
  reopened.addStat(new DataTrainingStressScoreMethod(TrainingStressScoreMethod.POWER));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataTrainingStressScore.type)).toBeUndefined();
  reopened.setTimer(new DataTimerTime(85));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataTrainingStressScore.type)?.getValue()).toBe(initial.score);
  activity.addStat(new DataTrainingStressScore(0));
  expect(activity.toJSON().recording?.calculationState?.pendingScoringDuration).toBeUndefined();
});

it.each(['score', 'method'] as const)('retains a fresh partial %s through selection, timer undo, and rollback', field => {
  const activity = stoppedScoreActivity(true);
  activity.removeStat(DataTrainingStressScore.type);
  const evaluated = ActivityUtilities.evaluateTrainingStressScore(activity).automatic;
  const score = () => new DataTrainingStressScore(evaluated.score!);
  const method = () => new DataTrainingStressScoreMethod(TrainingStressScoreMethod.POWER);
  activity.addStat(field === 'score' ? score() : method());
  const associated = activity.toJSON().recording?.calculationState?.pendingScoreAttachment;
  expect(associated).toEqual({ field, score: evaluated.score, method: 'POWER', seconds: 85 });
  expect(() => activity.editAndRecalculate(() => {
    activity.setTimer(new DataTimerTime(72));
    activity.removeStream(DataPower.type);
    throw new Error('rollback');
  })).toThrow('rollback');
  expect(activity.toJSON().recording?.calculationState?.pendingScoreAttachment).toEqual(associated);
  const options = new ActivityParsingOptions({ streams: { includeTypes: ['Temperature'] } });
  const selected = EventImporterJSON.getActivityFromJSON(activity.toJSON(), options);

  for (const candidate of [activity, activity.clone(), selected]) {
    candidate.setTimer(new DataTimerTime(72));
    candidate.removeStream('Temperature');
    const reopened = EventImporterJSON.getActivityFromJSON(candidate.toJSON(), options);
    const event = new Event('Synthetic', reopened.startDate, reopened.endDate, FileType.FIT);
    event.addActivity(reopened);
    reopened.addStat(field === 'score' ? method() : score());
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getStat(DataTrainingStressScore.type)).toBeUndefined();
    expect(reopened.toJSON().recording?.calculationState?.pendingScoreAttachment).toBeUndefined();
    expect(reopened.toJSON().recording?.calculationState?.pendingScoringDuration?.seconds).toBe(85);
    reopened.setTimer(new DataTimerTime(85));
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getStat(DataTrainingStressScore.type)?.getValue()).toBe(evaluated.score);
  }
});

it('retains a newly evaluated score independently of the earlier published pair', () => {
  const activity = stoppedScoreActivity(true);
  const earlier = activity.getStat(DataTrainingStressScore.type)?.getValue();
  activity.parseOptions = new ActivityParsingOptions({ generateUnitStreams: false, tss: { overrides: { functionalThresholdPower: 210 } } });
  const evaluated = ActivityUtilities.evaluateTrainingStressScore(activity).automatic;
  expect(evaluated.score).not.toBe(earlier);
  activity.addStat(new DataTrainingStressScore(evaluated.score!));
  const document = activity.toJSON();
  expect(document.recording?.calculationState?.pendingScoreAttachment).toEqual({ field: 'score', score: evaluated.score, method: 'POWER', seconds: 85 });
  const reopened = EventImporterJSON.getActivityFromJSON(document);
  reopened.setTimer(new DataTimerTime(89));
  reopened.addStat(new DataTrainingStressScoreMethod(TrainingStressScoreMethod.POWER));
  const event = new Event('Synthetic', reopened.startDate, reopened.endDate, FileType.FIT);
  event.addActivity(reopened);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataTrainingStressScore.type)).toBeUndefined();
  reopened.addStat(new DataTrainingStressScore(0));
  reopened.addStat(new DataTrainingStressScoreMethod(TrainingStressScoreMethod.IMPORTED));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataTrainingStressScore.type)?.getValue()).toBe(0);
  expect(reopened.toJSON().recording?.calculationState?.pendingScoreAttachment).toBeUndefined();
});

it.each(['score', 'method'] as const)('retires a fresh partial %s when a scoring input is withdrawn', field => {
  const activity = stoppedScoreActivity(true);
  activity.removeStat(DataTrainingStressScore.type);
  activity.parseOptions = new ActivityParsingOptions({ generateUnitStreams: false, tss: { overrides: { functionalThresholdPower: 210 } } });
  const evaluated = ActivityUtilities.evaluateTrainingStressScore(activity).automatic;
  const score = () => new DataTrainingStressScore(evaluated.score!);
  const method = () => new DataTrainingStressScoreMethod(TrainingStressScoreMethod.POWER);
  activity.addStat(field === 'score' ? score() : method());
  activity.removeStream(DataPower.type);
  const document = activity.toJSON();
  expect(document.recording?.calculationState?.pendingScoreAttachment).toBeUndefined();
  const reopened = EventImporterJSON.getActivityFromJSON(document);
  reopened.addStat(field === 'score' ? method() : score());
  const event = new Event('Synthetic', reopened.startDate, reopened.endDate, FileType.FIT);
  event.addActivity(reopened);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataTrainingStressScore.type)).toBeUndefined();
});

it('preserves the distinguishing evaluated counterpart of two otherwise identical method-only saves', () => {
  const make = (threshold: number) => {
    const activity = new Activity(new Date(0), new Date(90000), ActivityTypes.Running, new Creator('Synthetic'),
      new ActivityParsingOptions({ generateUnitStreams: false, tss: { overrides: { functionalThresholdPace: 4 } } }));

    activity.addStreams([new Stream('Speed', Array(91).fill(4)), new Stream('Temperature', Array(91).fill(13))]);
    activity.setTimer(new DataTimerTime(85));
    activity.addEvent(new DataStopEvent(85));
    activity.recalculate();
    activity.removeStat(DataTrainingStressScore.type);
    activity.parseOptions = new ActivityParsingOptions({ generateUnitStreams: false, tss: { overrides: { functionalThresholdPace: threshold } } });
    const value = ActivityUtilities.evaluateTrainingStressScore(activity).automatic.score!;
    activity.addStat(new DataTrainingStressScoreMethod(TrainingStressScoreMethod.PACE));

    return { document: activity.toJSON(), value };
  };

  const low = make(4), high = make(3.5);
  expect(low.value).not.toBe(high.value);

  const withoutAttachment = ({ document }: typeof low) => {
    const copy = JSON.parse(JSON.stringify(document));
    delete copy.recording.calculationState.pendingScoreAttachment;

    return copy;
  };

  expect(withoutAttachment(low)).toEqual(withoutAttachment(high));

  for (const { document, value } of [low, high]) {
    const reopened = EventImporterJSON.getActivityFromJSON(document);
    reopened.setTimer(new DataTimerTime(72));
    reopened.addStat(new DataTrainingStressScore(value));
    const event = new Event('Synthetic', reopened.startDate, reopened.endDate, FileType.FIT);
    event.addActivity(reopened);
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getStat(DataTrainingStressScore.type)).toBeUndefined();
    const malformed = JSON.parse(JSON.stringify(document));
    malformed.recording.calculationState.pendingScoreAttachment.field = 'score';
    expect(() => EventImporterJSON.getActivityFromJSON(malformed)).toThrow('Invalid native pending score attachment');
    malformed.recording.calculationState.pendingScoreAttachment.field = 'method';
    malformed.recording.calculationState.pendingScoreAttachment.method = 'IMPORTED';
    expect(() => EventImporterJSON.getActivityFromJSON(malformed)).toThrow('Invalid native pending score attachment');
  }
});

it('keeps the evaluated elapsed duration when a paused endpoint is committed between field writes', () => {
  const activity = stoppedScoreActivity();
  activity.removeStat(DataTrainingStressScore.type);
  const evaluated = ActivityUtilities.evaluateTrainingStressScore(activity).automatic;
  activity.addStat(new DataTrainingStressScoreMethod(TrainingStressScoreMethod.POWER));
  expect(activity.toJSON().recording?.calculationState?.pendingScoreAttachment).toMatchObject({ seconds: 90, nativeMs: 90000 });
  activity.endDate.setTime(86000);
  activity.removeStream('Temperature');
  const document = activity.toJSON();
  expect(document.recording?.calculationState?.pendingScoreAttachment?.seconds).toBe(90);
  expect(document.recording?.calculationState?.pendingScoreAttachment?.nativeMs).toBeUndefined();
  const reopened = EventImporterJSON.getActivityFromJSON(document);
  reopened.addStat(new DataTrainingStressScore(evaluated.score!));
  const event = new Event('Synthetic', reopened.startDate, reopened.endDate, FileType.FIT);
  event.addActivity(reopened);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataTrainingStressScore.type)).toBeUndefined();
});

it.each([85, 72])('reads a temporarily matching score without publishing its basis on timer %s', timer => {
  const activity = stoppedScoreActivity(true);
  const older = activity.getStat<number>(DataTrainingStressScore.type)!.getValue();
  activity.addStat(new DataTrainingStressScore(older));
  activity.addStat(new DataTrainingStressScoreMethod(TrainingStressScoreMethod.POWER));
  activity.setTimer(new DataTimerTime(72));
  const evaluated = ActivityUtilities.evaluateTrainingStressScore(activity).automatic;
  expect(evaluated.score).not.toBe(older);
  activity.addStat(new DataTrainingStressScoreMethod(TrainingStressScoreMethod.POWER));
  activity.setTimer(new DataTimerTime(timer));
  const score = activity.getStat<number>(DataTrainingStressScore.type)!;
  score.setValue(evaluated.score!);
  const before = activity.toJSON();
  const event = new Event('Synthetic', activity.startDate, activity.endDate, FileType.FIT);
  event.addActivity(activity);
  EventUtilities.reGenerateStatsForEvent(event);
  activity.hasStaleCalculations();
  ActivityUtilities.getTrainingStressScoreEvaluations(activity);
  expect(event.getStat(DataTrainingStressScore.type)?.getValue()).toBe(timer === 72 ? evaluated.score : undefined);
  const saved = activity.toJSON();
  expect(saved).toEqual(before);
  expect(saved.recording?.calculationState?.pendingScoreAttachment).toEqual({ field: 'method', score: evaluated.score, method: 'POWER', seconds: 72 });
  expect(saved.recording?.calculationState?.pendingScoringDuration?.seconds).toBe(timer === 72 ? 85 : undefined);
  const restored = EventImporterJSON.getActivityFromJSON(saved);
  const selected = EventImporterJSON.getActivityFromJSON(saved, new ActivityParsingOptions({ streams: { includeTypes: ['Temperature'] } }));

  for (const candidate of [activity, restored, selected, activity.clone()]) {
    candidate.getStat<number>(DataTrainingStressScore.type)!.setValue(older);
    const parent = new Event('Synthetic', candidate.startDate, candidate.endDate, FileType.FIT);
    parent.addActivity(candidate);
    EventUtilities.reGenerateStatsForEvent(parent);
    expect(parent.getStat(DataTrainingStressScore.type)?.getValue()).toBe(timer === 85 ? older : undefined);
    candidate.setTimer(new DataTimerTime(85));
    EventUtilities.reGenerateStatsForEvent(parent);
    expect(parent.getStat(DataTrainingStressScore.type)?.getValue()).toBe(older);
    candidate.setTimer(new DataTimerTime(72));
    candidate.addStat(new DataTrainingStressScore(evaluated.score!));
    EventUtilities.reGenerateStatsForEvent(parent);
    expect(parent.getStat(DataTrainingStressScore.type)?.getValue()).toBe(evaluated.score);
    expect(candidate.toJSON().recording?.calculationState?.pendingScoreAttachment).toBeUndefined();
  }
});

it.each(['score', 'method'] as const)('retires a reopened partial %s after an actual input edit even while its value is temporarily masked', field => {
  const activity = stoppedScoreActivity(true);
  activity.removeStat(DataTrainingStressScore.type);
  const evaluated = ActivityUtilities.evaluateTrainingStressScore(activity).automatic;
  const score = () => new DataTrainingStressScore(evaluated.score!);
  const method = () => new DataTrainingStressScoreMethod(TrainingStressScoreMethod.POWER);
  activity.addStat(field === 'score' ? score() : method());

  for (const rollback of [false, true]) {
    const reopened = EventImporterJSON.getActivityFromJSON(activity.toJSON());

    if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
    const first = reopened.getStat(field === 'score' ? DataTrainingStressScore.type : DataTrainingStressScoreMethod.type)!;
    const original = first.getValue();
    first.setValue(field === 'score' ? 88 : TrainingStressScoreMethod.IMPORTED);

    if (rollback) {
      expect(() => reopened.editAndRecalculate(() => {
        reopened.removeStream(DataPower.type);
        throw new Error('rollback');
      })).toThrow('rollback');
    } else reopened.removeStream(DataPower.type);
    first.setValue(original);
    reopened.addStat(field === 'score' ? method() : score());
    const event = new Event('Synthetic', reopened.startDate, reopened.endDate, FileType.FIT);
    event.addActivity(reopened);
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getStat(DataTrainingStressScore.type)?.getValue()).toBe(rollback ? evaluated.score : undefined);
    const saved = EventImporterJSON.getEventFromJSON(event.toJSON());
    EventUtilities.reGenerateStatsForEvent(saved);
    expect(saved.getStat(DataTrainingStressScore.type)?.getValue()).toBe(rollback ? evaluated.score : undefined);
  }
});


it.each([
  [TrainingStressScoreMethod.POWER, false], [TrainingStressScoreMethod.POWER, true],
  [TrainingStressScoreMethod.PACE, false], [TrainingStressScoreMethod.PACE, true]
] as const)('views a temporary imported %s score without replacing a fresh evaluation (timer changed between writes %s)', (method, timerChanged) => {
  const pace = method === TrainingStressScoreMethod.PACE;

  const activity = new Activity(new Date(0), new Date(90000), pace ? ActivityTypes.Running : ActivityTypes.Cycling, new Creator('Synthetic'),
    new ActivityParsingOptions({ generateUnitStreams: false, tss: { overrides: { functionalThresholdPower: 250, functionalThresholdPace: 4 } } }));

  activity.addStreams([new Stream(pace ? DataSpeed.type : DataPower.type, Array(91).fill(pace ? 4 : 250)), new Stream('Temperature', Array(91).fill(13))]);
  activity.addEvent(new DataStopEvent(85));
  activity.setTimer(new DataTimerTime(85));
  activity.recalculate();
  const previous = ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic;

  expect(previous).toMatchObject({ method, score: 2.4, provenance: 'calculated' });
  activity.addStat(new DataTrainingStressScore(previous.score!));
  activity.addStat(new DataTrainingStressScoreMethod(method));
  activity.setTimer(new DataTimerTime(72));
  const fresh = ActivityUtilities.evaluateTrainingStressScore(activity);
  expect(fresh.automatic).toMatchObject({ method, score: 2 });
  const label = activity.getStat(DataTrainingStressScoreMethod.type)!;
  label.setValue(TrainingStressScoreMethod.IMPORTED);
  const temporary = activity.toJSON();

  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic).toMatchObject({ method: TrainingStressScoreMethod.IMPORTED, score: previous.score, provenance: 'imported' });
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic.score).toBe(previous.score);
  expect(activity.toJSON()).toEqual(temporary);
  label.setValue(method);
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity)).toBe(fresh);
  activity.addStat(new DataTrainingStressScore(fresh.automatic.score!));

  if (timerChanged) activity.setTimer(new DataTimerTime(74));
  activity.addStat(new DataTrainingStressScoreMethod(method));
  const selected = EventImporterJSON.getActivityFromJSON(activity.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Temperature'] } }));

  for (const candidate of [activity, activity.clone(), EventImporterJSON.getActivityFromJSON(activity.toJSON()), selected]) {
    const event = new Event('Synthetic', candidate.startDate, candidate.endDate, FileType.FIT);
    event.addActivity(candidate);
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getStat(DataTrainingStressScore.type)?.getValue()).toBe(timerChanged ? undefined : fresh.automatic.score);
  }
});

it.each([false, true])('preserves true zero and legacy disposal after a temporary imported getter (%s reattached)', reattached => {
  const activity = stoppedScoreActivity(true);
  activity.editAndRecalculate(() => activity.getStream(DataPower.type).setData(Array(91).fill(0)));
  const prior = ActivityUtilities.getTrainingStressScoreEvaluations(activity);

  expect(prior.automatic).toMatchObject({ method: TrainingStressScoreMethod.POWER, score: 0 });

  if (reattached) {
    activity.addStat(new DataTrainingStressScore(0));
    activity.addStat(new DataTrainingStressScoreMethod(TrainingStressScoreMethod.POWER));
  }

  const temporary = activity.getStat(reattached ? DataTrainingStressScoreMethod.type : DataTrainingStressScore.type)!;
  const original = temporary.getValue();
  temporary.setValue(reattached ? TrainingStressScoreMethod.IMPORTED : 88);
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic).toMatchObject({ method: TrainingStressScoreMethod.IMPORTED, score: reattached ? 0 : 88 });
  temporary.setValue(original);
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity)).toBe(prior);
  expect(() => activity.editAndRecalculate(() => {
    activity.removeStream(DataPower.type);
    throw new Error('rollback');
  })).toThrow('rollback');
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity)).toBe(prior);
  activity.removeStream('Temperature');
  activity.removeStream(DataPower.type);
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic).toMatchObject({ method: TrainingStressScoreMethod.POWER, score: 0 });
  activity.recalculate();
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic.method).not.toBe(TrainingStressScoreMethod.POWER);
});

it('retires the prior calculated evaluation when an actual input changes during an imported-score view', () => {
  const activity = stoppedScoreActivity(true);
  const prior = ActivityUtilities.getTrainingStressScoreEvaluations(activity);
  activity.addStat(new DataTrainingStressScore(prior.automatic.score!));
  activity.addStat(new DataTrainingStressScoreMethod(TrainingStressScoreMethod.POWER));
  const label = activity.getStat(DataTrainingStressScoreMethod.type)!;
  label.setValue(TrainingStressScoreMethod.IMPORTED);
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic.provenance).toBe('imported');
  activity.getStream(DataPower.type).setData(Array(91).fill(300));
  label.setValue(TrainingStressScoreMethod.POWER);
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic.score).toBeNull();
  activity.recalculate();
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic.score).toBeGreaterThan(prior.automatic.score!);
});
