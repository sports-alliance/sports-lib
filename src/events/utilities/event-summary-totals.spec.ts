import { Activity } from '../../activities/activity';
import { ActivityTypes } from '../../activities/activity.types';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { Creator } from '../../creators/creator';
import { DataAscent } from '../../data/data.ascent';
import { DataDescent } from '../../data/data.descent';
import { DataDistance, DataDistanceMiles } from '../../data/data.distance';
import { DataGNSSDistance } from '../../data/data.gnss-distance';
import { DataGNSSDistanceMiles } from '../../data/data.gnss-distance-miles';
import { DataDuration } from '../../data/data.duration';
import { DataElapsedTime } from '../../data/data.elapsed-time';
import { DataEnergy } from '../../data/data.energy';
import { DataMovingTime } from '../../data/data.moving-time';
import { DataPause } from '../../data/data.pause';
import { DataStartEvent } from '../../data/data.start-event';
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
import { Lap } from '../../laps/lap';
import { LapTypes } from '../../laps/lap.types';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { FileType } from '../adapters/file-type.enum';
import { Event } from '../event';
import { ActivityUtilities } from './activity.utilities';
import { EventUtilities } from './event.utilities';
import { summaryUnitConversion } from '../../activities/activity-movement-families';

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

it.each(['same', 'touching', 'connected'])('combines 512 %s leg schedules without materializing pairs', schedule => {
  const count = 512;

  const activities = Array.from({ length: count }, (_, index) => {
    const start = index * (schedule === 'same' ? 0 : schedule === 'touching' ? 1000 : 999);
    const activity = new Activity(new Date(start), new Date(start + 1000), ActivityTypes.Cycling, new Creator('Synthetic'));
    activity.addStat(new DataEnergy(10));
    activity.addStat(new DataAscent(index === count - 1 ? 2 : 0));

    return activity;
  });

  const summary = ActivityUtilities.getSummaryStatsForActivities(activities);
  const read = (type: string) => summary.find(stat => stat.getType() === type)?.getValue();

  expect(read(DataEnergy.type)).toBe(schedule === 'touching' ? count * 10 : undefined);
  expect(read(DataAscent.type)).toBe(2);
  expect(activities.every(activity => activity.getStat(DataEnergy.type)?.getValue() === 10)).toBe(true);
});

it.each(['absent', 'elapsed', 'active', 'conflicting', 'independent-elapsed-timer'])('uses a located stop with %s scalar timing when generating totals', timing => {
  const first = new Activity(new Date(0), new Date(10000), ActivityTypes.Cycling, new Creator('Synthetic'));
  first.setAllEvents([new DataStopEvent(5)]);
  first.addStat(new DataEnergy(1));
  first.addStat(new DataDistance(4));

  if (timing === 'elapsed') first.addStat(new DataDuration(10));

  if (timing === 'active' || timing === 'conflicting' || timing === 'independent-elapsed-timer') first.addStat(new DataTimerTime(timing === 'active' ? 5 : timing === 'conflicting' ? 8 : 10));

  for (const offset of [4999, 5000, 5001, 10000]) {
    const second = leg(offset, offset + 10000, [5, 2]);
    const event = new Event('Synthetic', first.startDate, second.endDate, FileType.FIT);
    event.addActivities([first.clone(), second]);
    const separate = offset >= 10000 || offset >= 5000 && timing !== 'conflicting' && timing !== 'independent-elapsed-timer';

    for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON(), selection)]) {
      EventUtilities.reGenerateStatsForEvent(candidate);
      expect(candidate.getDistance()?.getValue()).toBe(separate ? 9 : undefined);
      expect(candidate.getStat(DataEnergy.type)?.getValue()).toBe(separate ? 3 : undefined);
    }
  }
});

it.each([[[6000, 6000]], [[5999, 6000]], [[6000, 5999]]])('keeps an unaffected stop when another leg changes from prior to current schedule %p', ([prior, current]) => {
  for (const duration of [undefined, 10, 6]) {
    const first = new Activity(new Date(0), new Date(10000), ActivityTypes.Cycling, new Creator('Synthetic'));
    first.setAllEvents([new DataStopEvent(6)]);
    first.addStat(new DataEnergy(1));

    if (duration !== undefined) first.addStat(new DataDuration(duration));
    first.recalculate();

    const second = leg(prior, 12000, [5, 2]);
    second.recalculate();
    const event = new Event('Synthetic', first.startDate, second.endDate, FileType.FIT);
    event.addActivities([second, first]);

    const inspect = (available: boolean) => {
      for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON(), selection)]) {
        EventUtilities.reGenerateStatsForEvent(candidate);
        expect(candidate.getStat(DataEnergy.type)?.getValue()).toBe(available ? 3 : undefined);
        expect(candidate.getActivities().map(activity => activity.getStat(DataEnergy.type)?.getValue()).sort()).toEqual([1, 2]);
      }
    };

    inspect(prior >= 6000);
    second.startDate.setTime(current);
    second.endDate.setTime(11500);
    inspect(Math.min(prior, current) >= 6000);
    second.startDate.setTime(prior);
    second.endDate.setTime(12000);
    inspect(prior >= 6000);
    second.startDate.setTime(current);
    second.endDate.setTime(11500);
    second.recalculate();
    inspect(current >= 6000);
  }
});

const movementTotals = [DataDistance, DataAscent, DataDescent, DataMovingTime];

function movementLeg(start: number, direction = 1) {
  const activity = new Activity(new Date(start), new Date(start + 4000), ActivityTypes.Cycling, new Creator('Synthetic'));
  activity.addStat(new DataTimerTime(4));
  activity.addStat(new DataDuration(4));
  activity.addStat(new DataEnergy(10));
  activity.addStream(Stream.fromSamples('Distance', Array.from({ length: 5 }, (_, index) => ({ time: index * 1000, value: index * 3 }))));
  activity.addStream(Stream.fromSamples('Altitude', Array.from({ length: 5 }, (_, index) => ({ time: index * 1000, value: 100 + index * 3 * direction }))));
  activity.setAllEvents([new DataStopEvent(4)]);
  activity.recalculate();

  return activity;
}

it.each([1, 2])('withholds generated movement totals while a child timer edit is held (%s legs)', count => {
  for (const direction of [-1, 1]) {
    const first = movementLeg(0, direction), second = count === 2 ? movementLeg(5000, direction) : undefined;
    const event = new Event('Synthetic', first.startDate, second?.endDate ?? first.endDate, FileType.FIT);
    event.addActivities(second ? [second, first] : [first]);
    EventUtilities.reGenerateStatsForEvent(event);
    const original = movementTotals.map(Stat => event.getStat(Stat.type)?.getValue());
    const childValues = movementTotals.map(Stat => first.getStat(Stat.type)?.getValue());

    expect(movementTotals.every(Stat => isGeneratedStat(first, Stat.type))).toBe(true);
    first.getAllEvents()[0].setValue(2);

    for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON()),
      EventImporterJSON.getEventFromJSON(EventImporterJSON.getEventFromJSON(event.toJSON(), selection).toJSON(), selection)]) {
      const child = candidate.getActivities().find(activity => +activity.startDate === 0)!;

      EventUtilities.reGenerateStatsForEvent(candidate);
      expect(movementTotals.map(Stat => candidate.getStat(Stat.type))).toEqual(movementTotals.map(() => undefined));
      expect(movementTotals.map(Stat => child.getStat(Stat.type)?.getValue())).toEqual(childValues);
      expect(movementTotals.every(Stat => isGeneratedStat(child, Stat.type))).toBe(true);
      expect(candidate.getStat(DataEnergy.type)?.getValue()).toBe(count * 10);
    }

    first.getAllEvents()[0].setValue(4);
    EventUtilities.reGenerateStatsForEvent(event);
    expect(movementTotals.map(Stat => event.getStat(Stat.type)?.getValue())).toEqual(original);

    expect(() => first.editAndRecalculate(() => {
      first.setAllEvents([new DataStopEvent(2)]);
      throw new Error('cancel');
    })).toThrow('cancel');
    EventUtilities.reGenerateStatsForEvent(event);
    expect(movementTotals.map(Stat => event.getStat(Stat.type)?.getValue())).toEqual(original);

    first.getAllEvents()[0].setValue(2);
    first.recalculate();
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getDistance()?.getValue()).toBe(second ? 18 : 6);
    expect(event.getStat(DataMovingTime.type)?.getValue()).toBe(second ? 6 : 2);
  }
});

it('preserves independent movement totals and owned units during a held timer edit', () => {
  const activity = movementLeg(0);
  addGeneratedStat(activity, new DataDistanceMiles(12 / 1609.344));
  const event = new Event('Synthetic', activity.startDate, activity.endDate, FileType.FIT);
  event.addActivity(activity);
  event.addStat(new DataAscent(0));
  EventUtilities.reGenerateStatsForEvent(event);
  activity.getAllEvents()[0].setValue(2);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getDistance()).toBeUndefined();
  expect(event.getStat(DataDistanceMiles.type)).toBeUndefined();
  expect(event.getStat(DataAscent.type)?.getValue()).toBe(0);
  expect(isGeneratedStat(event, DataAscent.type)).toBe(false);

  for (const Stat of movementTotals) activity.addStat(new Stat(activity.getStat<number>(Stat.type)!.getValue()));
  const supplied = new DataDistanceMiles(0);
  activity.addStat(supplied);
  EventUtilities.reGenerateStatsForEvent(event);

  expect(movementTotals.map(Stat => event.getStat(Stat.type)?.getValue())).toEqual([12, 0, 0, 4]);
  expect(event.getStat(DataDistanceMiles.type)?.getValue()).toBe(0);
  expect(activity.getStat(DataDistanceMiles.type)).toBe(supplied);
});

it.each(['movement', 'elapsed', 'leg', 'event'] as const)('holds only a pause with affected movement-derived support (%s)', owner => {
  for (const multi of [false, true]) {
    const activity = movementLeg(0), event = new Event('Synthetic', activity.startDate, activity.endDate, FileType.FIT);

    event.addActivity(activity);

    if (multi) event.addActivity(movementLeg(5000));

    if (owner === 'elapsed') {
      activity.addStat(new DataElapsedTime(4));
      activity.recalculate();
    } else if (owner === 'leg') activity.addStat(new DataPause(0));
    else if (owner === 'event') event.addStat(new DataPause(0));
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getStat(DataPause.type)?.getValue()).toBe(0);
    activity.getAllEvents()[0].setValue(2);

    for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON(), selection)]) {
      EventUtilities.reGenerateStatsForEvent(candidate);
      expect(candidate.getStat(DataPause.type)?.getValue()).toBe(owner === 'movement' ? undefined : 0);
      expect(candidate.getActivities()[0].getStat(DataPause.type)?.getValue()).toBe(0);
    }

    activity.getAllEvents()[0].setValue(4);
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getStat(DataPause.type)?.getValue()).toBe(0);
    activity.getAllEvents()[0].setValue(2);
    activity.recalculate();
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getStat(DataPause.type)?.getValue()).toBe(owner === 'movement' ? 2 : 0);
  }
});

it.each(['generated', 'leg', 'event'] as const)('uses the current independent elapsed and timer pair while a Date edit is held (%s)', owner => {
  for (const multi of [false, true]) {
    const activity = movementLeg(0), event = new Event('Synthetic', activity.startDate, activity.endDate, FileType.FIT);
    activity.addStat(new DataElapsedTime(4));
    activity.recalculate();
    event.addActivity(activity);

    if (multi) event.addActivity(movementLeg(8000));

    if (owner === 'leg') activity.addStat(new DataPause(0));
    else if (owner === 'event') event.addStat(new DataPause(0));
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getStat(DataPause.type)?.getValue()).toBe(0);

    activity.endDate = new Date(6000);
    activity.addStat(new DataElapsedTime(6));
    activity.addStat(new DataTimerTime(3));
    const expected = owner === 'generated' ? 3 : 0;

    for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON()), EventImporterJSON.getEventFromJSON(event.toJSON(), selection)]) {
      const child = candidate.getActivities()[0], before = child.toJSON();
      EventUtilities.reGenerateStatsForEvent(candidate);
      expect(candidate.getStat(DataPause.type)?.getValue()).toBe(expected);
      expect(isGeneratedStat(candidate, DataPause.type)).toBe(owner !== 'event');
      expect(child.toJSON()).toEqual(before);
      expect(child.getStat(DataPause.type)?.getValue()).toBe(0);
    }

    activity.endDate = new Date(4000);
    activity.addStat(new DataElapsedTime(4));
    activity.addStat(new DataTimerTime(4));
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getStat(DataPause.type)?.getValue()).toBe(0);
    activity.endDate = new Date(6000);
    activity.addStat(new DataElapsedTime(6));
    activity.addStat(new DataTimerTime(3));
    activity.recalculate();
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getStat(DataPause.type)?.getValue()).toBe(expected);
  }
});

it.each(['duration', 'moving', 'elapsed', 'timer'] as const)('refreshes a generated fallback pause when %s changes', change => {
  for (const multi of [false, true]) {
    for (const moving of [0, 1.5, 2.127]) {
      const activity = new Activity(new Date(0), new Date(4000), ActivityTypes.Cycling, new Creator('Synthetic'));
      activity.addStat(new DataTimerTime(4));
      activity.addStat(new DataDuration(4));
      activity.addStat(new DataMovingTime(change === 'moving' ? 1 : moving));
      activity.addStream(Stream.fromSamples('Temperature', [{ time: 0, value: 15 }]));
      const pair = change === 'elapsed' || change === 'timer';

      if (pair) activity.addStat(new DataElapsedTime(5));
      activity.recalculate();
      const event = new Event('Synthetic', activity.startDate, activity.endDate, FileType.FIT);
      event.addActivities(multi ? [movementLeg(8000), activity] : [activity]);
      EventUtilities.reGenerateStatsForEvent(event);
      const initial = pair ? 1 : change === 'moving' ? 3 : moving === 0 ? 0 : moving === 1.5 ? 2.5 : 1.87;
      expect(event.getStat(DataPause.type)?.getValue()).toBe(initial);

      if (change === 'moving') activity.addStat(new DataMovingTime(moving));
      else {
        activity.endDate = new Date(6000);
        activity.addStat(new DataDuration(6));
      }

      if (change === 'elapsed') activity.removeStat(DataElapsedTime.type);

      if (change === 'timer') {
        activity.addStat(new DataElapsedTime(6));
        activity.removeStat(DataTimerTime.type);
      }

      const fallback = moving === 0 ? 0 : moving === 1.5 ? (change === 'moving' ? 2.5 : 4.5) : change === 'moving' ? 1.87 : 3.87;

      for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON()), EventImporterJSON.getEventFromJSON(event.toJSON(), selection)]) {
        const child = candidate.getActivities()[0], before = child.toJSON();
        EventUtilities.reGenerateStatsForEvent(candidate);
        expect(candidate.getStat(DataPause.type)?.getValue()).toBe(change === 'timer' ? undefined : fallback);
        expect(child.toJSON()).toEqual(before);
      }

      activity.recalculate();
      EventUtilities.reGenerateStatsForEvent(event);
      const applied = change === 'timer' ? 0 : fallback;
      expect(activity.getStat(DataPause.type)?.getValue()).toBe(applied);
      expect(event.getStat(DataPause.type)?.getValue()).toBe(applied);
      activity.addStat(new DataPause(0));
      activity.addStat(new DataDuration(3));
      activity.recalculate();
      EventUtilities.reGenerateStatsForEvent(event);
      expect(activity.getStat(DataPause.type)?.getValue()).toBe(0);
      expect(isGeneratedStat(activity, DataPause.type)).toBe(false);
      expect(event.getStat(DataPause.type)?.getValue()).toBe(0);
    }
  }
});

it('resolves a withdrawn moving summary from the same current speed support without publishing child stats', () => {
  const activity = new Activity(new Date(0), new Date(4000), ActivityTypes.Cycling, new Creator('Synthetic'));
  activity.addStat(new DataTimerTime(4));
  activity.addStat(new DataDuration(4));
  activity.addStream(Stream.fromSamples('Speed', [5, 5, 0, 0].map((value, index) => ({ time: index * 1000, value, evidence: { interval: { direction: 'starting', durationMs: 1000 } } }))));
  activity.recalculate();
  const event = new Event('Synthetic', activity.startDate, activity.endDate, FileType.FIT);
  event.addActivity(activity);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(activity.getStat(DataMovingTime.type)?.getValue()).toBe(2);
  expect(event.getStat(DataPause.type)?.getValue()).toBe(2);

  const detached = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
  const omitted = detached.getActivities()[0];
  omitted.removeStat(DataMovingTime.type);
  EventUtilities.reGenerateStatsForEvent(detached);
  expect(detached.getStat(DataPause.type)).toBeUndefined();
  const reopened = EventImporterJSON.getEventFromJSON(detached.toJSON(), selection);
  EventUtilities.reGenerateStatsForEvent(reopened);
  expect(reopened.getStat(DataPause.type)).toBeUndefined();
  omitted.addStat(new DataMovingTime(0));
  EventUtilities.reGenerateStatsForEvent(detached);
  expect(detached.getStat(DataPause.type)?.getValue()).toBe(0);

  activity.addStat(new DataMovingTime(1));
  activity.removeStat(DataMovingTime.type);

  for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON()), EventImporterJSON.getEventFromJSON(event.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Speed'] } }))]) {
    const child = candidate.getActivities()[0], before = child.toJSON();
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataPause.type)?.getValue()).toBe(2);
    expect(ActivityUtilities.getSummaryStatsForActivities(candidate.getActivities()).find(stat => stat.getType() === DataPause.type)?.getValue()).toBe(2);
    expect(child.toJSON()).toEqual(before);
  }

  activity.recalculate();
  expect(activity.getStat(DataMovingTime.type)?.getValue()).toBe(2);
  activity.addStat(new DataTimerTime(1));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataPause.type)?.getValue()).toBe(0);
  expect(activity.getStat(DataMovingTime.type)?.getValue()).toBe(2);
  activity.addStat(new DataTimerTime(4));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataPause.type)?.getValue()).toBe(2);
  activity.addStat(new DataTimerTime(1));
  activity.recalculate();
  EventUtilities.reGenerateStatsForEvent(event);
  expect(activity.getStat(DataMovingTime.type)).toBeUndefined();
  expect(event.getStat(DataPause.type)?.getValue()).toBe(0);
});

it('recovers complete lap movement after withdrawal and preserves the original state on rollback', () => {
  const activity = new Activity(new Date(0), new Date(4000), ActivityTypes.Cycling, new Creator('Synthetic'));
  activity.addStat(new DataTimerTime(4));
  activity.addStat(new DataDuration(4));
  const lap = new Lap(new Date(0), new Date(4000), 1, LapTypes.Manual);
  lap.addStat(new DataMovingTime(1.5));
  activity.addLap(lap);
  activity.recalculate();
  const event = new Event('Synthetic', activity.startDate, activity.endDate, FileType.FIT);
  event.addActivity(activity);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(activity.getStat(DataMovingTime.type)?.getValue()).toBe(1.5);
  expect(event.getStat(DataPause.type)?.getValue()).toBe(2.5);
  const before = event.toJSON();

  expect(() => activity.editAndRecalculate(() => {
    activity.removeStat(DataMovingTime.type);
    throw new Error('Abort moving edit');
  })).toThrow('Abort moving edit');
  expect(event.toJSON()).toEqual(before);
  activity.removeStat(DataMovingTime.type);

  for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON(), selection)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataPause.type)?.getValue()).toBe(2.5);
    expect(candidate.getActivities()[0].getStat(DataMovingTime.type)).toBeUndefined();
  }

  activity.recalculate();
  expect(activity.getStat(DataMovingTime.type)?.getValue()).toBe(1.5);
  expect(activity.getStat(DataPause.type)?.getValue()).toBe(2.5);
});

const movingCases = ['generated', 'withdrawn', 'generated zero', 'supplied', 'supplied zero'] as const;
const ordinaryPauses = [2, 2, 0, 2.5, 0];

it.each([
  { name: 'both clocks withdrawn', edit: (a: Activity) => { a.removeStat(DataTimerTime.type); a.removeStat(DataDuration.type); }, expected: [undefined, undefined, undefined, undefined, 0], applied: ordinaryPauses },
  { name: 'timer withdrawn', edit: (a: Activity) => a.removeStat(DataTimerTime.type), expected: ordinaryPauses, applied: ordinaryPauses },
  { name: 'duration withdrawn', edit: (a: Activity) => a.removeStat(DataDuration.type), expected: [undefined, undefined, 0, undefined, 0], applied: ordinaryPauses },
  { name: 'timer zero', edit: (a: Activity) => a.addStat(new DataTimerTime(0)), expected: [0, 0, 0, 2.5, 0], applied: [0, 0, 0, 2.5, 0] },
  { name: 'elapsed pair', edit: (a: Activity) => a.addStat(new DataElapsedTime(5)), expected: [1, 1, 1, 1, 1], applied: [1, 1, 1, 1, 1] },
  { name: 'elapsed without timer', edit: (a: Activity) => { a.addStat(new DataElapsedTime(5)); a.removeStat(DataTimerTime.type); }, expected: [undefined, undefined, undefined, undefined, undefined], applied: [1, 1, 1, 1, 1] }
])('resolves generated pause only with its current clock basis ($name)', ({ edit, expected, applied }) => {
  for (const [index, moving] of movingCases.entries()) {
    const activity = new Activity(new Date(0), new Date(4000), ActivityTypes.Cycling, new Creator('Synthetic'));
    activity.addStat(new DataDuration(4));
    activity.addStat(new DataTimerTime(4));
    activity.addStream(Stream.fromSamples('Speed', (moving === 'generated zero' ? [0, 0, 0, 0] : [5, 5, 0, 0]).map((value, time) => ({ time: time * 1000, value, evidence: { interval: { direction: 'starting', durationMs: 1000 } } }))));

    if (moving === 'supplied' || moving === 'supplied zero') activity.addStat(new DataMovingTime(moving === 'supplied' ? 1.5 : 0));
    activity.recalculate();
    const event = new Event('Synthetic', activity.startDate, activity.endDate, FileType.FIT);
    event.addActivity(activity);
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getStat(DataPause.type)?.getValue()).toBe(ordinaryPauses[index]);

    if (moving === 'withdrawn') activity.removeStat(DataMovingTime.type);
    const before = event.toJSON();
    expect(() => activity.editAndRecalculate(() => {
      edit(activity);
      throw new Error('Cancel clock edit');
    })).toThrow('Cancel clock edit');
    expect(event.toJSON()).toEqual(before);
    edit(activity);
    const retained = new ActivityParsingOptions({ streams: { includeTypes: ['Speed'] } });

    for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON()), EventImporterJSON.getEventFromJSON(event.toJSON(), retained)]) {
      const child = candidate.getActivities()[0], prior = child.toJSON();
      EventUtilities.reGenerateStatsForEvent(candidate);
      expect(candidate.getStat(DataPause.type)?.getValue()).toBe(expected[index]);
      expect(ActivityUtilities.getSummaryStatsForActivities(candidate.getActivities()).find(stat => stat.getType() === DataPause.type)?.getValue()).toBe(expected[index]);
      expect(child.toJSON()).toEqual(prior);
      child.recalculate!();
      EventUtilities.reGenerateStatsForEvent(candidate);
      expect(candidate.getStat(DataPause.type)?.getValue()).toBe(applied[index]);
    }
  }
});

it.each([
  { action: 'zero', update: (lap: Lap) => lap.addStat(new DataMovingTime(0)), expected: 3.25 },
  { action: 'replace', update: (lap: Lap) => lap.addStat(new DataMovingTime(1.25)), expected: 2 },
  { action: 'withdraw', update: (lap: Lap) => lap.removeStat(DataMovingTime.type), expected: 1.25 },
  { action: 'shorten', update: (lap: Lap) => lap.endDate.setTime(1700), expected: 2 }
])('reads the current attached lap aggregate after $action without reusing stale moving time', ({ update, expected }) => {
  for (const retainMoving of [false, true]) {
    const activity = new Activity(new Date(0), new Date(4000), ActivityTypes.Cycling, new Creator('Synthetic'));
    activity.addStat(new DataDuration(4));
    activity.addStat(new DataTimerTime(4));
    activity.addStream(Stream.fromSamples('Speed', [5, 5, 0, 0].map((value, time) => ({ time: time * 1000, value, evidence: { interval: { direction: 'starting', durationMs: 1000 } } }))));
    const first = new Lap(new Date(0), new Date(2000), 1, LapTypes.Manual), second = new Lap(new Date(2000), new Date(4000), 2, LapTypes.Manual);

    for (const lap of [first, second]) {
      lap.addStat(new DataMovingTime(0.75));
      activity.addLap(lap);
    }

    activity.recalculate();
    const event = new Event('Synthetic', activity.startDate, activity.endDate, FileType.FIT);
    event.addActivity(activity);
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getStat(DataPause.type)?.getValue()).toBe(2.5);

    if (!retainMoving) activity.removeStat(DataMovingTime.type);
    update(first);
    const retained = new ActivityParsingOptions({ streams: { includeTypes: ['Speed'] } });

    for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON()), EventImporterJSON.getEventFromJSON(event.toJSON(), retained)]) {
      const child = candidate.getActivities()[0], before = child.toJSON();
      EventUtilities.reGenerateStatsForEvent(candidate);
      expect(candidate.getStat(DataPause.type)?.getValue()).toBe(expected);
      expect(ActivityUtilities.getSummaryStatsForActivities(candidate.getActivities()).find(stat => stat.getType() === DataPause.type)?.getValue()).toBe(expected);
      expect(child.toJSON()).toEqual(before);
      child.recalculate!();
      expect(candidate.getStat(DataPause.type)?.getValue()).toBe(expected);
    }
  }
});

function mixedLapMovement(reported: number | undefined, sparse = false) {
  const activity = new Activity(new Date(0), new Date(4000), ActivityTypes.Cycling, new Creator('Synthetic'));
  activity.addStat(new DataDuration(4));
  activity.addStat(new DataTimerTime(4));
  const readings = sparse ? [0, 5] : [0, 5, 0, 0];
  activity.addStream(Stream.fromSamples('Speed', readings.map((value, index) => ({ time: index * 1000, value, evidence: { interval: { direction: 'starting', durationMs: 1000 } } }))));
  const first = new Lap(new Date(0), new Date(2000), 1, LapTypes.Manual), second = new Lap(new Date(2000), new Date(4000), 2, LapTypes.Manual);

  if (reported !== undefined) second.addStat(new DataMovingTime(reported));
  activity.addLap(first).addLap(second);
  activity.recalculate();

  return { activity, first, second };
}

it.each([
  { reported: 0, expected: 1 },
  { reported: 1.25, expected: 2.25 },
  { reported: undefined, expected: 1 }
])('refreshes current mixed lap movement when the supplied row becomes $reported', ({ reported, expected }) => {
  const { activity, first, second } = mixedLapMovement(0.75);
  const event = new Event('Synthetic', activity.startDate, activity.endDate, FileType.FIT);
  event.addActivity(activity);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(isGeneratedStat(first, DataMovingTime.type)).toBe(true);
  expect(activity.getStat(DataMovingTime.type)?.getValue()).toBe(1.75);
  expect(event.getStat(DataPause.type)?.getValue()).toBe(2.25);

  const omitted = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
  const detached = omitted.getActivities()[0];
  detached.getLaps()[0].endDate.setTime(1000);
  detached.getLaps()[1].startDate.setTime(1000);
  EventUtilities.reGenerateStatsForEvent(omitted);
  expect(omitted.getStat(DataMovingTime.type)).toBeUndefined();
  expect(omitted.getStat(DataPause.type)).toBeUndefined();
  expect(() => detached.recalculate!()).toThrow('requires the original native speed');

  const edit = () => {
    if (reported === undefined) second.removeStat(DataMovingTime.type);
    else second.addStat(new DataMovingTime(reported));
  };

  const original = event.toJSON();
  expect(() => activity.editAndRecalculate(() => {
    edit();
    throw new Error('Cancel lap edit');
  })).toThrow('Cancel lap edit');

  expect(event.toJSON()).toEqual(original);
  edit();
  const kept = new ActivityParsingOptions({ streams: { includeTypes: ['Speed'] } });
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), kept);
  const candidates = [event, EventImporterJSON.getEventFromJSON(event.toJSON()), EventImporterJSON.getEventFromJSON(selected.toJSON(), kept)];

  if (reported !== undefined) candidates.push(EventImporterJSON.getEventFromJSON(event.toJSON(), selection));

  for (const candidate of candidates) {
    const child = candidate.getActivities()[0], before = child.toJSON();
    const summary = ActivityUtilities.getSummaryStatsForActivities(candidate.getActivities());
    expect(summary.find(stat => stat.getType() === DataMovingTime.type)?.getValue()).toBe(expected);
    expect(summary.find(stat => stat.getType() === DataPause.type)?.getValue()).toBe(4 - expected);
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataMovingTime.type)?.getValue()).toBe(expected);
    expect(child.toJSON()).toEqual(before);
    child.recalculate!();
    expect(child.getStat(DataMovingTime.type)?.getValue()).toBe(expected);
    expect(child.getStat(DataPause.type)?.getValue()).toBe(4 - expected);
    expect(candidate.getStat(DataPause.type)?.getValue()).toBe(4 - expected);
    expect(child.toJSON().recording?.calculationState?.movingTimeSource).toBe(reported === undefined ? undefined : 'recording-laps');
  }
});

it('distinguishes a withdrawn mixed lap source from an unchanged sparse recording after omission', () => {
  const eventFor = (activity: Activity) => {
    const event = new Event('Synthetic', activity.startDate, activity.endDate, FileType.FIT);
    event.addActivity(activity);
    EventUtilities.reGenerateStatsForEvent(event);

    return event;
  };

  const mixed = mixedLapMovement(0, true), fallback = mixedLapMovement(undefined, true);
  const complete = eventFor(mixed.activity), incomplete = eventFor(fallback.activity);
  expect(mixed.activity.toJSON().recording?.calculationState?.movingTimeSource).toBe('recording-laps');
  expect(fallback.activity.toJSON().recording?.calculationState?.movingTimeSource).toBeUndefined();
  const selected = EventImporterJSON.getEventFromJSON(complete.toJSON(), selection);
  const twice = EventImporterJSON.getEventFromJSON(selected.toJSON(), selection);
  const unmarked = EventImporterJSON.getEventFromJSON(incomplete.toJSON(), selection);
  const detached = twice.getActivities()[0], before = twice.toJSON(), last = detached.getLaps()[1];
  expect(() => detached.editAndRecalculate!(() => last.removeStat(DataMovingTime.type))).toThrow('original native speed');
  expect(twice.toJSON()).toEqual(before);
  expect(detached.getLaps()[1]).toBe(last);
  last.removeStat(DataMovingTime.type);
  const pending = detached.toJSON();

  for (const candidate of [twice, EventImporterJSON.getEventFromJSON(twice.toJSON(), selection)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataMovingTime.type)).toBeUndefined();
    expect(candidate.getStat(DataPause.type)).toBeUndefined();
    expect(candidate.getActivities()[0].toJSON()).toEqual(pending);
    expect(() => candidate.getActivities()[0].recalculate!()).toThrow('original native speed');
  }

  unmarked.getActivities()[0].recalculate!();
  EventUtilities.reGenerateStatsForEvent(unmarked);
  expect(unmarked.getStat(DataMovingTime.type)?.getValue()).toBe(1);
  expect(unmarked.getStat(DataPause.type)?.getValue()).toBe(3);

  mixed.second.removeStat(DataMovingTime.type);
  mixed.activity.recalculate();
  expect(mixed.activity.getStat(DataMovingTime.type)?.getValue()).toBe(1);
  expect(mixed.activity.toJSON().recording?.calculationState?.movingTimeSource).toBeUndefined();
  expect(complete.getStat(DataPause.type)?.getValue()).toBe(3);
});

it.each([false, true])('transfers current mixed lap movement without mutating its donor (omitted %s)', omitted => {
  const { activity } = mixedLapMovement(0.75);
  const donor = omitted ? EventImporterJSON.getActivityFromJSON(activity.toJSON(), selection) : activity;
  donor.getLaps()[1].addStat(new DataMovingTime(1.25));
  const before = donor.toJSON();
  const receiver = new Activity(new Date(0), new Date(4000), ActivityTypes.Cycling, new Creator('Synthetic'));
  receiver.transferStreamsFrom(donor);
  expect(donor.toJSON()).toEqual(before);
  expect(receiver.getLaps()).toHaveLength(0);
  expect(receiver.getStat(DataMovingTime.type)?.getValue()).toBe(2.25);
  expect(receiver.getStat(DataPause.type)?.getValue()).toBe(1.75);
  expect(receiver.toJSON().recording?.calculationState?.movingTimeSource).toBe('Speed');
  const narrowed = EventImporterJSON.getActivityFromJSON(receiver.toJSON(), selection);
  const onward = new Activity(new Date(0), new Date(4000), ActivityTypes.Cycling, new Creator('Synthetic'));
  onward.transferStreamsFrom(narrowed);
  expect(onward.getStat(DataMovingTime.type)?.getValue()).toBe(2.25);
  expect(onward.getStat(DataPause.type)?.getValue()).toBe(1.75);
  expect(onward.toJSON().recording?.calculationState?.movingTimeSource).toBe('Speed');
  donor.addStat(new DataMovingTime(1.75));
  const supplied = donor.toJSON();
  expect(supplied.recording?.calculationState?.movingTimeSource).toBeUndefined();

  if (!supplied.recording?.calculationState) throw new Error('Expected native calculation state');
  supplied.recording.calculationState.movingTimeSource = 'recording-laps';
  expect(() => EventImporterJSON.getActivityFromJSON(supplied)).toThrow('Invalid native moving-time source association');
});

it.each([[DataDistance, DataDistanceMiles], [DataGNSSDistance, DataGNSSDistanceMiles]] as const)('refreshes an existing generated %p unit from the authoritative leg or event parent', (Parent, Unit) => {
  for (const owner of ['leg', 'event'] as const) {
    const activity = movementLeg(0), event = new Event('Synthetic', activity.startDate, activity.endDate, FileType.FIT);
    const convert = summaryUnitConversion(Unit.type)!.convert;

    if (Parent === DataGNSSDistance) addGeneratedStat(activity, new Parent(12));
    addGeneratedStat(activity, new Unit(convert(12)));
    event.addActivity(activity);
    EventUtilities.reGenerateStatsForEvent(event);
    activity.getAllEvents()[0].setValue(2);
    const target = owner === 'leg' ? activity : event;

    for (const meters of [12, 0, 5]) {
      target.addStat(new Parent(meters));

      for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON(), selection)]) {
        EventUtilities.reGenerateStatsForEvent(candidate);
        expect(candidate.getStat(Parent.type)?.getValue()).toBe(meters);
        expect(candidate.getStat(Unit.type)?.getValue()).toBe(convert(meters));
        expect(candidate.getActivities()[0].getStat(Unit.type)?.getValue()).toBe(convert(12));
      }
    }

    activity.addStat(new Unit(0));
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getStat(Unit.type)?.getValue()).toBe(0);
  }
});

it('withholds generated distance when a held stop moves the same active duration to another part of the recording', () => {
  const activity = new Activity(new Date(0), new Date(4000), ActivityTypes.Cycling, new Creator('Synthetic'));
  activity.addStat(new DataTimerTime(2));
  activity.addStat(new DataDuration(4));
  activity.addStream(Stream.fromSamples('Distance', [0, 1, 3, 7, 12].map((value, index) => ({ time: index * 1000, value }))));
  activity.setAllEvents([new DataStopEvent(0), new DataStartEvent(2)]);
  activity.recalculate();
  const event = new Event('Synthetic', activity.startDate, activity.endDate, FileType.FIT);
  event.addActivity(activity);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getDistance()?.getValue()).toBe(9);

  activity.getAllEvents()[0].setValue(2);
  activity.getAllEvents()[1].setValue(4);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getDistance()).toBeUndefined();
  expect(activity.getDistance()?.getValue()).toBe(9);

  activity.recalculate();
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getDistance()?.getValue()).toBe(3);
});

it.each([[10.1, 20.3, 70.1, 100.5], [.1, .2, .3, .6]])('sums finite event totals in represented decimal units under every ordering (%s, %s, %s)', (first, second, third, expected) => {
  const values = [first, second, third];
  const clocks = [DataDuration, DataTimerTime, DataMovingTime, DataElapsedTime];

  const activities = values.map((value, index) => {
    const start = index * 100000;
    const activity = leg(start, start + value * 1000, totals.map(() => value), ActivityTypes.Cycling, value);
    activity.addStat(new DataMovingTime(value));
    activity.addStat(new DataElapsedTime(value));

    return activity;
  });

  const fields = [...totals, ...clocks];
  const before = activities.map(activity => activity.toJSON());

  for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
    const ordered = order.map(index => activities[index]);
    const event = new Event('Synthetic', new Date(0), new Date(300000), FileType.FIT);
    event.addActivities(ordered);
    const direct = ActivityUtilities.getSummaryStatsForActivities(ordered);
    const generic = ActivityUtilities.getIntensityZonesStatsAggregated(ordered);

    for (const Field of fields) expect(direct.find(stat => stat.getType() === Field.type)?.getValue()).toBe(expected);
    expect(generic.find(stat => stat.getType() === DataHeartRateZoneThreeDuration.type)?.getValue()).toBe(order.reduce((total, index) => total + values[index], 0));

    for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON(), selection)]) {
      EventUtilities.reGenerateStatsForEvent(candidate);

      for (const Field of fields) expect(candidate.getStat(Field.type)?.getValue()).toBe(expected);
      expect(candidate.getStat(DataEnergy.type)?.getDisplayValue()).toBe(Math.round(expected));
      candidate.addStat(new DataEnergy(0));
      EventUtilities.reGenerateStatsForEvent(candidate);
      expect(candidate.getStat(DataEnergy.type)?.getValue()).toBe(0);
    }
  }

  expect(activities.map(activity => activity.toJSON())).toEqual(before);
});
