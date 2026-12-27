import { Activity } from '../../activities/activity';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { ActivityTypes } from '../../activities/activity.types';
import { setRecordingTimeline } from '../../activities/activity-recording-timeline';
import { Creator } from '../../creators/creator';
import { DataCadenceAvg } from '../../data/data.cadence-avg';
import { DataDuration } from '../../data/data.duration';
import { DataGradeAvg } from '../../data/data.grade-avg';
import { DataGradeAdjustedSpeedAvg } from '../../data/data.grade-adjusted-speed-avg';
import { DataPaceAvg } from '../../data/data.pace-avg';
import { DataSpeedAvg } from '../../data/data.speed-avg';
import { DataSwimPaceAvg } from '../../data/data.swim-pace-avg';
import { DataTimerTime } from '../../data/data.timer-time';
import { DataVerticalSpeedAvg } from '../../data/data.vertical-speed-avg';
import { DataStartEvent } from '../../data/data.start-event';
import { DataStopEvent } from '../../data/data.stop-event';
import { Stream } from '../../streams/stream';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { FileType } from '../adapters/file-type.enum';
import { Event } from '../event';
import { ActivityUtilities } from './activity.utilities';
import { EventUtilities } from './event.utilities';

const selection = new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } });
const fields = [DataSpeedAvg, DataGradeAdjustedSpeedAvg, DataGradeAvg, DataCadenceAvg];
const recordings = ['Speed', 'Grade Adjusted Speed', 'Grade', 'Cadence'];

function leg(start: number, duration: number, values: readonly number[], subdivision = false, window = duration, fraction = 0) {
  const activity = new Activity(new Date(start), new Date(start + window), ActivityTypes.Running, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));

  if (fraction) setRecordingTimeline(activity, { start: 0, end: window, originFractionMs: fraction });
  activity.addStat(new DataTimerTime(window / 1000));
  activity.addStat(new DataDuration(window / 1000));

  for (let index = 0; index < recordings.length; index++) {
    const period = subdivision ? duration / 2 : duration;
    const samples = Array.from({ length: subdivision ? 2 : 1 }, (_, step) => ({ time: step * period, value: values[index], evidence: { interval: { direction: 'starting' as const, durationMs: period } } }));
    activity.addStream(Stream.fromSamples(recordings[index], samples));
  }

  activity.recalculate();

  return activity;
}

function eventFor(activities: Activity[]) {
  const event = new Event('Synthetic', new Date(0), new Date(20000), FileType.FIT);
  event.addActivities(activities);
  EventUtilities.reGenerateStatsForEvent(event);

  return event;
}

it.each([false, true])('shares equivalent eligible forward intervals and isolates conflicts (conflicting speed %s)', conflict => {
  const first = leg(0, 4000, [2, 4, -4, 80], false, 12000);
  const second = leg(2000, 4000, [conflict ? 3 : 2, 4, -4, 80], true, 12000);
  const third = leg(6000, 2000, [6, 8, 8, 104], false, 12000);
  const event = eventFor([third, second, first]);
  const childValues = event.getActivities().map(activity => fields.map(Field => activity.getStat(Field.type)?.getValue()));
  const partial = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
  const expected = [conflict ? undefined : 3, 5, -1, 86];
  expect(partial.toJSON().observationOverlaps?.some(proof => proof.family === DataPaceAvg.type)).toBe(false);

  for (const candidate of [event, partial, EventImporterJSON.getEventFromJSON(partial.toJSON(), selection)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(fields.map(Field => candidate.getStat(Field.type)?.getValue())).toEqual(expected);
    expect(candidate.getStat(DataPaceAvg.type)?.getValue()).toBe(conflict ? undefined : 1000 / 3);
    expect(candidate.getActivities().map(activity => fields.map(Field => activity.getStat(Field.type)?.getValue()))).toEqual(childValues);
    const array = ActivityUtilities.getSummaryStatsForActivities(candidate.getActivities());
    expect(fields.map(Field => array.find(stat => stat.getType() === Field.type)?.getValue())).toEqual(expected);
  }

  const detached = partial.getActivities()[2];
  partial.removeActivity(detached);
  EventUtilities.reGenerateStatsForEvent(partial);
  expect(fields.map(Field => partial.getStat(Field.type)?.getValue())).toEqual([conflict ? undefined : 2, 4, -4, 80]);
  partial.addActivity(detached);
  EventUtilities.reGenerateStatsForEvent(partial);
  expect(fields.map(Field => partial.getStat(Field.type)?.getValue())).toEqual(expected);

  const saved = partial.toJSON();
  const proof = saved.observationOverlaps?.find(item => item.family === DataGradeAvg.type && item.members.length === 2);

  if (!proof?.result) throw new Error('Expected retained interval proof');
  proof.result.numerator += 1;
  expect(() => EventImporterJSON.getEventFromJSON(saved)).toThrow('Invalid native observation overlap evidence');
});

it('retains the sport-specific speed integral when a general speed conflict involves another sport', () => {
  const first = leg(0, 4000, [2, 4, -4, 80]);
  const second = leg(2000, 4000, [2, 4, -4, 80]);
  const swimmer = new Activity(new Date(1000), new Date(5000), ActivityTypes.Swimming, new Creator('Synthetic'));
  swimmer.addStat(new DataTimerTime(4));
  swimmer.addStream(Stream.fromSamples('Speed', [{ time: 0, value: 1, evidence: { interval: { direction: 'starting', durationMs: 4000 } } }]));
  swimmer.recalculate();
  const event = eventFor([second, swimmer, first]);
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);

  for (const candidate of [event, selected, EventImporterJSON.getEventFromJSON(selected.toJSON(), selection)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataSpeedAvg.type)).toBeUndefined();
    expect(candidate.getStat(DataPaceAvg.type)?.getValue()).toBe(500);
    expect(candidate.getStat(DataSwimPaceAvg.type)?.getValue()).toBe(100);
  }

  const detached = selected.getActivities().find(activity => activity.type === ActivityTypes.Swimming)!;
  selected.removeActivity(detached);
  EventUtilities.reGenerateStatsForEvent(selected);
  expect(selected.getStat(DataSpeedAvg.type)?.getValue()).toBe(2);
  const reopened = EventImporterJSON.getEventFromJSON(selected.toJSON(), selection);
  EventUtilities.reGenerateStatsForEvent(reopened);
  expect(reopened.getStat(DataSpeedAvg.type)?.getValue()).toBe(2);
  expect(reopened.getStat(DataPaceAvg.type)?.getValue()).toBe(500);
  selected.addActivity(detached);
  EventUtilities.reGenerateStatsForEvent(selected);
  expect(selected.getStat(DataSpeedAvg.type)).toBeUndefined();
  expect(selected.getStat(DataPaceAvg.type)?.getValue()).toBe(500);
});

it('keeps independently reported means without inventing their positions', () => {
  const first = leg(0, 4000, [2, 4, -4, 80]);
  const second = leg(2000, 4000, [2, 4, -4, 80]);
  second.addStat(new DataSpeedAvg(2));
  const event = eventFor([first, second]);

  expect(event.getStat(DataSpeedAvg.type)).toBeUndefined();
  expect(event.getStat(DataPaceAvg.type)).toBeUndefined();
  expect(event.getStat(DataCadenceAvg.type)?.getValue()).toBe(80);
  event.addStat(new DataSpeedAvg(0));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataSpeedAvg.type)?.getValue()).toBe(0);
  expect(second.getStat(DataSpeedAvg.type)?.getValue()).toBe(2);
});

it.each([0, 2000, 4000])('retains individual reported forward means and withholds only uncertain overlap (%s ms)', offset => {
  const types = [...fields, DataVerticalSpeedAvg], left = [2, 4, -4, 80, 0.4], right = [4, 8, 8, 104, 0.8];

  const make = (start: number, values: readonly number[]) => {
    const activity = new Activity(new Date(start), new Date(start + 4000), ActivityTypes.Running, new Creator('Synthetic'));
    activity.addStat(new DataTimerTime(4));
    activity.addStat(new DataDuration(4));
    types.forEach((Field, index) => activity.addStat(new Field(values[index])));

    return activity;
  };

  for (const equal of [false, true]) {
    const first = make(0, left), second = make(offset, equal ? left : right);

    for (const order of [[first, second], [second, first]]) {
      const event = eventFor(order);
      const expected = offset === 4000 ? equal ? left : [3, 6, 2, 92, 0.6] : undefined;
      const original = event.getActivities().map(activity => activity.toJSON());

      for (const copy of [event, EventImporterJSON.getEventFromJSON(event.toJSON()), EventImporterJSON.getEventFromJSON(event.toJSON(), selection)]) {
        EventUtilities.reGenerateStatsForEvent(copy);
        types.forEach((Field, index) => {
          const actual = copy.getStat<number>(Field.type)?.getValue();

          if (expected) expect(actual).toBeCloseTo(expected[index], 10);
          else expect(actual).toBeUndefined();
        });
        copy.addStat(new DataGradeAvg(0));
        EventUtilities.reGenerateStatsForEvent(copy);
        expect(copy.getStat(DataGradeAvg.type)?.getValue()).toBe(0);
      }

      expect(event.getActivities().map(activity => activity.toJSON())).toEqual(original);
    }
  }
});

it('retains additive reported means on distinct explicitly located active sections', () => {
  const first = new Activity(new Date(0), new Date(8000), ActivityTypes.Running, new Creator('Synthetic'));
  const second = new Activity(new Date(0), new Date(8000), ActivityTypes.Running, new Creator('Synthetic'));
  first.setAllEvents([new DataStopEvent(4)]);
  second.setAllEvents([new DataStopEvent(0), new DataStartEvent(4)]);
  first.addStat(new DataSpeedAvg(2));
  second.addStat(new DataSpeedAvg(4));

  for (const child of [first, second]) {
    child.addStat(new DataTimerTime(4));
    child.addStat(new DataDuration(4));
  }

  const event = eventFor([first, second]);

  for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON(), selection)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataSpeedAvg.type)?.getValue()).toBe(3);
    expect(candidate.getStat(DataPaceAvg.type)?.getValue()).toBe(1000 / 3);
  }
});

it.each([0, 0.000001, 0.000002])('distinguishes touching and one-nanosecond overlap on a fractional origin (%s)', fraction => {
  const origin = Date.UTC(2026, 1, 1), first = leg(origin, 4000, [2, 4, -4, 80], false, 4000, 0.000001);
  const second = leg(origin + 4000, 4000, [4, 4, -4, 80], false, 4000, fraction);
  const event = eventFor([first, second]);
  const expected = fraction === 0 ? undefined : 3;

  for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON(), selection)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataSpeedAvg.type)?.getValue()).toBe(expected);
    expect(candidate.getStat(DataGradeAdjustedSpeedAvg.type)?.getValue()).toBe(4);
    expect(candidate.getStat(DataCadenceAvg.type)?.getValue()).toBe(80);
  }
});

it.each([DataSpeedAvg, DataCadenceAvg])('keeps exact retained interval evidence independent of exported JSON (%p)', Field => {
  const first = leg(0, 4000, [2.123456789, 4, -4, 80.123456789], false, 4000, 0.000001);
  const second = leg(2000, 4000, [2.123456789, 4, -4, 80.123456789], false, 4000, 0.000002);
  const selected = EventImporterJSON.getEventFromJSON(eventFor([first, second]).toJSON(), selection);
  EventUtilities.reGenerateStatsForEvent(selected);
  const input = selected.toJSON(), reopened = EventImporterJSON.getEventFromJSON(input);
  const nested = EventImporterJSON.getEventFromJSON(reopened.toJSON(), selection);
  const expected = selected.getStat(Field.type)?.getValue();

  const tamper = (wire: ReturnType<Event['toJSON']>) => {
    const proof = wire.observationOverlaps?.find(item => item.family === Field.type);

    if (!proof?.result?.exact) throw new Error('Expected exact interval evidence');
    Object.assign(proof.result.exact, { numerator: '1' });
  };

  tamper(input);
  expect(() => EventImporterJSON.getEventFromJSON(input)).toThrow();

  for (const candidate of [selected, reopened, nested]) {
    const before = candidate.toJSON();
    const output = candidate.toJSON();
    tamper(output);
    expect(() => EventImporterJSON.getEventFromJSON(output)).toThrow();
    expect(candidate.toJSON()).toEqual(before);
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(Field.type)?.getValue()).toBe(expected);
    expect(ActivityUtilities.getSummaryStatsForActivities(candidate.getActivities()).find(stat => stat.getType() === Field.type)?.getValue()).toBe(expected);
    const child = candidate.getActivities()[0];

    const rollbackOutput = candidate.toJSON();
    expect(() => child.editAndRecalculate!(() => {
      child.endDate = new Date(+child.endDate - 1000);
      tamper(rollbackOutput);
      throw new Error('Abort evidence edit');
    })).toThrow('Abort evidence edit');
    expect(() => EventImporterJSON.getEventFromJSON(rollbackOutput)).toThrow();
    expect(candidate.toJSON()).toEqual(before);
    const copy = EventImporterJSON.getEventFromJSON(candidate.toJSON(), selection);
    EventUtilities.reGenerateStatsForEvent(copy);
    expect(copy.getStat(Field.type)?.getValue()).toBe(expected);
  }
});

it('holds and restores a detached forward component on its original clock', () => {
  const event = eventFor([leg(0, 4000, [2, 4, -4, 80]), leg(2000, 4000, [2, 4, -4, 80]), leg(6000, 2000, [6, 8, 8, 104])]);
  const partial = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
  const first = partial.getActivities()[0];
  first.endDate = new Date(3000);
  EventUtilities.reGenerateStatsForEvent(partial);
  expect(partial.getStat(DataSpeedAvg.type)).toBeUndefined();

  const reopened = EventImporterJSON.getEventFromJSON(partial.toJSON(), selection);
  const child = reopened.getActivities()[0];
  child.endDate = new Date(4000);
  EventUtilities.reGenerateStatsForEvent(reopened);
  expect(reopened.getStat(DataSpeedAvg.type)?.getValue()).toBe(3);
});
