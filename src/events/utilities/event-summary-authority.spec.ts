import { Activity } from '../../activities/activity';
import { ActivityTypes } from '../../activities/activity.types';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { Creator } from '../../creators/creator';
import { DataCadenceAvg } from '../../data/data.cadence-avg';
import { DataActivityTypes } from '../../data/data.activity-types';
import { DataDeviceNames } from '../../data/data.device-names';
import { DataDistance } from '../../data/data.distance';
import { DataDuration } from '../../data/data.duration';
import { DataHeartRateAvg } from '../../data/data.heart-rate-avg';
import { DataHeartRateMax } from '../../data/data.heart-rate-max';
import { DataRecoveryTime } from '../../data/data.recovery-time';
import { DataPower } from '../../data/data.power';
import { DataPowerCurve } from '../../data/data.power-curve';
import { DataPowerWattsPerKg } from '../../data/data.power-watts-per-kg';
import { DataTemperatureAvg } from '../../data/data.temperature-avg';
import { DataNumber } from '../../data/data.number';
import { DataWeight } from '../../data/data.weight';
import { WeightUnits } from '../../users/settings/user.unit.settings.interface';
import { DataStrokeRateAvg } from '../../data/data.stroke-rate-avg';
import { DataStartPosition } from '../../data/data.start-position';
import type { DataPositionInterface } from '../../data/data.position.interface';
import { DataTimerTime } from '../../data/data.timer-time';
import { DataTrainingStressScore } from '../../data/data.training-stress-score';
import { addGeneratedStat, isGeneratedStat } from '../../stats/generated-stat-ownership';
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
  const originalDistance = event.getDistance();

  if (!originalDistance) throw new Error('Expected an event distance summary');
  const distance = new DataDistance(originalDistance.getValue()), heart = new DataHeartRateMax(0);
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
    expect(candidate.getDistance()?.getValue()).toBe(legs === 1 ? 250 : 350);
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

it.each([0, 38])('prefers supplied cadence %s over generated stroke rate on native events', cadence => {
  const event = workout(1, ActivityTypes.Swimming);
  event.getFirstActivity().addStat(new DataStrokeRateAvg(35));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(isGeneratedStat(event, DataStrokeRateAvg.type)).toBe(true);
  event.addStat(new DataCadenceAvg(cadence));
  const options = new ActivityParsingOptions({ streams: { includeTypes: [DataDistance.type] } });

  for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON()), EventImporterJSON.getEventFromJSON(event.toJSON(), options)]) {
    EventUtilities.generateStatsForAll(candidate);
    expect(candidate.getStat(DataCadenceAvg.type)).toBeUndefined();
    expect(candidate.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(cadence);
    expect(isGeneratedStat(candidate, DataStrokeRateAvg.type)).toBe(false);
    expect(candidate.getFirstActivity().getStat(DataStrokeRateAvg.type)?.getValue()).toBe(35);
    candidate.addStat(new DataCadenceAvg(20));
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(cadence);
  }
});

it.each([0, 38])('resolves a swimming child’s supplied cadence %s without modifying its live stats', cadence => {
  const event = workout(1, ActivityTypes.Swimming);
  const activity = event.getFirstActivity();
  addGeneratedStat(activity, new DataStrokeRateAvg(35));
  EventUtilities.reGenerateStatsForEvent(event);
  activity.addStat(new DataCadenceAvg(cadence));
  const options = new ActivityParsingOptions({ streams: { includeTypes: [DataDistance.type] } });

  for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON()), EventImporterJSON.getEventFromJSON(event.toJSON(), options)]) {
    const child = candidate.getFirstActivity(), before = child.toJSON();

    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataCadenceAvg.type)).toBeUndefined();
    expect(candidate.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(cadence);
    expect(isGeneratedStat(candidate, DataStrokeRateAvg.type)).toBe(true);
    expect(child.toJSON()).toEqual(before);
  }
});

it('keeps canonical stroke rate and cycling cadence distinct in a mixed event', () => {
  const event = workout(2);
  const swim = event.getFirstActivity(), cycling = event.getLastActivity();
  swim.type = ActivityTypes.Swimming;
  cycling.addStat(new DataCadenceAvg(81));
  addGeneratedStat(swim, new DataStrokeRateAvg(35));
  swim.addStat(new DataCadenceAvg(39));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(39);
  expect(event.getStat(DataCadenceAvg.type)?.getValue()).toBe(81);
  expect(swim.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(35);
  expect(swim.getStat(DataCadenceAvg.type)?.getValue()).toBe(39);
  swim.addStat(new DataStrokeRateAvg(24));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(24);
  expect(event.getStat(DataCadenceAvg.type)?.getValue()).toBe(81);
});

it.each([DataActivityTypes.type, DataDeviceNames.type])('preserves in-place edits to generated %s arrays across serialization', type => {
  const event = workout(2);
  EventUtilities.reGenerateStatsForEvent(event);
  const array = event.getStat<string[]>(type)!.getValue();
  const previous = array.slice();
  const child = event.getFirstActivity();

  if (!(child instanceof Activity)) throw new Error('Expected native activity');
  const supplied = type === DataActivityTypes.type ? ActivityTypes.Walking : 'Edited device';

  expect(isGeneratedStat(event, type)).toBe(true);
  expect(() => child.editAndRecalculate(() => {
    array[0] = supplied;
    throw new Error('Abort');
  })).toThrow('Abort');
  expect(array).toEqual(previous);
  expect(isGeneratedStat(event, type)).toBe(true);
  array[0] = supplied;
  array.push(supplied);
  const edited = array.slice();
  const options = new ActivityParsingOptions({ streams: { includeTypes: [DataDistance.type] } });

  for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON()), EventImporterJSON.getEventFromJSON(event.toJSON(), options)]) {
    const activity = candidate.getFirstActivity();
    activity.type = ActivityTypes.Running;
    activity.creator.name = 'Revised device';
    const held = candidate.getStat<string[]>(type);

    EventUtilities.generateStatsForAll(candidate);
    expect(candidate.getStat(type)).toBe(held);
    expect(held?.getValue()).toEqual(edited);
    expect(isGeneratedStat(candidate, type)).toBe(false);
    candidate.removeStat(type);
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat<string[]>(type)?.getValue()[0]).toBe(type === DataActivityTypes.type ? ActivityTypes.Running : 'Revised device');
    expect(isGeneratedStat(candidate, type)).toBe(true);
  }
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
  expect(historical.getDistance()?.getValue()).toBe(200);
  expect(isGeneratedStat(historical, DataDistance.type)).toBe(false);
  historical.removeStat(DataDistance.type);
  EventUtilities.reGenerateStatsForEvent(historical);
  expect(historical.getDistance()?.getValue()).toBe(350);
  expect(isGeneratedStat(historical, DataDistance.type)).toBe(true);
});

it('isolates held event and child scalar statistics, including represented units and nonfinite values', () => {
  const event = workout(1), child = event.getFirstActivity();
  const heart = new DataHeartRateAvg(130), weight = new DataWeight(69.99123456789, WeightUnits.Pounds);
  child.addStat(heart);
  child.addStat(weight);
  child.addStat(new DataTemperatureAvg(-0));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataHeartRateAvg.type)).not.toBe(heart);
  expect(event.getStat(DataWeight.type)?.getDisplayUnit()).toBe(WeightUnits.Pounds);
  expect(event.getStat(DataWeight.type)?.getValue()).toBe(weight.getValue());
  expect(Object.is(event.getStat(DataTemperatureAvg.type)?.getValue(), -0)).toBe(true);
  heart.setValue(145);
  expect(event.getStat(DataHeartRateAvg.type)?.getValue()).toBe(130);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataHeartRateAvg.type)?.getValue()).toBe(145);
  expect(isGeneratedStat(event, DataHeartRateAvg.type)).toBe(true);
  event.getStat<number>(DataHeartRateAvg.type)!.setValue(0);
  expect(heart.getValue()).toBe(145);
  child.addStat(new DataTemperatureAvg(NaN));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(Number.isNaN(event.getStat(DataTemperatureAvg.type)?.getValue())).toBe(true);
  expect(event.getStat(DataHeartRateAvg.type)?.getValue()).toBe(0);
  expect(isGeneratedStat(event, DataHeartRateAvg.type)).toBe(false);
  const restored = EventImporterJSON.getEventFromJSON(event.toJSON());
  EventUtilities.reGenerateStatsForEvent(restored);
  expect(Number.isNaN(restored.getStat(DataTemperatureAvg.type)?.getValue())).toBe(true);
  expect(restored.getStat(DataHeartRateAvg.type)?.getValue()).toBe(0);
});

it('copies an unregistered caller metric without changing its concrete type or display configuration', () => {
  class CustomMetric extends DataNumber {
    static type = 'Synthetic custom metric';
    constructor(value: number, readonly label: string) { super(value); }
    getDisplayUnit() { return this.label; }
  }

  const event = workout(1), child = event.getFirstActivity();
  const custom = new CustomMetric(1.234567890123, 'custom unit');
  child.addStat(custom);
  EventUtilities.reGenerateStatsForEvent(event);
  const copied = event.getStat<number>(CustomMetric.type);
  expect(copied).toBeInstanceOf(CustomMetric);
  expect(copied).not.toBe(custom);
  expect(copied?.getDisplayUnit()).toBe('custom unit');
  expect(copied?.getValue()).toBe(custom.getValue());

  if (!copied) throw new Error('Expected copied custom metric');
  copied.setValue(0);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(CustomMetric.type)).toBe(copied);
  expect(custom.getValue()).toBe(1.234567890123);
});

const curveAt = (watts: number) => new DataPowerCurve([{ duration: new DataDuration(10), power: new DataPower(watts), wattsPerKg: new DataPowerWattsPerKg(0) }]);

it('owns shared curve points independently and detects a nested caller replacement of equal value', () => {
  const event = workout(1), child = event.getFirstActivity();
  child.powerCurve = curveAt(300);
  child.addStat(child.powerCurve);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.powerCurve).toBe(event.getStat(DataPowerCurve.type));
  expect(event.powerCurve).not.toBe(child.powerCurve);
  expect(event.powerCurve?.getValue()[0].power).not.toBe(child.powerCurve.getValue()[0].power);
  child.powerCurve.getValue()[0].power.setValue(350);
  expect(event.powerCurve?.getValue()[0].power.getValue()).toBe(300);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.powerCurve?.getValue()[0].power.getValue()).toBe(350);
  expect(event.powerCurve?.getValue()[0].wattsPerKg?.getValue()).toBe(0);

  if (!event.powerCurve) throw new Error('Expected owned event curve');
  event.powerCurve.getValue()[0].power = new DataPower(350);
  child.powerCurve.getValue()[0].power.setValue(400);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.powerCurve.getValue()[0].power.getValue()).toBe(350);
  expect(isGeneratedStat(event, DataPowerCurve.type)).toBe(false);
  expect(event.toJSON().powerCurveShared).toBe(true);
});

it.each([false, true])('restores a separate generated curve property without sharing or comparing independent sources (separate stat=%s)', separate => {
  const event = workout(1), child = event.getFirstActivity();
  child.powerCurve = curveAt(300);

  if (separate) child.addStat(curveAt(300));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.powerCurve).not.toBe(child.powerCurve);
  expect(event.powerCurve).not.toBe(event.getStat(DataPowerCurve.type));
  expect(event.toJSON().powerCurveGenerated).toBe(true);
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataDistance.type] } }));
  selected.getFirstActivity().powerCurve = curveAt(350);
  EventUtilities.reGenerateStatsForEvent(selected);
  expect(selected.powerCurve?.getValue()[0].power.getValue()).toBe(350);
  expect(selected.toJSON().powerCurveGenerated).toBe(true);
  const restored = EventImporterJSON.getEventFromJSON(selected.toJSON());
  restored.powerCurve = curveAt(350);
  restored.getFirstActivity().powerCurve = curveAt(400);
  EventUtilities.reGenerateStatsForEvent(restored);
  expect(restored.powerCurve.getValue()[0].power.getValue()).toBe(350);
  expect(restored.toJSON().powerCurveGenerated).toBeUndefined();

  const wire = selected.toJSON();
  wire.powerCurve = null;
  expect(() => EventImporterJSON.getEventFromJSON(wire)).toThrow('Invalid native generated event curve');
});

it('restores an owned generated curve mirror after a failed coordinated activity edit', () => {
  const event = workout(1), child = event.getFirstActivity();
  child.powerCurve = curveAt(300);
  EventUtilities.reGenerateStatsForEvent(event);
  const before = event.toJSON(), held = event.powerCurve;

  if (!(child instanceof Activity) || !held) throw new Error('Expected editable activity and event curve');
  expect(() => child.editAndRecalculate(() => {
    held.getValue()[0].power.setValue(400);
    throw new Error('abort');
  })).toThrow('abort');
  expect(event.powerCurve).toBe(held);
  expect(event.toJSON()).toEqual(before);
  expect(event.toJSON().powerCurveGenerated).toBe(true);
});

it('owns plain position coordinates separately and protects a nested event edit after reopening', () => {
  const event = workout(1), child = event.getFirstActivity();
  const position = new DataStartPosition({ latitudeDegrees: 1.123456789, longitudeDegrees: 0 });
  child.addStat(position);
  EventUtilities.reGenerateStatsForEvent(event);
  const copy = event.getStat<DataPositionInterface>(DataStartPosition.type);

  if (!copy) throw new Error('Expected copied position');
  expect(copy.getValue()).not.toBe(position.getValue());
  copy.getValue().longitudeDegrees = 2;
  expect(position.getValue().longitudeDegrees).toBe(0);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(isGeneratedStat(event, DataStartPosition.type)).toBe(false);
  const restored = EventImporterJSON.getEventFromJSON(event.toJSON());
  restored.getFirstActivity().addStat(new DataStartPosition({ latitudeDegrees: 3, longitudeDegrees: 4 }));
  EventUtilities.reGenerateStatsForEvent(restored);
  expect(restored.getStat(DataStartPosition.type)?.getValue()).toEqual({ latitudeDegrees: 1.123456789, longitudeDegrees: 2 });
});
