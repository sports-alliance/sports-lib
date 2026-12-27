import { Activity } from '../../activities/activity';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { ActivityTypes } from '../../activities/activity.types';
import { Creator } from '../../creators/creator';
import { Lap } from '../../laps/lap';
import { LapTypes } from '../../laps/lap.types';
import { DataGradeAvg } from '../../data/data.grade-avg';
import { DataGradeMax } from '../../data/data.grade-max';
import { DataGradeMin } from '../../data/data.grade-min';
import { DataStopEvent } from '../../data/data.stop-event';
import { DataStartEvent } from '../../data/data.start-event';
import { DataTimerTime } from '../../data/data.timer-time';
import { isGeneratedStat } from '../../stats/generated-stat-ownership';
import { Stream } from '../../streams/stream';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { FileType } from '../adapters/file-type.enum';
import { Event } from '../event';
import { EventUtilities } from './event.utilities';

const selection = new ActivityParsingOptions({ streams: { includeTypes: ['Temperature'] } });

function leg(offset: number) {
  const activity = new Activity(new Date(offset), new Date(offset + 10000), ActivityTypes.Running, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));
  activity.addStat(new DataTimerTime(10));
  activity.addStream(new Stream('Temperature', Array(11).fill(20)));

  return activity;
}

function grade(value: number, durationMs: number, type = 'Grade') {
  return Stream.fromSamples(type, [{ time: 100.125, value, evidence: { interval: { direction: 'starting', durationMs } } }]);
}

function eventFor(activities: Activity[]) {
  const event = new Event('Synthetic', new Date(0), new Date(30000), FileType.FIT);
  event.addActivities(activities);
  EventUtilities.reGenerateStatsForEvent(event);

  return event;
}

function gradeProof(activity: Activity) {
  return activity.getCalculationEvidence()?.aggregations?.find(item => item.family === DataGradeAvg.type);
}

it('combines supported grade intervals on their actual clock, including signed and stationary values', () => {
  const first = leg(0), second = leg(10000), third = leg(20000);
  first.addStreams([grade(42, 500), grade(-6, 90.125, 'Grade Smooth')]);
  second.addStream(grade(9, 270.375));
  third.addStream(grade(0, 90.125));

  for (const activity of [first, second, third]) activity.recalculate();
  expect(gradeProof(first)).toMatchObject({ weighting: 'measurement-integral', numerator: -540.75, denominator: 90.125, recordings: [{ type: 'Grade Smooth', revision: 0 }] });
  expect(gradeProof(second)?.denominator).toBe(270.375);
  expect(gradeProof(third)?.numerator).toBe(0);
  const expected = (-6 + 9 * 3) / 5;
  second.setCalculationEvidence(undefined);
  const event = eventFor([third, first, second]);
  const narrowed = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
  const reopened = EventImporterJSON.getEventFromJSON(narrowed.toJSON(), selection);

  for (const candidate of [event, narrowed, reopened]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataGradeAvg.type)?.getValue()).toBeCloseTo(expected, 12);
    expect(candidate.getStat(DataGradeMax.type)?.getValue()).toBe(9);
  }

  first.addStat(new DataGradeAvg(-6));
  expect(isGeneratedStat(first, DataGradeAvg.type)).toBe(false);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataGradeAvg.type)?.getValue()).toBeCloseTo((-6 * 10000 + 9 * 270.375) / (10000 + 270.375 + 90.125), 12);
  event.addStat(new DataGradeAvg(0));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataGradeAvg.type)?.getValue()).toBe(0);
  expect(isGeneratedStat(event, DataGradeAvg.type)).toBe(false);
});

it('preserves the actual omitted grade source and rejects contradictory grade proof', () => {
  const source = leg(0), second = leg(10000);
  source.addStreams([grade(12, 1000), grade(-6, 1000, 'Grade Smooth')]);
  second.addStream(grade(9, 3000));
  source.recalculate();
  second.recalculate();
  const selected = EventImporterJSON.getActivityFromJSON(source.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Grade', 'Temperature'] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  expect(gradeProof(selected)?.recordings[0].type).toBe('Grade Smooth');
  const event = eventFor([selected, second]);
  expect(event.getStat(DataGradeAvg.type)?.getValue()).toBe(5.25);
  selected.getStream('Temperature').setData(Array(11).fill(15));
  selected.recalculate();
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataGradeAvg.type)?.getValue()).toBe(5.25);
  const saved = selected.toJSON();
  expect(() => selected.editAndRecalculate(() => selected.setAllEvents([new DataStopEvent(0.5), new DataStartEvent(1)]))).toThrow('original Grade Smooth recording');
  expect(selected.toJSON()).toEqual(saved);

  const doc = JSON.parse(JSON.stringify(source.toJSON()));
  const context = doc.streams.find((stream: { role?: string }) => stream.role === 'source-context').sourceContext;
  const proof = context.calculationEvidence.aggregations.find((item: { family: string }) => item.family === DataGradeAvg.type);
  proof.recordings[0].type = 'Grade';
  expect(() => EventImporterJSON.getActivityFromJSON(doc, selection)).toThrow('Conflicting native grade mean source');
});


it('requalifies a newly supplied preferred grade after the raw source is detached', () => {
  const source = leg(0);
  source.addStream(grade(9, 1000));
  source.recalculate();
  const selected = EventImporterJSON.getActivityFromJSON(source.toJSON(), selection);

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  selected.addStream(grade(0, 1000, 'Grade Smooth'));
  selected.recalculate();
  expect(selected.getStat(DataGradeAvg.type)?.getValue()).toBe(0);
  expect(gradeProof(selected)).toMatchObject({ numerator: 0, denominator: 1000, recordings: [{ type: 'Grade Smooth' }] });
});

it.each([false, true])('preserves the incoming grade source across selection and a same-valued competing recording (%s)', competing => {
  const first = leg(0), second = leg(10000);
  first.addStream(grade(-6, competing ? 3000 : 1000));

  if (competing) first.addStream(grade(-6, 1000, 'Grade Smooth'));
  second.addStream(grade(9, 3000));
  first.recalculate();
  second.recalculate();
  first.setCalculationEvidence(undefined);
  const chosen = new ActivityParsingOptions({ streams: { includeTypes: ['Grade', 'Temperature'] } });
  const selected = EventImporterJSON.getActivityFromJSON(first.toJSON(), chosen);

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  const source = competing ? 'Grade Smooth' : 'Grade';
  expect(gradeProof(selected)).toMatchObject({ denominator: 1000, recordings: [{ type: source }] });
  const originalStat = selected.getStat(DataGradeAvg.type);
  const event = eventFor([selected, second]);

  selected.recalculate();
  selected.getStream('Temperature').setData(Array(11).fill(17));
  selected.recalculate();
  expect(selected.getStat(DataGradeAvg.type)).toBe(originalStat);
  expect(gradeProof(selected)).toMatchObject({ denominator: 1000, recordings: [{ type: source }] });
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataGradeAvg.type)?.getValue()).toBe(5.25);
  const reopened = EventImporterJSON.getEventFromJSON(event.toJSON(), chosen);
  EventUtilities.reGenerateStatsForEvent(reopened);
  expect(reopened.getStat(DataGradeAvg.type)?.getValue()).toBe(5.25);
});


it('retains the independent zero mean and generated grade siblings on their shared selected source', () => {
  const chosen = new ActivityParsingOptions({ streams: { includeTypes: ['Grade', 'Temperature'] } });

  const make = (smooth: boolean) => {
    const activity = leg(0);
    activity.addStat(new DataGradeAvg(0));
    activity.addStream(grade(-6, 1000));

    if (smooth) activity.addStream(grade(-6, 1000, 'Grade Smooth'));
    activity.recalculate();
    const selected = EventImporterJSON.getActivityFromJSON(activity.toJSON(), chosen);

    if (!(selected instanceof Activity)) throw new Error('Expected native activity');

    return selected;
  };

  const raw = make(false), smooth = make(true);
  const rawSaved = raw.toJSON(), smoothSaved = smooth.toJSON();
  expect(rawSaved.recording?.calculationState?.gradeSummarySource).toBe('Grade');
  expect(smoothSaved.recording?.calculationState?.gradeSummarySource).toBe('Grade Smooth');
  expect(gradeProof(raw)).toBeUndefined();
  expect(gradeProof(smooth)).toBeUndefined();

  delete rawSaved.recording!.calculationState!.gradeSummarySource;
  delete smoothSaved.recording!.calculationState!.gradeSummarySource;
  expect(rawSaved).toEqual(smoothSaved);
  const unknown = EventImporterJSON.getActivityFromJSON(rawSaved);

  if (!(unknown instanceof Activity)) throw new Error('Expected native activity');
  unknown.parseOptions = new ActivityParsingOptions();
  unknown.recalculate!();
  expect(unknown.toJSON().recording?.calculationState?.gradeSummarySource).toBeNull();
  expect(unknown.getStat(DataGradeMin.type)?.getValue()).toBe(-6);
  expect(unknown.getStat(DataGradeAvg.type)?.getValue()).toBe(0);

  unknown.editAndRecalculate(() => unknown.replaceStreamData('Grade', [4, 4]));
  unknown.editAndRecalculate(() => unknown.setAllEvents([new DataStopEvent(0.5), new DataStartEvent(1)]));
  const reopenedUnknown = EventImporterJSON.getActivityFromJSON(unknown.toJSON(), chosen);

  if (!(reopenedUnknown instanceof Activity)) throw new Error('Expected native activity');
  expect(reopenedUnknown.getStat(DataGradeMin.type)?.getValue()).toBe(-6);
  expect(reopenedUnknown.getStat(DataGradeAvg.type)?.getValue()).toBe(0);
  expect(gradeProof(reopenedUnknown)).toBeUndefined();
  const disposed = reopenedUnknown.clone();
  disposed.editAndRecalculate(() => disposed.removeStream('Grade'));
  expect(disposed.getStat(DataGradeMin.type)).toBeUndefined();
  expect(disposed.getStat(DataGradeAvg.type)?.getValue()).toBe(0);
  reopenedUnknown.editAndRecalculate(() => reopenedUnknown.addStream(grade(-3, 2000, 'Grade Smooth')));
  expect(reopenedUnknown.getStat(DataGradeMax.type)?.getValue()).toBe(-3);
  expect(reopenedUnknown.getStat(DataGradeAvg.type)?.getValue()).toBe(0);

  for (const [candidate, expected] of [[raw, 4], [smooth, -6]] as const) {
    candidate.editAndRecalculate(() => candidate.replaceStreamData('Grade', [4, 4]));
    expect(candidate.getStat(DataGradeMin.type)?.getValue()).toBe(expected);
    expect(candidate.getStat(DataGradeMax.type)?.getValue()).toBe(expected);
    expect(candidate.getStat(DataGradeAvg.type)?.getValue()).toBe(0);
    expect(isGeneratedStat(candidate, DataGradeAvg.type)).toBe(false);
  }

  const restored = EventImporterJSON.getActivityFromJSON(smooth.toJSON(), chosen);
  expect(restored.toJSON().recording?.calculationState?.gradeSummarySource).toBe('Grade Smooth');
  restored.removeStat(DataGradeMin.type);
  restored.removeStat(DataGradeMax.type);
  expect(restored.toJSON().recording?.calculationState?.gradeSummarySource).toBeUndefined();
  const invalid = JSON.parse(JSON.stringify(smooth.toJSON()));
  invalid.recording.calculationState.gradeSummarySource = 'Temperature';
  expect(() => EventImporterJSON.getActivityFromJSON(invalid)).toThrow('Invalid native grade summary source');

  const noDependent = JSON.parse(JSON.stringify(restored.toJSON()));
  noDependent.recording.calculationState.gradeSummarySource = 'Grade Smooth';
  expect(() => EventImporterJSON.getActivityFromJSON(noDependent)).toThrow('Invalid native grade summary source');

  const complete = leg(0);
  complete.addStat(new DataGradeAvg(0));
  complete.addStreams([grade(-6, 1000), grade(-6, 1000, 'Grade Smooth')]);
  complete.recalculate();
  const conflicting = JSON.parse(JSON.stringify(complete.toJSON()));
  conflicting.recording.calculationState.gradeSummarySource = 'Grade';
  expect(() => EventImporterJSON.getActivityFromJSON(conflicting, chosen)).toThrow('Invalid native grade summary source');
});


it.each([false, true])('preserves the generated grade of an unaffected lap after all grade sources are omitted (independent activity mean %s)', supplied => {
  const activity = leg(0);
  const lap = new Lap(new Date(550), new Date(1500), 1, LapTypes.Manual);
  activity.addLap(lap);
  activity.addStreams([grade(24, 3000), grade(-6, 2000, 'Grade Smooth')]);
  activity.setAllEvents([new DataStopEvent(3), new DataStartEvent(4)]);
  activity.recalculate();

  if (supplied) activity.addStat(new DataGradeAvg(0));
  const selected = EventImporterJSON.getActivityFromJSON(activity.toJSON(), selection);

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  const row = selected.getLaps()[0];
  const fields = [DataGradeAvg.type, DataGradeMin.type, DataGradeMax.type];
  const before = fields.map(type => row.getStat(type));
  selected.editAndRecalculate(() => selected.setAllEvents([new DataStopEvent(3), new DataStartEvent(4), new DataStopEvent(8), new DataStartEvent(9)]));

  for (const [index, type] of fields.entries()) {
    expect(row.getStat(type)).toBe(before[index]);
    expect(isGeneratedStat(row, type)).toBe(true);
  }

  const reopened = EventImporterJSON.getActivityFromJSON(selected.toJSON());

  for (const type of fields) {
    expect(reopened.getLaps()[0].getStat(type)?.getValue()).toBe(-6);
    expect(isGeneratedStat(reopened.getLaps()[0], type)).toBe(true);
  }

  if (supplied) expect(reopened.getStat(DataGradeAvg.type)?.getValue()).toBe(0);
});
