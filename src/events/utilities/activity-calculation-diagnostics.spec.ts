import { Activity } from '../../activities/activity';
import { ActivityTypes } from '../../activities/activity.types';
import type { ActivityInterface } from '../../activities/activity.interface';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { DataStopEvent } from '../../data/data.stop-event';
import { DataStartEvent } from '../../data/data.start-event';
import { DataTimerTime } from '../../data/data.timer-time';
import { DataDuration } from '../../data/data.duration';
import { DataTrainingStressScore } from '../../data/data.training-stress-score';
import { DataTrainingStressScoreMethod } from '../../data/data.training-stress-score-method';
import { Creator } from '../../creators/creator';
import { Stream } from '../../streams/stream';
import type { NativeTimingEvidence } from '../../streams/native-stream';
import { ActivityUtilities } from './activity.utilities';
import { getCalculationDiagnostics } from './activity-calculation-diagnostics';
import { nativeGeographicDistance } from './native-movement';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';

const start = 40000.125, end = 70000.125;

interface RecordingOptions {
  coordinateDurationMs?: number;
  coordinateHz?: number;
  longitudeOffset?: number;
  direction?: 'starting' | 'ending';
  speed?: NativeTimingEvidence;
  latitude?: NativeTimingEvidence;
  longitude?: NativeTimingEvidence;
}

function recording(coordinateSpeed: number, options: RecordingOptions = {}): Activity {
  const activity = new Activity(new Date(0), new Date(120000), ActivityTypes.Running, new Creator('synthetic'));

  const signal = (type: string, before: number, during: number, after: number, timing: NativeTimingEvidence) => {
    const direction = options.direction ?? 'starting';

    const samples = [[0, start, before], [start, end, during], [end, 120000, after]].flatMap(([left, right, value]) => {
      const rows = [];

      for (let time = left; time < right; time += 1000) rows.push({ time: direction === 'starting' ? time : Math.min(time + 1000, right), value,
        evidence: { interval: { direction, durationMs: Math.min(1000, right - time) } } });

      return rows;
    });

    return Stream.fromSamples(type, samples, timing);
  };

  activity.addStreams([signal('Speed', 3.5, 16, 3.5, options.speed ?? { sourceId: 'wheel' }), signal('Cadence', 80, 0, 80, { sourceId: 'stride' })]);
  const hz = options.coordinateHz ?? 1, duration = options.coordinateDurationMs ?? 27000;

  const locations = Array.from({ length: duration * hz / 1000 + 1 }, (_, index) => {
    const elapsed = index * 1000 / hz;

    return { time: start + elapsed, value: (options.longitudeOffset ?? 0) + elapsed * coordinateSpeed * 180 / (1000 * Math.PI * 6378137) };
  });

  activity.addStreams([Stream.fromSamples('Latitude', locations.map(({ time }) => ({ time, value: 0 })), options.latitude ?? { sourceId: 'gps' }),
    Stream.fromSamples('Longitude', locations, options.longitude ?? { sourceId: 'gps' })]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

  return activity;
}

it.each([[11.6, 'strong'], [10.8, 'weak'], [21.6, 'weak']] as const)('compares coordinate speed on matched 90%% support (%s m/s)', (gpsSpeed, classification) => {
  const original = recording(gpsSpeed);

  for (const activity of [original, original.clone(), EventImporterJSON.getActivityFromJSON(original.toJSON())]) {
    const before = activity.toJSON();
    const result = getCalculationDiagnostics(activity, { sportConsistency: true, thresholdRunningSpeed: 3.5 });
    const candidate = result.sportConsistency?.candidates[0];

    expect(candidate).toMatchObject({ start, end, durationMs: 30000, distanceMeters: 480, classification, confirmation: 'unconfirmed' });
    expect(candidate?.coordinates.coverageRatio).toBe(0.9);
    expect(candidate?.coordinates.differenceRatio).toBeCloseTo(Math.abs(gpsSpeed - 16) / 16, 5);
    expect(candidate?.hypotheticalRunningPace.excluded.coverage?.representedDurationMs).toBeLessThan(108000);
    expect(activity.toJSON()).toEqual(before);
    expect(getCalculationDiagnostics(activity)).toEqual({ version: 1 });
  }
});


it.each([
  ['fit:record:speed', 'fit:record:position_lat', 'fit:record:position_long'],
  ['gpx:extensions:TrackPointExtension/speed', 'gpx:trkpt/lat', 'gpx:trkpt/lon'],
  ['tcx:Trackpoint/Extensions/TPX/Speed', 'tcx:Trackpoint/Position/LatitudeDegrees', 'tcx:Trackpoint/Position/LongitudeDegrees'],
  ['suunto:Speed', 'suunto:Latitude', 'suunto:Longitude']
])('treats importer field paths as source locations; preserves explicit sensor identities (%s)', (speedSource, latitudeSource, longitudeSource) => {
  for (const [speedSensor, gpsSensor, classification] of [[undefined, undefined, 'weak'], ['1', undefined, 'weak'], ['1', '1', 'weak'], ['1', '2', 'strong']] as const) {
    const original = recording(16, { speed: { sourceId: speedSource, sensorId: speedSensor },
      latitude: { sourceId: latitudeSource, sensorId: gpsSensor }, longitude: { sourceId: longitudeSource, sensorId: gpsSensor } });

    for (const activity of [original, original.clone(), EventImporterJSON.getActivityFromJSON(original.toJSON())]) {
      const before = activity.toJSON();
      const candidate = getCalculationDiagnostics(activity, { sportConsistency: true }).sportConsistency?.candidates[0];

      expect(candidate).toMatchObject({ classification, coordinates: { independence: classification === 'strong' ? 'independent' : 'potentially-dependent' } });
      expect(activity.toJSON()).toEqual(before);
    }
  }
});

it.each(['fit', 'gpx', 'tcx', 'suunto', 'suunto-device'])('recognizes normalized importer roots without suppressing unrelated named sources (%s)', source => {
  const options = new ActivityParsingOptions({ streams: { includeTypes: ['Latitude', 'Longitude', 'Speed', 'Cadence'] } });

  for (const [speedSensor, gpsSensor] of [[undefined, undefined], ['gps', 'gps'], ['wheel', 'gps']] as const) {
    const original = recording(16, { speed: { sourceId: 'wheel', sensorId: speedSensor },
      latitude: { sourceId: source, sensorId: gpsSensor }, longitude: { sourceId: source, sensorId: gpsSensor } });

    const independent = speedSensor && gpsSensor ? speedSensor !== gpsSensor : source === 'suunto-device';
    const narrowed = EventImporterJSON.getActivityFromJSON(original.toJSON(), options);

    for (const candidate of [original, EventImporterJSON.getActivityFromJSON(original.toJSON()), narrowed, EventImporterJSON.getActivityFromJSON(narrowed.toJSON(), options)]) {
      const before = candidate.toJSON();
      const result = getCalculationDiagnostics(candidate, { sportConsistency: true }).sportConsistency?.candidates[0];

      expect(result).toMatchObject({ classification: independent ? 'strong' : 'weak', coordinates: { independence: independent ? 'independent' : 'potentially-dependent' } });
      expect(candidate.toJSON()).toEqual(before);
    }
  }
});

it.each([0.6999999999, 0.7, 0.7000000001, 1.2999999999, 1.3, 1.3000000001])('uses inclusive compensated matched-speed agreement (%s)', ratio => {
  for (const coordinateHz of [1, 6]) for (const longitudeOffset of [0, 0.0001]) for (const direction of ['starting', 'ending'] as const) {
    const original = recording(16 * ratio, { coordinateDurationMs: 30000, coordinateHz, longitudeOffset, direction });
    // The existing raw geographic calculation is the independent reference.
    // Finite coordinates can represent a distance immediately outside a nominal limit.
    const distance = nativeGeographicDistance(original)!;
    const strong = distance >= 336 && distance <= 624;
    const target = new Activity(new Date(0), new Date(122000), ActivityTypes.Running, new Creator('synthetic'));

    target.transferStreamsFrom(original, { alignment: { offsetMs: 1500.125 } });

    if (ratio !== 0.7 && ratio !== 1.3) expect(strong).toBe(ratio >= 0.7 && ratio <= 1.3);

    if (ratio === 0.7 && coordinateHz === 6 && longitudeOffset === 0) expect(distance).toBe(336);

    if (ratio === 1.3 && coordinateHz === 1 && longitudeOffset === 0) expect(distance).toBe(624);

    for (const activity of [original, original.clone(), EventImporterJSON.getActivityFromJSON(original.toJSON()), target, EventImporterJSON.getActivityFromJSON(target.toJSON())]) {
      const before = activity.toJSON();
      const candidate = getCalculationDiagnostics(activity, { sportConsistency: true }).sportConsistency?.candidates[0];

      expect(candidate?.classification).toBe(strong ? 'strong' : 'weak');
      expect(candidate?.coordinates.distanceMeters).toBe(distance);
      expect(candidate?.reasons.includes('coordinate-disagreement')).toBe(!strong);
      expect(candidate?.coordinates.differenceRatio).toBeCloseTo(Math.abs(1 - ratio), 10);
      expect(activity.toJSON()).toEqual(before);
    }
  }
});

it('compares valid fractional diagnostic thresholds directly', () => {
  const activity = recording(11.6);
  const atLimit = getCalculationDiagnostics(activity, { sportConsistency: { minimumCoordinateCoveragePercent: 89.5, maximumCoordinateDifferencePercent: 27.5 } });
  const outside = getCalculationDiagnostics(activity, { sportConsistency: { minimumCoordinateCoveragePercent: 90.5, maximumCoordinateDifferencePercent: 27.4999 } });

  expect(atLimit.sportConsistency?.candidates[0]?.classification).toBe('strong');
  expect(outside.sportConsistency?.candidates[0]?.reasons).toEqual(expect.arrayContaining(['insufficient-coordinate-coverage', 'coordinate-disagreement']));
});


it.each(['POWER', 'HR'] as const)('retains material omitted pace inputs independently of a saved %s score', method => {
  const original = recording(16);
  const options = new ActivityParsingOptions({ tss: { overrides: { functionalThresholdPace: 4, functionalThresholdPower: 250, lactateThresholdHR: 160 } } });
  original.parseOptions = options;

  const signal = (type: string, value: (i: number) => number | null) => Stream.fromSamples(type,
    Array.from({ length: 120 }, (_, i) => ({ time: i * 1000, value: value(i), evidence: { interval: { direction: 'starting', durationMs: 1000 } } })));

  const grade = signal('Grade', () => -9);
  original.editAndRecalculate(() => original.addStreams([signal('Grade Smooth', i => i < 60 ? 10 : null), grade,
    signal(method === 'POWER' ? 'Power' : 'Heart Rate', () => method === 'POWER' ? 200 : 152)]));

  const inspect = (activity: ActivityInterface) => getCalculationDiagnostics(activity, { sportConsistency: true, thresholdRunningSpeed: 4 })
    .sportConsistency?.candidates[0]?.hypotheticalRunningPace;

  const expected = inspect(original);

  expect(expected?.current.score).toBeGreaterThan(0);
  expect(original.getStat('Training Stress Score Method')?.getValue()).toBe(method);
  const selected = EventImporterJSON.getActivityFromJSON(original.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Speed', 'Grade Smooth', 'Cadence'] } }));
  const cycling = new Activity(new Date(0), new Date(120000), ActivityTypes.Cycling, new Creator('synthetic'));
  cycling.transferStreamsFrom(selected, { alignment: 'relative' });
  const running = new Activity(new Date(0), new Date(120000), ActivityTypes.Running, new Creator('synthetic'), options);
  running.transferStreamsFrom(EventImporterJSON.getActivityFromJSON(cycling.toJSON()), { alignment: 'relative' });
  const intermediate = new Activity(new Date(0), new Date(120000), ActivityTypes.Cycling, new Creator('synthetic'));
  intermediate.transferStreamsFrom(original, { alignment: 'relative' });
  const lateSelection = EventImporterJSON.getActivityFromJSON(intermediate.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Speed', 'Grade Smooth', 'Cadence'] } }));
  const onward = new Activity(new Date(0), new Date(120000), ActivityTypes.Running, new Creator('synthetic'), options);
  onward.transferStreamsFrom(EventImporterJSON.getActivityFromJSON(lateSelection.toJSON()), { alignment: 'relative' });

  for (const activity of [selected, selected.clone!(), EventImporterJSON.getActivityFromJSON(selected.toJSON()), running, onward]) {
    ActivityUtilities.getTrainingStressScoreEvaluations(activity);
    const before = activity.toJSON();
    expect(before.recording?.calculationState?.paceOmittedInputs).toContain('Grade');
    expect(inspect(activity)).toMatchObject({ current: { score: null, reason: 'missing-pace-inputs', coverage: null },
      excluded: { score: null, reason: 'missing-pace-inputs', coverage: null } });
    expect(ActivityUtilities.evaluateTrainingStressScoreWithCalibration(activity, { thresholdRunningSpeed: 4 }).runningPace?.score ?? null).toBeNull();
    expect(activity.toJSON()).toEqual(before);
  }

  selected.parseOptions = options;
  selected.editAndRecalculate!(() => selected.addStream(grade.clone()));
  expect(inspect(selected)).toEqual(expected);
  const conflicting = original.toJSON();
  conflicting.recording!.calculationState!.paceOmittedInputs = ['Grade'];
  expect(() => EventImporterJSON.getActivityFromJSON(conflicting, new ActivityParsingOptions({ streams: { includeTypes: ['Speed'] } }))).toThrow('Invalid native omitted pace input');
});

it('does not expose a retained pace score as current during a pending timer edit', () => {
  const original = recording(16);
  original.parseOptions = new ActivityParsingOptions({ tss: { overrides: { functionalThresholdPace: 4 } } });
  original.setAllEvents([new DataStopEvent(120)]);
  original.editAndRecalculate(() => original.addStream(Stream.fromSamples('Grade Smooth', Array.from({ length: 120 }, (_, i) => ({
    time: i * 1000, value: 10, evidence: { interval: { direction: 'starting', durationMs: 1000 } }
  })))));
  const selected = EventImporterJSON.getActivityFromJSON(original.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Speed'] } }));
  const inspect = () => getCalculationDiagnostics(selected, { sportConsistency: true, thresholdRunningSpeed: 4 }).sportConsistency?.candidates[0]?.hypotheticalRunningPace;

  expect(inspect()?.current.method).toBe('PACE');
  selected.getAllEvents()[0].setValue(90);
  const before = selected.toJSON();
  expect(inspect()).toMatchObject({ current: { score: null, coverage: null }, excluded: { score: null, coverage: null } });
  expect(selected.toJSON()).toEqual(before);
});


it('prepares paired pace support once and evaluates each hypothetical exclusion independently', () => {
  const options = new ActivityParsingOptions({ tss: { overrides: { functionalThresholdPace: 4 } } });
  const activity = new Activity(new Date(0), new Date(360000), ActivityTypes.Running, new Creator('synthetic'), options);
  const starts = [40000, 140000, 240000], confirmed = { start: 41000.125, end: 43000 };
  const fast = (i: number) => starts.some(time => i * 1000 >= time && i * 1000 < time + 30000);

  const signal = (type: string, value: (i: number) => number) => Stream.fromSamples(type,
    Array.from({ length: 360 }, (_, i) => ({ time: i * 1000, value: value(i), evidence: { interval: { direction: 'starting', durationMs: 1000 } } })));

  const speed = signal('Speed', i => fast(i) ? 16 : 3.5 + i % 3 / 2), grade = signal('Grade Smooth', i => i % 13 - 6);
  activity.addStreams([speed, grade, signal('Cadence', i => fast(i) ? 0 : 80)]);
  activity.setConfirmedPaceExclusions([confirmed]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

  const expected = starts.map(start => {
    const reference = activity.clone();
    const end = start + 30000;
    reference.setConfirmedPaceExclusions(confirmed.end <= start ? [confirmed, { start, end }] : [{ start, end }]);
    reference.recalculate();

    return reference.getStat('Training Stress Score')?.getValue() ?? null;
  });

  const before = activity.toJSON();
  const speedRead = jest.spyOn(speed, 'getSamples'), gradeRead = jest.spyOn(grade, 'getSamples');
  const result = getCalculationDiagnostics(activity, { sportConsistency: true }).sportConsistency!;

  expect(result.candidates.map(candidate => candidate.start)).toEqual(starts);
  expect(result.candidates.map(candidate => candidate.hypotheticalRunningPace.excluded.score)).toEqual(expected);
  expect(speedRead.mock.calls.length).toBeLessThanOrEqual(2);
  expect(gradeRead).toHaveBeenCalledTimes(1);
  speedRead.mockRestore();
  gradeRead.mockRestore();
  expect(activity.toJSON()).toEqual(before);
});

it('copies only declared experimental settings from compatible input objects', () => {
  const activity = recording(16);
  const settings = { minimumDurationMs: 30125.5, functionalThresholdPower: 313.125, thresholdRunningSpeed: 3.125 };
  const result = getCalculationDiagnostics(activity, { sportConsistency: settings });

  expect(result.sportConsistency?.settings).toEqual({ minimumDurationMs: 30125.5, minimumSpeedMetersPerSecond: 12,
    minimumPositiveCadenceDurationMs: 30000, minimumCoordinateCoveragePercent: 90, maximumCoordinateDifferencePercent: 30, minimumObservations: 3 });
});


it('uses complete higher-priority terrain without forgetting omitted lower-priority measurements', () => {
  const options = new ActivityParsingOptions({ tss: { overrides: { functionalThresholdPace: 4 } } });
  const activity = new Activity(new Date(0), new Date(120000), ActivityTypes.Running, new Creator('synthetic'), options);

  const segment = (type: string, from: number, to: number, value: (time: number) => number) => {
    const rows = [];

    for (let time = from; time < to; time += 1000) rows.push({ time, value: value(time), evidence: { interval: { direction: 'starting' as const, durationMs: Math.min(1000, to - time) } } });

    return Stream.fromSamples(type, rows);
  };

  activity.addStreams([segment('Speed', 0, 120000, time => time >= 40000 && time < 70000 ? 16 : 4), segment('Vertical Speed', 0, 120000, () => .4)]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
  const selected = EventImporterJSON.getActivityFromJSON(activity.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Speed'] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  selected.parseOptions = options;
  const cutoff = 60000.125;

  const addTerrain = (target: Activity, gap: number) => target.editAndRecalculate(() => target.addStreams([
    segment('Grade Smooth', 0, cutoff, () => 6), segment('Grade', cutoff + gap, 120000, () => 6)
  ]));

  const inspect = (target: ActivityInterface) => getCalculationDiagnostics(target, { sportConsistency: true, thresholdRunningSpeed: 4 }).sportConsistency?.candidates[0]?.hypotheticalRunningPace;
  const gap = selected.clone();
  addTerrain(gap, 0.125);
  expect(inspect(gap)?.current).toMatchObject({ score: null, reason: 'missing-pace-inputs' });
  addTerrain(activity, 0);
  addTerrain(selected, 0);
  const expected = inspect(activity);

  expect(expected?.current.score).toBeGreaterThan(0);
  expect(inspect(selected)).toEqual(expected);
  expect(selected.getStat('Training Stress Score')?.getValue()).toBe(expected?.current.score);

  const selectedAfterReplacement = EventImporterJSON.getActivityFromJSON(activity.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Speed', 'Grade Smooth', 'Grade'] } }));

  for (const copy of [selected.clone(), EventImporterJSON.getActivityFromJSON(selected.toJSON()), selectedAfterReplacement,
    EventImporterJSON.getActivityFromJSON(selectedAfterReplacement.toJSON())]) {
    if (!(copy instanceof Activity)) throw new Error('Expected native activity');
    const before = copy.toJSON();
    expect(before.recording?.calculationState?.paceOmittedInputs).toEqual(['Vertical Speed']);
    expect(inspect(copy)).toEqual(expected);
    expect(copy.toJSON()).toEqual(before);
    copy.parseOptions = options;
    copy.setConfirmedPaceExclusions([{ start: 10000, end: 11000 }]);
    copy.editAndRecalculate(() => copy.removeStream('Grade'));
    expect(inspect(copy)?.current).toMatchObject({ score: null, reason: 'missing-pace-inputs' });
    expect(inspect(EventImporterJSON.getActivityFromJSON(copy.toJSON()))?.current).toMatchObject({ score: null, reason: 'missing-pace-inputs' });
  }
});


it('validates generated pace rolling proof when higher-priority terrain resolves a recorded omission', () => {
  const options = new ActivityParsingOptions({ tss: { overrides: { functionalThresholdPace: 4 } } });
  const original = new Activity(new Date(0), new Date(30999), ActivityTypes.Running, new Creator('synthetic'), options);
  const samples = (value: number) => Array.from({ length: 31 }, (_, i) => ({ time: i * 1000, value }));
  original.addStreams([Stream.fromSamples('Speed', samples(4)), Stream.fromSamples('Vertical Speed', samples(.4))]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(original);
  const selected = EventImporterJSON.getActivityFromJSON(original.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Speed'] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  selected.parseOptions = options;
  selected.editAndRecalculate(() => selected.addStream(Stream.fromSamples('Grade', samples(6))));
  const saved = selected.toJSON();
  expect(saved.recording?.calculationState?.paceOmittedInputs).toEqual(['Vertical Speed']);
  expect(saved.recording?.calculationState?.paceRollingTails).toEqual([{ start: 0, end: 30999, scheduledEnd: 31000 }]);
  expect(EventImporterJSON.getActivityFromJSON(saved).toJSON()).toEqual(saved);
  saved.recording!.calculationState!.paceRollingTails = [];
  expect(() => EventImporterJSON.getActivityFromJSON(saved)).toThrow('Invalid native rolling pace evidence');
  expect(() => EventImporterJSON.getActivityFromJSON(saved, new ActivityParsingOptions({ streams: { includeTypes: ['Speed'] } }))).toThrow('Invalid native rolling pace evidence');
});


it('retains the lower-priority terrain identity when a paused gap is exposed after selection', () => {
  const options = new ActivityParsingOptions({ tss: { overrides: { functionalThresholdPace: 4 } } });
  const activity = new Activity(new Date(0), new Date(120000), ActivityTypes.Running, new Creator('synthetic'), options);

  const signal = (type: string, value: (i: number) => number | null) => Stream.fromSamples(type,
    Array.from({ length: 120 }, (_, i) => ({ time: i * 1000, value: value(i), evidence: { interval: { direction: 'starting', durationMs: 1000 } } })));

  activity.addStreams([signal('Speed', i => i >= 40 && i < 70 ? 16 : 4), signal('Grade Smooth', i => i >= 80 && i < 90 ? null : 6), signal('Grade', () => 10)]);
  activity.setAllEvents([new DataStopEvent(80), new DataStartEvent(90)]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
  const selected = EventImporterJSON.getActivityFromJSON(activity.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Speed', 'Grade Smooth'] } }));
  const reopened = EventImporterJSON.getActivityFromJSON(selected.toJSON());

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
  reopened.parseOptions = options;
  const inspect = (target: ActivityInterface) => getCalculationDiagnostics(target, { sportConsistency: true, thresholdRunningSpeed: 4 }).sportConsistency?.candidates[0]?.hypotheticalRunningPace;

  expect(inspect(reopened)).toEqual(inspect(activity));
  expect(reopened.toJSON().recording?.calculationState?.paceOmittedInputs).toEqual(['Grade']);
  reopened.editAndRecalculate(() => reopened.setAllEvents([]));
  expect(inspect(reopened)?.current).toMatchObject({ score: null, reason: 'missing-pace-inputs' });
  expect(inspect(EventImporterJSON.getActivityFromJSON(reopened.toJSON()))?.current).toMatchObject({ score: null, reason: 'missing-pace-inputs' });
});


it.each([false, true])('preserves saved pace proof consistently when omitted terrain is idle (empty=%s)', empty => {
  const options = new ActivityParsingOptions({ tss: { overrides: { functionalThresholdPace: 4 } } });
  const activity = new Activity(new Date(0), new Date(600000), ActivityTypes.Running, new Creator('synthetic'), options);

  const signal = (type: string, value: (i: number) => number | null) => Stream.fromSamples(type,
    Array.from({ length: 600 }, (_, i) => ({ time: i * 1000, value: value(i), evidence: { interval: { direction: 'starting', durationMs: 1000 } } })));

  activity.addStreams([signal('Speed', i => i >= 200 && i < 230 ? 16 : 4), signal('Grade', () => 10),
    signal('Grade Smooth', i => !empty && i >= 300 && i < 302 ? 6 : null)]);
  activity.setAllEvents([new DataStopEvent(300), new DataStartEvent(302)]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
  const selected = EventImporterJSON.getActivityFromJSON(activity.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Speed', 'Grade'] } }));
  const inspect = (target: ActivityInterface) => getCalculationDiagnostics(target, { sportConsistency: true, thresholdRunningSpeed: 4 }).sportConsistency?.candidates[0]?.hypotheticalRunningPace;
  const expected = inspect(activity);

  expect(expected?.excluded.score).toBeGreaterThan(0);

  for (const copy of [selected, selected.clone!(), EventImporterJSON.getActivityFromJSON(selected.toJSON())]) {
    if (!(copy instanceof Activity)) throw new Error('Expected native activity');
    const before = copy.toJSON();
    expect(inspect(copy)?.current.score).toBe(expected?.current.score);

    if (empty) expect(inspect(copy)).toEqual(expected);
    else {
      expect(inspect(copy)).toMatchObject({ current: { method: 'PACE', coverage: null }, excluded: { score: null, reason: 'missing-pace-inputs', coverage: null } });
      expect(() => copy.setConfirmedPaceExclusions([{ start: 200000, end: 230000 }])).toThrow('Changing pace exclusions requires the original Grade Smooth recording');
    }

    expect(copy.toJSON()).toEqual(before);
    copy.parseOptions = options;
    copy.recalculate();
    expect(copy.getStat('Training Stress Score')?.getValue()).toBe(expected?.current.score);
  }
});

it.each([DataTimerTime, DataDuration])('invalidates a detached pace preview when its effective %s changes', Field => {
  const options = new ActivityParsingOptions({ generateUnitStreams: false, tss: { overrides: { functionalThresholdPace: 4 } } });
  const original = new Activity(new Date(0), new Date(122000), ActivityTypes.Running, new Creator('synthetic'), options);

  const signal = (type: string, value: (i: number) => number) => Stream.fromSamples(type,
    Array.from({ length: 121 }, (_, i) => ({ time: i * 1000 + .125, value: value(i), evidence: { interval: { direction: 'starting', durationMs: 1000 } } })));

  original.addStreams([signal('Speed', i => i >= 40 && i < 70 ? 16 : 4), signal('Cadence', i => i >= 40 && i < 70 ? 0 : 80), signal('Grade', () => 3)]);
  original.recalculate();

  const selected = EventImporterJSON.getActivityFromJSON(original.toJSON(), new ActivityParsingOptions({ generateUnitStreams: false,
    streams: { includeTypes: ['Speed', 'Cadence'] }, tss: { overrides: { functionalThresholdPace: 4 } } }));

  const combined = { sportConsistency: true, thresholdRunningSpeed: 4, timing: true, scoring: true };
  const preview = (activity: ActivityInterface) => getCalculationDiagnostics(activity, combined).sportConsistency?.candidates[0]?.hypotheticalRunningPace.current;
  const applied = selected.getStat(DataTrainingStressScore.type)?.getValue();

  expect(preview(selected)).toMatchObject({ method: 'PACE', score: applied });

  if (Field === DataDuration) selected.removeStat(DataTimerTime.type);
  const former = selected.getStat<number>(Field.type)?.getValue();

  selected.addStat(new Field(99));
  const before = selected.toJSON(), diagnostic = getCalculationDiagnostics(selected, combined);

  expect(diagnostic.timing?.pendingTiming).toBe(true);
  expect(diagnostic.scoring?.applied.score).toBe(applied);
  expect(preview(selected)).toMatchObject({ method: null, score: null, coverage: null, reason: 'missing-pace-inputs' });
  expect(getCalculationDiagnostics(selected, { sportConsistency: true, thresholdRunningSpeed: 4 }).sportConsistency).toEqual(diagnostic.sportConsistency);
  expect(selected.toJSON()).toEqual(before);
  expect(preview(EventImporterJSON.getActivityFromJSON(selected.toJSON()))).toMatchObject({ score: null, reason: 'missing-pace-inputs' });

  selected.addStat(new Field(former!));
  expect(preview(selected)).toMatchObject({ method: 'PACE', score: applied });
  const restored = selected.toJSON();

  expect(() => selected.editAndRecalculate!(() => {
    selected.addStat(new Field(99));
    expect(preview(selected)?.score).toBeNull();
    throw new Error('rollback');
  })).toThrow('rollback');
  expect(selected.toJSON()).toEqual(restored);
  expect(preview(selected)).toMatchObject({ method: 'PACE', score: applied });
  selected.addStat(new Field(99));
  selected.addStat(new DataTrainingStressScore(0));
  selected.addStat(new DataTrainingStressScoreMethod('IMPORTED'));
  expect(preview(selected)).toMatchObject({ method: 'IMPORTED', score: 0 });
});
