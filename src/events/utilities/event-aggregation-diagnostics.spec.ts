import { Activity } from '../../activities/activity';
import type { ActivityInterface } from '../../activities/activity.interface';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { ActivityTypes } from '../../activities/activity.types';
import { Creator } from '../../creators/creator';
import { DataAltitudeMin } from '../../data/data.altitude-min';
import { DataAltitudeMax } from '../../data/data.altitude-max';
import { DataGradeMin } from '../../data/data.grade-min';
import { DataGradeMax } from '../../data/data.grade-max';
import { DataDescent } from '../../data/data.descent';
import { DataAscent } from '../../data/data.ascent';
import { DataAltitudeAvg } from '../../data/data.altitude-avg';
import { DataGradeAvg } from '../../data/data.grade-avg';
import { DataCadenceAvg } from '../../data/data.cadence-avg';
import { DataCadenceMin } from '../../data/data.cadence-min';
import { DataCadenceMax } from '../../data/data.cadence-max';
import { DataStrokeRateAvg } from '../../data/data.stroke-rate-avg';
import { DataStrokeRateMin } from '../../data/data.stroke-rate-min';
import { DataStrokeRateMax } from '../../data/data.stroke-rate-max';
import { DataGradeAdjustedSpeedAvg } from '../../data/data.grade-adjusted-speed-avg';
import { DataGradeAdjustedPaceAvg } from '../../data/data.grade-adjusted-pace-avg';
import { DataDuration } from '../../data/data.duration';
import { DataTimerTime } from '../../data/data.timer-time';
import { DataHeartRateAvg } from '../../data/data.heart-rate-avg';
import { DataPowerAvg } from '../../data/data.power-avg';
import { DataPowerMin } from '../../data/data.power-min';
import { DataPowerMax } from '../../data/data.power-max';
import { DataPowerZoneOneDuration } from '../../data/data.power-zone-one-duration';
import { DataHeartRateZoneThreeDuration } from '../../data/data.heart-rate-zone-three-duration';
import { DataSpeedZoneThreeDuration } from '../../data/data.speed-zone-three-duration';
import { DataTemperatureAvg } from '../../data/data.temperature-avg';
import { DataDistance } from '../../data/data.distance';
import { DataPowerNormalized } from '../../data/data.power-normalized';
import { DataSpeedAvg } from '../../data/data.speed-avg';
import { DataPaceAvg } from '../../data/data.pace-avg';
import { DataSwimPaceAvg } from '../../data/data.swim-pace-avg';
import { Stream } from '../../streams/stream';
import { addGeneratedStat, generatedStatOwnership } from '../../stats/generated-stat-ownership';
import { Event } from '../event';
import { EventInterface } from '../event.interface';
import { FileType } from '../adapters/file-type.enum';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { EventUtilities } from './event.utilities';
import { getCalculationDiagnostics } from './activity-calculation-diagnostics';
import { trainingStressScoreEvaluations } from './tss/tss-evaluation';

const selected = new ActivityParsingOptions({ generateUnitStreams: false, streams: { includeTypes: ['Distance'] } });

function leg(start: number, duration: number, sport = ActivityTypes.Running) {
  const activity = new Activity(new Date(start), new Date(start + duration), sport, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));
  activity.addStat(new DataDuration(duration / 1000));
  activity.addStat(new DataTimerTime(duration / 1000));

  return activity;
}

function eventFor(activities: ActivityInterface[]) {
  const event = new Event('Synthetic', new Date(0), new Date(activities[activities.length - 1]?.endDate ?? 0), FileType.FIT);
  event.addActivities(activities);

  return event;
}

function inspect(event: EventInterface, field: string) {
  const result = getCalculationDiagnostics(event, { aggregation: true }).aggregation;
  const entry = result?.fields.find(item => item.field === field);

  if (!entry) throw new Error(`Missing diagnostic for ${field}`);

  return entry;
}

it('separates uncertain reports, disjoint estimates, and independent event authority including zero', () => {
  const first = leg(0, 1800000), second = leg(900000, 1800000);
  first.addStat(new DataHeartRateAvg(120));
  second.addStat(new DataHeartRateAvg(150));
  const event = eventFor([first, second]);

  expect(getCalculationDiagnostics(event)).toEqual({ version: 1 });
  expect(inspect(event, DataHeartRateAvg.type)).toMatchObject({ authority: 'absent', calculatedValue: null, value: null, numerator: null, denominator: null,
    eligibleContributors: 2, overlap: { unresolvedComponents: 1, conflictingComponents: 0 }, reasons: ['unresolved-overlap'] });
  event.addStat(new DataHeartRateAvg(0));
  expect(inspect(event, DataHeartRateAvg.type)).toMatchObject({ authority: 'reported', savedValue: 0, value: 0, calculatedValue: null, disagreement: null });
  second.startDate = new Date(1800000);
  second.endDate = new Date(3600000);
  second.recalculate();
  expect(inspect(event, DataHeartRateAvg.type)).toMatchObject({ authority: 'reported', savedValue: 0, value: 0, calculatedValue: 135, disagreement: true,
    method: 'active-timer-estimate', denominator: 3600000, denominatorUnit: 'milliseconds' });
});

it.each([false, true])('uses actual shared heart-rate support for two 30-minute averages (conflict %s)', conflict => {
  const first = leg(0, 1800000), second = leg(900000, 1800000);
  first.addStream(Stream.fromSamples('Heart Rate', Array.from({ length: 1801 }, (_, index) => ({ time: index * 1000, value: index < 900 ? 90 : 150 }))));
  second.addStream(Stream.fromSamples('Heart Rate', Array.from({ length: 1801 }, (_, index) => ({ time: index * 1000, value: conflict ? index < 900 ? 155 : 145 : 150 }))));
  first.recalculate();
  second.recalculate();
  expect([first.getStat(DataHeartRateAvg.type)?.getValue(), second.getStat(DataHeartRateAvg.type)?.getValue()]).toEqual([120, 150]);
  const event = eventFor([second, first]);

  EventUtilities.reGenerateStatsForEvent(event);
  const narrowed = EventImporterJSON.getEventFromJSON(event.toJSON(), selected);

  for (const candidate of [event, narrowed, EventImporterJSON.getEventFromJSON(narrowed.toJSON(), selected)]) {
    const before = candidate.toJSON(), field = inspect(candidate, DataHeartRateAvg.type);

    expect(field.calculatedValue).toBe(conflict ? null : 130);
    expect(field.denominator).toBe(conflict ? null : 2700000);
    expect(field.overlap.conflictingComponents).toBe(conflict ? 1 : 0);
    expect(candidate.toJSON()).toEqual(before);
  }
});

it('distinguishes elapsed estimates and independently retained measured evidence with missing interval locations', () => {
  const measured = leg(0, 4000);
  measured.addStream(Stream.fromSamples('Speed', [{ time: 0, value: 2, evidence: { interval: { direction: 'starting', durationMs: 4000 } } }]));
  measured.recalculate();
  const reported = leg(4000, 2000);
  reported.removeStat(DataTimerTime.type);
  reported.addStat(new DataSpeedAvg(6));
  const event = eventFor([measured, reported]);
  const narrowed = EventImporterJSON.getEventFromJSON(event.toJSON(), selected);
  const field = inspect(narrowed, DataSpeedAvg.type);

  expect(field).toMatchObject({ calculatedValue: 10 / 3, method: 'mixed-duration-weighted', denominator: 6000, weightingCounts: [
    { weighting: 'measurement-integral', contributors: 1 }, { weighting: 'elapsed-duration-estimate', contributors: 1 }] });
  expect(field.reasons).toContain('detached-evidence');
  const omittedBeforeAttachment = EventImporterJSON.getActivityFromJSON(measured.toJSON(), selected), overlapping = leg(0, 4000);
  overlapping.addStat(new DataSpeedAvg(2));
  const unknown = eventFor([omittedBeforeAttachment, overlapping]);

  expect(inspect(unknown, DataSpeedAvg.type)).toMatchObject({ calculatedValue: null, overlap: { conflictingComponents: 0, unresolvedComponents: 1 } });
});

it('reports pending child edits and exact rollback without changing the saved event', () => {
  const first = leg(0, 4000), second = leg(4000, 4000);
  first.addStream(Stream.fromSamples('Speed', [{ time: 0, value: 2, evidence: { interval: { direction: 'starting', durationMs: 4000 } } }]));
  first.recalculate();
  second.addStat(new DataSpeedAvg(6));
  const event = eventFor([first, second]);

  EventUtilities.reGenerateStatsForEvent(event);
  const before = event.toJSON(), original = inspect(event, DataSpeedAvg.type);

  expect(() => first.editAndRecalculate(() => {
    first.endDate = new Date(5000);
    const result = getCalculationDiagnostics(event, { aggregation: true }).aggregation;
    const field = result?.fields.find(item => item.field === DataSpeedAvg.type);

    expect(result?.stale).toBe(true);
    expect(field).toMatchObject({ savedValue: 4, calculatedValue: null });
    expect(field?.reasons).toContain('pending-support');
    expect(event.getStat(DataSpeedAvg.type)?.getValue()).toBe(4);
    throw new Error('rollback');
  })).toThrow('rollback');
  expect(event.toJSON()).toEqual(before);
  expect(inspect(event, DataSpeedAvg.type)).toEqual(original);
});

it.each([false, true])('explains actual shared speed support and conflicting recordings (conflict %s)', conflict => {
  const activities = [leg(0, 4000), leg(2000, 4000), leg(6000, 2000)];

  for (const [index, activity] of activities.entries()) {
    activity.addStream(Stream.fromSamples('Speed', [{ time: 0, value: index === 2 ? 6 : index === 1 && conflict ? 3 : 2,
      evidence: { interval: { direction: 'starting', durationMs: +activity.endDate - +activity.startDate } } }]));
    activity.recalculate();
  }

  const event = eventFor(activities);
  EventUtilities.reGenerateStatsForEvent(event);
  const narrowed = EventImporterJSON.getEventFromJSON(event.toJSON(), selected);

  for (const candidate of [event, narrowed, EventImporterJSON.getEventFromJSON(narrowed.toJSON(), selected)]) {
    const before = candidate.toJSON(), speed = inspect(candidate, DataSpeedAvg.type), pace = inspect(candidate, DataPaceAvg.type);

    expect(speed.calculatedValue).toBe(conflict ? null : 3);
    expect(pace.calculatedValue).toBe(conflict ? null : 1000 / 3);
    expect(speed.denominator).toBe(conflict ? null : 8000);
    expect(speed.numerator).toBe(conflict ? null : 24000);
    expect(speed.overlap.conflictingComponents).toBe(conflict ? 1 : 0);
    expect(speed.overlap.repeatedComponents).toBe(conflict ? 0 : 1);
    expect(pace.supportField).toBe(DataSpeedAvg.type);
    expect(Object.isFrozen(speed.overlap)).toBe(true);
    expect(Object.isFrozen(speed.weightings)).toBe(true);
    expect(candidate.toJSON()).toEqual(before);
  }
});

it('distinguishes actual rolling windows from the mixed arithmetic estimate', () => {
  const first = leg(0, 60000, ActivityTypes.Cycling), copy = leg(0, 60000, ActivityTypes.Cycling), third = leg(60000, 60000, ActivityTypes.Cycling);

  for (const activity of [first, copy, third]) {
    activity.addStream(Stream.fromSamples('Power', [{ time: 0, value: activity === third ? 300 : 100, evidence: { interval: { direction: 'starting', durationMs: 60000 } } }]));
    activity.recalculate();
  }

  const event = eventFor([third, copy, first]);

  expect(inspect(event, DataPowerNormalized.type)).toMatchObject({ method: 'rolling-window-fourth-power', denominator: 62, denominatorUnit: 'windows',
    calculatedValue: Math.pow((100 ** 4 + 300 ** 4) / 2, .25) });
  third.addStat(new DataPowerNormalized(300));
  expect(inspect(event, DataPowerNormalized.type)).toMatchObject({ method: 'mixed-leg-mean', numerator: 400, denominator: 2, denominatorUnit: 'contributors', calculatedValue: 200 });
});

it('does not sort the event membership or publish calculations during a diagnostic read', () => {
  const first = leg(0, 1000), second = leg(2000, 1000);
  first.addStat(new DataSpeedAvg(2));
  second.addStat(new DataSpeedAvg(4));
  const event = eventFor([]);
  const storage = event.getActivities();
  event.addActivity(second);
  event.addActivity(first);
  const owner = generatedStatOwnership(event), cache = trainingStressScoreEvaluations.get(first);

  expect(storage).toEqual([second, first]);
  expect(inspect(event, DataSpeedAvg.type).calculatedValue).toBe(3);
  expect(storage).toEqual([second, first]);
  expect(event.getStat(DataSpeedAvg.type)).toBeUndefined();
  expect(generatedStatOwnership(event)).toBe(owner);
  expect(trainingStressScoreEvaluations.get(first)).toBe(cache);
});

it.each([[ActivityTypes.Swimming, 1], [ActivityTypes.Swimming, 2], [ActivityTypes.Rowing, 1], [ActivityTypes.Rowing, 2]] as const)('inspects cadence normalization and effective stroke-rate authority for %s with %s legs', (sport, count) => {
  const first = leg(0, 4000, sport), second = leg(4000, 4000, sport);
  first.addStat(new DataCadenceAvg(80));
  second.addStat(new DataCadenceAvg(80));
  const event = eventFor([first, second].slice(0, count));

  EventUtilities.reGenerateStatsForEvent(event);

  for (const [Cadence, Stroke] of [[DataCadenceAvg, DataStrokeRateAvg], [DataCadenceMin, DataStrokeRateMin], [DataCadenceMax, DataStrokeRateMax]]) {
    addGeneratedStat(event, new Stroke(80));
    event.addStat(new Cadence(0));
    const before = event.toJSON();
    const cadence = inspect(event, Cadence.type), stroke = inspect(event, Stroke.type);

    expect(cadence).toMatchObject({ authority: 'reported', savedValue: 0, effectiveAuthority: 'absent', authoritySource: null, value: null });
    expect(stroke).toMatchObject({ authority: 'generated', savedValue: 80, effectiveAuthority: 'reported', authoritySource: Cadence.type, value: 0 });
    expect(event.toJSON()).toEqual(before);
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getStat(Cadence.type)).toBeUndefined();
    expect(event.getStat(Stroke.type)?.getValue()).toBe(0);
  }

  event.addStat(new DataStrokeRateAvg(42));
  event.addStat(new DataCadenceAvg(9));
  expect(inspect(event, DataStrokeRateAvg.type)).toMatchObject({ authority: 'reported', effectiveAuthority: 'reported', authoritySource: DataStrokeRateAvg.type, value: 42 });
});

it('separates saved terrain values from excluded diving summaries', () => {
  const event = eventFor([leg(0, 4000, ActivityTypes.ScubaDiving), leg(4000, 4000, ActivityTypes.ScubaDiving)]);

  for (const Field of [DataAscent, DataDescent, DataAltitudeAvg, DataAltitudeMin, DataAltitudeMax, DataGradeAvg, DataGradeMin, DataGradeMax]) {
    event.addStat(new Field(0));
    const field = inspect(event, Field.type);

    expect(field).toMatchObject({ authority: 'reported', savedValue: 0, effectiveAuthority: 'absent', calculatedValue: null, value: null, reasons: expect.arrayContaining(['excluded-terrain']) });
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getStat(Field.type)).toBeUndefined();
  }
});

it.each([[DataSpeedAvg, DataGradeAdjustedSpeedAvg], [DataGradeAdjustedSpeedAvg, DataSpeedAvg]])('uses projected current related speed for a single-leg grade-adjusted pace (%s)', (Source, Related) => {
  for (const owner of [false, true]) for (const override of [0, 2]) {
    const first = leg(0, 4000);
    first.addStat(new Related(6));

    if (owner) first.addStat(new DataGradeAdjustedPaceAvg(215));
    const event = eventFor([first]);

    EventUtilities.reGenerateStatsForEvent(event);
    first.addStat(new Related(4));
    event.addStat(new Source(override));
    const before = event.toJSON(), result = inspect(event, DataGradeAdjustedPaceAvg.type);

    expect(result.value).toBe(owner ? 215 : 250);
    expect(event.toJSON()).toEqual(before);
    EventUtilities.reGenerateStatsForEvent(event);
    expect(result.value).toBe(event.getStat(DataGradeAdjustedPaceAvg.type)?.getValue());
  }
});

it.each([
  { sensor: 'Speed', Field: DataSpeedAvg, paired: false }, { sensor: 'Grade', Field: DataGradeAvg, paired: false },
  { sensor: 'Cadence', Field: DataCadenceAvg, paired: false }, { sensor: 'Heart Rate', Field: DataHeartRateAvg, paired: true },
  { sensor: 'Temperature', Field: DataTemperatureAvg, paired: true }, { sensor: 'Altitude', Field: DataAltitudeAvg, paired: true },
  { sensor: 'Power', Field: DataPowerAvg, paired: false }, { sensor: 'Power', Field: DataPowerNormalized, paired: false }
])('reports every eligible $sensor component after an earlier unavailable result ($Field.type)', ({ sensor, Field, paired }) => {
  const make = (start: number, value: number, report: boolean) => {
    const activity = leg(start, 60000, ActivityTypes.Cycling);

    if (report) activity.addStat(new Field(value));
    else {
      activity.addStream(Stream.fromSamples(sensor, paired ? Array.from({ length: 61 }, (_, index) => ({ time: index * 1000, value })) :
        [{ time: 0, value, evidence: { interval: { direction: 'starting', durationMs: 60000 } } }]));
      activity.recalculate();
    }

    return activity;
  };

  for (const layout of [['conflict', 'report', 'duplicate'], ['duplicate', 'conflict', 'report'], ['report', 'duplicate', 'conflict']]) {
    const activities = layout.flatMap((mode, index) => [make(index * 75000, 120, mode === 'report'), make(index * 75000, mode === 'duplicate' ? 120 : 150, mode === 'report')]);
    const event = eventFor(activities);
    event.addStat(new Field(0));
    const narrowed = EventImporterJSON.getEventFromJSON(event.toJSON(), selected);

    for (const candidate of [event, narrowed, EventImporterJSON.getEventFromJSON(narrowed.toJSON(), selected)]) {
      const before = candidate.toJSON(), field = inspect(candidate, Field.type);
      const reportedGroups = sensor === 'Altitude' ? 0 : 1;

      expect(field).toMatchObject({ calculatedValue: null, value: 0, effectiveAuthority: 'reported', overlap: { components: 2 + reportedGroups,
        unresolvedComponents: reportedGroups, conflictingComponents: 1, repeatedComponents: 1 } });
      expect(field.reasons).toContain('overlap-conflict');

      if (reportedGroups) expect(field.reasons).toContain('unresolved-overlap');
      expect(candidate.toJSON()).toEqual(before);
    }
  }
});

it.each([0, 30000, 60000])('reports established retained distance repetition on selected data (offset %s)', shift => {
  const make = (start: number) => {
    const activity = leg(start, 60000, ActivityTypes.Cycling);
    activity.addStream(Stream.fromSamples('Distance', Array.from({ length: 61 }, (_, index) => ({ time: index * 1000, value: index * 3 }))));
    activity.recalculate();

    return activity;
  };

  const event = eventFor([make(0), make(shift)]);
  const options = new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } });
  const narrowed = EventImporterJSON.getEventFromJSON(event.toJSON(), options);

  for (const candidate of [event, narrowed, EventImporterJSON.getEventFromJSON(narrowed.toJSON(), options)]) {
    const field = inspect(candidate, DataDistance.type);

    expect(field.calculatedValue).toBe(180 + shift * .003);
    expect(field.overlap.repeatedComponents).toBe(shift < 60000 ? 1 : 0);
  }
});

it('explains unavailable power extrema and zones without mislabeling a present contributor as missing', () => {
  const make = (start: number, sport: ActivityTypes) => {
    const activity = leg(start, 60000, sport);
    activity.addStream(Stream.fromSamples('Power', [{ time: 0, value: 100, evidence: { interval: { direction: 'starting', durationMs: 60000 } } }]));
    activity.recalculate();
    activity.addStat(new DataPowerZoneOneDuration(30));

    return activity;
  };

  const incompatible = eventFor([make(0, ActivityTypes.Cycling), make(60000, ActivityTypes.Running)]);

  for (const Field of [DataPowerMin, DataPowerMax, DataPowerZoneOneDuration]) expect(inspect(incompatible, Field.type)).toMatchObject({ calculatedValue: null, reasons: ['incompatible-sport'] });
  const overlap = eventFor([make(0, ActivityTypes.Cycling), make(30000, ActivityTypes.Cycling)]);

  expect(inspect(overlap, DataPowerZoneOneDuration.type)).toMatchObject({ calculatedValue: null, reasons: ['unresolved-overlap'] });
  const pending = eventFor([make(0, ActivityTypes.Cycling), make(60000, ActivityTypes.Cycling)]);
  const first = pending.getActivities()[0];
  first.endDate = new Date(50000);

  for (const Field of [DataPowerMin, DataPowerMax]) expect(inspect(pending, Field.type)).toMatchObject({ calculatedValue: null, reasons: ['pending-support'] });
});

it.each([false, true])('explains located distance peers despite missing and pending totals (conflict %s)', conflict => {
  const measured = (start: number, step: number) => {
    const activity = leg(start, 10000, ActivityTypes.Cycling);
    activity.addStream(Stream.fromSamples('Distance', Array.from({ length: 11 }, (_, index) => ({ time: index * 1000, value: index * step }))));
    activity.recalculate();

    return activity;
  };

  const event = eventFor([measured(0, 1), measured(0, conflict ? 2 : 1), measured(20000, 1), leg(40000, 10000)]);
  const options = new ActivityParsingOptions({ streams: { includeTypes: ['Temperature'] } });
  const narrowed = EventImporterJSON.getEventFromJSON(event.toJSON(), options);

  for (const candidate of [event, narrowed, EventImporterJSON.getEventFromJSON(narrowed.toJSON(), options)]) {
    candidate.getActivities().find(activity => +activity.startDate === 20000)!.endDate = new Date(27000);
    candidate.addStat(new DataDistance(0));
    const before = candidate.toJSON(), field = inspect(candidate, DataDistance.type);

    expect(field).toMatchObject({ calculatedValue: null, value: 0, eligibleContributors: 2, unresolvedContributors: 2,
      overlap: { components: 1, repeatedComponents: Number(!conflict), conflictingComponents: Number(conflict) } });
    expect(field.reasons).toContain('missing-support');
    expect(field.reasons).toContain('pending-support');
    expect(field.reasons.includes('overlap-conflict')).toBe(conflict);
    expect(candidate.toJSON()).toEqual(before);
  }
});

it.each([false, true])('explains placed peers even if a historical reported leg lacks clock placement (conflict %s)', conflict => {
  const measured = (value: number) => {
    const activity = leg(0, 60000, ActivityTypes.Cycling);

    for (const sensor of ['Power', 'Speed']) activity.addStream(Stream.fromSamples(sensor, [{ time: 0, value,
      evidence: { interval: { direction: 'starting', durationMs: 60000 } } }]));
    activity.recalculate();

    return activity;
  };

  const report = leg(120000, 60000, ActivityTypes.Cycling);
  report.addStream(Stream.fromSamples('Temperature', [{ time: 0, value: 20 }, { time: 1000, value: 20 }]));
  report.recalculate();
  report.endDate = new Date(179000);
  report.addStat(new DataDuration(59));
  report.addStat(new DataTimerTime(59));
  report.addStat(new DataPowerAvg(200));
  report.addStat(new DataPowerNormalized(200));
  report.addStat(new DataSpeedAvg(4));
  const wire = report.toJSON(), state = wire.recording!.calculationState!, bounds = state.pendingRecordingBounds!;
  const historical = { ...wire, recording: { ...wire.recording!, calculationState: { ...state, pendingRecordingBounds: { start: bounds.start, end: bounds.end } } } };
  const event = eventFor([measured(100), measured(conflict ? 150 : 100), EventImporterJSON.getActivityFromJSON(historical)]);
  const narrowed = EventImporterJSON.getEventFromJSON(event.toJSON(), selected);

  for (const candidate of [event, narrowed, EventImporterJSON.getEventFromJSON(narrowed.toJSON(), selected)]) {
    const before = candidate.toJSON();

    for (const Field of [DataPowerAvg, DataPowerNormalized, DataSpeedAvg]) {
      const field = inspect(candidate, Field.type);
      expect(field).toMatchObject({ calculatedValue: null, overlap: { components: 1, repeatedComponents: Number(!conflict), conflictingComponents: Number(conflict) } });
      expect(field.reasons).toContain('unplaced-support');
      expect(field.reasons.includes('overlap-conflict')).toBe(conflict);
    }

    expect(candidate.toJSON()).toEqual(before);
  }
});

it.each([ActivityTypes.Running, ActivityTypes.Swimming])('shares the unplaced reason only for pace with the same actual contributors (%s)', sport => {
  const Pace = sport === ActivityTypes.Running ? DataPaceAvg : DataSwimPaceAvg;

  const measured = () => {
    const activity = leg(0, 60000, sport);
    activity.addStream(Stream.fromSamples('Speed', [{ time: 0, value: 2, evidence: { interval: { direction: 'starting', durationMs: 60000 } } }]));
    activity.recalculate();

    return activity;
  };

  for (const sameSport of [false, true]) {
    const report = leg(120000, 60000, sameSport ? sport : sport === ActivityTypes.Running ? ActivityTypes.Swimming : ActivityTypes.Running);
    report.addStream(Stream.fromSamples('Temperature', [{ time: 0, value: 20 }, { time: 1000, value: 20 }]));
    report.recalculate();
    report.endDate = new Date(179000);
    report.addStat(new DataTimerTime(59));
    report.addStat(new DataDuration(59));
    report.addStat(new DataSpeedAvg(4));
    const wire = report.toJSON(), state = wire.recording!.calculationState!, bounds = state.pendingRecordingBounds!;
    const historical = { ...wire, recording: { ...wire.recording!, calculationState: { ...state, pendingRecordingBounds: { start: bounds.start, end: bounds.end } } } };
    const event = eventFor([measured(), measured(), EventImporterJSON.getActivityFromJSON(historical)]);
    const narrowed = EventImporterJSON.getEventFromJSON(event.toJSON(), selected);

    for (const candidate of [event, narrowed, EventImporterJSON.getEventFromJSON(narrowed.toJSON(), selected)]) {
      const before = candidate.toJSON(), speed = inspect(candidate, DataSpeedAvg.type), pace = inspect(candidate, Pace.type);

      expect(speed).toMatchObject({ calculatedValue: null, overlap: { components: 1, repeatedComponents: 1 } });
      expect(speed.reasons).toContain('unplaced-support');
      expect(pace.calculatedValue).toBe(sameSport ? null : sport === ActivityTypes.Running ? 500 : 50);
      expect(pace.overlap.repeatedComponents).toBe(1);
      expect(pace.reasons.includes('unplaced-support')).toBe(sameSport);
      expect(candidate.toJSON()).toEqual(before);
    }
  }
});

it.each([DataHeartRateZoneThreeDuration, DataSpeedZoneThreeDuration])('explains existing zone totals without changing sport eligibility (%s)', Field => {
  const first = leg(0, 10000, ActivityTypes.Running), second = leg(10000, 10000, ActivityTypes.Cycling);
  first.addStat(new Field(10.1));
  second.addStat(new Field(20.3));
  const event = eventFor([second, first]);
  const selectedEvent = EventImporterJSON.getEventFromJSON(event.toJSON(), selected);

  for (const candidate of [event, selectedEvent]) {
    const before = candidate.toJSON();
    const established = inspect(candidate, Field.type);

    expect(established).toMatchObject({ calculatedValue: 30.4, value: 30.4, eligibleContributors: 2, method: 'sum' });
    expect(candidate.toJSON()).toEqual(before);
    candidate.addStat(new Field(0));
    expect(inspect(candidate, Field.type)).toMatchObject({ calculatedValue: 30.4, value: 0, effectiveAuthority: 'reported', disagreement: true });
    const overlapping = candidate.getActivities().find(activity => +activity.startDate === 10000)!;
    overlapping.startDate = new Date(5000);
    overlapping.endDate = new Date(15000);
    overlapping.recalculate?.();
    expect(inspect(candidate, Field.type)).toMatchObject({ calculatedValue: null, value: 0, reasons: ['unresolved-overlap'] });
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(Field.type)?.getValue()).toBe(0);
  }

  const absent = eventFor([leg(0, 10000)]);
  expect(inspect(absent, Field.type)).toMatchObject({ calculatedValue: null, value: null, reasons: ['missing-support'] });
  absent.getActivities()[0].addStat(new Field(0));
  expect(inspect(absent, Field.type)).toMatchObject({ calculatedValue: 0, value: 0, method: 'single-activity-summary' });
});
