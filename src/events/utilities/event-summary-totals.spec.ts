import { Activity } from '../../activities/activity';
import { ActivityTypes } from '../../activities/activity.types';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { Creator } from '../../creators/creator';
import { DataAscent } from '../../data/data.ascent';
import { DataDescent } from '../../data/data.descent';
import { DataDistance } from '../../data/data.distance';
import { DataDuration } from '../../data/data.duration';
import { DataEnergy } from '../../data/data.energy';
import { DataHeartRateZoneThreeDuration } from '../../data/data.heart-rate-zone-three-duration';
import { DataPowerZoneOneDuration } from '../../data/data.power-zone-one-duration';
import { DataPowerZoneTwoDuration } from '../../data/data.power-zone-two-duration';
import { DataPowerZoneThreeDuration } from '../../data/data.power-zone-three-duration';
import { DataPowerZoneFourDuration } from '../../data/data.power-zone-four-duration';
import { DataPowerZoneFiveDuration } from '../../data/data.power-zone-five-duration';
import { DataPowerZoneSixDuration } from '../../data/data.power-zone-six-duration';
import { DataPowerZoneSevenDuration } from '../../data/data.power-zone-seven-duration';
import { DataSpeedZoneThreeDuration } from '../../data/data.speed-zone-three-duration';
import { DataStopEvent } from '../../data/data.stop-event';
import { DataTimerTime } from '../../data/data.timer-time';
import { addGeneratedStat, isGeneratedStat } from '../../stats/generated-stat-ownership';
import { Stream } from '../../streams/stream';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { FileType } from '../adapters/file-type.enum';
import { Event } from '../event';
import { ActivityUtilities } from './activity.utilities';
import { EventUtilities } from './event.utilities';

const zones = [DataPowerZoneOneDuration, DataPowerZoneTwoDuration, DataPowerZoneThreeDuration, DataPowerZoneFourDuration,
  DataPowerZoneFiveDuration, DataPowerZoneSixDuration, DataPowerZoneSevenDuration];

const totals = [DataDistance, DataEnergy, DataAscent, DataDescent, DataHeartRateZoneThreeDuration, DataSpeedZoneThreeDuration, ...zones];
const selection = new ActivityParsingOptions({ streams: { includeTypes: ['Temperature'] } });

function leg(start: number, end: number, values: readonly (number | undefined)[], type = ActivityTypes.Cycling, active = (end - start) / 1000) {
  const activity = new Activity(new Date(start), new Date(end), type, new Creator('Synthetic'));
  activity.addStat(new DataTimerTime(active));
  activity.addStat(new DataDuration(active));
  totals.forEach((Stat, index) => {
    const value = values[index];

    if (value !== undefined) activity.addStat(new Stat(value));
  });

  return activity;
}

it('withholds only potentially duplicated totals and keeps independent event authority on selection', () => {
  const first = leg(0, 10000, totals.map(() => 4));
  const second = leg(5000, 15000, totals.map((_, index) => index % 2 === 0 ? 2 : 0));
  const event = new Event('Synthetic', first.startDate, second.endDate, FileType.FIT);
  event.addActivities([second, first]);
  const independent = new DataDistance(0);
  event.addStat(independent);
  const expected = totals.map((_, index) => index === 0 ? 0 : index % 2 === 0 ? undefined : 4);
  const before = event.getActivities().map(activity => activity.toJSON());
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getDistance()).toBe(independent);

  for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON()),
    EventImporterJSON.getEventFromJSON(EventImporterJSON.getEventFromJSON(event.toJSON(), selection).toJSON(), selection)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(totals.map(Stat => candidate.getStat(Stat.type)?.getValue())).toEqual(expected);
    expect(totals.map(Stat => isGeneratedStat(candidate, Stat.type))).toEqual(expected.map((value, index) => index !== 0 && value !== undefined));
  }

  expect(event.getActivities().map(activity => activity.toJSON())).toEqual(before);
  const direct = ActivityUtilities.getSummaryStatsForActivities(event.getActivities());
  expect(direct.find(stat => stat.getType() === DataDistance.type)).toBeUndefined();
  event.removeStat(DataDistance.type);
  event.removeActivity(second);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getDistance()?.getValue()).toBe(4);
  event.addActivity(second);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getDistance()).toBeUndefined();
});

it('keeps contributions separated by an intervening zero or an established pause', () => {
  const first = leg(0, 12000, [4, 4], ActivityTypes.Cycling, 6);
  first.setAllEvents([new DataStopEvent(6)]);
  const middle = leg(4000, 8000, [0, 2]);
  const last = leg(6000, 12000, [5, 0]);
  const event = new Event('Synthetic', first.startDate, last.endDate, FileType.FIT);
  event.addActivities([last, middle, first]);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getDistance()?.getValue()).toBe(9);
  expect(event.getStat(DataEnergy.type)).toBeUndefined();
  const before = event.toJSON();
  expect(() => first.editAndRecalculate(() => {
    first.setAllEvents([new DataStopEvent(8)]);
    throw new Error('cancel');
  })).toThrow('cancel');
  expect(event.toJSON()).toEqual(before);
  first.setAllEvents([new DataStopEvent(8)]);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getDistance()).toBeUndefined();
});

it('does not use a pending shortened Date boundary to establish separation of retained totals', () => {
  const first = leg(0, 10000, [4, 4]);
  addGeneratedStat(first, new DataTimerTime(10));
  addGeneratedStat(first, new DataDuration(10));
  first.recalculate();
  const second = leg(5000, 15000, [5, 5]);
  const event = new Event('Synthetic', first.startDate, second.endDate, FileType.FIT);
  event.addActivities([first, second]);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getDistance()).toBeUndefined();
  first.endDate.setTime(5000);

  for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON(), selection)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getDistance()).toBeUndefined();
    expect(candidate.getStat(DataEnergy.type)).toBeUndefined();
  }

  first.recalculate();
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getDistance()?.getValue()).toBe(9);
  expect(event.getStat(DataEnergy.type)?.getValue()).toBe(9);
});

it('uses the existing independent sport and terrain eligibility in overlapping totals', () => {
  const riding = leg(0, 10000, totals.map(() => 4));
  const transition = leg(0, 10000, totals.map(() => 2), ActivityTypes.Transition);
  const dive = leg(0, 10000, totals.map(() => 2), ActivityTypes.ScubaDiving);
  const transitionEvent = new Event('Synthetic', riding.startDate, riding.endDate, FileType.FIT);
  transitionEvent.addActivities([riding, transition]);
  EventUtilities.reGenerateStatsForEvent(transitionEvent);
  expect(zones.map(Zone => transitionEvent.getStat(Zone.type)?.getValue())).toEqual(zones.map(() => 4));
  expect(transitionEvent.getStat(DataHeartRateZoneThreeDuration.type)).toBeUndefined();
  const terrainEvent = new Event('Synthetic', riding.startDate, riding.endDate, FileType.FIT);
  terrainEvent.addActivities([riding.clone(), dive]);
  EventUtilities.reGenerateStatsForEvent(terrainEvent);
  expect(terrainEvent.getStat(DataAscent.type)?.getValue()).toBe(4);
  expect(terrainEvent.getStat(DataDescent.type)?.getValue()).toBe(4);
  expect(terrainEvent.getDistance()).toBeUndefined();
});


it.each([false, true])('uses positive Date windows even when timer and source streams are absent (original stream %s)', recorded => {
  const event = new Event('Synthetic', new Date(0), new Date(1000), FileType.FIT);

  for (const [index, distance] of [6, 7].entries()) {
    const activity = new Activity(new Date(0), new Date(1000), ActivityTypes.Cycling, new Creator('Synthetic'));
    activity.addStat(new DataDistance(distance));
    activity.addStat(new DataPowerZoneThreeDuration((index + 1) / 10));

    if (recorded) activity.addStream(Stream.fromSamples('Speed', [{ time: 100, value: 2 }, { time: 500, value: 3 }]));
    event.addActivity(activity);
  }

  EventUtilities.reGenerateStatsForEvent(event);
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
  const reopened = EventImporterJSON.getEventFromJSON(selected.toJSON());

  for (const candidate of [event, selected, reopened]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getDistance()).toBeUndefined();
    expect(candidate.getStat(DataPowerZoneThreeDuration.type)).toBeUndefined();
    const direct = ActivityUtilities.getSummaryStatsForActivities(candidate.getActivities());

    expect(direct.find(stat => stat.getType() === DataDistance.type)).toBeUndefined();
    expect(direct.find(stat => stat.getType() === DataPowerZoneThreeDuration.type)).toBeUndefined();
    expect(ActivityUtilities.getIntensityZonesStatsAggregated(candidate.getActivities()).find(stat => stat.getType() === DataPowerZoneThreeDuration.type)?.getValue()).toBe(0.1 + 0.2);
  }
});

it.each([5000, 10000])('keeps the separate valid pair decision in the presence of an unrelated unplaced leg (%s)', offset => {
  const first = leg(0, 10000, totals.map(() => 4));
  const second = leg(offset, offset + 10000, totals.map(() => 2));
  const invalid = leg(20000, 30000, totals.map(() => 0));
  invalid.endDate.setTime(1);
  const event = new Event('Synthetic', new Date(0), new Date(30000), FileType.FIT);
  event.addActivities([invalid, first, second]);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(totals.map(Stat => event.getStat(Stat.type)?.getValue())).toEqual(totals.map(() => offset === 5000 ? undefined : 6));
  expect(event.getTimer()).toBeUndefined();
});

it('moves a leg to its new schedule when its relative support is unchanged', () => {
  const first = leg(0, 10000, [4, 4]);
  addGeneratedStat(first, new DataTimerTime(10));
  addGeneratedStat(first, new DataDuration(10));
  first.recalculate();
  const second = leg(5000, 15000, [5, 5]);
  const event = new Event('Synthetic', first.startDate, second.endDate, FileType.FIT);
  event.addActivities([first, second]);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getDistance()).toBeUndefined();
  first.startDate.setTime(30000);
  first.endDate.setTime(40000);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getDistance()?.getValue()).toBe(9);
  const reopened = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
  EventUtilities.reGenerateStatsForEvent(reopened);
  expect(reopened.getDistance()?.getValue()).toBe(9);
  first.recalculate();
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getDistance()?.getValue()).toBe(9);
});
