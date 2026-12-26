import { Activity } from '../../activities/activity';
import type { ActivityInterface } from '../../activities/activity.interface';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { ActivityTypes } from '../../activities/activity.types';
import { recordingRowBounds, recordingTimeline, setRowBoundsOnClock } from '../../activities/activity-recording-timeline';
import { Creator } from '../../creators/creator';
import { DataMovingTime } from '../../data/data.moving-time';
import { DataSpeedAvg } from '../../data/data.speed-avg';
import { DataSpeedMin } from '../../data/data.speed-min';
import { DataSpeedMax } from '../../data/data.speed-max';
import { DataTemperatureAvg } from '../../data/data.temperature-avg';
import { DataTemperatureMax } from '../../data/data.temperature-max';
import { DataTemperatureMin } from '../../data/data.temperature-min';
import { DataTimerTime } from '../../data/data.timer-time';
import { Lap } from '../../laps/lap';
import { LapTypes } from '../../laps/lap.types';
import { isGeneratedStat } from '../../stats/generated-stat-ownership';
import { Stream } from '../../streams/stream';
import { isNativeStream } from '../../streams/stream-views';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';

const selected = new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } });
const early = { start: 250.125, end: 250.375 }, late = { start: 250.375, end: 250.75 };

function fixture() {
  const activity = new Activity(new Date(0), new Date(1000), ActivityTypes.Cycling, new Creator('Synthetic'));

  activity.addStat(new DataTimerTime(1));
  activity.addStream(Stream.fromSamples('Temperature', [early, late].map((bounds, index) => ({
    time: bounds.start, value: index ? 150 : 50, evidence: { interval: { direction: 'starting', durationMs: bounds.end - bounds.start } }
  }))));

  for (const [id, bounds] of [early, late].entries()) {
    const lap = new Lap(new Date(250), new Date(250), id, LapTypes.Manual);

    setRowBoundsOnClock(0, recordingTimeline(activity), lap, bounds);
    activity.addLap(lap);
  }

  activity.recalculate();

  return activity;
}

it('retains the previous fractional row while a generated lap summary awaits recalculation', () => {
  const activity = fixture(), lap = activity.getLaps()[0];
  const stream = activity.getStream('Temperature');

  if (!isNativeStream(stream)) throw new Error('Expected native measurement recording');
  const source = stream.getSamples();
  const unchanged = activity.getLaps()[1].getStat(DataTemperatureAvg.type);

  expect(lap.getStat(DataTemperatureAvg.type)?.getValue()).toBe(50);
  setRowBoundsOnClock(0, recordingTimeline(activity), lap, late);
  expect(activity.hasStaleCalculations()).toBe(true);
  const wire = activity.toJSON();

  expect(wire.laps[0].pendingRecordingBounds).toMatchObject({ ...early, dateStart: 250, dateEnd: 250 });
  expect(wire.laps[1].pendingRecordingBounds).toBeUndefined();

  for (const reopened of [activity.clone(), EventImporterJSON.getActivityFromJSON(wire)]) {
    const row = reopened.getLaps()[0];

    expect(reopened.hasStaleCalculations?.()).toBe(true);
    expect(row.getStat(DataTemperatureAvg.type)?.getValue()).toBe(50);
    reopened.recalculate?.();
    expect(row.getStat(DataTemperatureAvg.type)?.getValue()).toBe(150);
    expect(reopened.hasStaleCalculations?.()).toBe(false);
    expect(reopened.toJSON().laps[0].pendingRecordingBounds).toBeUndefined();
  }

  const undone = EventImporterJSON.getActivityFromJSON(wire);

  setRowBoundsOnClock(0, recordingTimeline(undone), undone.getLaps()[0], early);
  expect(undone.hasStaleCalculations?.()).toBe(false);
  expect(undone.getLaps()[0].getStat(DataTemperatureAvg.type)?.getValue()).toBe(50);
  activity.recalculate();
  expect(lap.getStat(DataTemperatureAvg.type)?.getValue()).toBe(150);
  expect(activity.getLaps()[1].getStat(DataTemperatureAvg.type)).toBe(unchanged);
  expect(activity.getStream('Temperature')).toBe(stream);
  expect(stream.getSamples()).toEqual(source);
});

it('refuses a changed detached generated row atomically and preserves supplied fields', () => {
  const activity = EventImporterJSON.getActivityFromJSON(fixture().toJSON(), selected);
  const lap = activity.getLaps()[0], previous = activity.toJSON();
  const move = () => setRowBoundsOnClock(0, recordingTimeline(activity), lap, late);

  expect(() => activity.editAndRecalculate!(move)).toThrow('original Temperature recording');
  expect(activity.toJSON()).toEqual(previous);
  expect(activity.getLaps()[0]).toBe(lap);
  lap.addStat(new DataTemperatureAvg(50));
  lap.addStat(new DataTemperatureMin(50));
  lap.addStat(new DataTemperatureMax(50));
  activity.editAndRecalculate!(move);
  expect(lap.getStat(DataTemperatureAvg.type)?.getValue()).toBe(50);
  expect(isGeneratedStat(lap, DataTemperatureAvg.type)).toBe(false);
  expect(activity.hasStaleCalculations?.()).toBe(false);
});

it('recalculates a pending complete lap on a cropped recording clock', () => {
  const activity = fixture();

  setRowBoundsOnClock(0, recordingTimeline(activity), activity.getLaps()[0], late);
  activity.cropPrecise({ start: 200, end: 800 });
  expect(activity.hasStaleCalculations()).toBe(false);
  expect(activity.getLaps()[0].getStat(DataTemperatureAvg.type)?.getValue()).toBe(150);
  expect(activity.toJSON().laps[0].pendingRecordingBounds).toBeUndefined();
  expect(EventImporterJSON.getActivityFromJSON(activity.toJSON()).getLaps()[0].getStat(DataTemperatureAvg.type)?.getValue()).toBe(150);
});

it('rejects a pending row declaration that cannot identify the actual preceding Dates and clock', () => {
  const activity = fixture();

  setRowBoundsOnClock(0, recordingTimeline(activity), activity.getLaps()[0], late);
  const wire = activity.toJSON();
  const prior = wire.laps[0].pendingRecordingBounds!;

  for (const pending of [{ ...prior, dateStart: 251 }, { ...prior, activityDateStart: 1 }, { ...prior, start: 251 },
    { ...prior, end: 200 }, { ...prior, ...late }]) {
    const invalid = { ...wire, laps: wire.laps.map((row, index) => index ? row : { ...row, pendingRecordingBounds: pending }) };

    expect(() => EventImporterJSON.getActivityFromJSON(invalid)).toThrow(/row recording bounds/);
    expect(() => EventImporterJSON.getActivityFromJSON(invalid, selected)).toThrow(/row recording bounds/);
  }
});

function regularFixture(type: string) {
  const activity = new Activity(new Date(0), new Date(10000), ActivityTypes.Cycling, new Creator('Synthetic'));
  const lap = new Lap(new Date(5100), new Date(9100), 1, LapTypes.Manual);

  activity.addStat(new DataTimerTime(10));
  activity.addStream(Stream.fromSamples(type, Array.from({ length: 10 }, (_, index) => ({
    time: index * 1000, value: index < 5 ? 2 : 4, evidence: type === 'Heart Rate' ? undefined : { interval: { direction: 'starting' as const, durationMs: 1000 } }
  }))));
  activity.addLap(lap);
  activity.recalculate();

  return activity;
}

it.each(['Power', 'Heart Rate'])('requires the detached %s recording for a changed generated lap', type => {
  const activity = EventImporterJSON.getActivityFromJSON(regularFixture(type).toJSON(), selected);
  const lap = activity.getLaps()[0], before = activity.toJSON();

  expect(() => activity.editAndRecalculate!(() => {
    lap.startDate.setTime(100);
    lap.endDate.setTime(4100);
  })).toThrow(`original ${type} recording`);
  expect(activity.toJSON()).toEqual(before);
});

it.each([true, false])('keeps the original source requirement for generated moving time (%s)', generated => {
  const source = regularFixture('Speed'), row = source.getLaps()[0];

  row.addStat(new DataSpeedAvg(4));
  row.addStat(new DataSpeedMin(4));
  row.addStat(new DataSpeedMax(4));

  if (!generated) row.addStat(new DataMovingTime(0));
  const activity = EventImporterJSON.getActivityFromJSON(source.toJSON(), selected);
  const lap = activity.getLaps()[0], before = activity.toJSON();

  const move = () => activity.editAndRecalculate!(() => {
    lap.startDate.setTime(100);
    lap.endDate.setTime(2100);
  });

  if (generated) {
    expect(move).toThrow('original native speed');
    expect(activity.toJSON()).toEqual(before);
  } else {
    move();
    expect(lap.getStat(DataMovingTime.type)?.getValue()).toBe(0);
    expect(lap.getStat(DataSpeedAvg.type)?.getValue()).toBe(4);
    expect(activity.hasStaleCalculations?.()).toBe(false);
  }
});

it('retains the old activity Date association only for laps with changed relative support', () => {
  const activity = regularFixture('Temperature'), fixed = activity.getLaps()[0];
  const translated = new Lap(new Date(100), new Date(2100), 2, LapTypes.Manual);

  activity.addLap(translated);
  activity.recalculate();

  const shift = (target: ActivityInterface, delta: number) => {
    target.startDate.setTime(delta);
    target.endDate.setTime(10000 + delta);
    target.getLaps()[1].startDate.setTime(100 + delta);
    target.getLaps()[1].endDate.setTime(2100 + delta);
  };

  shift(activity, 2000);
  const wire = activity.toJSON();

  expect(wire.laps[0].pendingRecordingBounds).toMatchObject({ start: 5100, end: 9100, activityDateStart: 0 });
  expect(wire.laps[1].pendingRecordingBounds).toBeUndefined();
  expect(wire.recording?.calculationState?.pendingRecordingBounds?.dateAssociation?.dateStart).toBe(0);

  const reopened = EventImporterJSON.getActivityFromJSON(wire);

  expect(reopened.hasStaleCalculations?.()).toBe(true);
  expect(reopened.getLaps()[0].getStat(DataTemperatureAvg.type)?.getValue()).toBe(4);
  expect(reopened.getLaps()[1].getStat(DataTemperatureAvg.type)?.getValue()).toBe(2);

  for (const target of [activity.clone(), reopened]) {
    target.recalculate?.();
    expect(target.getLaps()[0].getStat(DataTemperatureAvg.type)?.getValue()).toBeCloseTo(3.05);
    expect(target.getLaps()[1].getStat(DataTemperatureAvg.type)?.getValue()).toBe(2);
    expect(target.hasStaleCalculations?.()).toBe(false);
  }

  const detached = EventImporterJSON.getActivityFromJSON(wire, selected);

  expect(() => detached.recalculate?.()).toThrow('original Temperature recording');
  expect(detached.toJSON()).toEqual(EventImporterJSON.getActivityFromJSON(wire, selected).toJSON());
  shift(detached, 0);
  expect(detached.hasStaleCalculations?.()).toBe(false);
  expect(detached.getLaps()[0].getStat(DataTemperatureAvg.type)?.getValue()).toBe(4);
  detached.getLaps()[1].startDate.setTime(300);
  expect(EventImporterJSON.getActivityFromJSON(detached.toJSON()).hasStaleCalculations?.()).toBe(true);
  expect(fixed.getStat(DataTemperatureAvg.type)?.getValue()).toBe(4);
});

it.each(['start', 'end'] as const)('preserves the untouched precise lap endpoint on a one-sided %s Date edit', edge => {
  const activity = fixture(), lap = activity.getLaps()[0];
  const date = lap[`${edge}Date`];

  date.setTime(edge === 'start' ? 100 : 400);
  const changed = { ...early, [edge]: +date };
  const wire = activity.toJSON();
  const reopened = EventImporterJSON.getActivityFromJSON(wire);
  const undo = EventImporterJSON.getActivityFromJSON(wire);

  for (const target of [activity, activity.clone(), reopened]) {
    const row = target.getLaps()[0];

    expect(recordingRowBounds(target, row)).toEqual(changed);
    target.recalculate?.();
    expect(recordingRowBounds(target, row)).toEqual(changed);
    expect(EventImporterJSON.getActivityFromJSON(target.toJSON()).toJSON().laps[0].recordingBounds).toEqual(changed);
  }

  undo.getLaps()[0][`${edge}Date`].setTime(250);
  expect(recordingRowBounds(undo, undo.getLaps()[0])).toEqual(early);
  expect(undo.hasStaleCalculations?.()).toBe(false);
});

it.each(['start', 'end'] as const)('does not revive a replaced precise %s after the Date edit settles', edge => {
  const activity = regularFixture('Temperature'), row = activity.getLaps()[0];
  const original = { start: 3100.125, end: 5100.75 };

  row.startDate.setTime(3100);
  row.endDate.setTime(5100);
  setRowBoundsOnClock(0, recordingTimeline(activity), row, original);
  activity.recalculate();

  const date = row[`${edge}Date`];
  const moved = edge === 'start' ? 2100 : 4100;
  const restored = Math.floor(original[edge]);

  date.setTime(moved);
  date.setTime(restored);
  expect(recordingRowBounds(activity, row)).toEqual(original);

  expect(() => activity.editAndRecalculate(() => {
    date.setTime(moved);
    throw new Error('Cancel');
  })).toThrow('Cancel');
  expect(recordingRowBounds(activity, row)).toEqual(original);

  activity.editAndRecalculate(() => date.setTime(moved));
  const settled = { ...original, [edge]: moved };

  expect(recordingRowBounds(activity, row)).toEqual(settled);
  const reopened = EventImporterJSON.getActivityFromJSON(activity.toJSON());
  const expected = { ...original, [edge]: restored };

  for (const target of [activity, activity.clone(), reopened]) {
    const lap = target.getLaps()[0];

    lap[`${edge}Date`].setTime(restored);
    expect(recordingRowBounds(target, lap)).toEqual(expected);
    target.recalculate?.();
    expect(recordingRowBounds(target, lap)).toEqual(expected);
    expect(EventImporterJSON.getActivityFromJSON(target.toJSON()).toJSON().laps[0].recordingBounds).toEqual(expected);
  }
});

it.each([true, false])('requalifies a saved generated lap mean from its original recording (%s)', generated => {
  const activity = regularFixture('Temperature'), wire = activity.toJSON();

  wire.laps[0].stats[DataTemperatureAvg.type] = 3;
  wire.laps[0].stats[DataTemperatureMin.type] = 2;

  if (!generated) wire.laps[0].generatedStatTypes = wire.laps[0].generatedStatTypes?.filter(type => type !== DataTemperatureAvg.type);
  const reopened = EventImporterJSON.getActivityFromJSON(wire);
  const row = reopened.getLaps()[0];

  expect(row.getStat(DataTemperatureAvg.type)?.getValue()).toBe(3);
  expect(row.getStat(DataTemperatureMin.type)?.getValue()).toBe(2);

  reopened.recalculate?.();
  expect(row.getStat(DataTemperatureAvg.type)?.getValue()).toBe(generated ? 4 : 3);
  expect(isGeneratedStat(row, DataTemperatureAvg.type)).toBe(generated);
  expect(row.getStat(DataTemperatureMin.type)?.getValue()).toBe(4);
  expect(row.getStat(DataTemperatureMax.type)?.getValue()).toBe(4);
});
