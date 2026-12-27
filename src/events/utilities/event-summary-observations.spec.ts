import { Activity } from '../../activities/activity';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { ActivityTypes } from '../../activities/activity.types';
import { Creator } from '../../creators/creator';
import { DataAirPowerAvg } from '../../data/data.air-power-avg';
import { DataAirPowerMin } from '../../data/data.air-power-min';
import { DataAirPowerMax } from '../../data/data.air-power-max';
import { DataEffortPaceAvg, DataEffortPaceAvgMinutesPerMile } from '../../data/data.effort-pace-avg';
import { DataEffortPaceMin, DataEffortPaceMinMinutesPerMile } from '../../data/data.effort-pace-min';
import { DataEffortPaceMax, DataEffortPaceMaxMinutesPerMile } from '../../data/data.effort-pace-max';
import { DataFeeling } from '../../data/data.feeling';
import { DataRPE } from '../../data/data.rpe';
import { DataStartEvent } from '../../data/data.start-event';
import { DataStopEvent } from '../../data/data.stop-event';
import { DataTimerTime } from '../../data/data.timer-time';
import { addGeneratedStat, isGeneratedStat } from '../../stats/generated-stat-ownership';
import { Lap } from '../../laps/lap';
import { LapTypes } from '../../laps/lap.types';
import { Stream } from '../../streams/stream';
import { FileType } from '../adapters/file-type.enum';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { Event } from '../event';
import { EventUtilities } from './event.utilities';

const selection = new ActivityParsingOptions({ streams: { includeTypes: ['Temperature'] } });

function leg(offset: number, sport = ActivityTypes.Running) {
  const result = new Activity(new Date(offset), new Date(offset + 10000), sport, new Creator('Synthetic'));
  result.addStat(new DataTimerTime(10));
  result.addStream(new Stream('Temperature', Array(11).fill(20)));

  return result;
}

function measured(offset: number, values: readonly number[]) {
  const result = leg(offset);
  result.addStream(Stream.fromSamples('Air Power', values.map((value, index) => ({ time: index * 1000, value }))));
  result.recalculate();

  return result;
}

function eventFor(activities: Activity[]) {
  const event = new Event('Synthetic', new Date(0), new Date(30000), FileType.FIT);
  event.addActivities(activities);
  EventUtilities.reGenerateStatsForEvent(event);

  return event;
}

function countProof(activity: Activity) {
  return activity.getCalculationEvidence()?.aggregations?.find(item => item.family === DataAirPowerAvg.type);
}

it('pools genuine signed observation counts including grids and uses reported means only when counts are absent', () => {
  const first = leg(0);
  first.addStream(Stream.fromSamples('Air Power', [
    { time: 1000.125, value: -5 }, { time: 1000.125, value: 0 }, { time: 2000, value: 10 },
    { time: 3000, value: null }, { time: 4500, value: 100, validity: 'invalid' }
  ]));
  first.recalculate();
  const second = leg(10000);
  second.addStream(new Stream('Air Power', [30, null, 0]));
  second.recalculate();
  const third = leg(20000);
  third.addStat(new DataAirPowerAvg(100));
  third.addStat(new DataAirPowerMax(110));
  expect(countProof(first)).toMatchObject({ weighting: 'sample-count', numerator: 5, denominator: 3 });
  expect(countProof(second)).toMatchObject({ weighting: 'sample-count', numerator: 30, denominator: 2 });

  // An older complete native payload can establish precisely the same count
  // before selection, without changing its saved generated summary.
  second.setCalculationEvidence(undefined);
  const event = eventFor([third, second, first]);
  const narrowed = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
  const reopened = EventImporterJSON.getEventFromJSON(narrowed.toJSON(), selection);

  for (const candidate of [event, narrowed, reopened]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataAirPowerAvg.type)?.getValue()).toBe(7);
    expect(candidate.getStat(DataAirPowerMax.type)?.getValue()).toBe(110);
    expect(candidate.getStat(DataAirPowerMin.type)?.getValue()).toBe(-5);
  }

  const independent = event.getActivities().find(activity => +activity.startDate === 0)!;
  independent.addStat(new DataAirPowerAvg(5 / 3));
  expect(isGeneratedStat(independent, DataAirPowerAvg.type)).toBe(false);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataAirPowerAvg.type)?.getValue()).toBe(15);
});

it('keeps a selected count through same-point timer changes and unrelated transfers', () => {
  const source = measured(0, [10]), donor = measured(0, [10, 10, 10]);
  const first = EventImporterJSON.getActivityFromJSON(source.toJSON(), selection);
  const incoming = EventImporterJSON.getActivityFromJSON(donor.toJSON(), selection);

  if (!(first instanceof Activity) || !(incoming instanceof Activity)) throw new Error('Expected native activities');
  const second = measured(10000, [30, 30, 30]);
  const event = eventFor([first, second]);

  first.setAllEvents([new DataStopEvent(5), new DataStartEvent(5)]);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataAirPowerAvg.type)?.getValue()).toBe(25);
  first.recalculate();
  expect(countProof(first)?.denominator).toBe(1);
  first.setAllEvents([]);
  first.recalculate();
  first.transferStreamsFrom(incoming);
  expect(countProof(first)?.denominator).toBe(1);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataAirPowerAvg.type)?.getValue()).toBe(25);

  const save = first.toJSON();
  expect(() => first.editAndRecalculate(() => first.setAllEvents([new DataStopEvent(1), new DataStartEvent(2)]))).toThrow('original Air Power recording');
  expect(first.toJSON()).toEqual(save);
});

it('keeps body-specific effort pace and Air Power separate across sports and transitions', () => {
  const run = leg(0), bike = leg(10000, ActivityTypes.Cycling), transition = leg(20000, ActivityTypes.Transition);
  [new DataAirPowerAvg(0), new DataAirPowerMin(-4), new DataEffortPaceAvg(200), new DataEffortPaceMin(180)].forEach(stat => run.addStat(stat));
  [new DataAirPowerAvg(99), new DataAirPowerMin(-99), new DataEffortPaceAvg(90), new DataEffortPaceMin(70)].forEach(stat => transition.addStat(stat));
  [new DataAirPowerMax(50), new DataEffortPaceMax(300)].forEach(stat => bike.addStat(stat));
  const event = eventFor([bike, run, transition]);
  expect(event.getStat(DataAirPowerAvg.type)?.getValue()).toBe(0);
  expect(event.getStat(DataAirPowerMin.type)?.getValue()).toBe(-4);
  expect(event.getStat(DataAirPowerMax.type)?.getValue()).toBe(50);
  expect(event.getStat(DataEffortPaceAvg.type)?.getValue()).toBe(200);
  expect(event.getStat(DataEffortPaceMin.type)?.getValue()).toBe(180);
  expect(event.getStat(DataEffortPaceMax.type)?.getValue()).toBe(300);
  expect(event.getStat(DataEffortPaceAvgMinutesPerMile.type)?.getValue()).toBeCloseTo(200 * 1.60934, 10);

  [new DataAirPowerAvg(10), new DataEffortPaceAvg(250)].forEach(stat => bike.addStat(stat));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataAirPowerAvg.type)).toBeUndefined();
  expect(event.getStat(DataEffortPaceAvg.type)).toBeUndefined();
  expect(event.getStat(DataEffortPaceAvgMinutesPerMile.type)).toBeUndefined();
  event.addStat(new DataEffortPaceAvg(240));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataEffortPaceAvgMinutesPerMile.type)?.getValue()).toBeCloseTo(240 * 1.60934, 10);
});

it('uses valid leg timers to ceil reported ratings only after combining the terms', () => {
  const first = leg(0), second = leg(10000), third = leg(20000);
  first.addStat(new DataRPE(0));
  second.addStat(new DataRPE(2));
  third.addStat(new DataRPE(5));
  first.addStat(new DataTimerTime(1));
  second.addStat(new DataTimerTime(9));
  third.addStat(new DataTimerTime(2));
  expect(eventFor([first, second, third]).getStat(DataRPE.type)?.getValue()).toBe(3);
});


it.each([
  [[1, 5], [10.0003, 10.0003], 3],
  [[1, 5], [10.0003, 10.000300000000003], 4],
  [[1, 5], [10.000300000000003, 10.0003], 3],
  [[1, 4, 5], [2.0006, 1.0002, 1.5005], 3],
  [[1, 4, 5], [2.0006, 1.000200000000001, 1.5005], 4],
  [[-5, -1], [10.0003, 10.0003], -3],
  [[0, 0], [10.0003, 10.000300000000003], 0]
] as const)('ceilings of reported ratings %j using exact timers %j are %s', (ratings, seconds, expected) => {
  const activities = ratings.map((rating, index) => {
    const activity = new Activity(new Date(index * 20000), new Date((index + 1) * 20000), ActivityTypes.Running, new Creator('Synthetic'));
    activity.addStat(new DataTimerTime(seconds[index]));
    activity.addStat(new DataFeeling(rating));
    activity.addStat(new DataRPE(rating));

    return activity;
  });

  for (const legs of [activities, [...activities].reverse()]) {
    const event = eventFor(legs);
    const restored = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);

    for (const candidate of [event, restored]) {
      EventUtilities.reGenerateStatsForEvent(candidate);
      expect(candidate.getStat(DataFeeling.type)?.getValue()).toBe(expected);
      expect(candidate.getStat(DataRPE.type)?.getValue()).toBe(expected);
    }
  }
});


it.each([
  [DataEffortPaceAvg, DataEffortPaceAvgMinutesPerMile],
  [DataEffortPaceMin, DataEffortPaceMinMinutesPerMile],
  [DataEffortPaceMax, DataEffortPaceMaxMinutesPerMile]
] as const)('refreshes and retires only owned effort-pace units for %s', (Base, Unit) => {
  const activity = leg(0);
  activity.addStat(new Base(200));
  activity.recalculate();
  expect(isGeneratedStat(activity, Unit.type)).toBe(true);
  const row = new Lap(new Date(0), new Date(10000), 1, LapTypes.Manual);
  row.addStat(new Base(200));
  addGeneratedStat(row, new Unit(200 * 1.60934));
  activity.addLap(row);
  const event = eventFor([activity]);

  for (const value of [320, 0, Infinity]) {
    activity.addStat(new Base(value));
    row.addStat(new Base(value));
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getStat(Unit.type)?.getValue()).toBe(value * 1.60934);
    activity.recalculate();
    expect(activity.getStat(Unit.type)?.getValue()).toBe(value * 1.60934);
    expect(row.getStat(Unit.type)?.getValue()).toBe(value * 1.60934);
  }

  activity.addStat(new Unit(410));
  activity.removeStat(Base.type);
  row.removeStat(Base.type);
  expect(row.getStat(Unit.type)).toBeUndefined();
  activity.recalculate();
  EventUtilities.reGenerateStatsForEvent(event);
  expect(activity.getStat(Unit.type)?.getValue()).toBe(410);
  expect(isGeneratedStat(activity, Unit.type)).toBe(false);
  expect(event.getStat(Unit.type)?.getValue()).toBe(410);

  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
  const child = selected.getActivities()[0];
  child.removeStat(Unit.type);
  child.addStat(new Base(200));

  if (!(child instanceof Activity)) throw new Error('Expected native activity');
  child.recalculate();
  expect(child.getStat(Unit.type)?.getValue()).toBe(200 * 1.60934);
  child.removeStat(Base.type);
  expect(child.getStat(Unit.type)).toBeUndefined();
  EventUtilities.reGenerateStatsForEvent(selected);
  expect(selected.getStat(Unit.type)).toBeUndefined();
});

it.each([
  [DataEffortPaceAvg, DataEffortPaceAvgMinutesPerMile],
  [DataEffortPaceMin, DataEffortPaceMinMinutesPerMile],
  [DataEffortPaceMax, DataEffortPaceMaxMinutesPerMile]
] as const)('withdraws an event-owned effort parent immediately and preserves independent units for %s', (Base, Unit) => {
  const activity = leg(0);
  activity.recalculate();
  const event = eventFor([activity]);
  event.addStat(new Base(200));
  EventUtilities.reGenerateStatsForEvent(event);
  const base = event.getStat(Base.type), unit = event.getStat(Unit.type);
  expect(isGeneratedStat(event, Unit.type)).toBe(true);
  expect(() => activity.editAndRecalculate(() => {
    event.removeStat(Base.type);
    expect(event.getStat(Unit.type)).toBeUndefined();
    throw new Error('abort');
  })).toThrow('abort');
  expect(event.getStat(Base.type)).toBe(base);
  expect(event.getStat(Unit.type)).toBe(unit);
  event.removeStat(Base.type);
  expect(event.getStat(Unit.type)).toBeUndefined();

  const detached = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
  expect(detached.getStat(Unit.type)).toBeUndefined();
  expect(activity.getStat(Base.type)).toBeUndefined();
  event.addStat(new Base(200));
  EventUtilities.reGenerateStatsForEvent(event);
  const independent = new Unit(200 * 1.60934);
  event.addStat(independent);
  event.removeStat(Base.type);
  expect(event.getStat(Unit.type)).toBe(independent);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(Unit.type)).toBe(independent);
});

it.each([
  [DataEffortPaceAvg, DataEffortPaceAvgMinutesPerMile],
  [DataEffortPaceMin, DataEffortPaceMinMinutesPerMile],
  [DataEffortPaceMax, DataEffortPaceMaxMinutesPerMile]
] as const)('derives only valid effort-pace units while preserving supplied parent values for %s', (Base, Unit) => {
  const activity = leg(0);
  const event = eventFor([activity]);

  for (const value of [Infinity, NaN, 0, -Infinity, 320]) {
    const supplied = new Base(value);
    activity.addStat(supplied);
    activity.recalculate();
    EventUtilities.reGenerateStatsForEvent(event);
    const expected = Number.isFinite(value) || value === Infinity ? value * 1.60934 : undefined;
    expect(activity.getStat(Base.type)).toBe(supplied);
    expect(activity.getStat(Unit.type)?.getValue()).toBe(expected);
    expect(event.getStat(Unit.type)?.getValue()).toBe(expected);
    const restored = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
    expect(restored.getActivities()[0].getStat(Base.type)?.getValue()).toBe(value);
    expect(restored.getActivities()[0].getStat(Unit.type)?.getValue()).toBe(expected);
  }

  const unit = new Unit(410);
  activity.addStat(unit);
  activity.addStat(new Base(NaN));
  activity.recalculate();
  expect(activity.getStat(Unit.type)).toBe(unit);
  expect(isGeneratedStat(activity, Unit.type)).toBe(false);
});
