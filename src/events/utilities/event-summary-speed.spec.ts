import { Activity } from '../../activities/activity';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { ActivityTypes } from '../../activities/activity.types';
import { Creator } from '../../creators/creator';
import { DataActivityTypes } from '../../data/data.activity-types';
import { DataDuration } from '../../data/data.duration';
import { DataGradeAdjustedPaceAvg, DataGradeAdjustedPaceAvgMinutesPerMile } from '../../data/data.grade-adjusted-pace-avg';
import { DataGradeAdjustedPaceMax } from '../../data/data.grade-adjusted-pace-max';
import { DataGradeAdjustedSpeedMin } from '../../data/data.grade-adjusted-speed-min';
import { DataSpeedMin } from '../../data/data.speed-min';
import { DataGradeAdjustedSpeedAvg } from '../../data/data.grade-adjusted-speed-avg';
import { DataPaceAvg, DataPaceAvgMinutesPerMile } from '../../data/data.pace-avg';
import { DataPaceMin } from '../../data/data.pace-min';
import { DataPaceMax } from '../../data/data.pace-max';
import { DataSwimPaceMin } from '../../data/data.swim-pace-min';
import { DataSpeedAvg, DataSpeedAvgKilometersPerHour } from '../../data/data.speed-avg';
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
import { ActivityUtilities } from './activity.utilities';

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


it.each([ActivityTypes.Cycling, ActivityTypes.Swimming, ActivityTypes.Rowing, ActivityTypes.unknown])('preserves ordinary single-leg pace and updates copied units from the event authority (%s)', sport => {
  const child = new Activity(new Date(0), new Date(60000), sport, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: true }));
  child.addStream(Stream.fromSamples('Speed', [{ time: 0, value: 2, evidence: { interval: { direction: 'starting', durationMs: 60000 } } }]));
  child.recalculate();
  const event = eventFor([child]), before = child.toJSON();

  expect(event.getStat(DataPaceAvg.type)?.getValue()).toBe(500);
  expect(event.getStat(DataPaceAvgMinutesPerMile.type)?.getValue()).toBeCloseTo(500 * 1.60934);
  expect(event.getStat(DataPaceMin.type)?.getValue()).toBe(child.getStat(DataPaceMin.type)?.getValue());
  expect(event.getStat(DataPaceMax.type)?.getValue()).toBe(child.getStat(DataPaceMax.type)?.getValue());
  expect(event.getStat(DataSwimPaceAvg.type)?.getValue()).toBe(sport === ActivityTypes.Swimming ? 50 : undefined);
  expect(event.getStat(DataSpeedAvgKilometersPerHour.type)?.getValue()).toBe(7.2);
  event.addStat(new DataSpeedAvg(5));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataPaceAvg.type)?.getValue()).toBe(200);
  expect(event.getStat(DataSpeedAvgKilometersPerHour.type)?.getValue()).toBe(18);
  event.addStat(new DataPaceAvg(234));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataPaceAvgMinutesPerMile.type)?.getValue()).toBeCloseTo(234 * 1.60934);
  expect(isGeneratedStat(event, DataPaceAvg.type)).toBe(false);
  expect(child.toJSON()).toEqual(before);
  const reopened = EventImporterJSON.getEventFromJSON(event.toJSON(), selected);

  EventUtilities.reGenerateStatsForEvent(reopened);
  expect(reopened.getStat(DataPaceAvg.type)?.getValue()).toBe(234);
  expect(reopened.getStat(DataSpeedAvgKilometersPerHour.type)?.getValue()).toBe(18);
});

it.each([1, 2])('uses matching grade pace semantics for legacy event reads and regeneration (%s legs)', count => {
  const event = new Event('Synthetic', new Date(0), new Date(count * 60000), FileType.FIT);

  for (let index = 0; index < count; index++) {
    const child = new Activity(new Date(index * 60000), new Date((index + 1) * 60000), ActivityTypes.Running, new Creator('Synthetic'));
    child.addStat(new DataSpeedAvg(4));
    child.addStat(new DataGradeAdjustedSpeedAvg(2));
    child.addStat(new DataTimerTime(60));
    child.addStat(new DataDuration(60));
    event.addActivity(child);
  }

  event.addStat(new DataSpeedAvg(4));
  event.addStat(new DataGradeAdjustedSpeedAvg(2));
  const legacy = event.toJSON({ format: 'legacy' }), eager = EventImporterJSON.getEventFromJSON(legacy);
  const expected = count === 1 ? 250 : 500;

  expect(EventSummary.fromJSON(legacy).getStat(DataGradeAdjustedPaceAvg.type)?.getValue()).toBe(expected);
  expect(eager.getStat(DataGradeAdjustedPaceAvg.type)?.getValue()).toBe(expected);
  EventUtilities.reGenerateStatsForEvent(eager);
  expect(eager.getStat(DataGradeAdjustedPaceAvg.type)?.getValue()).toBe(expected);
  expect(isGeneratedStat(eager, DataGradeAdjustedPaceAvg.type)).toBe(true);
});

it('combines directly reported pace extrema with compatible measured speed extrema and excludes transition fields', () => {
  const reported = new Activity(new Date(0), new Date(60000), ActivityTypes.Running, new Creator('Synthetic'));
  reported.addStat(new DataPaceMin(190));
  reported.addStat(new DataPaceMax(600));
  const measured = leg(60000, ActivityTypes.Running, 4, 60000);
  const transition = leg(120000, ActivityTypes.Transition, 20, 60000);
  transition.addStat(new DataPaceMin(2));
  transition.addStat(new DataPaceMax(900));
  const event = eventFor([reported, measured, transition]);

  expect(event.getStat(DataPaceMin.type)?.getValue()).toBe(190);
  expect(event.getStat(DataPaceMax.type)?.getValue()).toBe(600);
  expect(event.getStat(DataSwimPaceMin.type)).toBeUndefined();
  const unrelated = leg(180000, ActivityTypes.Cycling, 5, 60000);
  unrelated.addStat(new DataSwimPaceMin(9));
  const unknown = new Activity(new Date(240000), new Date(300000), ActivityTypes.unknown, new Creator('Synthetic'));
  unknown.addStat(new DataSwimPaceMin(100));

  expect(eventFor([unrelated, measured]).getStat(DataSwimPaceMin.type)).toBeUndefined();
  expect(eventFor([unknown, unrelated]).getStat(DataSwimPaceMin.type)?.getValue()).toBe(100);
});


it.each([DataSpeedAvg, DataGradeAdjustedSpeedAvg])('retires a withdrawn single-child %s before deriving the current event pace', Removed => {
  const child = new Activity(new Date(0), new Date(60000), ActivityTypes.Running, new Creator('Synthetic'));
  const event = new Event('Synthetic', child.startDate, child.endDate, FileType.FIT);
  const ordinaryRemoved = Removed === DataSpeedAvg;

  child.addStat(new Removed(ordinaryRemoved ? 4 : 2));
  event.addActivity(child);
  event.addStat(ordinaryRemoved ? new DataGradeAdjustedSpeedAvg(2) : new DataSpeedAvg(4));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataGradeAdjustedPaceAvg.type)?.getValue()).toBe(250);
  const expected = ordinaryRemoved ? 500 : undefined;

  for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON(), selected)]) {
    candidate.getFirstActivity().removeStat(Removed.type);
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(Removed.type)).toBeUndefined();
    expect(candidate.getStat(DataGradeAdjustedPaceAvg.type)?.getValue()).toBe(expected);
    expect(candidate.getStat(DataGradeAdjustedPaceAvgMinutesPerMile.type)?.getValue()).toBe(expected === undefined ? undefined : expected * 1.60934);
    const first = candidate.toJSON();

    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.toJSON()).toEqual(first);
  }
});

it('filters negative speed inputs in both readers and event generation without replacing supplied values', () => {
  const child = new Activity(new Date(0), new Date(60000), ActivityTypes.Running, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: true }));
  child.addStream(Stream.fromSamples('Speed', [{ time: 0, value: 2, evidence: { interval: { direction: 'starting', durationMs: 60000 } } }]));
  child.recalculate();
  const event = eventFor([child]);

  event.addStat(new DataSpeedAvg(-1));
  event.addStat(new DataSpeedMin(-1));
  event.addStat(new DataGradeAdjustedSpeedMin(2));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataSpeedAvg.type)?.getValue()).toBe(-1);
  expect(event.getStat(DataSpeedAvgKilometersPerHour.type)).toBeUndefined();
  expect(event.getStat(DataGradeAdjustedPaceMax.type)?.getValue()).toBe(500);
  expect(isGeneratedStat(event, DataSpeedAvg.type)).toBe(false);
  event.removeStat(DataGradeAdjustedPaceMax.type);
  const raw = event.toJSON({ format: 'legacy' });

  for (const read of [EventImporterJSON.getEventFromJSON(raw), EventSummary.fromJSON(raw)]) {
    expect(read.getStat(DataSpeedMin.type)?.getValue()).toBe(-1);
    expect(read.getStat(DataGradeAdjustedPaceMax.type)?.getValue()).toBe(500);
    expect(read.getStat(DataSpeedAvgKilometersPerHour.type)).toBeUndefined();
  }
});

it.each([-1, NaN, Infinity])('preserves invalid original horizontal speed while withholding calculated pace and units (%s)', invalid => {
  const child = new Activity(new Date(0), new Date(60000), ActivityTypes.Running, new Creator('Synthetic'));
  child.addStat(new DataSpeedAvg(invalid));
  child.addStat(new DataGradeAdjustedSpeedAvg(2));
  child.recalculate();
  const event = eventFor([child]);

  expect(child.getStat(DataSpeedAvg.type)?.getValue()).toBe(invalid);
  expect(child.getStat(DataPaceAvg.type)).toBeUndefined();
  expect(child.getStat(DataSpeedAvgKilometersPerHour.type)).toBeUndefined();
  expect(child.getStat(DataGradeAdjustedPaceAvg.type)?.getValue()).toBe(500);
  expect(event.getStat(DataSpeedAvg.type)).toBeUndefined();
  expect(event.getStat(DataGradeAdjustedPaceAvg.type)?.getValue()).toBe(500);
});


it('does not copy stale generated pace or units after a held child speed becomes invalid', () => {
  const child = new Activity(new Date(0), new Date(60000), ActivityTypes.Running, new Creator('Synthetic'));
  const original = new DataSpeedAvg(2);
  child.addStat(original);
  child.recalculate();
  const event = eventFor([child]);

  expect(event.getStat(DataSpeedAvgKilometersPerHour.type)?.getValue()).toBe(7.2);
  expect(event.getStat(DataPaceAvg.type)?.getValue()).toBe(500);
  original.setValue(-1);
  const before = child.toJSON();

  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataSpeedAvg.type)).toBeUndefined();
  expect(event.getStat(DataSpeedAvgKilometersPerHour.type)).toBeUndefined();
  expect(event.getStat(DataPaceAvg.type)).toBeUndefined();
  expect(event.getStat(DataPaceAvgMinutesPerMile.type)).toBeUndefined();
  expect(child.toJSON()).toEqual(before);
});


it.each(['Speed', 'Grade Adjusted Speed'])('keeps negative original %s samples but excludes them from native and legacy summaries', type => {
  const average = `Average ${type}`, minimum = `Minimum ${type}`, maximum = `Maximum ${type}`;

  const make = (legacy: boolean, last: number) => {
    const activity = new Activity(new Date(0), new Date(3000), ActivityTypes.Running, new Creator('Synthetic'));
    activity.addStat(new DataTimerTime(3));
    activity.addStat(new DataDuration(3));
    const values = [0, -2, last];

    const stream = legacy ? new Stream(type, values) : Stream.fromSamples(type, values.map((value, index) => ({
      time: index * 1000, value, evidence: { interval: { direction: 'starting', durationMs: 1000 } }
    })));

    activity.addStream(stream);
    activity.recalculate();

    return activity;
  };

  for (const legacy of [false, true]) for (const last of [0, 4]) {
    const activity = make(legacy, last), stream = activity.getStream(type);

    expect(activity.getStat(average)?.getValue()).toBe(last / 2);
    expect(activity.getStat(minimum)?.getValue()).toBe(0);
    expect(activity.getStat(maximum)?.getValue()).toBe(last);
    expect(stream.getData()[1]).toBe(-2);
    const full = EventImporterJSON.getActivityFromJSON(activity.toJSON());

    expect(full.getStream(type).getData()[1]).toBe(-2);
    expect(full.getStat(average)?.getValue()).toBe(last / 2);
    const partial = EventImporterJSON.getActivityFromJSON(activity.toJSON(), selected);

    expect(partial.getStat(average)?.getValue()).toBe(last / 2);

    if (!legacy) {
      expect(partial.getCalculationEvidence?.()?.aggregations?.find(item => item.family === average)).toMatchObject({ numerator: last * 1000, denominator: 2000 });
      const native = full.getStream(type);

      if (!isNativeStream(native)) throw new Error('Expected native speed recording');
      expect(native.getSamples().map(sample => sample.value)).toEqual([0, -2, last]);
      full.cropPrecise?.({ start: 500, end: 2500 });
      expect(full.getStat(average)?.getValue()).toBe(last / 2);
      expect(full.getCalculationEvidence?.()?.aggregations?.find(item => item.family === average)).toMatchObject({ numerator: last * 500, denominator: 1000 });
    } else {
      ActivityUtilities.cropTime(full, new Date(1000), new Date(3000));
      full.recalculate?.();
      expect(full.getStream(type).getData()).toEqual([-2, last]);
      // The transformed grid has only an isolated eligible point, with no measured pair.
      expect(full.getStat(average)).toBeUndefined();
      expect(full.getStat(minimum)?.getValue()).toBe(last);
      expect(full.getStat(maximum)?.getValue()).toBe(last);
    }

    expect(EventImporterJSON.getActivityFromJSON(full.toJSON()).getStat(average)?.getValue()).toBe(full.getStat(average)?.getValue());
  }

  const first = make(false, 4), second = leg(3000, ActivityTypes.Running, 6, 1000, type);
  const event = eventFor([first, second]);
  const reopened = EventImporterJSON.getEventFromJSON(event.toJSON(), selected);

  EventUtilities.reGenerateStatsForEvent(reopened);
  expect(reopened.getStat(average)?.getValue()).toBeCloseTo(10 / 3);
  const wire = first.toJSON();

  if (!Array.isArray(wire.streams)) throw new Error('Expected native streams');
  const context = wire.streams.find(stream => stream.role === 'source-context')?.sourceContext;

  if (!context?.calculationEvidence?.aggregations) throw new Error('Expected native speed proof');
  context.calculationEvidence = { ...context.calculationEvidence, aggregations: context.calculationEvidence.aggregations.map(item =>
    item.family === average ? { ...item, numerator: 6000, denominator: 3000 } : item) };
  expect(() => EventImporterJSON.getActivityFromJSON(wire, selected)).toThrow('Native speed aggregation does not match the original recording support');
});


it.each([0, -1, 3])('projects current single-child speed and grade pace after a held speed replacement (%s)', speed => {
  const child = new Activity(new Date(0), new Date(60000), ActivityTypes.Running, new Creator('Synthetic'));
  const held = new DataSpeedAvg(4);
  child.addStat(held);
  child.addStat(new DataGradeAdjustedSpeedAvg(2));
  child.recalculate();
  const event = eventFor([child]);

  held.setValue(speed);
  const before = child.toJSON();
  const ordinary = speed < 0 ? undefined : 1000 / speed;
  const adjusted = 1000 / Math.max(speed, 2);
  const summary = new Map(ActivityUtilities.getSummaryStatsForActivities([child]).map(stat => [stat.getType(), stat.getValue()]));

  expect(summary.get(DataPaceAvg.type)).toBe(ordinary);
  expect(summary.get(DataGradeAdjustedPaceAvg.type)).toBe(adjusted);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataPaceAvg.type)?.getValue()).toBe(ordinary);
  expect(event.getStat(DataGradeAdjustedPaceAvg.type)?.getValue()).toBe(adjusted);
  expect(event.getStat(DataGradeAdjustedPaceAvgMinutesPerMile.type)?.getValue()).toBe(adjusted * 1.60934);
  expect(child.toJSON()).toEqual(before);
  const reopened = EventImporterJSON.getEventFromJSON(event.toJSON(), selected);

  EventUtilities.reGenerateStatsForEvent(reopened);
  expect(reopened.getStat(DataPaceAvg.type)?.getValue()).toBe(ordinary);
  expect(reopened.getStat(DataGradeAdjustedPaceAvg.type)?.getValue()).toBe(adjusted);
  child.addStat(new DataPaceAvg(321));
  child.addStat(new DataGradeAdjustedPaceAvgMinutesPerMile(500));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataPaceAvg.type)?.getValue()).toBe(321);
  expect(event.getStat(DataGradeAdjustedPaceAvgMinutesPerMile.type)?.getValue()).toBe(500);
});

it.each([ActivityTypes.Running, ActivityTypes.Swimming, ActivityTypes.Transition])('fills absent single-child pace siblings from current speed (%s)', sport => {
  const child = new Activity(new Date(0), new Date(60000), sport, new Creator('Synthetic'));
  const held = new DataSpeedAvg(-1);

  child.addStat(held);
  child.recalculate();
  const event = eventFor([child]);

  expect(child.getStat(DataPaceAvg.type)).toBeUndefined();
  expect(child.getStat(DataSwimPaceAvg.type)).toBeUndefined();
  held.setValue(4);
  const before = child.toJSON();

  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataPaceAvg.type)?.getValue()).toBe(sport === ActivityTypes.Transition ? undefined : 250);
  expect(event.getStat(DataPaceAvgMinutesPerMile.type)?.getValue()).toBe(sport === ActivityTypes.Transition ? undefined : 250 * 1.60934);
  expect(event.getStat(DataSwimPaceAvg.type)?.getValue()).toBe(sport === ActivityTypes.Swimming ? 25 : undefined);
  expect(event.getStat(DataSwimPaceAvgMinutesPer100Yard.type)?.getValue()).toBe(sport === ActivityTypes.Swimming ? 25 * .9144 : undefined);
  expect(child.toJSON()).toEqual(before);
  const restored = EventImporterJSON.getEventFromJSON(event.toJSON(), selected);

  EventUtilities.reGenerateStatsForEvent(restored);
  expect(restored.getStat(DataPaceAvg.type)?.getValue()).toBe(event.getStat(DataPaceAvg.type)?.getValue());
  expect(restored.getStat(DataSwimPaceAvg.type)?.getValue()).toBe(event.getStat(DataSwimPaceAvg.type)?.getValue());
});

it('fills absent grade pace when the ordinary child speed has been withdrawn', () => {
  const child = new Activity(new Date(0), new Date(60000), ActivityTypes.TrailRunning, new Creator('Synthetic'));

  child.addStat(new DataSpeedAvg(4));
  child.addStat(new DataGradeAdjustedSpeedAvg(2));
  child.recalculate();
  const event = eventFor([child]);

  expect(event.getStat(DataGradeAdjustedPaceAvg.type)?.getValue()).toBe(250);
  child.removeStat(DataSpeedAvg.type);
  const before = child.toJSON();

  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataPaceAvg.type)).toBeUndefined();
  expect(event.getStat(DataGradeAdjustedPaceAvg.type)?.getValue()).toBe(500);
  expect(event.getStat(DataGradeAdjustedPaceAvgMinutesPerMile.type)?.getValue()).toBe(500 * 1.60934);
  expect(child.toJSON()).toEqual(before);
  event.addStat(new DataGradeAdjustedPaceAvg(321));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataGradeAdjustedPaceAvg.type)?.getValue()).toBe(321);
  expect(event.getStat(DataGradeAdjustedPaceAvgMinutesPerMile.type)?.getValue()).toBe(321 * 1.60934);
});
