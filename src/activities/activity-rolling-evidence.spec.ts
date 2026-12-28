import { Activity } from './activity';
import { ActivityParsingOptions } from './activity-parsing-options';
import { ActivityTypes } from './activity.types';
import { Creator } from '../creators/creator';
import { DataPower } from '../data/data.power';
import { DataPowerNormalized } from '../data/data.power-normalized';
import { DataSpeed } from '../data/data.speed';
import { DataTrainingStressScore } from '../data/data.training-stress-score';
import { EventImporterJSON } from '../events/adapters/importers/json/importer.json';
import { isGeneratedStat, withGeneratedStats } from '../stats/generated-stat-ownership';
import { Stream } from '../streams/stream';

it.each([
  ['power', 0, 0], ['power', 100, 1], ['pace', 0, 0], ['pace', 1, 1]
] as const)('retains exact %s rolling evidence only for its own stat (%s, %s ms shortfall)', (metric, value, shortfall) => {
  const end = 61000 - shortfall;
  const power = metric === 'power', field = power ? 'powerRollingTails' : 'paceRollingTails';
  const Stat = power ? DataPowerNormalized : DataTrainingStressScore;

  const source = new Activity(new Date(0), new Date(end), power ? ActivityTypes.Cycling : ActivityTypes.Running,
    new Creator('Test'), new ActivityParsingOptions({ tss: { overrides: { functionalThresholdPace: 1 } } }));

  source.addStream(Stream.fromSamples(power ? DataPower.type : DataSpeed.type,
    Array.from({ length: 61 }, (_, second) => ({ time: second * 1000, value }))));
  source.recalculate();
  const full = source.toJSON(), expected = shortfall ? [{ start: 0, end, scheduledEnd: 61000 }] : [];
  expect(full.recording?.calculationState?.[field]).toEqual(power && !shortfall ? undefined : expected);
  const selection = new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } });
  const selected = EventImporterJSON.getActivityFromJSON(full, selection);
  const stat = selected.getStat(Stat.type), score = stat?.getValue();
  expect(score).toEqual(expect.any(Number));
  expect(isGeneratedStat(selected, Stat.type)).toBe(true);

  if (!value) expect(score).toBe(0);
  const wire = selected.toJSON(), state = wire.recording?.calculationState;
  expect(state?.[field]).toEqual(expected);
  expect(selected.getStat(Stat.type)).toBe(stat);
  const reopened = EventImporterJSON.getActivityFromJSON(wire);
  expect(reopened.toJSON().recording?.calculationState?.[field]).toEqual(expected);
  expect(reopened.getStat(Stat.type)?.getValue()).toBe(score);

  // Even another generated result of exactly the same value has its own identity.
  const replacement = new Stat(Number(score));
  withGeneratedStats([selected], () => selected.addStat(replacement));
  expect(isGeneratedStat(selected, Stat.type)).toBe(true);
  expect(selected.getStat(Stat.type)).toBe(replacement);
  expect(selected.toJSON().recording?.calculationState?.[field]).toBeUndefined();

  // A caller-owned same-valued result also cannot inherit the former witness.
  reopened.addStat(new Stat(Number(score)));
  const independent = reopened.toJSON();
  expect(independent.recording?.calculationState?.[field]).toBeUndefined();

  if (!independent.recording?.calculationState || !state) throw new Error('Expected calculation state');
  independent.recording.calculationState[field] = expected;
  expect(() => EventImporterJSON.getActivityFromJSON(independent)).toThrow(power ?
    'Native rolling power evidence requires generated normalized power' : 'Native rolling pace evidence requires generated pace score');

  delete state[field];
  const historical = EventImporterJSON.getActivityFromJSON(wire);
  expect(historical.toJSON().recording?.calculationState?.[field]).toBeUndefined();
  expect(historical.getStat(Stat.type)?.getValue()).toBe(score);
});
