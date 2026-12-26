import { Activity } from '../../activities/activity';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { ActivityTypes } from '../../activities/activity.types';
import { activeRecordingDurationMs, activeRecordingSegments } from '../../activities/active-recording-timeline';
import { Creator } from '../../creators/creator';
import { DataAbsolutePressureAvg } from '../../data/data.absolute-pressure-avg';
import { DataTemperatureAvg } from '../../data/data.temperature-avg';
import { DataStartEvent } from '../../data/data.start-event';
import { DataStopEvent } from '../../data/data.stop-event';
import { DataTimerTime } from '../../data/data.timer-time';
import { isNativeStream } from '../../streams/stream-views';
import { Stream } from '../../streams/stream';
import { isGeneratedStat } from '../../stats/generated-stat-ownership';
import { FileType } from '../adapters/file-type.enum';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { Event } from '../event';
import { EventUtilities } from './event.utilities';

const selected = new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } });

const fields = [
  ['Temperature', DataTemperatureAvg, 0],
  ['Absolute Pressure', DataAbsolutePressureAvg, 975]
] as const;

function leg(offset: number, rows: Parameters<typeof Stream.fromSamples>[1], field: string, type = ActivityTypes.Cycling) {
  const activity = new Activity(new Date(offset), new Date(offset + 10000), type, new Creator('Synthetic'));

  activity.addStat(new DataTimerTime(10));
  activity.addStream(Stream.fromSamples(field, rows));
  activity.recalculate();

  return activity;
}

function eventFor(activities: Activity[]) {
  const event = new Event('Synthetic', new Date(0), new Date(30000), FileType.FIT);

  event.addActivities(activities);
  EventUtilities.reGenerateStatsForEvent(event);

  return event;
}

it.each(fields)('combines actual environmental duration with retained and independent estimates (%s)', (field, Stat, base) => {
  const first = leg(0, [0, 1, 2, 6, 7, 8].map((time, index) => ({ time: time * 1000, value: base + [-6, 0, 6, 18, 32, 38][index] })), field);
  const second = leg(10000, [{ time: 2500, value: base - 28.8, evidence: { interval: { direction: 'ending', durationMs: 2500 } } }], field, ActivityTypes.Transition);
  const third = leg(20000, [{ time: 0, value: base + 4, evidence: { interval: { direction: 'starting', durationMs: 7500 } } }], field);
  const event = eventFor([third, first, second]);

  for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON()), EventImporterJSON.getEventFromJSON(event.toJSON(), selected)]) {
    const child = candidate.getActivities().find(activity => +activity.startDate === 0)!;
    const before = child.toJSON();
    const proof = child.getCalculationEvidence?.()?.aggregations?.find(item => item.family === Stat.type);

    expect(proof?.denominator).toBe(5000);
    expect(proof?.numerator).toBeCloseTo((base + 14.4) * 5000, 9);
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(Stat.type)?.getValue()).toBeCloseTo(base + 2, 10);
    expect(candidate.getStat(`Minimum ${field}`)?.getValue()).toBeCloseTo(base - 28.8, 10);
    expect(candidate.getStat(`Maximum ${field}`)?.getValue()).toBe(base + 38);
    expect(child.toJSON()).toEqual(before);
    child.addStat(new Stat(base + 14.4));
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(Stat.type)?.getValue()).toBeCloseTo(base + 5.1, 10);
    expect(child.getCalculationEvidence?.()?.aggregations?.some(item => item.family === Stat.type)).not.toBe(true);
    candidate.addStat(new Stat(0));
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(Stat.type)?.getValue()).toBe(0);
    expect(isGeneratedStat(candidate, Stat.type)).toBe(false);
  }
});

it.each(fields)('retains the actual isolated count separately from duration (%s)', (field, Stat, base) => {
  const first = leg(0, [{ time: 0, value: base - 12 }, { time: 0, value: base + 2 }, { time: 3125.125, value: base + 6, evidence: { discontinuityBefore: true } }], field);
  const second = leg(10000, [{ time: 1000, value: base - 8 }], field);
  const third = leg(20000, [{ time: 1000, value: base + 3 }, { time: 2000, value: base + 5 }], field);
  const proof = first.getCalculationEvidence()?.aggregations?.find(item => item.family === Stat.type);

  expect(proof).toMatchObject({ weighting: 'sample-count', numerator: (base + 4) * 2, denominator: 2 });

  for (const activities of [[first, second], [first, second, third]]) {
    const event = eventFor(activities), candidate = EventImporterJSON.getEventFromJSON(event.toJSON(), selected);

    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(Stat.type)?.getValue()).toBe(base + (activities.length === 2 ? 0 : 4));
    expect(candidate.getStat(`Minimum ${field}`)?.getValue()).toBe(base - 12);
    expect(candidate.getStat(`Maximum ${field}`)?.getValue()).toBe(base + 6);
  }
});

it.each(fields)('updates or atomically rejects dependent retained environmental proof (%s)', (field, Stat, base) => {
  const activity = leg(0, [{ time: 0, value: base + 10 }, { time: 1000, value: base + 20 }, { time: 2000, value: base + 40 }], field);
  const firstProof = activity.getCalculationEvidence()!, raw = activity.getStream(field);
  const selectedActivity = EventImporterJSON.getActivityFromJSON(activity.toJSON(), selected);
  const selectedBefore = selectedActivity.toJSON();
  const contradicted = { ...firstProof, aggregations: firstProof.aggregations!.map(item => item.family === Stat.type ? { ...item, numerator: item.numerator! * 2, denominator: item.denominator! * 2 } : item) };

  expect(() => activity.setCalculationEvidence(contradicted)).toThrow(/environmental aggregation/);
  expect(activity.getCalculationEvidence()).toEqual(firstProof);
  expect(() => selectedActivity.editAndRecalculate!(() => selectedActivity.setAllEvents([new DataStopEvent(1)]))).toThrow(/original/);
  expect(selectedActivity.toJSON()).toEqual(selectedBefore);

  if (!isNativeStream(raw) || !raw.updateSample) throw new Error('Expected native environmental recording');

  const terminal = raw.getSamples()[2].id, before = activity.toJSON();

  expect(() => activity.editAndRecalculate(() => {
    raw.updateSample!(terminal, base + 60);
    throw new Error('Abort');
  })).toThrow('Abort');
  expect(activity.toJSON()).toEqual(before);
  activity.editAndRecalculate(() => raw.updateSample!(terminal, base + 60));
  expect(activity.getCalculationEvidence()?.aggregations?.find(item => item.family === Stat.type)).toMatchObject({ numerator: (base + 27.5) * 2000, denominator: 2000 });
  const receiver = new Activity(new Date(0), new Date(11000), ActivityTypes.Cycling, new Creator('Synthetic'));

  receiver.transferStreamsFrom(activity, { alignment: { offsetMs: 1000 } });
  receiver.cropPrecise({ start: 2000, end: 3000 });
  expect(receiver.getCalculationEvidence()?.aggregations?.find(item => item.family === Stat.type)).toMatchObject({ numerator: (base + 40) * 1000, denominator: 1000 });
  expect(EventImporterJSON.getActivityFromJSON(receiver.toJSON(), selected).getStat(Stat.type)?.getValue()).toBe(base + 40);
});

it.each(fields)('preserves fractional active environmental duration without exceeding its clock (%s)', (field, Stat, base) => {
  const activity = new Activity(new Date(0), new Date(1000), ActivityTypes.Cycling, new Creator('Synthetic'));

  activity.setAllEvents([new DataStopEvent((0.25 + 8 / 30) / 2), new DataStartEvent((0.5 + 8 / 24) / 2)]);
  activity.addStream(Stream.fromSamples(field, [10, 30].map((value, index) => ({ time: index * 500, value: base + value, evidence: { interval: { direction: 'starting', durationMs: 500 } } }))));
  activity.recalculate();
  const proof = activity.getCalculationEvidence()?.aggregations?.find(item => item.family === Stat.type);

  expect(proof?.denominator).toBe(activeRecordingDurationMs(activeRecordingSegments(activity)));
  const expected = field === 'Temperature' ? 21.88118811881188 : 996.8811881188119;

  expect(activity.getStat(Stat.type)?.getValue()).toBe(expected);
  const detached = EventImporterJSON.getActivityFromJSON(activity.toJSON(), selected);
  const twice = EventImporterJSON.getActivityFromJSON(detached.toJSON(), selected);

  for (const candidate of [detached, twice]) {
    expect(candidate.getCalculationEvidence?.()?.aggregations?.find(item => item.family === Stat.type)).toEqual(proof);
    expect(candidate.getStat(Stat.type)?.getValue()).toBe(expected);
  }
});


it.each(fields)('withholds pending environmental contributions and preserves independent fields (%s)', (field, Stat, base) => {
  const first = leg(0, [{ time: 0, value: base + 10 }, { time: 1000, value: base + 20 }, { time: 2000, value: base + 40 }], field);
  const second = leg(10000, [{ time: 0, value: base + 50 }, { time: 1000, value: base + 50 }], field);
  const event = eventFor([first, second]);

  first.getAllEvents().push(new DataStopEvent(1));

  for (const pending of [event, EventImporterJSON.getEventFromJSON(event.toJSON()), EventImporterJSON.getEventFromJSON(event.toJSON(), selected)]) {
    const before = pending.getActivities().map(activity => activity.toJSON());

    EventUtilities.reGenerateStatsForEvent(pending);
    expect(pending.getStat(Stat.type)).toBeUndefined();
    expect(pending.getActivities().map(activity => activity.toJSON())).toEqual(before);
    pending.addStat(new Stat(0));
    EventUtilities.reGenerateStatsForEvent(pending);
    expect(pending.getStat(Stat.type)?.getValue()).toBe(0);
  }

  first.getAllEvents().pop();
  event.removeStat(Stat.type);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(Stat.type)?.getValue()).toBeCloseTo(base + 95 / 3, 10);
});

it.each([true, false])('retains the evidence verdict before selecting away earlier generated environmental means (matching=%s)', matching => {
  const first = leg(0, [
    { time: 0.125, value: 950, evidence: { interval: { direction: 'starting', durationMs: 1000.25 } } },
    { time: 1000.375, value: 990, evidence: { interval: { direction: 'starting', durationMs: 3000.75 } } }
  ], 'Absolute Pressure');

  const second = leg(10000, [{ time: 0.125, value: 990, evidence: { interval: { direction: 'starting', durationMs: 6001.5 } } }], 'Absolute Pressure');
  const wire = eventFor([first, second]).toJSON();
  const family = DataAbsolutePressureAvg.type;

  for (const activity of wire.activities) {
    if (!Array.isArray(activity.streams)) throw new Error('Expected native recordings');
    const context = activity.streams.find(stream => stream.role === 'source-context')?.sourceContext;

    if (!context?.calculationEvidence) throw new Error('Expected current measurement evidence');
    delete context.calculationEvidence;
    activity.streams = activity.streams.filter(stream => stream.role !== 'source-context' || Object.values(stream.sourceContext ?? {}).some(Boolean));
  }

  expect(wire.activities[0].stats[family]).toBe(980);

  if (!matching) wire.activities[0].stats[family] = 970;
  const original = JSON.stringify(wire);
  const complete = EventImporterJSON.getEventFromJSON(wire), partial = EventImporterJSON.getEventFromJSON(wire, selected);

  expect(complete.getFirstActivity().getCalculationEvidence?.()?.aggregations?.find(item => item.family === family)).toBeUndefined();
  EventUtilities.reGenerateStatsForEvent(complete);
  expect(complete.getStat(family)?.getValue()).toBe(matching ? 986 : undefined);
  const proof = partial.getFirstActivity().getCalculationEvidence?.()?.aggregations?.find(item => item.family === family);

  expect(proof).toMatchObject({ provenance: 'calculated', validity: matching ? 'valid' : 'unavailable',
    numerator: matching ? 980 * 4001 : null, denominator: matching ? 4001 : null, recordings: [{ type: 'Absolute Pressure', revision: 0 }] });

  for (const candidate of [partial, EventImporterJSON.getEventFromJSON(partial.toJSON(), selected)]) {
    const firstLeg = candidate.getFirstActivity();
    const before = firstLeg.toJSON();

    expect(firstLeg.getStat(family)?.getValue()).toBe(matching ? 980 : 970);
    expect(isGeneratedStat(firstLeg, family)).toBe(true);
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(family)?.getValue()).toBe(matching ? 986 : undefined);
    expect(firstLeg.toJSON()).toEqual(before);
  }

  expect(JSON.stringify(wire)).toBe(original);
});
