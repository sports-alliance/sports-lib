import { Activity } from '../../activities/activity';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { ActivityTypes } from '../../activities/activity.types';
import { recordingTimeline, setRowBoundsOnClock } from '../../activities/activity-recording-timeline';
import { Creator } from '../../creators/creator';
import { DataCadenceAvg } from '../../data/data.cadence-avg';
import { DataStrokeRateAvg } from '../../data/data.stroke-rate-avg';
import { DataStrokeRateMin } from '../../data/data.stroke-rate-min';
import { DataStrokeRateMax } from '../../data/data.stroke-rate-max';
import { DataVerticalSpeedAvg } from '../../data/data.vertical-speed-avg';
import { DataStartEvent } from '../../data/data.start-event';
import { DataStopEvent } from '../../data/data.stop-event';
import { DataTimerTime } from '../../data/data.timer-time';
import { Stream } from '../../streams/stream';
import { isNativeStream } from '../../streams/stream-views';
import { isGeneratedStat } from '../../stats/generated-stat-ownership';
import { FileType } from '../adapters/file-type.enum';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { Event } from '../event';
import { EventUtilities } from './event.utilities';
import { Lap } from '../../laps/lap';
import { LapTypes } from '../../laps/lap.types';

const selected = new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } });

function leg(offset: number, sport: ActivityTypes, field: string, value: number, duration: number) {
  const activity = new Activity(new Date(offset), new Date(offset + 10000), sport, new Creator('Synthetic'));

  activity.addStat(new DataTimerTime(10));
  activity.addStream(Stream.fromSamples(field, [{ time: 0, value, evidence: { interval: { direction: 'starting', durationMs: duration } } }]));
  activity.recalculate();

  return activity;
}

function eventFor(activities: Activity[]) {
  const event = new Event('Synthetic', new Date(0), new Date(30000), FileType.FIT);

  event.addActivities(activities);
  EventUtilities.reGenerateStatsForEvent(event);

  return event;
}

it.each([true, false])('uses bounded omitted forward support when earlier timer sections change (leading %s)', leading => {
  const child = new Activity(new Date(0), new Date(10000), ActivityTypes.Rowing, new Creator('Synthetic'));
  const start = leading ? 1420.25 : 6420.25, end = start + 490.375;
  const lap = new Lap(new Date(start), new Date(end), 1, LapTypes.Manual);

  setRowBoundsOnClock(0, recordingTimeline(child), lap, { start, end });
  child.addLap(lap);
  child.addStat(new DataTimerTime(10));
  child.addStream(Stream.fromSamples('Stroke Rate', [0, 80, 0, 0].map((value, index) => ({ time: index * 1000, value }))));
  child.addStream(Stream.fromSamples('Cadence', [{ time: start, value: 33, evidence: { interval: { direction: 'starting', durationMs: end - start } } }]));
  child.setAllEvents(leading ? [new DataStopEvent(0.75), new DataStartEvent(1.25)] : [new DataStopEvent(8), new DataStartEvent(8.5)]);
  child.recalculate();
  const fields = [DataStrokeRateAvg, DataStrokeRateMin, DataStrokeRateMax];

  for (const Stat of fields) {
    child.addStat(new Stat(42));
    lap.addStat(new Stat(42));
  }

  const options = new ActivityParsingOptions({ streams: { includeTypes: ['Cadence'] } });
  const partial = EventImporterJSON.getActivityFromJSON(child.toJSON(), options);
  const complete = EventImporterJSON.getActivityFromJSON(child.toJSON());

  for (const Stat of fields) {
    const omitted = partial.clone!(), original = complete.clone!();

    for (const candidate of [omitted, original]) candidate.editAndRecalculate!(() => candidate.setAllEvents([]));
    omitted.getLaps()[0].removeStat(Stat.type);
    original.getLaps()[0].removeStat(Stat.type);
    original.recalculate?.();
    const restored = EventImporterJSON.getActivityFromJSON(omitted.toJSON());
    const before = restored.toJSON();

    if (leading) {
      expect(() => restored.recalculate?.()).toThrow('original Stroke Rate recording');
      expect(restored.toJSON()).toEqual(before);
      expect(original.getLaps()[0].getStat(Stat.type)?.getValue()).toBe(80);
    } else {
      restored.recalculate?.();
      expect(restored.getLaps()[0].getStat(Stat.type)?.getValue()).toBe(33);
      expect(restored.getLaps()[0].getStat(Stat.type)?.getValue()).toBe(original.getLaps()[0].getStat(Stat.type)?.getValue());
    }
  }
});

it.each([[6000, false], [6000, true], [8000, false], [8000, true]] as const)('bounds an omitted rate after %s ms (measurement %s)', (boundary, measured) => {
  const child = new Activity(new Date(0), new Date(12000), ActivityTypes.Rowing, new Creator('Synthetic'));
  const row = new Lap(new Date(boundary + 420), new Date(boundary + 910), 1, LapTypes.Manual);
  const times = [0, 1000, 2000, 3000, ...(measured ? [boundary] : []), 9000, 10000, 11000];

  child.addStat(new DataTimerTime(12));
  setRowBoundsOnClock(0, recordingTimeline(child), row, { start: boundary + 420.25, end: boundary + 910.625 });
  child.addLap(row);
  child.addStream(Stream.fromSamples('Stroke Rate', times.map(time => ({ time, value: 80 })), { omittedMeasurements: [{ times: [4000, 5000, 6000, 7000, 8000] }] }));
  child.addStream(Stream.fromSamples('Cadence', [{ time: boundary + 420.25, value: 33, evidence: { interval: { direction: 'starting', durationMs: 490.375 } } }]));
  child.setAllEvents([new DataStopEvent(boundary / 1000 + 1.25), new DataStartEvent(boundary / 1000 + 1.75)]);
  child.recalculate();

  for (const Stat of [DataStrokeRateAvg, DataStrokeRateMin, DataStrokeRateMax]) {
    child.addStat(new Stat(42));
    row.addStat(new Stat(42));
  }

  const selected = EventImporterJSON.getActivityFromJSON(child.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Cadence'] } }));

  selected.editAndRecalculate!(() => selected.setAllEvents([]));
  const reopened = EventImporterJSON.getActivityFromJSON(selected.toJSON());

  reopened.getLaps()[0].removeStat(DataStrokeRateAvg.type);
  const before = reopened.toJSON();

  if (measured) {
    expect(() => reopened.recalculate?.()).toThrow('original Stroke Rate recording');
    expect(reopened.toJSON()).toEqual(before);
  } else {
    reopened.recalculate?.();
    expect(reopened.getLaps()[0].getStat(DataStrokeRateAvg.type)?.getValue()).toBe(33);
    expect(reopened.hasStaleCalculations?.()).toBe(false);
  }
});

it.each([
  { boundaryValue: null, following: [9000, 10000, 11000] },
  { boundaryValue: 0, following: [9000, 10000, 11000] },
  { boundaryValue: 0, following: [9000] },
  { boundaryValue: 0, following: [9000, 10000, 11000.25] },
  { boundaryValue: 0, following: Array.from({ length: 20 }, (_, index) => 9000 + index * 1000 + (index === 15 ? 0.25 : 0)) }
])('keeps possible omitted-rate support within its actual run ($boundaryValue, $following)', ({ boundaryValue, following }) => {
  const end = Math.max(12000, following[following.length - 1] + 1000);
  const child = new Activity(new Date(0), new Date(end), ActivityTypes.Rowing, new Creator('Synthetic'));
  const row = new Lap(new Date(8420), new Date(8910), 1, LapTypes.Manual);
  const fields = [DataStrokeRateAvg, DataStrokeRateMin, DataStrokeRateMax];
  const times = [0, 1000, 2000, 3000, 8000, ...following];

  child.addStat(new DataTimerTime(end / 1000));
  setRowBoundsOnClock(0, recordingTimeline(child), row, { start: 8420.25, end: 8910.625 });
  child.addLap(row);
  child.addStream(Stream.fromSamples('Stroke Rate', times.map(time => ({ time, value: time === 8000 ? boundaryValue : 80 })), { omittedMeasurements: [{ times: [4000, 5000, 6000, 7000] }] }));
  child.addStream(Stream.fromSamples('Cadence', [{ time: 8420.25, value: 33, evidence: { interval: { direction: 'starting', durationMs: 490.375 } } }]));
  child.setAllEvents([new DataStopEvent(4.5), new DataStartEvent(5)]);
  child.recalculate();

  for (const Stat of fields) {
    child.addStat(new Stat(42));
    row.addStat(new Stat(42));
  }

  const selected = EventImporterJSON.getActivityFromJSON(child.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Cadence'] } }));
  const complete = EventImporterJSON.getActivityFromJSON(child.toJSON());

  for (const Stat of fields) {
    const omitted = selected.clone!(), original = complete.clone!();

    for (const candidate of [omitted, original]) candidate.editAndRecalculate!(() => candidate.setAllEvents([]));
    omitted.getLaps()[0].removeStat(Stat.type);
    original.getLaps()[0].removeStat(Stat.type);
    original.recalculate?.();
    const before = omitted.toJSON();

    if (boundaryValue === 0 && Stat === DataStrokeRateMax) {
      expect(original.getLaps()[0].getStat(Stat.type)?.getValue()).toBe(0);
      expect(() => omitted.recalculate?.()).toThrow('original Stroke Rate recording');
      expect(omitted.toJSON()).toEqual(before);
    } else {
      omitted.recalculate?.();
      expect(omitted.getLaps()[0].getStat(Stat.type)?.getValue()).toBe(33);
      expect(omitted.getLaps()[0].getStat(Stat.type)?.getValue()).toBe(original.getLaps()[0].getStat(Stat.type)?.getValue());
    }
  }
});


it.each(['cleared', 'external'] as const)('preserves actual generated mean evidence when native selection follows a cadence rename (%s)', kind => {
  const first = leg(0, ActivityTypes.Cycling, 'Cadence', 40, 1000), second = leg(10000, ActivityTypes.Cycling, 'Cadence', 80, 3000);

  const supplied = { family: DataStrokeRateAvg.type, evidenceVersion: 1 as const, calculationVersion: 1 as const, provenance: 'device' as const,
    validity: 'valid' as const, weighting: 'active-timer-estimate' as const, numerator: 400, denominator: 10, recordings: [] };

  first.setCalculationEvidence(kind === 'external' ? { aggregations: [supplied] } : undefined);
  second.setCalculationEvidence();
  first.type = ActivityTypes.Rowing;
  second.type = ActivityTypes.Rowing;
  const wire = eventFor([first, second]).toJSON(), full = EventImporterJSON.getEventFromJSON(wire);

  EventUtilities.reGenerateStatsForEvent(full);
  expect(full.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(70);
  const options = new ActivityParsingOptions({ streams: { includeTypes: ['Cadence'] } });
  const narrowed = EventImporterJSON.getEventFromJSON(wire, options);

  for (const candidate of [narrowed, EventImporterJSON.getEventFromJSON(narrowed.toJSON()), EventImporterJSON.getEventFromJSON(narrowed.toJSON(), options)]) {
    const child = candidate.getFirstActivity(), evidence = child.getCalculationEvidence?.();
    const proof = kind === 'external' ? evidence?.generatedAggregations : evidence?.aggregations;

    expect(proof?.find(item => item.family === DataStrokeRateAvg.type)).toMatchObject({ numerator: 40000, denominator: 1000 });
    expect(isGeneratedStat(child, DataStrokeRateAvg.type)).toBe(true);

    if (kind === 'external') expect(evidence?.aggregations).toEqual([supplied]);
    const before = child.toJSON();

    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(70);
    expect(child.toJSON()).toEqual(before);
  }
});

const rateCases = [
  ['Cadence', ActivityTypes.Cycling, ActivityTypes.MountainBiking, DataCadenceAvg],
  ['Stroke Rate', ActivityTypes.Rowing, ActivityTypes.VirtualRowing, DataStrokeRateAvg]
] as const;

it.each(rateCases)('combines compatible native rate support and excludes transitions (%s)', (field, sport, compatible, Stat) => {
  const first = leg(0, sport, field, 80, 1000), second = leg(10000, compatible, field, 100, 3000);
  const transition = leg(20000, ActivityTypes.Transition, field, 222, 7000);
  const event = eventFor([transition, second, first]);

  for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON()), EventImporterJSON.getEventFromJSON(event.toJSON(), selected)]) {
    const child = candidate.getActivities().find(activity => +activity.startDate === 0)!;
    const before = child.toJSON();

    expect(child.getCalculationEvidence?.()?.aggregations?.find(item => item.family === Stat.type)).toMatchObject({ numerator: 80000, denominator: 1000 });
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(Stat.type)?.getValue()).toBe(95);
    expect(candidate.getStat(`Minimum ${field}`)?.getValue()).toBe(80);
    expect(candidate.getStat(`Maximum ${field}`)?.getValue()).toBe(100);
    expect(child.toJSON()).toEqual(before);
    child.addStat(new Stat(80));
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(Stat.type)?.getValue()).toBe(85);
    expect(child.getCalculationEvidence?.()?.aggregations?.some(item => item.family === Stat.type)).not.toBe(true);
    candidate.addStat(new Stat(0));
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(Stat.type)?.getValue()).toBe(0);
    expect(isGeneratedStat(candidate, Stat.type)).toBe(false);
  }

  expect(eventFor([transition]).getStat(Stat.type)).toBeUndefined();
  const zero = eventFor([leg(0, sport, field, 0, 1000), leg(10000, compatible, field, 0, 3000)]);

  expect(zero.getStat(Stat.type)).toBeUndefined();
  expect(zero.getStat(`Minimum ${field}`)).toBeUndefined();
  expect(zero.getStat(`Maximum ${field}`)?.getValue()).toBe(0);
});

it('separates incompatible cadence and stroke meanings while retaining eligible sibling fields', () => {
  const cycle = leg(0, ActivityTypes.Cycling, 'Cadence', 80, 1000);
  const run = leg(10000, ActivityTypes.Running, 'Cadence', 160, 3000);
  const running = eventFor([cycle, run]);

  expect(running.getStat(DataCadenceAvg.type)).toBeUndefined();
  expect(running.getStat('Minimum Cadence')).toBeUndefined();
  expect(running.getStat('Maximum Cadence')).toBeUndefined();
  expect(running.getActivities()).toHaveLength(2);
  running.addStat(new DataCadenceAvg(75));
  run.removeStat('Maximum Cadence');
  EventUtilities.reGenerateStatsForEvent(running);
  expect(running.getStat(DataCadenceAvg.type)?.getValue()).toBe(75);
  expect(running.getStat('Maximum Cadence')?.getValue()).toBe(80);
  const trail = leg(20000, ActivityTypes.TrailRunning, 'Cadence', 180, 1000);

  expect(eventFor([run, trail]).getStat(DataCadenceAvg.type)?.getValue()).toBe(165);
  const swim = leg(0, ActivityTypes.Swimming, 'Stroke Rate', 30, 1000);
  const row = leg(10000, ActivityTypes.Rowing, 'Stroke Rate', 40, 1000);
  const paddle = leg(20000, ActivityTypes.Kayaking, 'Stroke Rate', 60, 1000);

  expect(eventFor([swim, row, paddle]).getStat(DataStrokeRateAvg.type)).toBeUndefined();
  expect(eventFor([cycle, swim]).getStat(DataCadenceAvg.type)?.getValue()).toBe(80);
  expect(eventFor([cycle, swim]).getStat(DataStrokeRateAvg.type)?.getValue()).toBe(30);
});

it.each([false, true])('preserves actual cadence proof through the stroke semantic rename (detached=%s)', detached => {
  const cycle = leg(0, ActivityTypes.Cycling, 'Cadence', 40, 1000);
  const stream = cycle.getStream('Cadence');

  if (!isNativeStream(stream) || !stream.updateSample) throw new Error('Expected native cadence');

  if (!detached) cycle.editAndRecalculate(() => stream.updateSample!(stream.getSamples()[0].id, 42));

  const revision = stream.getRecordingRevision(), expected = detached ? 70 : 71;
  const child = detached ? EventImporterJSON.getActivityFromJSON(cycle.toJSON(), selected) : cycle;

  child.type = ActivityTypes.IndoorRowing;
  const other = leg(10000, ActivityTypes.Rowing, 'Stroke Rate', 80, 3000);
  const event = new Event('Synthetic', new Date(0), new Date(20000), FileType.FIT);

  event.addActivities([child, other]);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(expected);
  const full = EventImporterJSON.getEventFromJSON(event.toJSON());
  const narrow = EventImporterJSON.getEventFromJSON(event.toJSON(), selected);
  const again = EventImporterJSON.getEventFromJSON(narrow.toJSON(), selected);

  for (const candidate of [full, narrow, again]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(expected);
    expect(candidate.getStat(DataCadenceAvg.type)).toBeUndefined();
    expect(candidate.getFirstActivity().getCalculationEvidence?.()?.aggregations?.find(item => item.family === DataStrokeRateAvg.type)).toMatchObject({ denominator: 1000, recordings: [{ type: 'Stroke Rate', revision }] });
  }

  child.recalculate?.();
  expect(child.getCalculationEvidence?.()?.aggregations?.find(item => item.family === DataStrokeRateAvg.type)?.denominator).toBe(1000);
});

it('keeps signed vertical speed across sports and native selective reopening', () => {
  const first = leg(0, ActivityTypes.Running, 'Vertical Speed', -3, 1000);
  const second = leg(10000, ActivityTypes.Cycling, 'Vertical Speed', 1, 3000);
  const event = eventFor([first, second]);

  for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON(), selected)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataVerticalSpeedAvg.type)?.getValue()).toBe(0);
    expect(candidate.getStat('Minimum Vertical Speed')?.getValue()).toBe(-3);
    expect(candidate.getStat('Maximum Vertical Speed')?.getValue()).toBe(1);
  }
});

it.each(rateCases)('retains the original proof until an applicable rate edit or rollback (%s)', (field, sport, compatible, Stat) => {
  const first = leg(0, sport, field, 80, 2000), second = leg(10000, compatible, field, 100, 2000);
  const event = eventFor([first, second]);
  const before = first.toJSON(), stream = first.getStream(field);

  if (!isNativeStream(stream) || !stream.updateSample) throw new Error('Expected native rates');

  expect(() => first.editAndRecalculate(() => {
    stream.updateSample!(stream.getSamples()[0].id, 60);
    throw new Error('Abort');
  })).toThrow('Abort');
  expect(first.toJSON()).toEqual(before);
  first.getAllEvents().push(new DataStopEvent(1));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(Stat.type)).toBeUndefined();
  first.getAllEvents().pop();
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(Stat.type)?.getValue()).toBe(90);
  first.editAndRecalculate(() => stream.updateSample!(stream.getSamples()[0].id, 60));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(Stat.type)?.getValue()).toBe(80);
  const narrow = EventImporterJSON.getActivityFromJSON(first.toJSON(), selected), retained = narrow.toJSON();

  expect(() => narrow.editAndRecalculate!(() => narrow.setAllEvents([new DataStopEvent(1)]))).toThrow(/original/);
  expect(narrow.toJSON()).toEqual(retained);
});


it.each(rateCases)('rounds combined rate evidence once on adjacent representable durations (%s)', (field, sport, compatible, Stat) => {
  for (const [duration, expected] of [[900.0999999999999, 60], [900.1, 61], [900.1000000000001, 61]]) {
    const first = leg(0, sport, field, 60, 900.1), second = leg(10000, compatible, field, 61, duration);
    const event = eventFor([second, first]);

    expect(event.getStat(Stat.type)?.getValue()).toBe(expected);
    const narrow = EventImporterJSON.getEventFromJSON(event.toJSON(), selected);

    EventUtilities.reGenerateStatsForEvent(narrow);
    expect(narrow.getStat(Stat.type)?.getValue()).toBe(expected);
  }
});


it('keeps independently recorded canonical stroke support when a cadence recording also exists', () => {
  const child = leg(0, ActivityTypes.Cycling, 'Cadence', 40, 1000);

  child.addStream(Stream.fromSamples('Stroke Rate', [{ time: 0, value: 80, evidence: { interval: { direction: 'starting', durationMs: 2000 } } }]));
  child.recalculate();
  child.type = ActivityTypes.Rowing;
  const other = leg(10000, ActivityTypes.Rowing, 'Stroke Rate', 100, 2000), event = eventFor([child, other]);

  expect(event.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(90);
  const narrow = EventImporterJSON.getEventFromJSON(event.toJSON(), selected);

  EventUtilities.reGenerateStatsForEvent(narrow);
  expect(narrow.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(90);
  expect(narrow.getFirstActivity().getCalculationEvidence?.()?.aggregations?.find(item => item.family === DataStrokeRateAvg.type)?.denominator).toBe(2000);
});

it.each([0, 80])('retains the actual competing native rate source when stroke is %s', stroke => {
  const child = leg(0, ActivityTypes.Cycling, 'Cadence', 40, 1000);
  child.addStream(Stream.fromSamples('Stroke Rate', [{ time: 0, value: stroke, evidence: { interval: { direction: 'starting', durationMs: 2000 } } }]));
  child.recalculate();
  child.type = ActivityTypes.Rowing;
  const source = stroke === 0 ? 'Cadence' : 'Stroke Rate';
  const alternative = stroke === 0 ? 'Stroke Rate' : 'Cadence';
  const expected = stroke === 0 ? 40 : 80;
  const denominator = stroke === 0 ? 1000 : 2000;
  const proof = (activity: ReturnType<typeof EventImporterJSON.getActivityFromJSON>) => activity.getCalculationEvidence?.()?.aggregations?.find(item => item.family === DataStrokeRateAvg.type);
  const full = EventImporterJSON.getActivityFromJSON(child.toJSON());

  for (const type of ['Cadence', 'Stroke Rate']) {
    const original = child.getStream(type), reopened = full.getStream(type);

    if (!isNativeStream(original) || !isNativeStream(reopened)) throw new Error('Expected native rates');
    expect(reopened.getSamples()).toEqual(original.getSamples());
  }

  const options = new ActivityParsingOptions({ streams: { includeTypes: [alternative] } });
  const partial = EventImporterJSON.getActivityFromJSON(child.toJSON(), options);

  for (const candidate of [full, partial, EventImporterJSON.getActivityFromJSON(partial.toJSON(), selected)]) {
    expect(candidate.getStat(DataCadenceAvg.type)).toBeUndefined();
    candidate.recalculate?.();
    expect(candidate.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(expected);
    expect(proof(candidate)).toMatchObject({ denominator, recordings: [{ type: source }] });
  }

  const unchanged = partial.toJSON();
  expect(() => partial.editAndRecalculate!(() => partial.addEvent(new DataStopEvent(0.5)))).toThrow(`original ${source} recording`);
  expect(partial.toJSON()).toEqual(unchanged);

  for (const candidate of [full, partial]) {
    const alternativeStream = candidate.getStream(alternative);

    if (!isNativeStream(alternativeStream) || !alternativeStream.updateSample) throw new Error('Expected native rate');
    candidate.editAndRecalculate!(() => alternativeStream.updateSample!(alternativeStream.getSamples()[0].id, 90));
    expect(candidate.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(stroke === 0 ? 90 : 80);
    expect(proof(candidate)).toMatchObject({ numerator: stroke === 0 ? 180000 : 160000, denominator: 2000, recordings: [{ type: 'Stroke Rate' }] });
    expect(candidate.hasStreamData(alternative)).toBe(true);
  }

  const forged = child.toJSON();

  if (!Array.isArray(forged.streams)) throw new Error('Expected native recordings');
  const context = forged.streams.find(stream => stream.role === 'source-context')?.sourceContext;

  if (!context?.calculationEvidence) throw new Error('Expected original context');
  const originalProof = context.calculationEvidence;
  const aggregations = originalProof.aggregations!.map(item => item.family === DataCadenceAvg.type ? { ...item, numerator: item.numerator! * 2, denominator: item.denominator! * 2 } : item);

  context.calculationEvidence = { ...originalProof, aggregations };

  for (const parsing of [undefined, options, selected])
    expect(() => EventImporterJSON.getActivityFromJSON(forged, parsing)).toThrow('does not match the original recording support');
});

it.each([0, 40, 80])('retains the actual extrema across competing rate selection and edits (stroke=%s)', stroke => {
  const child = leg(0, ActivityTypes.Cycling, 'Cadence', 40, 1000);
  child.addLap(new Lap(new Date(0), new Date(5000), 1, LapTypes.Manual));
  child.addStream(Stream.fromSamples('Stroke Rate', [{ time: 0, value: stroke, evidence: { interval: { direction: 'starting', durationMs: 2000 } } }]));
  child.recalculate();
  child.type = ActivityTypes.Rowing;
  const full = EventImporterJSON.getActivityFromJSON(child.toJSON());
  const options = new ActivityParsingOptions({ streams: { includeTypes: ['Cadence'] } });
  const partial = EventImporterJSON.getActivityFromJSON(child.toJSON(), options);
  const expectedRoles = { minimum: stroke === 0 ? 'Cadence' : 'Stroke Rate', maximum: 'Stroke Rate' };

  expect(full.toJSON().recording?.strokeRateExtremaSources).toEqual(expectedRoles);
  expect(partial.toJSON().laps[0].strokeRateExtremaSources).toEqual(expectedRoles);

  for (const candidate of [full, partial, partial.clone?.(), EventImporterJSON.getActivityFromJSON(partial.toJSON(), options)]) {
    if (!candidate) throw new Error('Expected activity');
    const stream = candidate.getStream('Cadence');

    if (!isNativeStream(stream) || !stream.updateSample) throw new Error('Expected cadence recording');
    stream.updateSample(stream.getSamples()[0].id, 90);
    const pending = EventImporterJSON.getActivityFromJSON(candidate.toJSON());

    for (const reopened of [candidate, pending]) {
      reopened.recalculate?.();

      for (const target of [reopened, reopened.getLaps()[0]]) {
        expect(target.getStat(DataStrokeRateMin.type)?.getValue()).toBe(stroke === 0 ? 90 : stroke);
        expect(target.getStat(DataStrokeRateMax.type)?.getValue()).toBe(stroke);
        target.addStat(new DataStrokeRateMax(stroke));
        expect(isGeneratedStat(target, DataStrokeRateMax.type)).toBe(false);
      }

      expect(reopened.toJSON().recording?.strokeRateExtremaSources?.maximum).toBeUndefined();
      expect(reopened.toJSON().laps[0].strokeRateExtremaSources?.maximum).toBeUndefined();
    }
  }

  const disposed = EventImporterJSON.getActivityFromJSON(child.toJSON());
  disposed.editAndRecalculate!(() => disposed.removeStream('Stroke Rate'));
  expect(disposed.getStat(DataStrokeRateMin.type)?.getValue()).toBe(40);
  expect(disposed.getStat(DataStrokeRateMax.type)?.getValue()).toBe(40);
});

it('validates original generated extremum attribution before selection, including distinct withdrawn fields', () => {
  const child = leg(0, ActivityTypes.Cycling, 'Cadence', 40, 1000);
  child.addStream(Stream.fromSamples('Stroke Rate', [{ time: 0, value: 80, evidence: { interval: { direction: 'starting', durationMs: 2000 } } }]));
  child.recalculate();
  child.removeStat(DataStrokeRateMax.type);
  child.type = ActivityTypes.Rowing;
  const canonical = EventImporterJSON.getActivityFromJSON(child.toJSON());
  const wire = canonical.toJSON();
  expect(wire.recording?.strokeRateExtremaSources).toEqual({ minimum: 'Stroke Rate', maximum: 'Cadence' });
  expect(EventImporterJSON.getActivityFromJSON(wire, selected).getStat(DataStrokeRateMax.type)?.getValue()).toBe(40);

  wire.recording!.strokeRateExtremaSources!.maximum = 'Stroke Rate';
  expect(() => EventImporterJSON.getActivityFromJSON(wire, selected)).toThrow('does not match the original recording support');
  const invalid = canonical.toJSON();
  invalid.recording!.generatedStatTypes = invalid.recording!.generatedStatTypes!.filter(type => type !== DataStrokeRateMax.type);
  expect(() => EventImporterJSON.getActivityFromJSON(invalid)).toThrow('Invalid native stroke-rate extremum source');
});

it.each(['setData', 'replaceStreamData'] as const)('preserves rate attribution when the selected stroke recording becomes a grid via %s', operation => {
  const child = leg(0, ActivityTypes.Cycling, 'Cadence', 40, 1500);
  child.addLap(new Lap(new Date(0), new Date(5000), 1, LapTypes.Manual));
  child.addStream(Stream.fromSamples('Stroke Rate', [{ time: 0, value: 0, evidence: { interval: { direction: 'starting', durationMs: 2000 } } }]));
  child.recalculate();
  child.type = ActivityTypes.Rowing;
  const options = new ActivityParsingOptions({ streams: { includeTypes: ['Stroke Rate'] } });
  const partial = EventImporterJSON.getActivityFromJSON(child.toJSON(), options);
  const readings = Array(10).fill(60);

  partial.editAndRecalculate!(() => {
    if (operation === 'setData') partial.getStream('Stroke Rate').setData(readings);
    else partial.replaceStreamData('Stroke Rate', readings);
  });

  for (const candidate of [partial, EventImporterJSON.getActivityFromJSON(partial.toJSON()), EventImporterJSON.getActivityFromJSON(partial.toJSON(), selected)]) {
    for (const target of [candidate, candidate.getLaps()[0]]) {
      expect(target.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(60);
      expect(target.getStat(DataStrokeRateMin.type)?.getValue()).toBe(60);
      expect(target.getStat(DataStrokeRateMax.type)?.getValue()).toBe(60);
    }
  }

  expect(partial.getCalculationEvidence?.()?.aggregations?.some(item => item.family === DataStrokeRateAvg.type)).not.toBe(true);
});

it('recomputes the actual stroke mean before projecting a former cadence lap mean', () => {
  const child = leg(0, ActivityTypes.Cycling, 'Cadence', 40, 1500);
  const lap = new Lap(new Date(0), new Date(5000), 1, LapTypes.Manual);
  child.addLap(lap);
  child.addStream(Stream.fromSamples('Stroke Rate', [{ time: 0, value: 0, evidence: { interval: { direction: 'starting', durationMs: 2000 } } }]));
  child.recalculate();
  child.type = ActivityTypes.Rowing;
  const stroke = child.getStream('Stroke Rate');

  if (!isNativeStream(stroke)) throw new Error('Expected native stroke recording');
  child.editAndRecalculate(() => stroke.updateSample!(stroke.getSamples()[0].id, 70));
  expect(lap.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(70);
  expect(EventImporterJSON.getActivityFromJSON(child.toJSON()).getLaps()[0].getStat(DataStrokeRateAvg.type)?.getValue()).toBe(70);
});

it('retains independently recorded cadence with a competing stroke grid across repeated native reads', () => {
  const child = leg(0, ActivityTypes.Cycling, 'Cadence', 40, 1500);
  child.addStream(new Stream('Stroke Rate', Array(10).fill(0)));
  child.recalculate();
  child.type = ActivityTypes.Rowing;
  const full = EventImporterJSON.getActivityFromJSON(child.toJSON());
  const reopened = EventImporterJSON.getActivityFromJSON(full.toJSON());
  expect(reopened.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(40);
  expect(reopened.getStat(DataStrokeRateMax.type)?.getValue()).toBe(0);
  expect(reopened.getStream('Cadence').toJSON()).toEqual(full.getStream('Cadence').toJSON());
  expect(reopened.getStream('Stroke Rate').toJSON()).toEqual(full.getStream('Stroke Rate').toJSON());
});

it('requires an omitted cadence fallback only when the preferred stroke loses eligible support', () => {
  const child = leg(0, ActivityTypes.Cycling, 'Cadence', 40, 1500);
  child.addLap(new Lap(new Date(0), new Date(5000), 1, LapTypes.Manual));
  child.addStream(Stream.fromSamples('Stroke Rate', [{ time: 0, value: 80, evidence: { interval: { direction: 'starting', durationMs: 2000 } } }]));
  child.recalculate();
  child.type = ActivityTypes.Rowing;
  const options = new ActivityParsingOptions({ streams: { includeTypes: ['Stroke Rate'] } });
  const full = EventImporterJSON.getActivityFromJSON(child.toJSON());
  const partial = EventImporterJSON.getActivityFromJSON(child.toJSON(), options);
  const wire = partial.toJSON();

  expect(wire.recording?.calculationState?.strokeRateOmittedInputs).toEqual(['Cadence']);
  expect(wire.recording?.strokeRateMeanSource).toBeUndefined();
  expect(wire.laps[0].strokeRateMeanSource).toBe('Stroke Rate');

  for (const candidate of [partial, partial.clone!(), EventImporterJSON.getActivityFromJSON(wire)]) {
    const stroke = candidate.getStream('Stroke Rate');

    if (!isNativeStream(stroke)) throw new Error('Expected native stroke recording');
    const id = stroke.getSamples()[0].id;
    candidate.editAndRecalculate!(() => stroke.updateSample!(id, 60));
    expect(candidate.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(60);
    expect(candidate.getLaps()[0].getStat(DataStrokeRateAvg.type)?.getValue()).toBe(60);
    const before = candidate.toJSON();

    expect(() => candidate.editAndRecalculate!(() => stroke.updateSample!(id, 0))).toThrow('original Cadence recording');
    expect(candidate.toJSON()).toEqual(before);
    expect(candidate.getStream('Stroke Rate')).toBe(stroke);
  }

  const stroke = full.getStream('Stroke Rate');

  if (!isNativeStream(stroke)) throw new Error('Expected native stroke recording');
  full.editAndRecalculate!(() => stroke.updateSample!(stroke.getSamples()[0].id, 0));
  expect(full.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(40);
  expect(full.getLaps()[0].getStat(DataStrokeRateAvg.type)?.getValue()).toBe(40);
  const single = leg(0, ActivityTypes.Rowing, 'Stroke Rate', 80, 2000);
  const singleSelected = EventImporterJSON.getActivityFromJSON(single.toJSON(), options);
  const singleStroke = singleSelected.getStream('Stroke Rate');

  if (!isNativeStream(singleStroke)) throw new Error('Expected native stroke recording');
  singleSelected.editAndRecalculate!(() => singleStroke.updateSample!(singleStroke.getSamples()[0].id, 0));
  expect(singleSelected.getStat(DataStrokeRateAvg.type)).toBeUndefined();
});

it('retains the original omitted lap mean and validates its recorded role before selection', () => {
  const child = leg(0, ActivityTypes.Cycling, 'Cadence', 40, 1500);
  child.addLap(new Lap(new Date(0), new Date(5000), 1, LapTypes.Manual));
  child.addStream(Stream.fromSamples('Stroke Rate', [{ time: 0, value: 80, evidence: { interval: { direction: 'starting', durationMs: 2000 } } }]));
  child.recalculate();
  child.type = ActivityTypes.Rowing;
  const full = EventImporterJSON.getActivityFromJSON(child.toJSON());
  const options = new ActivityParsingOptions({ streams: { includeTypes: ['Cadence'] } });
  const partial = EventImporterJSON.getActivityFromJSON(full.toJSON(), options);

  partial.editAndRecalculate!(() => partial.replaceStreamData('Cadence', Array(10).fill(60)));
  expect(partial.getLaps()[0].getStat(DataStrokeRateAvg.type)?.getValue()).toBe(80);
  expect(EventImporterJSON.getActivityFromJSON(partial.toJSON()).getLaps()[0].getStat(DataStrokeRateAvg.type)?.getValue()).toBe(80);
  const before = partial.toJSON();

  expect(() => partial.editAndRecalculate!(() => partial.addEvent(new DataStopEvent(0.5)))).toThrow('original Stroke Rate recording');
  expect(partial.toJSON()).toEqual(before);
  partial.getLaps()[0].addStat(new DataStrokeRateAvg(80));
  expect(partial.toJSON().laps[0].strokeRateMeanSource).toBeUndefined();
  const forged = full.toJSON();

  forged.laps[0].strokeRateMeanSource = 'Cadence';
  expect(() => EventImporterJSON.getActivityFromJSON(forged, selected)).toThrow('does not match the original recording support');
  const contradictory = full.toJSON();

  contradictory.recording!.calculationState!.strokeRateOmittedInputs = ['Cadence'];
  expect(() => EventImporterJSON.getActivityFromJSON(contradictory, selected)).toThrow('Invalid native omitted stroke-rate input');
});

it('requires a known omitted preferred recording when a resume can create previously missing rate summaries', () => {
  const child = new Activity(new Date(0), new Date(10000), ActivityTypes.Cycling, new Creator('Synthetic'));
  child.addStream(Stream.fromSamples('Cadence', [{ time: 4250, value: 40, evidence: { interval: { direction: 'starting', durationMs: 1500 } } }]));
  child.addStream(Stream.fromSamples('Stroke Rate', [{ time: 4000, value: 80, evidence: { interval: { direction: 'starting', durationMs: 1500 } } }]));

  child.setAllEvents([new DataStopEvent(3.75), new DataStartEvent(6.375)]);
  child.recalculate();
  child.type = ActivityTypes.Rowing;
  const options = new ActivityParsingOptions({ streams: { includeTypes: ['Cadence'] } });
  const partial = EventImporterJSON.getActivityFromJSON(child.toJSON(), options);
  const full = EventImporterJSON.getActivityFromJSON(child.toJSON());
  const before = partial.toJSON();

  expect(partial.getStat(DataStrokeRateAvg.type)).toBeUndefined();
  expect(() => partial.editAndRecalculate!(() => partial.setAllEvents([]))).toThrow('original Stroke Rate recording');
  expect(partial.toJSON()).toEqual(before);
  full.editAndRecalculate!(() => full.setAllEvents([]));
  expect(full.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(80);
});

it('guards a pending primary edit when selection occurs before generation can resolve the fallback', () => {
  const child = leg(0, ActivityTypes.Cycling, 'Cadence', 40, 1500);
  child.addStream(Stream.fromSamples('Stroke Rate', [{ time: 0, value: 80, evidence: { interval: { direction: 'starting', durationMs: 2000 } } }]));
  child.recalculate();
  child.type = ActivityTypes.Rowing;
  const full = EventImporterJSON.getActivityFromJSON(child.toJSON());
  const stroke = full.getStream('Stroke Rate');

  if (!isNativeStream(stroke)) throw new Error('Expected native stroke recording');
  stroke.updateSample!(stroke.getSamples()[0].id, 0);
  const partial = EventImporterJSON.getActivityFromJSON(full.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Stroke Rate'] } }));
  const before = partial.toJSON();

  expect(() => partial.recalculate?.()).toThrow('original Cadence recording');
  expect(partial.toJSON()).toEqual(before);
  full.recalculate?.();
  expect(full.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(40);
});

it('retains the established competing pair when both native rates are replaced by grids in one edit', () => {
  const child = leg(0, ActivityTypes.Cycling, 'Cadence', 40, 1500);
  child.addStream(Stream.fromSamples('Stroke Rate', [{ time: 0, value: 80, evidence: { interval: { direction: 'starting', durationMs: 2000 } } }]));
  child.recalculate();
  child.type = ActivityTypes.Rowing;
  const full = EventImporterJSON.getActivityFromJSON(child.toJSON());

  full.editAndRecalculate!(() => {
    full.replaceStreamData('Cadence', Array(10).fill(40));
    full.replaceStreamData('Stroke Rate', Array(10).fill(80));
  });
  const reopened = EventImporterJSON.getActivityFromJSON(full.toJSON());

  expect(reopened.getStream('Cadence').getData()).toEqual(Array(10).fill(40));
  expect(reopened.getStream('Stroke Rate').getData()).toEqual(Array(10).fill(80));
  expect(reopened.toJSON().recording?.calculationState?.strokeRateOmittedInputs).toEqual([]);
  const partial = EventImporterJSON.getActivityFromJSON(reopened.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Stroke Rate'] } }));

  expect(partial.toJSON().recording?.calculationState?.strokeRateOmittedInputs).toEqual(['Cadence']);
  expect(() => partial.editAndRecalculate!(() => partial.replaceStreamData('Stroke Rate', Array(10).fill(0)))).toThrow('original Cadence recording');
  reopened.editAndRecalculate!(() => reopened.replaceStreamData('Stroke Rate', Array(10).fill(0)));
  expect(reopened.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(40);
});

it('rebinds a transferred cadence recording to the receiving stroke rate without copying the donor mean proof', () => {
  const child = leg(0, ActivityTypes.Cycling, 'Cadence', 40, 1500.25);
  child.addStream(Stream.fromSamples('Stroke Rate', [{ time: 0, value: 0, evidence: { interval: { direction: 'starting', durationMs: 2000 } } }]));
  child.recalculate();
  child.type = ActivityTypes.Rowing;
  const donor = EventImporterJSON.getActivityFromJSON(child.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Cadence'] } }));
  const before = donor.toJSON();
  const receiver = new Activity(new Date(0), new Date(10000), ActivityTypes.Rowing, new Creator('Synthetic'));

  receiver.transferStreamsFrom(donor, { alignment: 'relative' });
  const reopened = EventImporterJSON.getActivityFromJSON(receiver.toJSON());

  expect(reopened.hasStreamData('Cadence')).toBe(false);
  expect(reopened.parseOptions.streams.includeTypes).toEqual(['Stroke Rate']);
  const selected = EventImporterJSON.getActivityFromJSON(reopened.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Stroke Rate'] } }));
  expect(selected.getStream('Stroke Rate').getData()).toEqual(reopened.getStream('Stroke Rate').getData());
  expect(reopened.getCalculationEvidence?.()?.aggregations?.find(item => item.family === DataStrokeRateAvg.type)).toMatchObject({ denominator: 1500.25, recordings: [{ type: 'Stroke Rate' }] });
  const stroke = reopened.getStream('Stroke Rate');

  if (!isNativeStream(stroke)) throw new Error('Expected native stroke recording');
  reopened.editAndRecalculate!(() => stroke.updateSample!(stroke.getSamples()[0].id, 0));
  expect(reopened.getStat(DataStrokeRateAvg.type)).toBeUndefined();
  expect(reopened.getStat(DataStrokeRateMax.type)?.getValue()).toBe(0);
  expect(donor.toJSON()).toEqual(before);
  receiver.addStat(new DataStrokeRateAvg(17));
  receiver.transferStreamsFrom(donor, { alignment: 'relative' });
  expect(receiver.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(17);
  expect(isGeneratedStat(receiver, DataStrokeRateAvg.type)).toBe(false);
  expect(receiver.getCalculationEvidence()?.aggregations?.some(item => item.family === DataStrokeRateAvg.type)).not.toBe(true);
});

it('replaces a receiver’s omitted-rate association with the actual recordings transferred', () => {
  const original = leg(0, ActivityTypes.Cycling, 'Cadence', 40, 1500);
  original.addStream(Stream.fromSamples('Stroke Rate', [{ time: 0, value: 80, evidence: { interval: { direction: 'starting', durationMs: 2000 } } }]));
  original.recalculate();
  original.type = ActivityTypes.Rowing;
  const options = new ActivityParsingOptions({ streams: { includeTypes: ['Stroke Rate'] } });
  const selectedReceiver = EventImporterJSON.getActivityFromJSON(original.toJSON(), options);
  const donor = leg(0, ActivityTypes.Rowing, 'Stroke Rate', 60, 2000);

  selectedReceiver.transferStreamsFrom!(donor, { alignment: 'relative' });
  expect(selectedReceiver.toJSON().recording?.calculationState?.strokeRateOmittedInputs).toBeUndefined();
  expect(selectedReceiver.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(60);
  const stroke = selectedReceiver.getStream('Stroke Rate');

  if (!isNativeStream(stroke)) throw new Error('Expected native stroke recording');
  selectedReceiver.editAndRecalculate!(() => stroke.updateSample!(stroke.getSamples()[0].id, 0));
  expect(selectedReceiver.getStat(DataStrokeRateAvg.type)).toBeUndefined();
  const pair = EventImporterJSON.getActivityFromJSON(original.toJSON());

  pair.editAndRecalculate!(() => {
    pair.replaceStreamData('Cadence', Array(10).fill(40));
    pair.replaceStreamData('Stroke Rate', Array(10).fill(80));
  });
  selectedReceiver.transferStreamsFrom!(pair, { alignment: 'relative' });
  expect(selectedReceiver.getStream('Cadence').getData()).toEqual(Array(10).fill(40));
  expect(selectedReceiver.getStream('Stroke Rate').getData()).toEqual(Array(10).fill(80));
  expect(selectedReceiver.toJSON().recording?.calculationState?.strokeRateOmittedInputs).toEqual([]);
});

function pausedCompetingRates(cadence = 40, stroke = 80, stopped = true) {
  const child = leg(0, ActivityTypes.Cycling, 'Cadence', cadence, 1500);
  child.addLap(new Lap(new Date(0), new Date(9000), 1, LapTypes.Manual));
  child.addStream(Stream.fromSamples('Stroke Rate', [{ time: 4000, value: stroke, evidence: { interval: { direction: 'starting', durationMs: 1500 } } }]));

  if (stopped) child.setAllEvents([new DataStopEvent(3.75), new DataStartEvent(6.375)]);
  child.recalculate();
  child.type = ActivityTypes.Rowing;

  return EventImporterJSON.getActivityFromJSON(child.toJSON());
}

it('replaces an omitted cadence fallback with complete surviving stroke support after resume', () => {
  const child = pausedCompetingRates();
  const partial = EventImporterJSON.getActivityFromJSON(child.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Stroke Rate'] } }));

  partial.editAndRecalculate!(() => partial.setAllEvents([]));

  for (const candidate of [partial, EventImporterJSON.getActivityFromJSON(partial.toJSON())]) {
    for (const target of [candidate, candidate.getLaps()[0]]) {
      expect(target.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(80);
      expect(target.getStat(DataStrokeRateMin.type)?.getValue()).toBe(80);
      expect(target.getStat(DataStrokeRateMax.type)?.getValue()).toBe(80);
    }
  }

  expect(partial.getCalculationEvidence?.()?.aggregations?.find(item => item.family === DataStrokeRateAvg.type)).toMatchObject({ recordings: [{ type: 'Stroke Rate' }], denominator: 1500 });
});

it('retains the unresolved original rate input when selection follows a staged timer edit', () => {
  const full = pausedCompetingRates();
  full.setAllEvents([]);
  const cadence = EventImporterJSON.getActivityFromJSON(full.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Cadence'] } }));
  const stroke = EventImporterJSON.getActivityFromJSON(full.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Stroke Rate'] } }));

  expect(cadence.hasStaleCalculations?.()).toBe(true);
  const twice = EventImporterJSON.getActivityFromJSON(cadence.toJSON());
  const before = twice.toJSON();

  expect(() => twice.recalculate?.()).toThrow('original Stroke Rate recording');
  expect(twice.toJSON()).toEqual(before);
  stroke.recalculate?.();
  full.recalculate?.();
  expect(stroke.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(80);
  expect(stroke.getLaps()[0].getStat(DataStrokeRateAvg.type)?.getValue()).toBe(80);
  expect(full.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(80);
});

it.each([0, 80])('retains unaffected stroke authority when a pending cadence edit is narrowed (stroke=%s)', primary => {
  const child = leg(0, ActivityTypes.Cycling, 'Cadence', 40, 1500);
  child.addLap(new Lap(new Date(0), new Date(5000), 1, LapTypes.Manual));
  child.addStream(Stream.fromSamples('Stroke Rate', [{ time: 0, value: primary, evidence: { interval: { direction: 'starting', durationMs: 2000 } } }]));
  child.recalculate();
  child.type = ActivityTypes.Rowing;
  const full = EventImporterJSON.getActivityFromJSON(child.toJSON());
  const cadence = full.getStream('Cadence');

  if (!isNativeStream(cadence)) throw new Error('Expected native cadence recording');
  cadence.updateSample!(cadence.getSamples()[0].id, 60);
  const selectedCadence = EventImporterJSON.getActivityFromJSON(full.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Cadence'] } }));
  const selectedStroke = EventImporterJSON.getActivityFromJSON(full.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Stroke Rate'] } }));

  selectedCadence.recalculate?.();
  full.recalculate?.();

  for (const target of [selectedCadence, selectedCadence.getLaps()[0], full, full.getLaps()[0]]) {
    expect(target.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(primary || 60);
    expect(target.getStat(DataStrokeRateMax.type)?.getValue()).toBe(primary);
  }

  if (primary) {
    selectedStroke.recalculate?.();
    expect(selectedStroke.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(primary);
  } else {
    const before = selectedStroke.toJSON();

    expect(() => selectedStroke.recalculate?.()).toThrow('original Cadence recording');
    expect(selectedStroke.toJSON()).toEqual(before);
  }
});

it.each([true, false])('distinguishes unresolved originals from an actual reconstructable timer undo (paused=%s)', paused => {
  const retainedType = paused ? 'Stroke Rate' : 'Cadence';
  const omittedType = paused ? 'Cadence' : 'Stroke Rate';
  const values = paused ? [40, 60] : [80, 100];
  const pause = () => [new DataStopEvent(3.75), new DataStartEvent(6.375)];

  const selected = values.map(value => {
    const full = pausedCompetingRates(paused ? value : 40, paused ? 80 : value, paused);

    full.setAllEvents(paused ? [] : pause());
    full.setAllEvents(paused ? pause() : []);
    const narrowed = EventImporterJSON.getActivityFromJSON(full.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [retainedType] } }));

    full.recalculate?.();
    expect(full.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(value);
    expect(full.getLaps()[0].getStat(DataStrokeRateAvg.type)?.getValue()).toBe(value);
    expect(narrowed.hasStaleCalculations?.()).toBe(true);
    const before = narrowed.toJSON();

    expect(() => narrowed.recalculate?.()).toThrow(`original ${omittedType} recording`);
    expect(narrowed.toJSON()).toEqual(before);

    return before;
  });

  expect(selected[0]).toEqual(selected[1]);
});

it.each(['Cadence', 'Stroke Rate'])('preserves an unresolved edited %s when selection and calculation precede the sport change', omitted => {
  const child = leg(0, ActivityTypes.Cycling, 'Cadence', 40, 1500);
  child.addLap(new Lap(new Date(0), new Date(5000), 1, LapTypes.Manual));
  child.addStream(Stream.fromSamples('Stroke Rate', [{ time: 2000, value: omitted === 'Cadence' ? 0 : 80, evidence: { interval: { direction: 'starting', durationMs: 2000 } } }]));
  child.recalculate();
  const edited = child.getStream(omitted);

  if (!isNativeStream(edited)) throw new Error('Expected native rate recording');
  edited.updateSample!(edited.getSamples()[0].id, 60);
  const kept = omitted === 'Cadence' ? 'Stroke Rate' : 'Cadence';
  const partial = EventImporterJSON.getActivityFromJSON(child.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [kept] } }));

  partial.recalculate?.();
  expect(partial.hasStaleCalculations?.()).toBe(false);
  expect(partial.toJSON().recording?.calculationState?.strokeRateUnresolvedInputs).toEqual([omitted]);

  for (const candidate of [partial, partial.clone!(), EventImporterJSON.getActivityFromJSON(partial.toJSON())]) {
    candidate.type = ActivityTypes.Rowing;
    const before = candidate.toJSON(), stream = candidate.getStream(kept), lap = candidate.getLaps()[0];

    expect(candidate.hasStaleCalculations?.()).toBe(true);
    expect(() => candidate.recalculate?.()).toThrow(`original ${omitted} recording`);
    expect(candidate.toJSON()).toEqual(before);
    expect(candidate.getStream(kept)).toBe(stream);
    expect(candidate.getLaps()[0]).toBe(lap);
  }

  child.type = ActivityTypes.Rowing;
  child.recalculate();
  expect(child.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(60);
  expect(child.getLaps()[0].getStat(DataStrokeRateAvg.type)?.getValue()).toBe(60);
  const restored = EventImporterJSON.getActivityFromJSON(partial.toJSON());

  restored.addStream(Stream.fromSamples(omitted, [{ time: 2000, value: 60, evidence: { interval: { direction: 'starting', durationMs: 2000 } } }]));
  restored.recalculate?.();
  expect(restored.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(60);
  expect(restored.toJSON().recording?.calculationState?.strokeRateUnresolvedInputs).toBeUndefined();

  const independent = EventImporterJSON.getActivityFromJSON(partial.toJSON());

  for (const target of [independent, ...independent.getLaps()]) {
    target.addStat(new DataStrokeRateAvg(42));
    target.addStat(new DataStrokeRateMin(0));
    target.addStat(new DataStrokeRateMax(90));
  }

  independent.recalculate?.();
  expect(independent.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(42);
  expect(independent.getLaps()[0].getStat(DataStrokeRateMin.type)?.getValue()).toBe(0);
  expect(independent.hasStaleCalculations?.()).toBe(false);
  expect(independent.toJSON().recording?.calculationState?.strokeRateUnresolvedInputs).toEqual([omitted]);

  for (const candidate of [independent.clone!(), EventImporterJSON.getActivityFromJSON(independent.toJSON())]) {
    candidate.getLaps()[0].removeStat(DataStrokeRateAvg.type);
    const before = candidate.toJSON();

    expect(() => candidate.recalculate?.()).toThrow(`original ${omitted} recording`);
    expect(candidate.toJSON()).toEqual(before);
    expect(candidate.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(42);
    expect(candidate.getLaps()[0].getStat(DataStrokeRateMax.type)?.getValue()).toBe(90);
  }

  if (omitted === 'Cadence') {
    const sufficient = independent.clone!(), primary = sufficient.getStream('Stroke Rate');

    if (!isNativeStream(primary)) throw new Error('Expected native stroke recording');
    sufficient.editAndRecalculate!(() => primary.updateSample!(primary.getSamples()[0].id, 70));
    sufficient.removeStat(DataStrokeRateAvg.type);
    sufficient.recalculate?.();
    expect(sufficient.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(70);
    expect(sufficient.getStat(DataStrokeRateMin.type)?.getValue()).toBe(0);
    expect(sufficient.hasStaleCalculations?.()).toBe(false);
  }

  const forged = partial.toJSON();

  forged.recording!.calculationState!.strokeRateUnresolvedInputs = [kept];
  expect(() => EventImporterJSON.getActivityFromJSON(forged)).toThrow('Invalid native unresolved stroke-rate input');
});


it('retains the unresolved stroke input when independent fields cover it before selection', () => {
  const child = leg(0, ActivityTypes.Cycling, 'Cadence', 40, 1000);
  child.addLap(new Lap(new Date(0), new Date(5000), 1, LapTypes.Manual));
  child.addStream(Stream.fromSamples('Stroke Rate', [{ time: 1000, value: 80, evidence: { interval: { direction: 'starting', durationMs: 2000 } } }]));
  child.recalculate();
  const stream = child.getStream('Stroke Rate');

  if (!isNativeStream(stream)) throw new Error('Expected native stroke recording');
  stream.updateSample!(stream.getSamples()[0].id, 60);

  for (const target of [child, ...child.getLaps()]) {
    target.addStat(new DataStrokeRateAvg(42));
    target.addStat(new DataStrokeRateMin(0));
    target.addStat(new DataStrokeRateMax(90));
  }

  const partial = EventImporterJSON.getActivityFromJSON(child.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Cadence'] } }));
  partial.recalculate?.();
  partial.type = ActivityTypes.Rowing;
  partial.recalculate?.();
  expect(partial.hasStaleCalculations?.()).toBe(false);
  expect(partial.toJSON().recording?.calculationState?.strokeRateUnresolvedInputs).toEqual(['Stroke Rate']);
  const reopened = EventImporterJSON.getActivityFromJSON(partial.toJSON());

  reopened.removeStat(DataStrokeRateMin.type);
  const before = reopened.toJSON();

  expect(() => reopened.recalculate?.()).toThrow('original Stroke Rate recording');
  expect(reopened.toJSON()).toEqual(before);
  expect(reopened.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(42);
  child.type = ActivityTypes.Rowing;
  child.removeStat(DataStrokeRateMin.type);
  child.recalculate();
  expect(child.getStat(DataStrokeRateMin.type)?.getValue()).toBe(60);
});


it('keeps current omitted stroke summaries when selection follows an unrelated cadence edit and a supplied sibling', () => {
  const child = leg(0, ActivityTypes.Cycling, 'Cadence', 40, 1000);
  child.addLap(new Lap(new Date(0), new Date(5000), 1, LapTypes.Manual));
  child.addStream(Stream.fromSamples('Stroke Rate', [{ time: 1000, value: 80, evidence: { interval: { direction: 'starting', durationMs: 2000 } } }]));
  child.recalculate();
  child.type = ActivityTypes.Rowing;
  const complete = EventImporterJSON.getActivityFromJSON(child.toJSON());
  complete.getLaps()[0].addStat(new DataStrokeRateMax(90));
  const cadence = complete.getStream('Cadence');

  if (!isNativeStream(cadence)) throw new Error('Expected native cadence recording');
  cadence.updateSample!(cadence.getSamples()[0].id, 60);
  const partial = EventImporterJSON.getActivityFromJSON(complete.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Cadence'] } }));

  partial.recalculate?.();
  expect(partial.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(80);
  expect(partial.getLaps()[0].getStat(DataStrokeRateAvg.type)?.getValue()).toBe(80);
  expect(partial.getLaps()[0].getStat(DataStrokeRateMax.type)?.getValue()).toBe(90);
  expect(partial.hasStaleCalculations?.()).toBe(false);
});

it('retains the actual omitted winner separately for masked fields in two fractional laps', () => {
  const child = new Activity(new Date(0), new Date(10000), ActivityTypes.Cycling, new Creator('Synthetic'));

  const makeSamples = (values: number[]) => values.map((value, index) => ({
    time: index * 5000 + 500.125, value, evidence: { interval: { direction: 'starting' as const, durationMs: 2000.25 } }
  }));

  child.addStream(Stream.fromSamples('Cadence', makeSamples([40, 40])));
  child.addStream(Stream.fromSamples('Stroke Rate', makeSamples([86, 0])));

  for (const [index, start, end] of [[1, 125.125, 4750.375], [2, 5125.125, 9750.375]]) {
    const lap = new Lap(new Date(start), new Date(end), index, LapTypes.Manual);
    setRowBoundsOnClock(0, recordingTimeline(child), lap, { start, end });
    child.addLap(lap);
  }

  child.recalculate();
  child.type = ActivityTypes.Rowing;
  const full = EventImporterJSON.getActivityFromJSON(child.toJSON());
  full.recalculate?.();

  for (const target of [full, ...full.getLaps()]) {
    target.addStat(new DataStrokeRateAvg(42));
    target.addStat(new DataStrokeRateMin(35));
    target.addStat(new DataStrokeRateMax(90));
  }

  const narrowed = EventImporterJSON.getActivityFromJSON(full.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Cadence'] } }));
  narrowed.recalculate?.();
  expect(narrowed.hasStaleCalculations?.()).toBe(false);
  const wire = narrowed.toJSON();

  expect(wire.laps[0].strokeRateOmittedSupport?.[0].fields).toHaveLength(3);
  expect(wire.laps[1].strokeRateOmittedSupport?.[0]).toMatchObject({ source: 'Stroke Rate', fields: [DataStrokeRateMax.type] });
  const reopened = EventImporterJSON.getActivityFromJSON(wire).clone!();
  reopened.getLaps()[1].removeStat(DataStrokeRateAvg.type);
  reopened.getLaps()[1].removeStat(DataStrokeRateMin.type);
  reopened.recalculate?.();
  expect(reopened.getLaps()[1].getStat(DataStrokeRateAvg.type)?.getValue()).toBe(40);
  expect(reopened.getLaps()[1].getStat(DataStrokeRateMin.type)?.getValue()).toBe(40);
  expect(reopened.getLaps()[1].getStat(DataStrokeRateMax.type)?.getValue()).toBe(90);
  expect(reopened.hasStaleCalculations?.()).toBe(false);
  reopened.getLaps()[1].removeStat(DataStrokeRateMax.type);
  const before = reopened.toJSON();

  expect(() => reopened.recalculate?.()).toThrow('original Stroke Rate recording');
  expect(reopened.toJSON()).toEqual(before);
  const other = EventImporterJSON.getActivityFromJSON(wire);
  other.getLaps()[0].removeStat(DataStrokeRateAvg.type);
  expect(() => other.recalculate?.()).toThrow('original Stroke Rate recording');
  const forged = narrowed.toJSON();
  forged.laps[1].strokeRateOmittedFields = [{ type: DataStrokeRateMax.type, source: 'Cadence', pending: true }];
  expect(() => EventImporterJSON.getActivityFromJSON(forged)).toThrow('Invalid native omitted stroke-rate field');
});

it('retains the omitted eligibility while supplied rate fields mask a reversible timer change', () => {
  const child = pausedCompetingRates();
  const pause = () => [new DataStopEvent(3.75), new DataStartEvent(6.375)];

  for (const row of [child, ...child.getLaps()]) {
    row.addStat(new DataStrokeRateAvg(42));
    row.addStat(new DataStrokeRateMin(35));
    row.addStat(new DataStrokeRateMax(90));
  }

  const options = new ActivityParsingOptions({ streams: { includeTypes: ['Cadence'] } });
  const partial = EventImporterJSON.getActivityFromJSON(child.toJSON(), options);

  partial.editAndRecalculate!(() => partial.setAllEvents([]));
  expect(partial.hasStaleCalculations?.()).toBe(false);
  const reopened = EventImporterJSON.getActivityFromJSON(partial.toJSON()).clone!();
  reopened.getLaps()[0].removeStat(DataStrokeRateAvg.type);
  const before = reopened.toJSON();

  expect(() => reopened.recalculate?.()).toThrow('original Stroke Rate recording');
  expect(reopened.toJSON()).toEqual(before);
  const legacy = EventImporterJSON.getActivityFromJSON(child.toJSON(), options).toJSON();

  if (legacy.recording) delete legacy.recording.strokeRateOmittedSupport;
  legacy.laps.forEach(lap => delete lap.strokeRateOmittedSupport);
  const earlier = EventImporterJSON.getActivityFromJSON(legacy);

  earlier.editAndRecalculate!(() => earlier.setAllEvents([]));
  earlier.getLaps()[0].removeStat(DataStrokeRateAvg.type);
  const earlierBefore = earlier.toJSON();

  expect(() => earlier.recalculate?.()).toThrow('original Stroke Rate recording');
  expect(earlier.toJSON()).toEqual(earlierBefore);
  const restored = EventImporterJSON.getActivityFromJSON(partial.toJSON());

  restored.editAndRecalculate!(() => restored.setAllEvents(pause()));
  restored.getLaps()[0].removeStat(DataStrokeRateAvg.type);
  restored.recalculate?.();
  expect(restored.getLaps()[0].getStat(DataStrokeRateAvg.type)?.getValue()).toBe(40);
  expect(restored.getLaps()[0].getStat(DataStrokeRateMax.type)?.getValue()).toBe(90);
});

it('requires an omitted eligible fallback on withdrawal after a masked preferred source edit', () => {
  const child = pausedCompetingRates(40, 80, false);

  for (const row of [child, ...child.getLaps()]) {
    row.addStat(new DataStrokeRateAvg(42));
    row.addStat(new DataStrokeRateMin(35));
    row.addStat(new DataStrokeRateMax(90));
  }

  const partial = EventImporterJSON.getActivityFromJSON(child.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Stroke Rate'] } }));
  const stroke = partial.getStream('Stroke Rate');

  if (!isNativeStream(stroke)) throw new Error('Expected native stroke recording');
  partial.editAndRecalculate!(() => stroke.updateSample!(stroke.getSamples()[0].id, 0));
  const restored = EventImporterJSON.getActivityFromJSON(partial.toJSON());

  restored.getLaps()[0].removeStat(DataStrokeRateMax.type);
  restored.recalculate?.();
  expect(restored.getLaps()[0].getStat(DataStrokeRateMax.type)?.getValue()).toBe(0);
  restored.getLaps()[0].removeStat(DataStrokeRateAvg.type);
  const before = restored.toJSON();

  expect(() => restored.recalculate?.()).toThrow('original Cadence recording');
  expect(restored.toJSON()).toEqual(before);
});

it('retires the omitted cadence integral when a retained edited grid establishes stroke rate', () => {
  const child = pausedCompetingRates(40, 0, false);

  child.replaceStreamData('Stroke Rate', Array(10).fill(60));
  const partial = EventImporterJSON.getActivityFromJSON(child.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Stroke Rate'] } }));

  partial.recalculate?.();
  expect(partial.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(60);
  expect(partial.getCalculationEvidence?.()?.aggregations?.find(item => item.family === DataStrokeRateAvg.type && item.recordings[0]?.type === 'Cadence')).toBeUndefined();
  const restored = EventImporterJSON.getActivityFromJSON(partial.toJSON());

  expect(restored.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(60);
  expect(restored.getLaps()[0].getStat(DataStrokeRateAvg.type)?.getValue()).toBe(60);
});

it('permits a selected preferred rate to become zero when omitted fallback has no positive support', () => {
  const child = pausedCompetingRates(0, 80, false);
  const partial = EventImporterJSON.getActivityFromJSON(child.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Stroke Rate'] } }));
  const stroke = partial.getStream('Stroke Rate');

  if (!isNativeStream(stroke)) throw new Error('Expected native stroke recording');
  partial.editAndRecalculate!(() => stroke.updateSample!(stroke.getSamples()[0].id, 0));
  const reopened = EventImporterJSON.getActivityFromJSON(partial.toJSON());

  for (const row of [reopened, ...reopened.getLaps()]) {
    expect(row.getStat(DataStrokeRateAvg.type)).toBeUndefined();
    expect(row.getStat(DataStrokeRateMin.type)).toBeUndefined();
    expect(row.getStat(DataStrokeRateMax.type)?.getValue()).toBe(0);
  }
});

it('rebases only a complete retained lap eligibility scope on a precise crop', () => {
  const child = leg(0, ActivityTypes.Cycling, 'Cadence', 40, 1000);

  child.addLap(new Lap(new Date(3500), new Date(6000), 1, LapTypes.Manual));
  child.addStream(Stream.fromSamples('Stroke Rate', [{ time: 4000, value: 80, evidence: { interval: { direction: 'starting', durationMs: 1500 } } }]));
  child.recalculate();
  child.type = ActivityTypes.Rowing;
  const partial = EventImporterJSON.getActivityFromJSON(child.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Stroke Rate'] } }));

  partial.cropPrecise!({ start: 3000, end: 7000 });
  expect(partial.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(80);
  expect(partial.getLaps()[0].getStat(DataStrokeRateAvg.type)?.getValue()).toBe(80);
  const wire = partial.toJSON();

  expect(wire.recording?.strokeRateOmittedSupport?.[0].scope).toBeUndefined();
  expect(wire.laps[0].strokeRateOmittedSupport?.[0].scope).toMatchObject({ start: 500, end: 3000 });
  expect(EventImporterJSON.getActivityFromJSON(wire).getLaps()[0].getStat(DataStrokeRateAvg.type)?.getValue()).toBe(80);
  const forged = partial.toJSON();
  const proof = forged.laps[0].strokeRateOmittedSupport?.[0];

  if (!proof?.scope) throw new Error('Expected retained lap scope');
  forged.laps[0].strokeRateOmittedSupport = [{ ...proof, scope: { ...proof.scope, support: '0,3000' } }];
  expect(() => EventImporterJSON.getActivityFromJSON(forged)).toThrow('Invalid native omitted stroke-rate support');
  const contradictory = partial.toJSON();

  contradictory.laps[0].strokeRateOmittedFields = [{ type: DataStrokeRateMax.type, source: 'Cadence', pending: true }];
  expect(() => EventImporterJSON.getActivityFromJSON(contradictory)).toThrow('Conflicting native omitted stroke-rate support');
  const extended = partial.toJSON();
  const originalProof = extended.laps[0].strokeRateOmittedSupport?.[0];

  if (!originalProof?.scope) throw new Error('Expected retained lap scope');
  const additional = { ...originalProof, future: 'ignored', scope: { ...originalProof.scope, future: 'ignored' } };

  extended.laps[0].strokeRateOmittedSupport = [additional];
  expect(EventImporterJSON.getActivityFromJSON(extended).toJSON().laps[0].strokeRateOmittedSupport).toEqual([originalProof]);
});

it.each(['Cadence', 'Stroke Rate'])('resolves an added fractional lap against actual surviving or omitted rate support (%s)', kept => {
  const child = leg(0, ActivityTypes.Cycling, 'Cadence', 40, 1000);

  child.addStream(Stream.fromSamples('Stroke Rate', [{ time: 0, value: 80, evidence: { interval: { direction: 'starting', durationMs: 2000 } } }]));
  child.recalculate();
  child.type = ActivityTypes.Rowing;
  const selected = EventImporterJSON.getActivityFromJSON(child.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [kept] } }));
  const lap = new Lap(new Date(125), new Date(1875), 1, LapTypes.Manual);

  setRowBoundsOnClock(0, recordingTimeline(selected), lap, { start: 125.125, end: 1875.25 });
  selected.addLap(lap);
  lap.addStat(new DataStrokeRateAvg(42));
  const restored = EventImporterJSON.getActivityFromJSON(selected.toJSON());

  if (kept === 'Cadence') {
    const before = restored.toJSON();

    expect(() => restored.recalculate?.()).toThrow('original Stroke Rate recording');
    expect(restored.toJSON()).toEqual(before);
    restored.addStream(Stream.fromSamples('Stroke Rate', [{ time: 0, value: 80, evidence: { interval: { direction: 'starting', durationMs: 2000 } } }]));
  }

  restored.recalculate?.();
  expect(restored.getLaps()[0].getStat(DataStrokeRateAvg.type)?.getValue()).toBe(42);
  expect(restored.getLaps()[0].getStat(DataStrokeRateMin.type)?.getValue()).toBe(80);
  expect(restored.getLaps()[0].getStat(DataStrokeRateMax.type)?.getValue()).toBe(80);
  expect(restored.hasStaleCalculations?.()).toBe(false);
});

it('retains the surrounding timing section for an inferred mean even when the changed boundary lies outside a lap', () => {
  const child = new Activity(new Date(0), new Date(6000), ActivityTypes.Rowing, new Creator('Synthetic'));
  const split = () => [new DataStopEvent(1), new DataStartEvent(1)];

  child.addStream(Stream.fromSamples('Cadence', [{ time: 100, value: 33, evidence: { interval: { direction: 'starting', durationMs: 800 } } }]));
  child.addStream(Stream.fromSamples('Stroke Rate', [80, 0, 0, 0].map((value, index) => ({ time: index * 1000, value }))));
  const lap = new Lap(new Date(0), new Date(875), 1, LapTypes.Manual);

  setRowBoundsOnClock(0, recordingTimeline(child), lap, { start: 0, end: 875.625 });
  child.addLap(lap);
  child.setAllEvents(split());
  child.recalculate();
  expect(lap.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(33);

  for (const row of [child, lap]) {
    row.addStat(new DataStrokeRateAvg(42));
    row.addStat(new DataStrokeRateMin(35));
    row.addStat(new DataStrokeRateMax(90));
  }

  const options = new ActivityParsingOptions({ streams: { includeTypes: ['Cadence'] } });
  const partial = EventImporterJSON.getActivityFromJSON(child.toJSON(), options);
  const complete = EventImporterJSON.getActivityFromJSON(child.toJSON());

  for (const candidate of [partial, complete]) candidate.editAndRecalculate!(() => candidate.setAllEvents([]));
  complete.getLaps()[0].removeStat(DataStrokeRateAvg.type);
  complete.recalculate?.();
  expect(complete.getLaps()[0].getStat(DataStrokeRateAvg.type)?.getValue()).toBe(80);
  const narrowed = EventImporterJSON.getActivityFromJSON(partial.toJSON()).clone!();

  narrowed.getLaps()[0].removeStat(DataStrokeRateAvg.type);
  const before = narrowed.toJSON();

  expect(() => narrowed.recalculate?.()).toThrow('original Stroke Rate recording');
  expect(narrowed.toJSON()).toEqual(before);
  const restored = EventImporterJSON.getActivityFromJSON(partial.toJSON());

  restored.editAndRecalculate!(() => restored.setAllEvents(split()));
  restored.getLaps()[0].removeStat(DataStrokeRateAvg.type);
  restored.recalculate?.();
  expect(restored.getLaps()[0].getStat(DataStrokeRateAvg.type)?.getValue()).toBe(33);
});

it.each(['Cadence', 'Stroke Rate'])('checks the actual original when a previously selected lap changes bounds (%s)', kept => {
  const child = leg(0, ActivityTypes.Cycling, 'Cadence', 40, 10000);

  child.addStream(Stream.fromSamples('Stroke Rate', [
    { time: 0, value: 72, evidence: { interval: { direction: 'starting', durationMs: 4500 } } },
    { time: 4500, value: 88, evidence: { interval: { direction: 'starting', durationMs: 5500 } } }
  ]));
  child.addLap(new Lap(new Date(0), new Date(2000), 1, LapTypes.Manual));
  child.recalculate();
  child.type = ActivityTypes.Rowing;
  const partial = EventImporterJSON.getActivityFromJSON(child.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [kept] } }));
  const lap = partial.getLaps()[0];

  lap.startDate = new Date(5000);
  lap.endDate = new Date(8000);
  setRowBoundsOnClock(0, recordingTimeline(partial), lap, { start: 5000.125, end: 8000.25 });

  if (kept === 'Cadence') {
    const before = partial.toJSON();

    expect(() => partial.recalculate?.()).toThrow('original Stroke Rate recording');
    expect(partial.toJSON()).toEqual(before);
  } else {
    partial.recalculate?.();
    expect(lap.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(88);
    expect(lap.getStat(DataStrokeRateMin.type)?.getValue()).toBe(88);
    expect(lap.getStat(DataStrokeRateMax.type)?.getValue()).toBe(88);
    expect(EventImporterJSON.getActivityFromJSON(partial.toJSON()).getLaps()[0].getStat(DataStrokeRateAvg.type)?.getValue()).toBe(88);
  }
});
