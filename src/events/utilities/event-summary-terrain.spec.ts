import { Activity } from '../../activities/activity';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { ActivityTypes } from '../../activities/activity.types';
import type { NativeAggregationEvidence } from '../../activities/activity-calculation-evidence';
import { Creator } from '../../creators/creator';
import { Lap } from '../../laps/lap';
import { LapTypes } from '../../laps/lap.types';
import { DataAltitudeAvg } from '../../data/data.altitude-avg';
import { DataAltitudeMax } from '../../data/data.altitude-max';
import { DataGradeAvg } from '../../data/data.grade-avg';
import { DataGradeMax } from '../../data/data.grade-max';
import { DataGradeMin } from '../../data/data.grade-min';
import { DataStopEvent } from '../../data/data.stop-event';
import { DataStartEvent } from '../../data/data.start-event';
import { DataTimerTime } from '../../data/data.timer-time';
import { isGeneratedStat } from '../../stats/generated-stat-ownership';
import { Stream } from '../../streams/stream';
import { isNativeStream } from '../../streams/stream-views';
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


function altitudeProof(activity: Activity) {
  return activity.getCalculationEvidence()?.aggregations?.find(item => item.family === DataAltitudeAvg.type);
}

it.each([false, true])('pools actual height-profile observations without counting dense display or unselected readings (%s smoothing)', smooth => {
  const activities = [-6, 0, 7.5].map((value, index) => {
    const activity = leg(index * 10000);
    activity.parseOptions.streams.smooth.altitudeSmooth = smooth;
    const count = [1, 3, 2][index];
    activity.addStream(Stream.fromSamples('Altitude', Array.from({ length: count }, (_, i) => ({ time: 500.0625 + i * 100.125, value }))));
    activity.recalculate();
    expect(activity.getStat(DataAltitudeAvg.type)?.getValue()).toBe(value);
    expect(altitudeProof(activity)).toMatchObject({ weighting: 'sample-count', denominator: smooth ? 1 : count, altitudeProfile: smooth ? 'generated-smooth' : 'raw' });

    return activity;
  });

  const event = eventFor(activities), expected = smooth ? 0.5 : 1.5;
  const narrowed = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
  const reopened = EventImporterJSON.getEventFromJSON(narrowed.toJSON(), selection);

  for (const candidate of [event, narrowed, reopened]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataAltitudeAvg.type)?.getValue()).toBe(expected);
  }

  const independent = leg(30000);
  independent.addStat(new DataAltitudeAvg(0));
  expect(eventFor([...activities, independent]).getStat(DataAltitudeAvg.type)?.getValue()).toBe(expected);
  event.addStat(new DataAltitudeAvg(0));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataAltitudeAvg.type)?.getValue()).toBe(0);
  expect(isGeneratedStat(event, DataAltitudeAvg.type)).toBe(false);
});

it.each([5, 6])('reconciles coincident eligible altitude profiles before omitting heights (shared value %s)', shared => {
  const first = leg(0), second = leg(0);

  first.parseOptions.streams.smooth.altitudeSmooth = true;
  first.addStream(Stream.fromSamples('Altitude', [{ time: 100.125, value: 5 }, { time: 200.25, value: 100 }, { time: 300.375, value: 100 }]));
  second.parseOptions.streams.smooth.altitudeSmooth = false;
  second.addStreams([
    Stream.fromSamples('Altitude', [{ time: 100.125, value: 80 }, { time: 1500.5, value: 80 }]),
    Stream.fromSamples('Altitude Smooth', [{ time: 100.125, value: shared }, { time: 1500.5, value: 9 }])
  ]);
  first.recalculate();
  second.recalculate();
  expect(altitudeProof(first)).toMatchObject({ numerator: 5, denominator: 1, altitudeProfile: 'generated-smooth' });
  expect(altitudeProof(second)).toMatchObject({ numerator: shared + 9, denominator: 2, altitudeProfile: 'supplied-smooth' });
  const event = eventFor([first, second]);
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
  const rawSelection = EventImporterJSON.getEventFromJSON(event.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Altitude'] } }));
  const expected = shared === 5 ? 7 : undefined;

  for (const candidate of [event, selected, rawSelection, EventImporterJSON.getEventFromJSON(rawSelection.toJSON(), selection)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataAltitudeAvg.type)?.getValue()).toBe(expected);
    expect(candidate.getActivities().map(activity => activity.getStat(DataAltitudeAvg.type)?.getValue())).toEqual([5, (shared + 9) / 2]);
  }
});

it('retains the actual counter section boundaries in altitude count evidence', () => {
  const activity = leg(0);
  activity.addStreams([
    Stream.fromSamples('Altitude', [100.125, 200.125, 300.125, 1300.125].map((time, index) => ({ time, value: [0, 3, 8, 10][index] }))),
    Stream.fromSamples('Distance', [0, 100, 150, 800, 1500].map((time, index) => ({ time, value: [0, 5, 0, 5, 10][index] })))
  ]);
  activity.recalculate();
  const proof = altitudeProof(activity);
  expect(proof).toMatchObject({ weighting: 'sample-count', denominator: 3, altitudeProfile: 'counter', recordings: [{ type: 'Altitude' }, { type: 'Distance' }] });
  const selected = EventImporterJSON.getActivityFromJSON(activity.toJSON(), selection);

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  expect(altitudeProof(selected)).toEqual(proof);
  const invalid = JSON.parse(JSON.stringify(activity.toJSON()));
  const context = invalid.streams.find((stream: { role?: string }) => stream.role === 'source-context').sourceContext.calculationEvidence;
  context.aggregations.find((item: { family: string }) => item.family === DataAltitudeAvg.type).altitudeProfile = 'raw';
  expect(() => EventImporterJSON.getActivityFromJSON(invalid)).toThrow('Conflicting native altitude mean source');
});

it('keeps the altitude mean profile independent of a later generated sibling', () => {
  const activity = leg(0);
  activity.parseOptions.streams.smooth.altitudeSmooth = false;
  activity.addStream(Stream.fromSamples('Altitude', [100.125, 200.25, 300.375].map((time, index) => ({ time, value: index * 6 }))));
  activity.recalculate();
  const previous = activity.getStat(DataAltitudeAvg.type), proof = altitudeProof(activity);
  activity.parseOptions.streams.smooth.altitudeSmooth = true;
  activity.removeStat(DataAltitudeMax.type);
  activity.recalculate();
  expect(activity.getStat(DataAltitudeAvg.type)).toBe(previous);
  expect(altitudeProof(activity)).toEqual(proof);
  const reopened = EventImporterJSON.getActivityFromJSON(activity.toJSON());

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
  expect(reopened.getStat(DataAltitudeAvg.type)?.getValue()).toBe(previous?.getValue());
  expect(altitudeProof(reopened)).toMatchObject({ altitudeProfile: 'raw', denominator: 3 });
});

/** Model the wire shape of a writer from before native altitude evidence.
 * The current public evidence setter intentionally retains the unknown origin. */
function earlierAltitudeDocument(activity: Activity) {
  const prior = activity.toJSON();

  if (!Array.isArray(prior.streams)) throw new Error('Expected native streams');
  const context = prior.streams.find(stream => stream.role === 'source-context');

  if (context?.sourceContext) {
    delete context.sourceContext.calculationEvidence;

    if (Object.values(context.sourceContext).every(value => value === undefined)) prior.streams = prior.streams.filter(stream => stream !== context);
  }

  delete prior.recording!.calculationState!.altitudeSummarySource;

  return prior;
}

it('retains the uncertainty of an earlier raw-only selection with indistinguishable altitude origins', () => {
  const chosen = new ActivityParsingOptions({ streams: { includeTypes: ['Altitude', 'Temperature'], smooth: { altitudeSmooth: false } } });

  const make = (supplied: boolean) => {
    const activity = leg(0);
    activity.parseOptions.streams.smooth.altitudeSmooth = false;
    activity.addStream(Stream.fromSamples('Altitude', [100.125, 200.25, 300.375].map(time => ({ time, value: 5 }))));

    if (supplied) activity.addStream(Stream.fromSamples('Altitude Smooth', [{ time: 100.125, value: 5 }]));
    activity.recalculate();
    const selected = EventImporterJSON.getActivityFromJSON(activity.toJSON(), chosen);

    if (!(selected instanceof Activity)) throw new Error('Expected native activity');

    return earlierAltitudeDocument(selected);
  };

  const raw = make(false), smooth = make(true);
  expect(raw).toEqual(smooth);
  const unknown = EventImporterJSON.getActivityFromJSON(raw);

  if (!(unknown instanceof Activity)) throw new Error('Expected native activity');
  expect(altitudeProof(unknown)).toMatchObject({ validity: 'unavailable', numerator: null, denominator: null, recordings: [] });
  const reported = leg(10000);
  reported.addStat(new DataAltitudeAvg(9));
  expect(eventFor([unknown, reported]).getStat(DataAltitudeAvg.type)?.getValue()).toBe(7);
  const replacement = unknown.clone();
  const replacementHeight = replacement.getStream('Altitude');

  if (!isNativeStream(replacementHeight)) throw new Error('Expected native altitude');
  replacement.setCalculationEvidence({ aggregations: [{ family: DataAltitudeAvg.type, evidenceVersion: 1, calculationVersion: 1,
    provenance: 'calculated', validity: 'valid', weighting: 'sample-count', numerator: 500, denominator: 100,
    recordings: [{ type: replacementHeight.type, revision: replacementHeight.getRecordingRevision() }] }] });
  expect(altitudeProof(replacement)).toMatchObject({ denominator: 100 });
  expect(replacement.getCalculationEvidence()?.generatedAggregations).toEqual([expect.objectContaining({ altitudeProfile: 'unresolved', recordings: [] })]);
  const savedReplacement = EventImporterJSON.getActivityFromJSON(replacement.toJSON(), chosen);

  if (!(savedReplacement instanceof Activity)) throw new Error('Expected native activity');
  const savedHeight = savedReplacement.getStream('Altitude');

  if (!isNativeStream(savedHeight)) throw new Error('Expected native altitude');
  savedReplacement.editAndRecalculate(() => savedHeight.updateSample!(savedHeight.getSamples()[0].id, 9));
  expect(savedReplacement.getStat(DataAltitudeAvg.type)?.getValue()).toBe(5);
  expect(altitudeProof(savedReplacement)).toMatchObject({ altitudeProfile: 'unresolved', recordings: [] });
  expect(eventFor([savedReplacement, reported]).getStat(DataAltitudeAvg.type)?.getValue()).toBe(7);
  const height = unknown.getStream('Altitude');

  if (!isNativeStream(height)) throw new Error('Expected native altitude');
  height.updateSample!(height.getSamples()[0].id, 9);
  unknown.recalculate();
  unknown.editAndRecalculate(() => unknown.setAllEvents([new DataStopEvent(0.1), new DataStartEvent(0.2)]));
  const reopened = EventImporterJSON.getActivityFromJSON(unknown.toJSON(), chosen);

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
  expect(reopened.getStat(DataAltitudeAvg.type)?.getValue()).toBe(5);
  expect(altitudeProof(reopened)).toMatchObject({ validity: 'unavailable', denominator: null });
  reopened.editAndRecalculate(() => reopened.addStream(Stream.fromSamples('Altitude Smooth', [{ time: 500.125, value: 9 }])));
  expect(reopened.getStat(DataAltitudeAvg.type)?.getValue()).toBe(9);
  expect(altitudeProof(reopened)).toMatchObject({ altitudeProfile: 'supplied-smooth', denominator: 1 });
});


it('keeps an earlier complete but indistinguishable raw or smoothed mean as an estimate until a new calculation', () => {
  const make = (initialSmooth: boolean) => {
    const activity = leg(0);
    activity.parseOptions.streams.smooth.altitudeSmooth = initialSmooth;
    activity.addStream(Stream.fromSamples('Altitude', [100.125, 200.25, 300.375].map(time => ({ time, value: 5 }))));
    activity.recalculate();

    if (!initialSmooth) {
      activity.parseOptions.streams.smooth.altitudeSmooth = true;
      activity.recalculate();
    }

    return earlierAltitudeDocument(activity);
  };

  const raw = make(false), filtered = make(true);
  expect(raw).toEqual(filtered);
  const historical = EventImporterJSON.getActivityFromJSON(raw);

  if (!(historical instanceof Activity)) throw new Error('Expected native activity');
  expect(altitudeProof(historical)).toMatchObject({ validity: 'unavailable', denominator: null, recordings: [{ type: 'Altitude' }] });
  const reported = leg(10000);
  reported.addStat(new DataAltitudeAvg(9));
  expect(eventFor([historical, reported]).getStat(DataAltitudeAvg.type)?.getValue()).toBe(7);
  const height = historical.getStream('Altitude');

  if (!isNativeStream(height)) throw new Error('Expected native altitude');
  historical.editAndRecalculate(() => height.updateSample!(height.getSamples()[0].id, 9));
  expect(altitudeProof(historical)).toMatchObject({ validity: 'valid', altitudeProfile: 'generated-smooth', denominator: 1 });
});


it.each([false, true])('admits earlier untyped altitude calculation evidence without assigning a native profile (%s generated)', generated => {
  const activity = leg(0);
  activity.parseOptions.streams.smooth.altitudeSmooth = false;
  const height = Stream.fromSamples('Altitude', [{ time: 100.125, value: 5 }, { time: 200.125, value: 7 }]);
  activity.addStream(height);

  if (!generated) activity.addStat(new DataAltitudeAvg(6));
  activity.recalculate();
  activity.setCalculationEvidence({ aggregations: [{ family: DataAltitudeAvg.type, evidenceVersion: 1, calculationVersion: 1,
    provenance: 'calculated', validity: 'valid', weighting: 'sample-count', numerator: 600, denominator: 100,
    recordings: [{ type: height.type, revision: height.getRecordingRevision() }] }] });
  const proof = altitudeProof(activity);
  const selected = EventImporterJSON.getActivityFromJSON(activity.toJSON(), selection);

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  expect(altitudeProof(selected)).toEqual(proof);
  expect(isGeneratedStat(selected, DataAltitudeAvg.type)).toBe(generated);
  const reported = leg(10000);
  reported.addStat(new DataAltitudeAvg(10));
  expect(eventFor([selected, reported]).getStat(DataAltitudeAvg.type)?.getValue()).toBe(8);
  reported.addStream(Stream.fromSamples('Altitude', [{ time: 100, value: 10 }]));
  reported.removeStat(DataAltitudeAvg.type);
  reported.recalculate();
  expect(eventFor([selected, reported]).getStat(DataAltitudeAvg.type)?.getValue()).toBe(10);
});

it('retires a cleared altitude count without inferring the profile from a regenerated sibling', () => {
  const make = (smooth: boolean) => {
    const activity = leg(0);
    activity.parseOptions.streams.smooth.altitudeSmooth = smooth;
    activity.addStream(Stream.fromSamples('Altitude', [100.125, 200.25, 300.375].map(time => ({ time, value: 5 }))));
    activity.recalculate();
    expect(altitudeProof(activity)?.denominator).toBe(smooth ? 1 : 3);
    activity.parseOptions.streams.smooth.altitudeSmooth = true;
    activity.removeStat(DataAltitudeMax.type);
    activity.recalculate();
    const proof = altitudeProof(activity);
    expect(() => activity.editAndRecalculate(() => {
      activity.setCalculationEvidence(undefined);
      throw new Error('rollback');
    })).toThrow('rollback');
    expect(altitudeProof(activity)).toEqual(proof);
    activity.setCalculationEvidence(undefined);
    expect(altitudeProof(activity)).toMatchObject({ altitudeProfile: 'unresolved', validity: 'unavailable', numerator: null, denominator: null });

    return activity;
  };

  const raw = make(false), filtered = make(true);
  expect(raw.toJSON()).toEqual(filtered.toJSON());
  const reported = leg(10000), measured = leg(10000);
  reported.addStat(new DataAltitudeAvg(9));
  measured.addStream(Stream.fromSamples('Altitude', [{ time: 100.125, value: 9 }]));
  measured.recalculate();

  for (const activity of [raw, filtered]) {
    const external = { family: 'Reported example', evidenceVersion: 1 as const, calculationVersion: 1 as const, provenance: 'device' as const,
      validity: 'valid' as const, weighting: 'active-timer-estimate' as const, numerator: 20, denominator: 10, recordings: [] };

    activity.setCalculationEvidence({ aggregations: [external] });
    expect(activity.getCalculationEvidence()?.aggregations?.find(item => item.family === external.family)).toEqual(expect.objectContaining(external));
    activity.setCalculationEvidence(undefined);
    expect(activity.getCalculationEvidence()?.aggregations).toHaveLength(1);
    const selected = EventImporterJSON.getActivityFromJSON(activity.toJSON(), selection);

    if (!(selected instanceof Activity)) throw new Error('Expected native activity');
    selected.editAndRecalculate(() => selected.removeStream('Temperature'));
    const reopened = EventImporterJSON.getActivityFromJSON(selected.toJSON());

    if (!(reopened instanceof Activity)) throw new Error('Expected native activity');

    for (const candidate of [activity, selected, reopened]) {
      expect(altitudeProof(candidate)).toMatchObject({ altitudeProfile: 'unresolved', validity: 'unavailable' });
      expect(eventFor([candidate, reported]).getStat(DataAltitudeAvg.type)?.getValue()).toBe(7);
      expect(eventFor([candidate, measured]).getStat(DataAltitudeAvg.type)?.getValue()).toBe(9);
    }
  }

  const height = raw.getStream('Altitude');

  if (!isNativeStream(height)) throw new Error('Expected native height');
  raw.editAndRecalculate(() => height.updateSample!(height.getSamples()[0].id, 9));
  expect(altitudeProof(raw)).toMatchObject({ altitudeProfile: 'generated-smooth', validity: 'valid', denominator: 1 });
  raw.setCalculationEvidence(undefined);
  raw.addStat(new DataAltitudeAvg(raw.getStat<number>(DataAltitudeAvg.type)!.getValue()));
  expect(altitudeProof(raw)).toBeUndefined();
});

it.each([false, true])('validates a copied selected smooth-height proof using actual generation ownership (%s generated)', generated => {
  const activity = leg(0);
  activity.addStream(Stream.fromSamples('Altitude', [100.125, 200.25, 300.375].map(time => ({ time, value: 5 }))));

  if (!generated) activity.addStream(Stream.fromSamples('Altitude Smooth', [{ time: 100.125, value: 6 }]));
  activity.recalculate();
  const selectSmooth = new ActivityParsingOptions({ streams: { includeTypes: ['Altitude Smooth', 'Temperature'] } });
  const selected = EventImporterJSON.getActivityFromJSON(activity.toJSON(), selectSmooth);

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  selected.removeStat(DataAltitudeAvg.type);
  selected.recalculate();
  const original = selected.toJSON(), evidence = selected.getCalculationEvidence();
  selected.setCalculationEvidence(evidence);
  expect(selected.toJSON()).toEqual(original);
  const spoof = JSON.parse(JSON.stringify(evidence));
  spoof.aggregations.find((item: { family: string }) => item.family === DataAltitudeAvg.type).altitudeProfile = generated ? 'supplied-smooth' : 'generated-smooth';
  expect(() => selected.setCalculationEvidence(spoof)).toThrow('Conflicting native altitude mean source');
  expect(selected.toJSON()).toEqual(original);
});

it.each([false, true])('keeps untyped external altitude evidence through unrelated generation but retires an edited source (%s valid)', valid => {
  const activity = leg(0);
  const height = Stream.fromSamples('Altitude', [{ time: 100.125, value: 6 }, { time: 200.125, value: 6 }]);
  activity.addStream(height);
  activity.addStat(new DataAltitudeAvg(6));
  activity.recalculate();
  activity.setCalculationEvidence({ aggregations: [{ family: DataAltitudeAvg.type, evidenceVersion: 1, calculationVersion: 1,
    provenance: 'calculated', validity: valid ? 'valid' : 'unavailable', weighting: 'sample-count', numerator: valid ? 600 : null,
    denominator: valid ? 100 : null, recordings: [{ type: height.type, revision: height.getRecordingRevision() }] }] });
  const prior = altitudeProof(activity);
  activity.editAndRecalculate(() => activity.removeStream('Temperature'));
  activity.recalculate();
  expect(altitudeProof(activity)).toEqual(prior);
  activity.editAndRecalculate(() => height.updateSample(height.getSamples()[0].id, 9));
  expect(altitudeProof(activity)).toBeUndefined();
  expect(activity.getStat(DataAltitudeAvg.type)?.getValue()).toBe(6);
  expect(isGeneratedStat(activity, DataAltitudeAvg.type)).toBe(false);
});


function fullAltitudeEvidence(): NativeAggregationEvidence[] {
  return Array.from({ length: 1024 }, (_, index): NativeAggregationEvidence => ({ family: `External ${index}`, evidenceVersion: 1, calculationVersion: 1,
    provenance: 'device', validity: 'valid', weighting: 'active-timer-estimate', numerator: 20, denominator: 10, recordings: [] }));
}

function capacityAltitudeDocument(smooth: boolean, evidence: NativeAggregationEvidence[], alreadySelected = false, nativeMeans = false) {
  const activity = leg(0);
  activity.parseOptions.streams.smooth.altitudeSmooth = smooth;
  activity.addStream(Stream.fromSamples('Altitude', [100.125, 200.25, 300.375].map(time => ({ time, value: 6 }))));

  if (nativeMeans) {
    activity.removeStream('Temperature');
    activity.addStreams([Stream.fromSamples('Temperature', [{ time: 100, value: 10 }, { time: 1000, value: 20 }]), grade(3, 3500)]);
  }

  activity.recalculate();
  const source = alreadySelected ? EventImporterJSON.getActivityFromJSON(activity.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Altitude', 'Temperature'] } })) : activity;

  if (!(source instanceof Activity)) throw new Error('Expected native activity');
  const document = earlierAltitudeDocument(source);

  if (!Array.isArray(document.streams)) throw new Error('Expected native streams');
  const context = document.streams.find(stream => stream.role === 'source-context');

  if (context?.sourceContext) context.sourceContext.calculationEvidence = { aggregations: evidence };
  else document.streams.push({ type: 'Time', data: [], role: 'source-context', sourceContext: { calculationEvidence: { aggregations: evidence } } });

  return document;
}

it('admits complete legacy height support at capacity and rejects only a selection which cannot retain its proof', () => {
  const evidence = fullAltitudeEvidence(), document = capacityAltitudeDocument(false, evidence);
  const original = JSON.stringify(document);
  const full = EventImporterJSON.getActivityFromJSON(document);
  const both = new ActivityParsingOptions({ streams: { includeTypes: ['Altitude', 'Altitude Smooth', 'Temperature'] } });
  const kept = EventImporterJSON.getActivityFromJSON(full.toJSON(), both);
  const rawSelection = new ActivityParsingOptions({ streams: { includeTypes: ['Altitude', 'Temperature'] } });
  const rawKept = EventImporterJSON.getActivityFromJSON(document, rawSelection);
  const reported = leg(10000);
  reported.addStat(new DataAltitudeAvg(20));

  for (const candidate of [full, kept, rawKept, EventImporterJSON.getActivityFromJSON(rawKept.toJSON(), both)]) {
    if (!(candidate instanceof Activity)) throw new Error('Expected native activity');
    expect(candidate.getCalculationEvidence()?.aggregations).toHaveLength(1024);
    expect(altitudeProof(candidate)).toBeUndefined();
    expect(eventFor([candidate, reported]).getStat(DataAltitudeAvg.type)?.getValue()).toBe(6);
    const saved = candidate.toJSON();
    candidate.setCalculationEvidence(candidate.getCalculationEvidence());
    expect(candidate.toJSON()).toEqual(saved);
    candidate.parseOptions = new ActivityParsingOptions({ streams: { includeTypes: ['Temperature'] } });
    expect(eventFor([candidate, reported]).getStat(DataAltitudeAvg.type)?.getValue()).toBe(6);
    const reopened = EventImporterJSON.getActivityFromJSON(candidate.toJSON(), rawSelection);

    if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
    expect(eventFor([reopened, reported]).getStat(DataAltitudeAvg.type)?.getValue()).toBe(6);
  }

  expect(() => EventImporterJSON.getActivityFromJSON(document, selection)).toThrow('Native aggregation evidence limit prevents preserving selected measurement support');
  expect(JSON.stringify(document)).toBe(original);
  expect(() => EventImporterJSON.getActivityFromJSON(kept.toJSON(), selection)).toThrow('Native aggregation evidence limit prevents preserving selected measurement support');

  if (!(rawKept instanceof Activity)) throw new Error('Expected native activity');
  const sibling = rawKept.clone();
  sibling.parseOptions = new ActivityParsingOptions({ streams: { smooth: { altitudeSmooth: true } } });
  sibling.removeStat(DataAltitudeMax.type);
  sibling.recalculate();
  expect(sibling.getStat(DataAltitudeAvg.type)?.getValue()).toBe(6);
  expect(eventFor([sibling, reported]).getStat(DataAltitudeAvg.type)?.getValue()).toBe(6);
  expect(sibling.toJSON().recording?.calculationState?.altitudeMeanSource?.altitudeProfile).toBe('raw');
  const generic = rawKept.clone();
  generic.setCalculationEvidence({ aggregations: [{ family: DataAltitudeAvg.type, evidenceVersion: 1, calculationVersion: 1, provenance: 'calculated', validity: 'valid',
    weighting: 'sample-count', numerator: 600, denominator: 100, recordings: [{ type: 'Altitude', revision: 0 }] }, ...evidence.slice(1, 1023)] });
  generic.setCalculationEvidence(generic.getCalculationEvidence());
  expect(eventFor([generic, reported]).getStat(DataAltitudeAvg.type)?.getValue()).toBe(13);
  const genericCopy = EventImporterJSON.getActivityFromJSON(generic.toJSON());

  if (!(genericCopy instanceof Activity)) throw new Error('Expected native activity');
  expect(eventFor([genericCopy, reported]).getStat(DataAltitudeAvg.type)?.getValue()).toBe(13);
  const edited = rawKept.clone();
  edited.parseOptions = new ActivityParsingOptions({ streams: { smooth: { altitudeSmooth: false } } });
  const height = edited.getStream('Altitude');

  if (!isNativeStream(height)) throw new Error('Expected native altitude');
  edited.editAndRecalculate(() => height.updateSample!(height.getSamples()[0].id, 9));
  expect(edited.getStat(DataAltitudeAvg.type)?.getValue()).toBe(7);
  expect(eventFor([edited, reported]).getStat(DataAltitudeAvg.type)?.getValue()).toBe(7);
  const editedCopy = EventImporterJSON.getActivityFromJSON(edited.toJSON());

  if (!(editedCopy instanceof Activity)) throw new Error('Expected native activity');
  expect(eventFor([editedCopy, reported]).getStat(DataAltitudeAvg.type)?.getValue()).toBe(7);
  const corrupt = rawKept.toJSON();
  corrupt.recording!.calculationState!.altitudeMeanSource = { altitudeProfile: 'supplied-smooth', recordings: [{ type: 'Altitude', revision: 0 }] };
  expect(() => EventImporterJSON.getActivityFromJSON(corrupt)).toThrow('Invalid native altitude mean source association');

  const over = capacityAltitudeDocument(false, [...evidence, { ...evidence[0], family: 'Excess' }]);
  expect(() => EventImporterJSON.getActivityFromJSON(over)).toThrow(RangeError);
});

it.each([false, true])('admits unresolved selected height support at capacity and materializes its marker when capacity becomes available (%s untyped)', untyped => {
  const evidence = fullAltitudeEvidence();

  if (untyped) evidence[0] = { family: DataAltitudeAvg.type, evidenceVersion: 1, calculationVersion: 1,
    provenance: 'calculated', validity: 'valid', weighting: 'sample-count', numerator: 600, denominator: 100, recordings: [{ type: 'Altitude', revision: 0 }] };
  const document = capacityAltitudeDocument(true, evidence, true);
  const options = new ActivityParsingOptions({ streams: { includeTypes: ['Altitude', 'Temperature'] } });
  const selected = EventImporterJSON.getActivityFromJSON(document, options);
  const reopened = EventImporterJSON.getActivityFromJSON(selected.toJSON(), options);

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
  const reported = leg(10000);
  reported.addStat(new DataAltitudeAvg(20));
  expect(reopened.getCalculationEvidence()?.aggregations).toHaveLength(1024);
  expect(eventFor([reopened, reported]).getStat(DataAltitudeAvg.type)?.getValue()).toBe(13);
  const saved = reopened.toJSON();
  reopened.setCalculationEvidence(reopened.getCalculationEvidence());
  expect(reopened.toJSON()).toEqual(saved);
  const originalOptions = reopened.parseOptions;
  reopened.parseOptions = new ActivityParsingOptions({ tss: { overrides: { functionalThresholdPace: 4 } } });
  expect(eventFor([reopened, reported]).getStat(DataAltitudeAvg.type)?.getValue()).toBe(13);
  const reconfigured = EventImporterJSON.getActivityFromJSON(reopened.toJSON(), options);

  if (!(reconfigured instanceof Activity)) throw new Error('Expected native activity');
  expect(eventFor([reconfigured, reported]).getStat(DataAltitudeAvg.type)?.getValue()).toBe(13);
  reopened.parseOptions = originalOptions;
  const height = reopened.getStream('Altitude');

  if (!isNativeStream(height)) throw new Error('Expected native altitude');
  expect(() => reopened.editAndRecalculate(() => {
    reopened.setCalculationEvidence(undefined);
    throw new Error('rollback');
  })).toThrow('rollback');
  expect(reopened.toJSON()).toEqual(saved);
  reopened.editAndRecalculate(() => height.updateSample!(height.getSamples()[0].id, 9));
  expect(reopened.getStat(DataAltitudeAvg.type)?.getValue()).toBe(6);
  expect(eventFor([reopened, reported]).getStat(DataAltitudeAvg.type)?.getValue()).toBe(13);
  reopened.setCalculationEvidence({ aggregations: reopened.getCalculationEvidence()?.aggregations?.filter(item => item.altitudeProfile !== 'unresolved').slice(0, 1023) });
  const proofs = reopened.getCalculationEvidence();
  const unknown = [...proofs?.aggregations ?? [], ...proofs?.generatedAggregations ?? []].find(item => item.altitudeProfile === 'unresolved');
  expect(unknown).toMatchObject({ numerator: null, denominator: null, recordings: [] });
  expect((proofs?.aggregations?.length ?? 0) + (proofs?.generatedAggregations?.length ?? 0)).toBe(1024);
  reopened.editAndRecalculate(() => height.updateSample!(height.getSamples()[0].id, 10));
  expect(reopened.getStat(DataAltitudeAvg.type)?.getValue()).toBe(6);
  expect(eventFor([reopened, reported]).getStat(DataAltitudeAvg.type)?.getValue()).toBe(13);
});

it.each([1023, 1024])('preserves an unresolved receiving mean during transfer into a full evidence envelope (%s)', count => {
  const evidence = fullAltitudeEvidence();
  const receiver = EventImporterJSON.getActivityFromJSON(capacityAltitudeDocument(false, evidence.slice(0, count), true));
  const donor = leg(0);
  donor.parseOptions.streams.smooth.altitudeSmooth = false;
  donor.setCalculationEvidence({ aggregations: evidence });
  donor.addStream(Stream.fromSamples('Altitude', [{ time: 100.125, value: 15 }]));
  donor.recalculate();

  if (!(receiver instanceof Activity)) throw new Error('Expected native activity');
  receiver.transferStreamsFrom(donor);
  expect(receiver.getStat(DataAltitudeAvg.type)?.getValue()).toBe(6);
  expect(receiver.getCalculationEvidence()?.aggregations).toHaveLength(1024);
  expect(receiver.toJSON().recording?.calculationState?.altitudeMeanSource).toMatchObject({ altitudeProfile: 'unresolved' });
  const reported = leg(10000);
  reported.addStat(new DataAltitudeAvg(20));
  const reopened = EventImporterJSON.getActivityFromJSON(receiver.toJSON());

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
  expect(eventFor([receiver, reported]).getStat(DataAltitudeAvg.type)?.getValue()).toBe(13);
  expect(eventFor([reopened, reported]).getStat(DataAltitudeAvg.type)?.getValue()).toBe(13);
});

it.each([[1023, false], [1023, true], [1024, false], [1024, true]] as const)('retires explicit altitude evidence replacement after retained support (%s entries, clear %s)', (count, clear) => {
  const evidence = fullAltitudeEvidence().slice(0, count);
  evidence[0] = { ...evidence[0], recordings: [{ type: 'Temperature', revision: 0 }] };
  const activity = EventImporterJSON.getActivityFromJSON(capacityAltitudeDocument(false, evidence));

  if (!(activity instanceof Activity)) throw new Error('Expected native activity');
  const reported = leg(10000);
  reported.addStat(new DataAltitudeAvg(20));
  activity.removeStream('Temperature');
  expect(eventFor([activity, reported]).getStat(DataAltitudeAvg.type)?.getValue()).toBe(6);
  const existing = activity.getCalculationEvidence()!;
  activity.setCalculationEvidence(JSON.parse(JSON.stringify(existing)));
  expect(eventFor([activity, reported]).getStat(DataAltitudeAvg.type)?.getValue()).toBe(6);
  const original = activity.toJSON();
  expect(() => activity.editAndRecalculate(() => {
    activity.setCalculationEvidence(undefined);
    throw new Error('rollback');
  })).toThrow('rollback');
  expect(activity.toJSON()).toEqual(original);

  if (clear) activity.setCalculationEvidence(undefined);
  else activity.setCalculationEvidence({ aggregations: evidence.slice(1, 1022) });
  expect(activity.getStat(DataAltitudeAvg.type)?.getValue()).toBe(6);
  expect(altitudeProof(activity)).toMatchObject({ altitudeProfile: 'unresolved', numerator: null, denominator: null });
  expect(eventFor([activity, reported]).getStat(DataAltitudeAvg.type)?.getValue()).toBe(13);
  const reopened = EventImporterJSON.getActivityFromJSON(activity.toJSON());

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
  expect(eventFor([reopened, reported]).getStat(DataAltitudeAvg.type)?.getValue()).toBe(13);
  activity.setCalculationEvidence(undefined);
  reopened.setCalculationEvidence(undefined);
  expect(eventFor([activity, reported]).getStat(DataAltitudeAvg.type)?.getValue()).toBe(13);
  expect(eventFor([reopened, reported]).getStat(DataAltitudeAvg.type)?.getValue()).toBe(13);
});

it('reserves an omitted observation contribution before retaining reconstructible height and grade evidence', () => {
  const evidence = fullAltitudeEvidence();
  const options = new ActivityParsingOptions({ streams: { includeTypes: ['Altitude', 'Altitude Smooth', 'Grade', 'Grade Smooth'] } });
  const document = capacityAltitudeDocument(false, evidence.slice(0, 1023), false, true);
  const original = JSON.stringify(document);
  const selected = EventImporterJSON.getActivityFromJSON(document, options);
  const full = EventImporterJSON.getActivityFromJSON(document);
  const selectedAfterSave = EventImporterJSON.getActivityFromJSON(full.toJSON(), options);
  const reference = EventImporterJSON.getActivityFromJSON(capacityAltitudeDocument(false, evidence.slice(0, 1021), false, true), options);

  if (!(selected instanceof Activity) || !(selectedAfterSave instanceof Activity) || !(reference instanceof Activity)) throw new Error('Expected native activity');
  const reported = leg(10000);
  reported.addStat(new DataAltitudeAvg(20));
  reported.addStat(new DataGradeAvg(10));
  const expected = eventFor([reference, reported]);
  const reopened = EventImporterJSON.getActivityFromJSON(selected.toJSON(), options);

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');

  for (const candidate of [selected, reopened, selectedAfterSave]) {
    expect(candidate.getCalculationEvidence()?.aggregations).toHaveLength(1024);
    expect(candidate.getCalculationEvidence()?.aggregations?.[1023].family).toBe('Average Temperature');
    expect(candidate.toJSON().recording?.calculationState?.altitudeMeanSource?.altitudeProfile).toBe('raw');
    expect(candidate.hasStreamData('Temperature')).toBe(false);
    const event = eventFor([candidate, reported]);

    for (const family of [DataAltitudeAvg.type, DataGradeAvg.type, 'Average Temperature']) expect(event.getStat(family)?.getValue()).toBe(expected.getStat(family)?.getValue());
  }

  expect(JSON.stringify(document)).toBe(original);
  expect(() => EventImporterJSON.getActivityFromJSON(document, new ActivityParsingOptions({ streams: { includeTypes: ['Altitude Smooth', 'Grade', 'Grade Smooth'] } }))).toThrow('Native aggregation evidence limit prevents preserving selected measurement support');
  expect(JSON.stringify(document)).toBe(original);
});

it.each(['unchanged', 'changed', 'replaced', 'generated'])('preserves or retires compact altitude support in a full evidence replacement (%s)', replacement => {
  const evidence = fullAltitudeEvidence();
  const activity = EventImporterJSON.getActivityFromJSON(capacityAltitudeDocument(false, evidence, false, true));
  const reported = leg(10000);
  reported.addStat(new DataAltitudeAvg(20));

  if (!(activity instanceof Activity)) throw new Error('Expected native activity');
  const entries = evidence.map(item => ({ ...item }));

  if (replacement === 'changed') entries[0] = { ...entries[0], numerator: 100 };

  if (replacement === 'replaced') entries.forEach((item, index) => entries[index] = { ...item, family: `Replacement ${index}` });

  if (replacement === 'generated') {
    const selected = EventImporterJSON.getActivityFromJSON(capacityAltitudeDocument(false, evidence.slice(0, 1022), false, true),
      new ActivityParsingOptions({ streams: { includeTypes: ['Altitude', 'Altitude Smooth', 'Grade', 'Grade Smooth'] } }));

    if (!(selected instanceof Activity)) throw new Error('Expected native activity');
    const temperature = selected.getCalculationEvidence()?.aggregations?.find(item => item.family === 'Average Temperature');

    if (!temperature) throw new Error('Expected omitted temperature evidence');
    entries[1023] = temperature;
  }

  const original = activity.toJSON();
  expect(() => activity.editAndRecalculate(() => {
    activity.setCalculationEvidence({ aggregations: entries });
    throw new Error('rollback');
  })).toThrow('rollback');
  expect(activity.toJSON()).toEqual(original);
  activity.setCalculationEvidence({ aggregations: entries });
  const reopened = EventImporterJSON.getActivityFromJSON(activity.toJSON());
  const measured = replacement === 'unchanged' || replacement === 'generated';

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');

  for (const candidate of [activity, reopened]) {
    expect(candidate.getCalculationEvidence()?.aggregations).toHaveLength(1024);
    expect(candidate.getStat(DataAltitudeAvg.type)?.getValue()).toBe(6);
    expect(candidate.toJSON().recording?.calculationState?.altitudeMeanSource?.altitudeProfile).toBe(measured ? 'raw' : 'unresolved');
    expect(eventFor([candidate, reported]).getStat(DataAltitudeAvg.type)?.getValue()).toBe(measured ? 6 : 13);
  }
});

it('keeps an existing count association when a full replacement would have no room to mark its retirement', () => {
  const activity = leg(0);
  activity.parseOptions.streams.smooth.altitudeSmooth = false;
  activity.addStream(Stream.fromSamples('Altitude', [{ time: 100.125, value: 6 }]));
  activity.recalculate();
  const original = activity.toJSON();
  expect(() => activity.setCalculationEvidence({ aggregations: fullAltitudeEvidence() })).toThrow('Native aggregation evidence limit prevents preserving unresolved altitude support');
  expect(activity.toJSON()).toEqual(original);
});


it.each(['raw', 'smooth', 'competing'])('reserves an omitted measurement after saving reconstructible %s grade evidence', gradeSource => {
  const source = leg(0);
  source.removeStream('Temperature');
  source.addStream(grade(12, 2000, 'Temperature'));

  if (gradeSource !== 'smooth') source.addStream(grade(-6, 3000));

  if (gradeSource !== 'raw') source.addStream(grade(-6, 1000, 'Grade Smooth'));
  source.recalculate();
  const document = source.toJSON(), evidence = fullAltitudeEvidence().slice(0, 1023);

  if (!Array.isArray(document.streams)) throw new Error('Expected native streams');
  const context = document.streams.find(stream => stream.role === 'source-context')?.sourceContext;

  if (!context) throw new Error('Expected recording context');
  context.calculationEvidence = { aggregations: evidence };
  const all = new ActivityParsingOptions({ streams: { includeTypes: ['Grade', 'Grade Smooth', 'Temperature'] } });
  const grades = new ActivityParsingOptions({ streams: { includeTypes: ['Grade', 'Grade Smooth'] } });
  const full = EventImporterJSON.getActivityFromJSON(document, all);

  if (!(full instanceof Activity)) throw new Error('Expected native activity');
  expect(gradeProof(full)?.recordings[0].type).toBe(gradeSource === 'raw' ? 'Grade' : 'Grade Smooth');
  const selected = EventImporterJSON.getActivityFromJSON(full.toJSON(), grades);
  const peer = leg(10000);
  peer.removeStream('Temperature');
  peer.addStreams([grade(9, 3000), grade(24, 4000, 'Temperature')]);
  peer.recalculate();

  for (const candidate of [selected, EventImporterJSON.getActivityFromJSON(selected.toJSON(), grades)]) {
    if (!(candidate instanceof Activity)) throw new Error('Expected native activity');
    expect(candidate.getCalculationEvidence()?.aggregations).toHaveLength(1024);
    expect(candidate.getCalculationEvidence()?.aggregations?.slice(0, 1023)).toEqual(full.getCalculationEvidence()?.aggregations?.slice(0, 1023));
    expect(gradeProof(candidate)).toBeUndefined();
    expect(eventFor([candidate, peer]).getStat(DataGradeAvg.type)?.getValue()).toBe(gradeSource === 'raw' ? 1.5 : 5.25);
    expect(eventFor([candidate, peer]).getStat('Average Temperature')?.getValue()).toBe(20);
    const before = candidate.toJSON();
    expect(() => candidate.editAndRecalculate(() => {
      candidate.removeStream(gradeSource === 'raw' ? 'Grade' : 'Grade Smooth');
      throw new Error('rollback');
    })).toThrow('rollback');
    expect(candidate.toJSON()).toEqual(before);
    expect(() => EventImporterJSON.getActivityFromJSON(before, selection)).toThrow('Native aggregation evidence limit prevents preserving selected measurement support');
    expect(candidate.toJSON()).toEqual(before);
  }
});


it('does not release an unavailable historical grade proof to admit another omitted recording', () => {
  const source = leg(0);
  source.removeStream('Temperature');
  source.addStreams([grade(-6, 3000), grade(12, 2000, 'Temperature')]);
  source.recalculate();
  const document = source.toJSON();

  if (!Array.isArray(document.streams)) throw new Error('Expected native streams');
  const context = document.streams.find(stream => stream.role === 'source-context')?.sourceContext;

  if (!context) throw new Error('Expected recording context');
  context.calculationEvidence = { aggregations: fullAltitudeEvidence().slice(0, 1023) };
  document.stats[DataGradeAvg.type] = -9;
  const retained = EventImporterJSON.getActivityFromJSON(document, new ActivityParsingOptions({ streams: { includeTypes: ['Grade', 'Grade Smooth', 'Temperature'] } }));

  if (!(retained instanceof Activity)) throw new Error('Expected native activity');
  expect(gradeProof(retained)?.validity).toBe('unavailable');
  const saved = retained.toJSON();
  expect(() => EventImporterJSON.getActivityFromJSON(saved, new ActivityParsingOptions({ streams: { includeTypes: ['Grade', 'Grade Smooth'] } }))).toThrow('Native aggregation evidence limit prevents preserving selected measurement support');
  expect(retained.toJSON()).toEqual(saved);
});
