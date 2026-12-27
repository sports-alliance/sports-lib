import { Activity } from '../../activities/activity';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { ActivityTypes } from '../../activities/activity.types';
import { Creator } from '../../creators/creator';
import { DataGradeAvg } from '../../data/data.grade-avg';
import { DataGradeMax } from '../../data/data.grade-max';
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
