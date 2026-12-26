import { Activity } from '../../activities/activity';
import { ActivityTypes } from '../../activities/activity.types';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { Creator } from '../../creators/creator';
import { DataCadenceAvg } from '../../data/data.cadence-avg';
import { DataDistance } from '../../data/data.distance';
import { DataDuration } from '../../data/data.duration';
import { DataHeartRateAvg } from '../../data/data.heart-rate-avg';
import { DataHeartRateMax } from '../../data/data.heart-rate-max';
import { DataRecoveryTime } from '../../data/data.recovery-time';
import { DataPower } from '../../data/data.power';
import { DataPowerCurve } from '../../data/data.power-curve';
import { DataStrokeRateAvg } from '../../data/data.stroke-rate-avg';
import { DataTimerTime } from '../../data/data.timer-time';
import { DataTrainingStressScore } from '../../data/data.training-stress-score';
import { isGeneratedStat } from '../../stats/generated-stat-ownership';
import { Event } from '../event';
import { FileType } from '../adapters/file-type.enum';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { EventUtilities } from './event.utilities';

function workout(legs: number, sport = ActivityTypes.Cycling) {
  const event = new Event('Synthetic', new Date(0), new Date(legs * 60000), FileType.FIT);

  for (let index = legs - 1; index >= 0; index--) {
    const activity = new Activity(new Date(index * 60000), new Date((index + 1) * 60000), sport, new Creator('Test'));
    [new DataDuration(60), new DataTimerTime(60), new DataDistance(100), new DataHeartRateAvg(130),
      new DataHeartRateMax(180), new DataRecoveryTime(60 - index), new DataTrainingStressScore(7)].forEach(stat => activity.addStat(stat));
    event.addActivity(activity);
  }

  return event;
}

it.each([1, 2])('regenerates only generated fields across both entry points and native selection (legs=%s)', legs => {
  const event = workout(legs);
  EventUtilities.reGenerateStatsForEvent(event);
  const distance = new DataDistance(event.getDistance().getValue()), heart = new DataHeartRateMax(0);
  event.setDistance(distance);
  event.addStat(heart);
  const score = new DataTrainingStressScore(0);
  event.addStat(score);

  const options = new ActivityParsingOptions({ streams: { includeTypes: [DataDistance.type] } });

  for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON()), EventImporterJSON.getEventFromJSON(event.toJSON(), options)]) {
    const preserved = [DataDistance.type, DataHeartRateMax.type, DataTrainingStressScore.type].map(type => candidate.getStat(type)!);
    const last = candidate.getLastActivity();
    last.setDistance(new DataDistance(250));
    last.addStat(new DataHeartRateMax(190));
    candidate.getActivities().forEach(activity => activity.addStat(new DataHeartRateAvg(150)));
    last.addStat(new DataRecoveryTime(30));

    for (const regenerate of [() => EventUtilities.reGenerateStatsForEvent(candidate), () => EventUtilities.generateStatsForAll(candidate)]) {
      regenerate();

      for (const stat of preserved) {
        expect(candidate.getStat(stat.getType())).toBe(stat);
        expect(isGeneratedStat(candidate, stat.getType())).toBe(false);
      }

      expect(candidate.getStat(DataHeartRateAvg.type)?.getValue()).toBe(150);
      expect(isGeneratedStat(candidate, DataHeartRateAvg.type)).toBe(true);
      expect(candidate.getStat(DataRecoveryTime.type)?.getValue()).toBe(30);
      expect(isGeneratedStat(candidate, DataRecoveryTime.type)).toBe(true);
    }

    candidate.removeStat(DataDistance.type);
    candidate.removeStat(DataHeartRateMax.type);
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getDistance().getValue()).toBe(legs === 1 ? 250 : 350);
    expect(candidate.getStat(DataHeartRateMax.type)?.getValue()).toBe(190);
    expect(isGeneratedStat(candidate, DataDistance.type)).toBe(true);
    expect(isGeneratedStat(candidate, DataHeartRateMax.type)).toBe(true);
  }
});

it('withdraws an unsupported generated clock while protecting a supplied sibling and refreshing child edits', () => {
  const event = workout(2);
  EventUtilities.reGenerateStatsForEvent(event);
  const authority = new DataDistance(0);
  event.setDistance(authority);
  const first = event.getFirstActivity(), last = event.getLastActivity();
  first.removeStat(DataTimerTime.type);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataTimerTime.type)).toBeUndefined();
  expect(event.getDistance()).toBe(authority);
  expect(isGeneratedStat(event, DataDistance.type)).toBe(false);

  if (!(last instanceof Activity)) throw new Error('Expected native activity');
  last.editAndRecalculate(() => last.addStat(new DataRecoveryTime(20)));
  expect(event.getStat(DataRecoveryTime.type)?.getValue()).toBe(20);
  expect(isGeneratedStat(event, DataRecoveryTime.type)).toBe(true);
  expect(event.getDistance()).toBe(authority);
});

it('preserves canonicalized supplied rate authority and a missing sibling on a swimming event', () => {
  const event = workout(1, ActivityTypes.Swimming);
  event.addStat(new DataCadenceAvg(0));
  event.getFirstActivity().addStat(new DataStrokeRateAvg(36));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataCadenceAvg.type)).toBeUndefined();
  expect(event.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(0);
  expect(isGeneratedStat(event, DataStrokeRateAvg.type)).toBe(false);
  const restored = EventImporterJSON.getEventFromJSON(event.toJSON());
  EventUtilities.reGenerateStatsForEvent(restored);
  expect(restored.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(0);
  expect(isGeneratedStat(restored, DataStrokeRateAvg.type)).toBe(false);
});

it('preserves the independent curve and refreshes the shared property after explicit withdrawal', () => {
  const event = workout(2);
  const curve = new DataPowerCurve([{ duration: new DataDuration(10), power: new DataPower(300) }]);
  event.getLastActivity().addStat(curve);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.powerCurve).toBe(event.getStat(DataPowerCurve.type));
  const supplied = new DataPowerCurve([{ duration: new DataDuration(10), power: new DataPower(350) }]);
  event.addStat(supplied);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.powerCurve).toBe(supplied);
  expect(event.getStat(DataPowerCurve.type)).toBe(supplied);
  expect(isGeneratedStat(event, DataPowerCurve.type)).toBe(false);
  event.removeStat(DataPowerCurve.type);
  expect(event.powerCurve).toBeUndefined();
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.powerCurve).toBe(event.getStat(DataPowerCurve.type));
  expect(event.powerCurve?.getValue()[0].power.getValue()).toBe(300);
  expect(isGeneratedStat(event, DataPowerCurve.type)).toBe(true);
});

it('preserves historical event fields whose generated provenance was not stored', () => {
  const event = workout(2);
  EventUtilities.reGenerateStatsForEvent(event);
  const wire = event.toJSON();
  delete wire.generatedStatTypes;
  const historical = EventImporterJSON.getEventFromJSON(wire);
  historical.getLastActivity().setDistance(new DataDistance(250));
  EventUtilities.reGenerateStatsForEvent(historical);
  expect(historical.getDistance().getValue()).toBe(200);
  expect(isGeneratedStat(historical, DataDistance.type)).toBe(false);
  historical.removeStat(DataDistance.type);
  EventUtilities.reGenerateStatsForEvent(historical);
  expect(historical.getDistance().getValue()).toBe(350);
  expect(isGeneratedStat(historical, DataDistance.type)).toBe(true);
});
