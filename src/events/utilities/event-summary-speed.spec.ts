import { Activity } from '../../activities/activity';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { ActivityTypes } from '../../activities/activity.types';
import { Creator } from '../../creators/creator';
import { DataActivityTypes } from '../../data/data.activity-types';
import { DataDuration } from '../../data/data.duration';
import { DataGradeAdjustedPaceAvg, DataGradeAdjustedPaceAvgMinutesPerMile } from '../../data/data.grade-adjusted-pace-avg';
import { DataGradeAdjustedSpeedAvg } from '../../data/data.grade-adjusted-speed-avg';
import { DataPaceAvg, DataPaceAvgMinutesPerMile } from '../../data/data.pace-avg';
import { DataSpeedAvg } from '../../data/data.speed-avg';
import { DataSpeedMax } from '../../data/data.speed-max';
import { DataStartEvent } from '../../data/data.start-event';
import { DataStopEvent } from '../../data/data.stop-event';
import { DataSwimPaceAvg, DataSwimPaceAvgMinutesPer100Yard } from '../../data/data.swim-pace-avg';
import { DataTimerTime } from '../../data/data.timer-time';
import { isGeneratedStat } from '../../stats/generated-stat-ownership';
import { Stream } from '../../streams/stream';
import { isNativeStream } from '../../streams/stream-views';
import { FileType } from '../adapters/file-type.enum';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { Event } from '../event';
import { EventSummary } from '../event-summary';
import { EventUtilities } from './event.utilities';

const selected = new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } });

function leg(start: number, sport: ActivityTypes, speed: number, support: number, type = 'Speed') {
  const activity = new Activity(new Date(start), new Date(start + 60000), sport, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));

  activity.addStat(new DataTimerTime(60));
  activity.addStat(new DataDuration(60));
  activity.addStream(Stream.fromSamples(type, [{ time: 0, value: speed, evidence: { interval: { direction: 'starting', durationMs: support } } }]));
  activity.recalculate();

  return activity;
}

function eventFor(activities: Activity[]) {
  const event = new Event('Synthetic', new Date(0), new Date(activities.length * 60000), FileType.FIT);

  event.addActivities(activities);
  EventUtilities.reGenerateStatsForEvent(event);

  return event;
}

it('weights native speed by original support and derives compatible event pace across stream selection', () => {
  const first = leg(0, ActivityTypes.Running, 2, 10000), second = leg(60000, ActivityTypes.TrailRunning, 4, 30000);
  const event = eventFor([second, first]);

  expect(first.getCalculationEvidence()?.aggregations?.find(item => item.family === DataSpeedAvg.type)).toMatchObject({ numerator: 20000, denominator: 10000, recordings: [{ type: 'Speed' }] });
  expect(second.getCalculationEvidence()?.aggregations?.find(item => item.family === DataSpeedAvg.type)).toMatchObject({ numerator: 120000, denominator: 30000 });
  const partial = EventImporterJSON.getEventFromJSON(event.toJSON(), selected);

  for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON()), partial, EventImporterJSON.getEventFromJSON(partial.toJSON())]) {
    const before = candidate.getActivities().map(activity => activity.toJSON());

    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataSpeedAvg.type)?.getValue()).toBe(3.5);
    expect(candidate.getStat(DataPaceAvg.type)?.getValue()).toBe(1000 / 3.5);
    expect(candidate.getStat(DataPaceAvgMinutesPerMile.type)?.getValue()).toBeCloseTo(1000 / 3.5 * 1.60934, 8);
    expect(candidate.getStat(DataSwimPaceAvg.type)).toBeUndefined();
    expect(candidate.getStat(DataSwimPaceAvgMinutesPer100Yard.type)).toBeUndefined();
    expect(candidate.getActivities().map(activity => activity.toJSON())).toEqual(before);
    candidate.addStat(new DataSpeedAvg(5));
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataPaceAvg.type)?.getValue()).toBe(200);
    expect(isGeneratedStat(candidate, DataSpeedAvg.type)).toBe(false);
  }
});

it('combines general speed across sports and transitions while limiting pace to the matching legs', () => {
  const running = leg(0, ActivityTypes.Running, 2, 10000), swimming = leg(60000, ActivityTypes.Swimming, 1, 30000), transition = leg(120000, ActivityTypes.Transition, 3, 10000);
  const event = eventFor([transition, running, swimming]);
  const partial = EventImporterJSON.getEventFromJSON(event.toJSON(), selected);

  for (const candidate of [event, partial]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataSpeedAvg.type)?.getValue()).toBe(1.6);
    expect(candidate.getStat(DataPaceAvg.type)?.getValue()).toBe(500);
    expect(candidate.getStat(DataSwimPaceAvg.type)?.getValue()).toBe(100);
    candidate.addStat(new DataSpeedAvg(7));
    candidate.addStat(new DataSwimPaceAvg(0));
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataPaceAvg.type)?.getValue()).toBe(500);
    expect(candidate.getStat(DataSwimPaceAvg.type)?.getValue()).toBe(0);
    expect(isGeneratedStat(candidate, DataSwimPaceAvg.type)).toBe(false);
  }
});

it('weights native grade-adjusted speed and derives pace from the corresponding independent event speed', () => {
  const first = leg(0, ActivityTypes.Running, 2, 10000, 'Grade Adjusted Speed'), second = leg(60000, ActivityTypes.Running, 4, 30000, 'Grade Adjusted Speed');
  const transition = leg(120000, ActivityTypes.Transition, 20, 60000, 'Grade Adjusted Speed');
  const event = eventFor([first, second, transition]);

  expect(first.getCalculationEvidence()?.aggregations?.find(item => item.family === DataGradeAdjustedSpeedAvg.type)).toMatchObject({ numerator: 20000, denominator: 10000 });
  expect(event.getStat(DataGradeAdjustedSpeedAvg.type)?.getValue()).toBe(3.5);
  expect(event.getStat(DataGradeAdjustedPaceAvg.type)?.getValue()).toBe(1000 / 3.5);
  const two = eventFor([first, second]);

  two.addStat(new DataGradeAdjustedSpeedAvg(7));
  two.addStat(new DataGradeAdjustedPaceAvgMinutesPerMile(500));
  const opened = EventImporterJSON.getEventFromJSON(two.toJSON(), selected);

  EventUtilities.reGenerateStatsForEvent(opened);
  expect(opened.getStat(DataGradeAdjustedSpeedAvg.type)?.getValue()).toBe(7);
  expect(opened.getStat(DataGradeAdjustedPaceAvg.type)?.getValue()).toBe(1000 / 7);
  expect(opened.getStat(DataGradeAdjustedPaceAvgMinutesPerMile.type)?.getValue()).toBe(500);
});

it('retains a genuine stationary native speed and recomputes its evidence on a real recording edit', () => {
  const first = leg(0, ActivityTypes.Running, 0, 10000), second = leg(60000, ActivityTypes.Running, 0, 30000);
  const event = eventFor([first, second]);

  expect(event.getStat(DataSpeedAvg.type)?.getValue()).toBe(0);
  expect(event.getStat(DataSpeedMax.type)?.getValue()).toBe(0);
  expect(event.getStat(DataPaceAvg.type)?.getValue()).toBe(Infinity);
  expect(first.getCalculationEvidence()?.aggregations?.find(item => item.family === DataSpeedAvg.type)).toMatchObject({ numerator: 0, denominator: 10000 });
  const stream = first.getStream('Speed');

  if (!isNativeStream(stream)) throw new Error('Expected native speed');
  const id = stream.getSamples()[0].id, before = first.toJSON();

  expect(() => first.editAndRecalculate(() => {
    stream.updateSample!(id, 4);
    throw new Error('abort');
  })).toThrow('abort');
  expect(first.toJSON()).toEqual(before);
  first.editAndRecalculate(() => stream.updateSample!(id, 4));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(first.getCalculationEvidence()?.aggregations?.find(item => item.family === DataSpeedAvg.type)).toMatchObject({ numerator: 40000, denominator: 10000 });
  expect(event.getStat(DataSpeedAvg.type)?.getValue()).toBe(1);
  expect(event.getStat(DataPaceAvg.type)?.getValue()).toBe(1000);
});

it('requires valid original speed aggregation support before a selective document narrows', () => {
  const first = leg(0, ActivityTypes.Running, 2, 10000), wire = first.toJSON();

  if (!Array.isArray(wire.streams)) throw new Error('Expected native streams');
  const context = wire.streams.find(stream => stream.role === 'source-context')?.sourceContext;

  if (!context?.calculationEvidence?.aggregations) throw new Error('Expected native speed proof');
  context.calculationEvidence = { ...context.calculationEvidence, aggregations: context.calculationEvidence.aggregations.map(item => item.family === DataSpeedAvg.type ? { ...item, numerator: 40000, denominator: 20000 } : item) };
  expect(() => EventImporterJSON.getActivityFromJSON(wire, selected)).toThrow('Native speed aggregation does not match the original recording support');
});

it('uses embedded sports for eager and lazy pace derivation while retaining supplied sport metadata and pace', () => {
  const child = leg(0, ActivityTypes.Running, 2, 10000), event = eventFor([child]);
  event.addStat(new DataActivityTypes([ActivityTypes.Swimming]));
  event.addStat(new DataSwimPaceAvg(123));
  event.removeStat(DataPaceAvg.type);
  const raw = event.toJSON({ format: 'legacy' });
  const eager = EventImporterJSON.getEventFromJSON(raw), lazy = EventSummary.fromJSON(raw);

  for (const candidate of [eager, lazy]) {
    expect(candidate.getActivityTypesAsArray()).toEqual([ActivityTypes.Swimming]);
    expect(candidate.getStat(DataPaceAvg.type)?.getValue()).toBe(500);
    expect(candidate.getStat(DataSwimPaceAvg.type)?.getValue()).toBe(123);
  }

  event.removeStat(DataSwimPaceAvg.type);
  const without = event.toJSON({ format: 'legacy' });

  expect(EventImporterJSON.getEventFromJSON(without).getStat(DataSwimPaceAvg.type)).toBeUndefined();
  expect(EventSummary.fromJSON(without).getStat(DataSwimPaceAvg.type)).toBeUndefined();
});

it('retains the fractional measurement denominator across pauses and combines it with a valid reported estimate', () => {
  const first = new Activity(new Date(0), new Date(60000), ActivityTypes.Running, new Creator('Synthetic'));
  first.addStat(new DataTimerTime(59.75));
  first.addStat(new DataDuration(60));
  first.setAllEvents([new DataStopEvent(0.500125), new DataStartEvent(0.750125)]);
  first.addStream(Stream.fromSamples('Speed', [
    { time: 0, value: 2, evidence: { interval: { direction: 'starting', durationMs: 1000.125 } } },
    { time: 1500.375, value: 4, evidence: { interval: { direction: 'starting', durationMs: 500.5 } } }
  ]));
  first.recalculate();
  const second = new Activity(new Date(60000), new Date(120000), ActivityTypes.Running, new Creator('Synthetic'));
  second.addStat(new DataSpeedAvg(6));
  second.addStat(new DataTimerTime(10));
  second.addStat(new DataDuration(60));
  const denominator = 750.125 + 500.5, numerator = 750.125 * 2 + 500.5 * 4;
  const expected = (numerator + 60000) / (denominator + 10000);
  const event = eventFor([second, first]);

  expect(first.getCalculationEvidence()?.aggregations?.find(item => item.family === DataSpeedAvg.type)).toMatchObject({ denominator, numerator });

  for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON(), selected)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataSpeedAvg.type)?.getValue()).toBeCloseTo(expected, 12);
    expect(candidate.getStat(DataPaceAvg.type)?.getValue()).toBeCloseTo(1000 / expected, 10);
  }
});
