import { Activity } from '../../activities/activity';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { ActivityTypes } from '../../activities/activity.types';
import { recordingTimeline, setRecordingTimeline } from '../../activities/activity-recording-timeline';
import { Creator } from '../../creators/creator';
import { DataStopEvent } from '../../data/data.stop-event';
import { DataStartEvent } from '../../data/data.start-event';
import { DataDuration } from '../../data/data.duration';
import { DataTimerTime } from '../../data/data.timer-time';
import { DataPowerAvg } from '../../data/data.power-avg';
import { DataPowerNormalized } from '../../data/data.power-normalized';
import { DataSpeedAvg } from '../../data/data.speed-avg';
import { DataHeartRateAvg } from '../../data/data.heart-rate-avg';
import { DataTemperatureAvg } from '../../data/data.temperature-avg';
import { DataCadenceAvg } from '../../data/data.cadence-avg';
import { DataAirPowerAvg } from '../../data/data.air-power-avg';
import { Stream } from '../../streams/stream';
import { isInternalStream } from '../../streams/stream-views';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { Event } from '../event';
import { FileType } from '../adapters/file-type.enum';
import { EventUtilities } from './event.utilities';
import { getEventSummaryStats } from './activity.utilities';
import type { EventInterface } from '../event.interface';

const selection = new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } });

const fields = [
  ['Temperature', -4, ActivityTypes.Cycling], ['Absolute Pressure', 975, ActivityTypes.Cycling],
  ['Heart Rate', 120, ActivityTypes.Cycling], ['Cadence', 76, ActivityTypes.Cycling],
  ['Stroke Rate', 22, ActivityTypes.Rowing], ['Vertical Speed', -2, ActivityTypes.Cycling], ['Power', 187, ActivityTypes.Cycling]
] as const;

it.each(fields)('replays the original native %s proof against its applied clock after a pending Date edit', (type, value, sport) => {
  const source = new Activity(new Date(0), new Date(10000), sport, new Creator('Synthetic'));

  const samples = type === 'Heart Rate' ? Array.from({ length: 6 }, (_, index) => ({ time: index * 1000, value: value + index })) :
    [{ time: 0, value, evidence: { interval: { direction: 'starting' as const, durationMs: 9000 } } }];

  source.addStream(Stream.fromSamples(type, samples));
  source.recalculate();
  const family = `Average ${type}`, proof = source.getCalculationEvidence()?.aggregations?.find(item => item.family === family);
  const raw = source.getStream(type).getData(), average = source.getStat(family)?.getValue();

  expect(proof?.denominator).toBe(type === 'Heart Rate' ? 5000 : 9000);
  source.endDate.setTime(6000);
  const wire = source.toJSON();

  expect(source.hasStaleCalculations()).toBe(true);
  expect(wire.recording?.calculationState?.pendingRecordingBounds).toEqual({ start: 0, end: 10000, dateAssociation: { dateStart: 0, dateEnd: 10000, originFractionMs: 0 } });
  expect(source.getCalculationEvidence()?.aggregations?.find(item => item.family === family)).toEqual(proof);

  for (const options of [undefined, selection]) {
    const reopened = EventImporterJSON.getActivityFromJSON(wire, options);
    const again = EventImporterJSON.getActivityFromJSON(reopened.toJSON(), options);

    for (const candidate of [reopened, again]) {
      expect(candidate.hasStaleCalculations?.()).toBe(true);
      expect(candidate.getCalculationEvidence?.()?.aggregations?.find(item => item.family === family)).toEqual(proof);
      expect(candidate.getStat(family)?.getValue()).toBe(average);
      candidate.endDate.setTime(10000);
      expect(candidate.getCalculationEvidence?.()?.aggregations?.find(item => item.family === family)).toEqual(proof);
      expect(candidate.toJSON().recording?.calculationState?.pendingRecordingBounds).toBeUndefined();
    }
  }

  expect(source.getStream(type).getData()).toEqual(raw);
  source.recalculate();
  expect(source.getCalculationEvidence()?.aggregations?.find(item => item.family === family)?.denominator).toBeLessThanOrEqual(6000);
  expect(source.hasStaleCalculations()).toBe(false);
});

it.each([false, true])('preserves independent zero and measurement-specific pending support across selected event saves (conflict=%s)', conflict => {
  const duration = 60000;
  const means = [DataPowerAvg.type, DataSpeedAvg.type, DataHeartRateAvg.type, DataTemperatureAvg.type, DataCadenceAvg.type, DataAirPowerAvg.type];

  function leg(start: number, values: readonly number[]) {
    const activity = new Activity(new Date(start), new Date(start + duration), ActivityTypes.Cycling, new Creator('Synthetic'));
    activity.addStat(new DataTimerTime(60));
    activity.addStat(new DataDuration(60));
    activity.addEvent(new DataStopEvent(60));

    for (const [index, type] of ['Power', 'Speed', 'Heart Rate', 'Temperature', 'Cadence', 'Air Power'].entries())
      activity.addStream(Stream.fromSamples(type, Array.from({ length: 60 }, (_, second) => ({ time: second * 1000, value: values[index] }))));

    activity.recalculate();

    return activity;
  }

  function values(event: EventInterface) {
    const summary = new Map(getEventSummaryStats(event).map(stat => [stat.getType(), stat.getValue()]));

    return means.map(type => summary.get(type));
  }

  const first = leg(0, [100, 2, 120, 10, 60, 1]), second = leg(conflict ? 0 : duration, [200, 4, 140, 20, 80, 3]);
  const event = new Event('Synthetic', first.startDate, second.endDate, FileType.FIT);
  event.addActivities([first, second]);
  EventUtilities.reGenerateStatsForEvent(event);
  const unresolved = means.map(() => undefined);
  expect(values(event)).toEqual(conflict ? unresolved : [150, 3, 130, 15, 70, 2]);
  first.addStat(new DataPowerAvg(0));
  first.addStat(new DataSpeedAvg(0));
  first.getAllEvents()[0].setValue(30);
  const wire = event.toJSON();

  for (const candidate of [event, EventImporterJSON.getEventFromJSON(wire), EventImporterJSON.getEventFromJSON(wire, selection)]) {
    const before = candidate.getActivities().map(activity => activity.toJSON());
    expect(values(candidate)).toEqual(conflict ? unresolved : [100, 2, undefined, undefined, undefined, undefined]);
    expect(candidate.getActivities().map(activity => activity.toJSON())).toEqual(before);
    candidate.getActivities()[0].getAllEvents()[0].setValue(60);
    expect(values(candidate)).toEqual(conflict ? unresolved : [100, 2, 130, 15, 70, 2]);
  }
});

function stoppedTemperature() {
  const activity = new Activity(new Date(0), new Date(10000), ActivityTypes.Cycling, new Creator('Synthetic'));

  activity.addStream(Stream.fromSamples('Temperature', [{ time: 0, value: 10 }, { time: 5000, value: 40 }]));
  activity.setAllEvents([new DataStopEvent(5)]);
  activity.recalculate();

  return activity;
}

it('distinguishes a new terminal observation from an unchanged paused date extension', () => {
  const source = stoppedTemperature(), before = source.toJSON();
  const selected = EventImporterJSON.getActivityFromJSON(before, selection);
  const selectedBefore = selected.toJSON();
  const originalProof = source.getCalculationEvidence();

  expect(source.getStat('Average Temperature')?.getValue()).toBe(10);
  source.endDate = new Date(5000);
  expect(source.hasStaleCalculations()).toBe(true);
  const pending = EventImporterJSON.getActivityFromJSON(source.toJSON());

  expect(pending.getCalculationEvidence?.()).toEqual(originalProof);
  pending.recalculate?.();
  expect(pending.getStat('Average Temperature')?.getValue()).toBe(25);
  expect(pending.getStat('Maximum Temperature')?.getValue()).toBe(40);
  expect(() => selected.editAndRecalculate!(() => selected.endDate.setTime(5000))).toThrow(/original/);
  expect(selected.toJSON()).toEqual(selectedBefore);
  selected.editAndRecalculate!(() => selected.endDate.setTime(12000));
  expect(selected.getCalculationEvidence?.()).toEqual(originalProof);
  expect(selected.getStat('Average Temperature')?.getValue()).toBe(10);
});

it('rejects a prior window inconsistent with the retained timer support', () => {
  const source = stoppedTemperature();

  source.endDate = new Date(6000);
  const wire = source.toJSON(), state = wire.recording!.calculationState!;

  for (const bounds of [{ start: 0, end: 4000 }, { start: -1, end: 10000 }, { start: 0, end: Infinity }]) {
    const malformed = { ...wire, recording: { ...wire.recording!, calculationState: { ...state, pendingRecordingBounds: bounds } } };

    expect(() => EventImporterJSON.getActivityFromJSON(malformed)).toThrow('Invalid native applied recording window');
  }

  const noTimer = { ...wire, recording: { ...wire.recording!, calculationState: { ...state, pendingTimerSupport: undefined } } };

  expect(() => EventImporterJSON.getActivityFromJSON(noTimer)).toThrow('Invalid native applied recording window');
});

it.each([
  { originFractionMs: 0.125, start: 0, end: 10000 },
  { originFractionMs: 0.25, start: 0.125, end: 10000.375 },
  { originFractionMs: 0.75, start: 0, end: 10000.5 }
])('restores a precise Date-associated clock when a pending edit is undone: %j', clock => {
  const duration = Math.floor(clock.originFractionMs + clock.end);
  const source = new Activity(new Date(20000), new Date(20000 + duration), ActivityTypes.Cycling, new Creator('Synthetic'));
  setRecordingTimeline(source, clock);
  source.addStream(Stream.fromSamples('Temperature', [{ time: clock.start, value: 10, evidence: { interval: { direction: 'starting', durationMs: clock.end - clock.start } } }]));
  source.recalculate();
  const proof = source.getCalculationEvidence();

  for (const boundary of ['startDate', 'endDate'] as const) {
    const original = +source[boundary];
    source[boundary].setTime(original + (boundary === 'startDate' ? 4000 : -4000));
    expect(source.hasStaleCalculations()).toBe(true);
    const wire = source.toJSON(), prior = wire.recording!.calculationState!.pendingRecordingBounds!;

    expect(prior.dateAssociation).toEqual({ dateStart: 20000, dateEnd: 20000 + duration, originFractionMs: clock.originFractionMs });

    const full = EventImporterJSON.getActivityFromJSON(wire), selected = EventImporterJSON.getActivityFromJSON(wire, selection);

    for (const activity of [source.clone(), full, selected, EventImporterJSON.getActivityFromJSON(selected.toJSON(), selection)]) {
      expect(recordingTimeline(activity).originFractionMs).toBe(0);
      activity[boundary].setTime(original);
      expect(recordingTimeline(activity)).toEqual(clock);
      expect(activity.hasStaleCalculations?.()).toBe(false);
      expect(activity.getCalculationEvidence?.()).toEqual(proof);
    }

    const invalid = { ...wire, recording: { ...wire.recording!, calculationState: { ...wire.recording!.calculationState!, pendingRecordingBounds: {
      ...prior, dateAssociation: { ...prior.dateAssociation!, dateEnd: prior.dateAssociation!.dateEnd + 2000 }
    } } } };

    expect(() => EventImporterJSON.getActivityFromJSON(invalid)).toThrow('Invalid recording timeline');
    source[boundary].setTime(original);
  }
});

it.each([0, 0.125])('recovers the applied clock and freshness across a timer-first reopen with origin %s', originFractionMs => {
  const clock = { originFractionMs, start: 0, end: originFractionMs ? 10000.375 : 10000 };
  const source = new Activity(new Date(0), new Date(10000), ActivityTypes.Cycling, new Creator('Synthetic'));
  setRecordingTimeline(source, clock);
  source.setAllEvents([new DataStopEvent(8)]);
  source.addStream(Stream.fromSamples('Temperature', [{ time: 0, value: 10, evidence: { interval: { direction: 'starting', durationMs: clock.end } } }]));
  source.recalculate();
  const original = source.getCalculationEvidence();

  for (const independentlyStale of [false, true]) {
    const wire = source.toJSON();

    if (independentlyStale) wire.recording!.calculationState!.stale = true;
    const first = EventImporterJSON.getActivityFromJSON(wire);
    first.getAllEvents()[0].setValue(5);
    const pending = first.toJSON();

    expect(pending.recording?.calculationState?.pendingRecordingBounds?.independentlyStale).toBe(independentlyStale ? true : undefined);

    for (const options of [undefined, selection]) {
      const second = EventImporterJSON.getActivityFromJSON(pending, options);
      second.endDate.setTime(6000);
      const third = EventImporterJSON.getActivityFromJSON(second.toJSON(), options);
      third.endDate.setTime(10000);
      expect(recordingTimeline(third)).toEqual(clock);
      expect(third.hasStaleCalculations?.()).toBe(true);
      third.getAllEvents()[0].setValue(8);
      expect(third.hasStaleCalculations?.()).toBe(independentlyStale);
      expect(third.getCalculationEvidence?.()).toEqual(original);
    }
  }
});

it.each(['startDate', 'endDate'] as const)('retains the original precise recording after an applied %s edit', boundary => {
  const source = new Activity(new Date(0), new Date(7000), ActivityTypes.Cycling, new Creator('Synthetic'));
  source.addStream(Stream.fromSamples('Heart Rate', [{ time: 100.125, value: 100 }, { time: 3000, value: 100 }, { time: 5900.2, value: 180 }]));
  source.recalculate();
  source.cropPrecise({ start: 100.125, end: 5900.25 });
  const originalClock = recordingTimeline(source), originalDate = +source[boundary];

  for (const editSensor of [false, true]) {
    const activity = source.clone();
    activity[boundary].setTime(originalDate + (boundary === 'startDate' ? 2000 : -2000));

    if (editSensor) {
      const stream = activity.getStream('Heart Rate');

      if (!isInternalStream(stream)) throw new Error('Expected native measurement');
      stream.updateSample(stream.getSamples()[0].id, 105);
    }

    activity.recalculate();
    const settled = activity.toJSON();

    expect(settled.recording?.calculationState?.pendingRecordingBounds).toBeUndefined();
    expect(settled.recording?.retainedTimeline?.end).toBe(originalClock.end);
    const cropped = activity.clone();
    cropped.cropPrecise({ start: 125.125, end: 3000.125 });
    expect(cropped.toJSON().recording?.retainedTimeline).toBeUndefined();
    const control = activity.clone();
    activity[boundary].setTime(originalDate);
    activity.recalculate();

    for (const candidate of [control, EventImporterJSON.getActivityFromJSON(settled), EventImporterJSON.getActivityFromJSON(settled, new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } }))]) {
      candidate[boundary].setTime(originalDate);
      expect(recordingTimeline(candidate)).toEqual(originalClock);
      candidate.recalculate?.();
      expect(candidate.getStat('Average Heart Rate')?.getValue()).toBe(activity.getStat('Average Heart Rate')?.getValue());
      expect(candidate.getStat('Maximum Heart Rate')?.getValue()).toBe(180);
      expect(candidate.toJSON().recording?.retainedTimeline).toBeUndefined();
      const again = EventImporterJSON.getActivityFromJSON(candidate.toJSON());

      again[boundary].setTime(originalDate + (boundary === 'startDate' ? 1000 : -1000));
      again.recalculate?.();
      const savedAgain = EventImporterJSON.getActivityFromJSON(again.toJSON());

      savedAgain[boundary].setTime(originalDate);
      expect(recordingTimeline(savedAgain)).toEqual(originalClock);
    }

    const invalid = { ...settled, recording: { ...settled.recording!, retainedTimeline: { ...settled.recording!.retainedTimeline!, end: originalClock.end + 1000 } } };

    expect(() => EventImporterJSON.getActivityFromJSON(invalid)).toThrow('Invalid recording timeline');
  }
});

it('rejects a second precise source clock in native recording metadata', () => {
  const activity = new Activity(new Date(0), new Date(6000), ActivityTypes.Cycling, new Creator('Synthetic'));
  setRecordingTimeline(activity, { originFractionMs: 0.125, start: 0, end: 6000.375 });
  activity.addStream(Stream.fromSamples('Heart Rate', [{ time: 0, value: 100 }, { time: 1000, value: 120 }]));
  activity.setAllEvents([new DataStopEvent(4)]);
  activity.recalculate();
  const wire = activity.toJSON();
  const conflicting = { start: 0, end: 6000.375, dateAssociation: { dateStart: 1, dateEnd: 6001, originFractionMs: 0.125 } };

  wire.recording!.retainedTimeline = conflicting;
  expect(() => EventImporterJSON.getActivityFromJSON(wire)).toThrow('Conflicting native precise recording timelines');
  activity.getAllEvents()[0].setValue(2);
  const pending = activity.toJSON();

  expect(() => EventImporterJSON.getActivityFromJSON(pending)).not.toThrow();
  pending.recording!.calculationState!.pendingRecordingBounds = conflicting;
  expect(() => EventImporterJSON.getActivityFromJSON(pending)).toThrow('Conflicting native precise recording timelines');
});

it('restores the original power integral and rolling proof after undoing a selectively reopened Date edit', () => {
  const first = new Activity(new Date(0), new Date(120000), ActivityTypes.Cycling, new Creator('Synthetic'));
  const second = new Activity(new Date(120000), new Date(180000), ActivityTypes.Cycling, new Creator('Synthetic'));

  first.addStream(Stream.fromSamples('Power', [{ time: 0, value: 100, evidence: { interval: { direction: 'starting', durationMs: 36000 } } }]));
  second.addStream(Stream.fromSamples('Power', [{ time: 0, value: 300, evidence: { interval: { direction: 'starting', durationMs: 60000 } } }]));
  first.recalculate();
  second.recalculate();
  const event = new Event('Synthetic', first.startDate, second.endDate, FileType.FIT);

  event.addActivities([first, second]);
  EventUtilities.reGenerateStatsForEvent(event);
  const before = first.getCalculationEvidence(), normalized = event.getStat(DataPowerNormalized.type)?.getValue();

  expect(event.getStat(DataPowerAvg.type)?.getValue()).toBe(225);
  first.endDate.setTime(30000);
  const reopened = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
  const pending = reopened.getFirstActivity();

  expect(pending.getCalculationEvidence?.()).toEqual(before);
  EventUtilities.reGenerateStatsForEvent(reopened);
  expect(reopened.getStat(DataPowerAvg.type)).toBeUndefined();
  pending.endDate.setTime(120000);
  EventUtilities.reGenerateStatsForEvent(reopened);
  expect(reopened.getStat(DataPowerAvg.type)?.getValue()).toBe(225);
  expect(reopened.getStat(DataPowerNormalized.type)?.getValue()).toBe(normalized);
  expect(pending.getCalculationEvidence?.()).toEqual(before);
  expect(pending.hasStaleCalculations?.()).toBe(false);
});

it.each(['power', 'pace'] as const)('checks retained %s rolling tails against the applied clock', metric => {
  const pace = metric === 'pace', tailField = pace ? 'paceRollingTails' : 'powerRollingTails';
  const stat = pace ? 'Training Stress Score' : DataPowerNormalized.type;
  const options = new ActivityParsingOptions({ generateUnitStreams: false, tss: { overrides: { functionalThresholdPace: 1, functionalThresholdPower: 250 } } });
  const activity = new Activity(new Date(0), new Date(30999), pace ? ActivityTypes.Running : ActivityTypes.Cycling, new Creator('Synthetic'), options);
  activity.addStream(Stream.fromSamples(pace ? 'Speed' : 'Power', Array.from({ length: 31 }, (_, index) => ({ time: index * 1000, value: (pace ? 1 : 100) * (index < 30 ? 1 : 4) }))));
  activity.recalculate();
  const original = activity.getStat(stat)?.getValue();
  expect(original).toBeDefined();

  activity.endDate.setTime(33000);
  const wire = activity.toJSON();
  const state = wire.recording!.calculationState!;

  expect(state[tailField]).toEqual([{ start: 0, end: 30999, scheduledEnd: 31000 }]);

  for (const options of [undefined, selection]) {
    const restored = EventImporterJSON.getActivityFromJSON(wire, options);
    restored.endDate.setTime(30999);
    expect(restored.hasStaleCalculations?.()).toBe(false);
    expect(restored.getStat(stat)?.getValue()).toBe(original);
    const invalid = { ...wire, recording: { ...wire.recording!, calculationState: { ...state, [tailField]: [] } } };

    expect(() => EventImporterJSON.getActivityFromJSON(invalid, options)).toThrow(/rolling.*evidence|rolling.*support/);
  }
});

it.each(['pause', 'exclusion', 'shifted exclusion'])('rejects a detached calculated pace tail crossing a known %s', blocker => {
  const options = new ActivityParsingOptions({ generateUnitStreams: false, tss: { overrides: { functionalThresholdPace: 1 } } });
  const activity = new Activity(new Date(0), new Date(61999), ActivityTypes.Running, new Creator('Synthetic'), options);
  activity.addStream(Stream.fromSamples('Speed', Array.from({ length: 62 }, (_, index) => ({ time: index * 1000, value: index === 61 ? 4 : 1 }))));

  if (blocker === 'pause') {
    activity.setAllEvents([new DataStopEvent(1), new DataStartEvent(31)]);
    activity.addStat(new DataDuration(61.999));
    activity.addStat(new DataTimerTime(31.999));
  } else activity.setConfirmedPaceExclusions([blocker === 'exclusion' ? { start: 0, end: 1000 } : { start: 30999.5, end: 31000.5 }]);
  activity.recalculate();
  const detached = EventImporterJSON.getActivityFromJSON(activity.toJSON(), selection);

  expect(detached.getStat('Training Stress Score')?.getValue()).toBeDefined();

  for (const end of [61999, 65000]) {
    detached.endDate.setTime(end);
    const wire = detached.toJSON(), state = wire.recording!.calculationState!;

    expect(() => EventImporterJSON.getActivityFromJSON(wire, selection)).not.toThrow();
    state.paceRollingTails = [{ start: 0, end: 30999, scheduledEnd: 31000 }];
    expect(() => EventImporterJSON.getActivityFromJSON(wire, selection)).toThrow('Invalid native rolling pace evidence');
  }
});

it.each(['Temperature', 'Absolute Pressure', 'Cadence'])('reconciles an independent %s edit and a pending power clock', type => {
  const source = new Activity(new Date(0), new Date(60000), ActivityTypes.Cycling, new Creator('Synthetic'));
  source.addStream(Stream.fromSamples('Power', [{ time: 0, value: 200, evidence: { interval: { direction: 'starting', durationMs: 60000 } } }]));
  source.addStream(Stream.fromSamples(type, [{ time: 0, value: 30, evidence: { interval: { direction: 'starting', durationMs: 5000 } } }]));
  source.recalculate();
  const original = source.getCalculationEvidence()?.aggregations?.find(item => item.family === DataPowerAvg.type);

  expect(original?.denominator).toBe(60000);
  source.endDate.setTime(30000);

  for (const activity of [source, source.clone(), EventImporterJSON.getActivityFromJSON(source.toJSON())]) {
    const stream = activity.getStream(type);

    if (!isInternalStream(stream)) throw new Error('Expected native measurement');
    stream.updateSample(stream.getSamples()[0].id, 27);
    expect(activity.getCalculationEvidence?.()?.aggregations?.find(item => item.family === DataPowerAvg.type)).toBeUndefined();
    expect(activity.hasStaleCalculations?.()).toBe(true);
    const reopened = EventImporterJSON.getActivityFromJSON(activity.toJSON());

    reopened.recalculate?.();
    expect(reopened.getStat(`Average ${type}`)?.getValue()).toBe(27);
    expect(reopened.getCalculationEvidence?.()?.aggregations?.find(item => item.family === DataPowerAvg.type)?.denominator).toBe(30000);
    expect(reopened.hasStaleCalculations?.()).toBe(false);
  }
});

it.each(['device', 'historical'] as const)('associates %s evidence before its first calculation', provenance => {
  const activity = new Activity(new Date(0), new Date(60000), ActivityTypes.Cycling, new Creator('Synthetic'));
  activity.addStream(Stream.fromSamples('Temperature', [{ time: 0, value: 15 }, { time: 1000, value: 17 }]));
  const supplied = new DataPowerAvg(200);
  activity.addStat(supplied);
  activity.setCalculationEvidence({ aggregations: [{ evidenceVersion: 1, calculationVersion: 1, family: DataPowerAvg.type, provenance, validity: 'valid',
    weighting: 'measurement-integral', numerator: 12000000, denominator: 60000, recordings: [], support: [{ start: 0, end: 60000 }] }] });
  const proof = activity.getCalculationEvidence();

  expect(activity.hasStaleCalculations()).toBe(false);
  const extended = activity.clone();
  extended.endDate.setTime(65000);
  const before = extended.toJSON(), accepted = proof!.aggregations![0];

  expect(() => extended.setCalculationEvidence({ aggregations: [{ ...accepted, numerator: 13000000, denominator: 65000,
    support: [{ start: 0, end: 65000 }] }] })).toThrow('Invalid native calculation interval');
  expect(extended.toJSON()).toEqual(before);
  expect(extended.getStat(DataPowerAvg.type)?.getValue()).toBe(200);
  extended.setCalculationEvidence(proof);
  expect(EventImporterJSON.getActivityFromJSON(extended.toJSON()).getCalculationEvidence?.()).toEqual(proof);

  // An earlier native writer could retain a pending timer association after
  // its only proof was cleared. Admission must recheck the actual owners.
  for (const empty of [undefined, {}, { aggregations: [] }]) {
    const wire = extended.toJSON();

    if (!Array.isArray(wire.streams)) throw new Error('Expected native streams');
    const index = wire.streams.findIndex(stream => stream.role === 'source-context');
    const context = wire.streams[index]?.sourceContext;

    if (!context) throw new Error('Expected calculation context');

    if (empty === undefined) wire.streams.splice(index, 1);
    else context.calculationEvidence = empty;

    for (const parsing of [undefined, selection]) {
      const restored = EventImporterJSON.getActivityFromJSON(wire, parsing);
      expect(restored.hasStaleCalculations?.()).toBe(false);
      expect(restored.getCalculationEvidence?.()).toBeUndefined();
      expect(restored.toJSON().recording?.calculationState?.pendingTimerSupport).toBeUndefined();
      restored.setCalculationEvidence?.({ aggregations: [{ ...accepted, numerator: 13000000, denominator: 65000,
        support: [{ start: 0, end: 65000 }] }] });
      const reopened = EventImporterJSON.getActivityFromJSON(restored.toJSON());
      expect(reopened.getStat(DataPowerAvg.type)?.getValue()).toBe(200);
      expect(reopened.getCalculationEvidence?.()?.aggregations?.[0].denominator).toBe(65000);
    }
  }

  for (const empty of [undefined, {}, { aggregations: [] }]) {
    const cleared = activity.clone();
    cleared.setCalculationEvidence(empty);
    expect(cleared.getCalculationEvidence()).toBeUndefined();
    cleared.endDate.setTime(65000);
    expect(cleared.hasStaleCalculations()).toBe(false);
    cleared.setCalculationEvidence({ aggregations: [{ ...accepted, numerator: 13000000, denominator: 65000,
      support: [{ start: 0, end: 65000 }] }] });
    expect(EventImporterJSON.getActivityFromJSON(cleared.toJSON()).getStat(DataPowerAvg.type)?.getValue()).toBe(200);
  }

  activity.endDate.setTime(30000);
  const pending = activity.toJSON();

  expect(activity.hasStaleCalculations()).toBe(true);
  expect(pending.recording?.calculationState?.pendingRecordingBounds?.end).toBe(60000);

  for (const candidate of [activity.clone(), EventImporterJSON.getActivityFromJSON(pending), EventImporterJSON.getActivityFromJSON(pending, selection)]) {
    expect(candidate.hasStaleCalculations?.()).toBe(true);
    expect(candidate.getCalculationEvidence?.()).toEqual(proof);
    candidate.endDate.setTime(60000);
    expect(candidate.hasStaleCalculations?.()).toBe(false);
    expect(candidate.getCalculationEvidence?.()).toEqual(proof);
    expect(candidate.getStat(DataPowerAvg.type)?.getValue()).toBe(200);
  }

  const temperature = activity.getStream('Temperature');

  if (!isInternalStream(temperature)) throw new Error('Expected native measurement');
  temperature.updateSample(temperature.getSamples()[0].id, 16);
  activity.recalculate();
  const settled = EventImporterJSON.getActivityFromJSON(activity.toJSON());

  expect(settled.hasStaleCalculations?.()).toBe(false);
  expect(activity.getStat(DataPowerAvg.type)).toBe(supplied);
  expect(settled.getStat(DataPowerAvg.type)?.getValue()).toBe(200);
  expect(settled.getCalculationEvidence?.()?.aggregations?.find(item => item.family === DataPowerAvg.type)).toBeUndefined();
});

it.each(['startDate', 'endDate'] as const)('retains the original confirmed pace instruction across a reversible %s edit', boundary => {
  const options = new ActivityParsingOptions({ generateUnitStreams: false, tss: { overrides: { functionalThresholdPace: 1 } } });
  const ranges = [{ start: 35000.125, end: 55000.5 }];
  const samples = Array.from({ length: 60 }, (_, index) => ({ time: index * 1000, value: 3 + index % 3 }));

  const make = (start: number, end: number, excluded: typeof ranges) => {
    const activity = new Activity(new Date(start), new Date(end), ActivityTypes.Running, new Creator('Synthetic'), options);
    activity.addStream(Stream.fromSamples('Speed', samples));
    activity.setConfirmedPaceExclusions(excluded);
    activity.recalculate();

    return activity;
  };

  const source = make(0, 60000, ranges), originalScore = source.getStat('Training Stress Score')?.getValue();
  const originalDate = +source[boundary];

  source[boundary].setTime(boundary === 'startDate' ? 15000 : 45000);
  const pending = source.toJSON();

  for (const activity of [source.clone(), EventImporterJSON.getActivityFromJSON(pending), EventImporterJSON.getActivityFromJSON(pending, selection)]) {
    expect(activity.getConfirmedPaceExclusions?.()).toEqual(ranges);
    activity[boundary].setTime(originalDate);
    expect(activity.hasStaleCalculations?.()).toBe(false);
    expect(activity.getStat('Training Stress Score')?.getValue()).toBe(originalScore);
  }

  const historical = source.toJSON(), prior = historical.recording!.calculationState!;

  if (!Array.isArray(historical.streams)) throw new Error('Expected native recordings');
  const earlier = historical.streams.find(stream => stream.sourceContext?.confirmedPaceExclusions)?.sourceContext;

  if (!earlier || !prior.pendingRecordingBounds) throw new Error('Expected retained clock');
  delete earlier.confirmedPaceExclusionWindow;
  prior.pendingRecordingBounds = { start: prior.pendingRecordingBounds.start, end: prior.pendingRecordingBounds.end };
  const old = EventImporterJSON.getActivityFromJSON(historical);

  expect(EventImporterJSON.getActivityFromJSON(old.toJSON()).getConfirmedPaceExclusions?.()).toEqual(ranges);
  expect(old.toJSON().recording?.calculationState?.pendingRecordingBounds?.dateAssociation).toBeUndefined();
  old.recalculate?.();
  expect(EventImporterJSON.getActivityFromJSON(old.toJSON()).getConfirmedPaceExclusions?.()).toEqual(ranges);
  delete prior.pendingRecordingBounds;
  expect(() => EventImporterJSON.getActivityFromJSON(historical)).toThrow('Invalid native calculation interval');

  expect(() => source.setConfirmedPaceExclusions(ranges)).toThrow('Invalid native calculation interval');
  source.recalculate();
  const reference = make(+source.startDate, +source.endDate, [{ start: ranges[0].start, end: 45000 }]);
  const settled = source.toJSON(), reopened = EventImporterJSON.getActivityFromJSON(settled);

  expect(reopened.getConfirmedPaceExclusions?.()).toEqual(ranges);
  expect(reopened.getStat('Training Stress Score')?.getValue()).toBe(reference.getStat('Training Stress Score')?.getValue());

  if (!Array.isArray(settled.streams)) throw new Error('Expected native recordings');
  const context = settled.streams.find(stream => stream.sourceContext?.confirmedPaceExclusions)?.sourceContext;

  if (!context?.confirmedPaceExclusionWindow) throw new Error('Expected native confirmed exclusion window');
  const admitted = context.confirmedPaceExclusionWindow;
  context.confirmedPaceExclusionWindow = { ...admitted, end: admitted.end + 1000 };
  expect(() => EventImporterJSON.getActivityFromJSON(settled)).toThrow('Invalid recording timeline');
  delete context.confirmedPaceExclusionWindow;
  expect(() => EventImporterJSON.getActivityFromJSON(settled)).toThrow('Invalid native calculation interval');
  reopened[boundary].setTime(originalDate);
  reopened.recalculate?.();
  expect(reopened.getConfirmedPaceExclusions?.()).toEqual(ranges);
  expect(reopened.getStat('Training Stress Score')?.getValue()).toBe(originalScore);
});


it('keeps independently stale results and conservative historical state after undoing a pending date', () => {
  const source = stoppedTemperature(), legacy = source.toJSON();
  const state = legacy.recording!.calculationState!;

  // An older saved stale state may have no changed-field list.
  state.stale = true;
  const stale = EventImporterJSON.getActivityFromJSON(legacy);

  stale.endDate.setTime(6000);
  const pending = stale.toJSON();

  expect(pending.recording?.calculationState?.pendingRecordingBounds?.independentlyStale).toBe(true);
  const reopened = EventImporterJSON.getActivityFromJSON(pending, selection);

  reopened.endDate.setTime(10000);
  expect(reopened.hasStaleCalculations?.()).toBe(true);
  const before = source.toJSON();

  source.endDate.setTime(6000);
  const modern = source.toJSON();
  const old = { ...modern, recording: { ...modern.recording!, calculationState: { ...modern.recording!.calculationState!, pendingRecordingBounds: undefined } } };
  const historical = EventImporterJSON.getActivityFromJSON(old, selection);

  historical.endDate.setTime(10000);
  expect(historical.hasStaleCalculations?.()).toBe(true);
  expect(historical.getCalculationEvidence?.()).toEqual(EventImporterJSON.getActivityFromJSON(before).getCalculationEvidence?.());
});
