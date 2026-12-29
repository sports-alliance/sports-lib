import { Activity } from '../../activities/activity';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { ActivityTypes } from '../../activities/activity.types';
import { recordingTimeline, setRecordingTimeline, setRowBoundsOnClock } from '../../activities/activity-recording-timeline';
import { activeRecordingSegments } from '../../activities/active-recording-timeline';
import { Lap } from '../../laps/lap';
import { LapTypes } from '../../laps/lap.types';
import { Creator } from '../../creators/creator';
import { DataStartEvent } from '../../data/data.start-event';
import { DataStopEvent } from '../../data/data.stop-event';
import { DataGradeAdjustedPaceMin } from '../../data/data.grade-adjusted-pace-min';
import { DataGradeAdjustedSpeedMax } from '../../data/data.grade-adjusted-speed-max';
import { DataTrainingStressScore } from '../../data/data.training-stress-score';
import { DataTrainingStressScoreMethod, TrainingStressScoreMethod } from '../../data/data.training-stress-score-method';
import { IntensityZones } from '../../intensity-zones/intensity-zones';
import type { NativeSample } from '../../streams/native-stream';
import { Stream } from '../../streams/stream';
import { isInternalStream, isNativeStream } from '../../streams/stream-internal';
import { recordedGrid } from '../../streams/stream-views';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { validateNativeActivityJSON } from '../adapters/importers/json/native-json-validation';
import { ActivityUtilities } from './activity.utilities';
import { smoothTerrainAltitude } from './distance-intervals';
import { LowPassFilter } from './grade-calculator/low-pass-filter';
import { medianFilter } from './helpers';
import * as measurementTiming from './native-measurement-timing';
import { nativeSpeedRecording } from './native-speed';
import { nativeAdjustedSpeedFromGrade, nativeTerrainTimings } from './native-terrain-overlap';

const make = (seconds: number, altitudeSmooth = false) => new Activity(new Date(0), new Date(seconds * 1000),
  ActivityTypes.Running, new Creator('Test'), new ActivityParsingOptions({ generateUnitStreams: false,
    streams: { smooth: { altitudeSmooth, grade: true, gradeSmooth: true } } }));

const generate = (activity: Activity) => ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

const samples = (activity: Activity, type: string): readonly NativeSample[] => {
  const stream = activity.getStream(type);

  if (!isNativeStream(stream)) throw new Error('Expected native stream');

  return stream.getSamples();
};

const grade = (activity: Activity, type = 'Grade') => samples(activity, type).map(sample => [sample.time, sample.value,
  sample.evidence?.interval?.durationMs, sample.evidence?.interval?.direction, sample.origin]);

const reopen = (activity: Activity, includeTypes?: string[]): Activity => {
  const result = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(activity.toJSON())),
    includeTypes ? new ActivityParsingOptions({ streams: { includeTypes } }) : undefined);

  if (!(result instanceof Activity)) throw new Error('Expected activity');

  return result;
};

const counter = (seconds: number) => Array.from({ length: seconds + 1 }, (_, index) => ({ time: index * 1000, value: 100 + 3 * index }));
const heights = (seconds: number) => counter(seconds).map(({ time }, index) => ({ time, value: 130 + Math.sin(index / 2) * 7 }));

it('requalifies a complete earlier generated terrain profile and its dependent results in one explicit calculation', () => {
  const profiles = ['Grade', 'Grade Smooth', 'Grade Adjusted Speed'];
  const inputs = ['Distance', 'Altitude', 'Speed'];
  const fields = ['Average Grade', 'Minimum Grade', 'Maximum Grade', 'Average Grade Adjusted Speed', 'Minimum Grade Adjusted Speed', 'Maximum Grade Adjusted Speed', 'Maximum Grade Adjusted Pace'];

  const create = (legacy: boolean, suppliedSmooth = false) => {
    const activity = make(60, true);
    const rows = Array.from({ length: 241 }, (_, index) => ({ time: index * 250, value: index * .75 }));
    const zones = new IntensityZones('Speed');
    zones.zone5LowerLimit = 3;
    zones.zone1Duration = zones.zone2Duration = zones.zone3Duration = zones.zone4Duration = zones.zone5Duration = 0;
    activity.intensityZones.push(zones);
    activity.addLap(new Lap(new Date(3000), new Date(53000), 1, LapTypes.Manual));
    activity.addStreams([
      Stream.fromSamples('Distance', rows), Stream.fromSamples('Altitude', rows.map(row => ({ time: row.time, value: 120 + 4 * Math.sin(row.time / 4500) }))),
      Stream.fromSamples('Speed', rows.map(row => ({ time: row.time, value: 3 + .25 * Math.cos(row.time / 7000) }))), new Stream('Heart Rate', Array(61).fill(100))
    ]);

    if (legacy) activity.addStreams(profiles.map((type, index) => new Stream(type, Array(61).fill(index === 2 ? 6 : 12))));
    else if (suppliedSmooth) activity.addStream(new Stream('Grade Smooth', Array(61).fill(12)));

    activity.recalculate();

    return activity;
  };

  const earlier = create(true), fresh = create(false), wire = earlier.toJSON();
  wire.recording!.calculationState!.generatedStreams.push(...profiles);

  const reopenEarlier = (includeTypes?: string[]) => {
    const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(wire)), includeTypes ? new ActivityParsingOptions({ streams: { includeTypes } }) : undefined);

    if (!(restored instanceof Activity)) throw new Error('Expected native activity');

    return restored;
  };

  const restored = reopenEarlier();
  const selected = reopenEarlier([...profiles, 'Distance', 'Speed']);
  const unrelated = reopenEarlier();
  const independent = reopenEarlier();
  const originals = inputs.map(type => samples(restored, type));
  const earlierProfiles = profiles.map(type => grade(restored, type));
  const suppliedProfiles = profiles.map(type => grade(earlier, type));

  restored.recalculate();
  expect(profiles.map(type => grade(restored, type))).toEqual(profiles.map(type => grade(fresh, type)));
  expect(inputs.map(type => samples(restored, type))).toEqual(originals);

  for (const [result, expected] of [[restored, fresh], [restored.getLaps()[0], fresh.getLaps()[0]]]) {
    expect(fields.map(type => result.getStat(type)?.getValue())).toEqual(fields.map(type => expected.getStat(type)?.getValue()));
  }

  expect(restored.getStat(DataTrainingStressScore.type)?.getValue()).toBe(fresh.getStat(DataTrainingStressScore.type)?.getValue());
  expect(restored.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(TrainingStressScoreMethod.PACE);
  const settled = restored.toJSON();
  restored.recalculate();
  expect(restored.toJSON()).toEqual(settled);
  expect(reopen(restored).toJSON()).toEqual(settled);

  selected.recalculate();
  unrelated.editAndRecalculate(() => unrelated.replaceStreamData('Heart Rate', Array(61).fill(110)));
  earlier.recalculate();
  expect(profiles.map(type => grade(selected, type))).toEqual(earlierProfiles);
  expect(profiles.map(type => grade(unrelated, type))).toEqual(earlierProfiles);
  expect(profiles.map(type => grade(earlier, type))).toEqual(suppliedProfiles);

  independent.addStat(new DataGradeAdjustedSpeedMax(42));
  independent.addStat(new DataTrainingStressScore(12));
  independent.addStat(new DataTrainingStressScoreMethod(TrainingStressScoreMethod.IMPORTED));
  independent.recalculate();
  expect(independent.getStat(DataGradeAdjustedSpeedMax.type)?.getValue()).toBe(42);
  expect(independent.getStat(DataTrainingStressScore.type)?.getValue()).toBe(12);
  expect(independent.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(TrainingStressScoreMethod.IMPORTED);

  const supplied = JSON.parse(JSON.stringify(wire));
  supplied.recording.calculationState.generatedStreams = supplied.recording.calculationState.generatedStreams.filter((type: string) => type !== 'Grade Smooth');
  const suppliedRestored = EventImporterJSON.getActivityFromJSON(supplied);

  if (!(suppliedRestored instanceof Activity)) throw new Error('Expected native activity');

  const suppliedOriginal = grade(suppliedRestored, 'Grade Smooth');
  suppliedRestored.recalculate();
  const freshSupplied = create(false, true);

  expect(grade(suppliedRestored, 'Grade Smooth')).toEqual(suppliedOriginal);
  expect(grade(suppliedRestored, 'Grade Adjusted Speed')).toEqual(grade(freshSupplied, 'Grade Adjusted Speed'));

  const suppliedSelected = EventImporterJSON.getActivityFromJSON(supplied, new ActivityParsingOptions({ streams: { includeTypes: [...inputs, ...profiles] } }));

  if (!(suppliedSelected instanceof Activity)) throw new Error('Expected native activity');

  suppliedSelected.recalculate();
  expect(grade(suppliedSelected, 'Grade Smooth')).toEqual(suppliedOriginal);
  expect(grade(suppliedSelected, 'Grade Adjusted Speed')).toEqual(grade(freshSupplied, 'Grade Adjusted Speed'));
});

it.each([
  { values: [], expected: [] },
  { values: [100], expected: [100] },
  { values: [100, 102], expected: [100, 101] },
  { values: [100, 101, 102], expected: [100, 100.5, 101.25] },
  { values: [102, 101, 100], expected: [102, 101.5, 100.75] },
  { values: [0, 1, 2], expected: [0, .5, 1.25] },
  { values: [100, 102, 100, 103], expected: [100, 100, 101, 102] }
])('preserves actual section heights at the median edges ($values)', ({ values, expected }) => {
  const original = values.slice();
  expect(smoothTerrainAltitude(values)).toEqual(expected);
  expect(values).toEqual(original);
});

it('matches the original three-point altitude filter across orderings, ties and overlapping windows', () => {
  const heights = [-Number.MAX_VALUE, -1.125, -0, 0, 1.125, Number.MAX_VALUE];

  for (const left of heights) {
    for (const center of heights) {
      for (const right of heights) {
        const values = [left, center, right, center, left];
        const expected = medianFilter(values, 3);
        expected[0] = left;
        expected[4] = left;

        expect(smoothTerrainAltitude(values)).toEqual(LowPassFilter.smooth(expected));
        expect(values).toEqual([left, center, right, center, left]);
      }
    }
  }
});

it('filters the final height before a pause and the initial height after restart from the actual observations', () => {
  const leg = make(6, true), distance = counter(6);
  const altitude = [100, 101, 102, 500, 102, 101, 100];
  leg.addStream(Stream.fromSamples('Distance', distance));
  leg.addStream(Stream.fromSamples('Altitude', distance.map((row, index) => ({ time: row.time, value: altitude[index] }))));
  leg.setAllEvents([new DataStopEvent(2), new DataStartEvent(4)]);
  const originals = samples(leg, 'Altitude');
  generate(leg);

  for (const result of [leg, reopen(leg), leg.clone()]) {
    expect(grade(result).map(row => row.slice(0, 2))).toEqual([[0, 20.8], [1000, 25], [4000, -20.8], [5000, -25]]);
    expect(samples(result, 'Altitude')).toEqual(originals);
  }
});

it.each(['pause', 'reset', 'invalid'])('filters legacy altitude only within each eligible paired section (%s)', kind => {
  const distance = kind === 'pause' ? [0, 3, 6, 9, 12, 15, 18] : kind === 'reset' ? [0, 3, 6, 0, 3, 6] : [0, 3, 6, 9, 12, 15, 18];
  const opening = [100, 101, 102], closing = [102, 101, 100];

  const makeLegacy = (middle: number) => {
    const leg = make(distance.length - 1, true);
    const altitude = kind === 'reset' ? [...opening, ...closing] : [...opening, middle, ...closing];
    leg.addStream(new Stream('Distance', distance.slice()));
    leg.addStream(new Stream('Altitude', altitude));

    if (kind === 'pause') leg.setAllEvents([new DataStopEvent(2), new DataStartEvent(4)]);
    generate(leg);

    return { leg, altitude };
  };

  const expected = [...[20.8, 25, null], ...(kind === 'reset' ? [] : [null]), ...[-20.8, -25, null]];

  for (const noise of kind === 'pause' ? [0, 500] : kind === 'invalid' ? [NaN] : [0]) {
    const { leg, altitude } = makeLegacy(noise);
    const versions: Activity[] = [leg, reopen(leg), leg.clone()];

    if (kind !== 'invalid') {
      const legacy = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(leg.toJSON({ format: 'legacy' }))));

      if (!(legacy instanceof Activity)) throw new Error('Expected legacy activity');
      versions.push(legacy);
      const selected = reopen(leg, ['Distance', 'Altitude Smooth']);
      selected.recalculate();
      expect(selected.getStreamData('Grade')).toEqual(expected);
    }

    for (const result of versions) {
      expect(result.getStreamData('Grade')).toEqual(expected);
      expect(recordedGrid(result.getStream('Altitude'))).toEqual(altitude);
      expect(result.getStreamData('Distance')).toEqual(distance);
    }
  }
});

it('uses supplied legacy smoothed heights without applying activity altitude filtering again', () => {
  const leg = make(6, true), heights = [100, 101, 102, 500, 102, 101, 100];
  leg.addStream(new Stream('Distance', [0, 3, 6, 9, 12, 15, 18]));
  leg.addStream(new Stream('Altitude', heights.map(height => height + 10)));
  leg.addStream(new Stream('Altitude Smooth', heights));
  leg.setAllEvents([new DataStopEvent(2), new DataStartEvent(4)]);
  generate(leg);
  expect(leg.getStreamData('Grade')).toEqual([33.3, 33.3, null, null, -33.3, -33.3, null]);
  expect(reopen(leg).getStreamData('Altitude Smooth')).toEqual(heights);
});

it('selects actual nearest paired terrain rows, preferring exact distance matches on a tie', () => {
  const activity = make(4);
  const times = [0, 1125, 2125, 4000];

  const rows = [...times.map(time => ({ time, value: 100 + time * .0003 })), { time: 875, value: 900 }, { time: 1875, value: -90 }]
    .sort((left, right) => left.time - right.time);

  activity.addStream(Stream.fromSamples('Distance', times.map(time => ({ time, value: time * .003 }))));
  activity.addStream(Stream.fromSamples('Altitude', rows));
  const originals = samples(activity, 'Altitude');

  generate(activity);
  const expected = [[0, 10, 1125, 'starting', 'calculated'], [1125, 10, 1000, 'starting', 'calculated'], [2125, 10, 1875, 'starting', 'calculated']];

  for (const result of [activity, reopen(activity)]) {
    expect(grade(result)).toEqual(expected);
    expect(samples(result, 'Altitude')).toEqual(originals);
  }
});

it.each(['altitude', 'distance', 'pause'])('resets the terrain look-ahead across a %s interruption', kind => {
  const activity = make(7);
  const distance = counter(7), altitude = counter(7).map(({ time }, index) => ({ time, value: index < 3 ? 100 + index * .3 : 200 - index * .6 }));

  if (kind === 'altitude') altitude[3].value = NaN;

  if (kind === 'distance') distance[3].value = NaN;

  if (kind === 'pause') {
    activity.addEvent(new DataStopEvent(2.5));
    activity.addEvent(new DataStartEvent(3.5));
  }

  activity.addStream(Stream.fromSamples('Distance', distance));
  activity.addStream(Stream.fromSamples('Altitude', altitude));
  generate(activity);
  const expected = [[0, 10], [1000, 10], [4000, -20], [5000, -20], [6000, -20]];

  for (const result of [activity, reopen(activity)]) {
    expect(grade(result).map(row => row.slice(0, 2))).toEqual(expected);
    expect(grade(result, 'Grade Smooth').map(row => row.slice(0, 2))).toEqual(expected);
  }
});

it('uses verified acquisition positions without changing the displayed clock', () => {
  const exact = make(8), coarse = make(8);
  const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 4 } };
  const rows = Array.from({ length: 33 }, (_, index) => ({ time: index * 250, value: 150 + Math.sin(index / 8) }));

  for (const activity of [exact, coarse]) {
    activity.addStream(Stream.fromSamples('Distance', counter(8)));
    activity.addStream(Stream.fromSamples('Altitude', activity === exact ? rows : rows.map((row, index) => ({ ...row,
      time: Math.round(row.time / 1000) * 1000, evidence: { acquisitionPosition: index } })), activity === exact ? undefined : timing));
    generate(activity);
  }

  expect(grade(coarse)).toEqual(grade(exact));
  expect(samples(reopen(coarse), 'Altitude').map(row => row.time)).toEqual(rows.map(row => Math.round(row.time / 1000) * 1000));
});

it('regenerates cropped terrain from retained native altitude, including a selected smoothing clone', () => {
  const full = make(12, true);
  full.addStream(Stream.fromSamples('Distance', counter(12)));
  full.addStream(Stream.fromSamples('Altitude', heights(12)));
  generate(full);
  const selected = reopen(full, ['Distance', 'Altitude Smooth', 'Grade', 'Grade Smooth']);
  const fresh = make(8, true);
  fresh.addStream(Stream.fromSamples('Distance', counter(12).slice(2, 11).map(row => ({ ...row, time: row.time - 2000 }))));
  fresh.addStream(Stream.fromSamples('Altitude', heights(12).slice(2, 11).map(row => ({ ...row, time: row.time - 2000 }))));
  generate(fresh);

  expect(samples(selected, 'Altitude Smooth').map(row => row.value)).toEqual(samples(full, 'Altitude').map(row => row.value));

  for (const result of [full, selected]) {
    result.cropPrecise({ start: 2000, end: 10000 });
    expect(grade(result)).toEqual(grade(fresh));
    expect(grade(reopen(result), 'Grade Smooth')).toEqual(grade(fresh, 'Grade Smooth'));
  }
});

it('keeps independently supplied smooth altitude and grade authoritative', () => {
  const activity = make(8, true);
  activity.addStream(Stream.fromSamples('Distance', counter(8)));
  activity.addStream(Stream.fromSamples('Altitude', heights(8)));
  activity.addStream(Stream.fromSamples('Altitude Smooth', counter(8).map(row => ({ time: row.time, value: row.value / 10 }))));
  activity.addStream(Stream.fromSamples('Grade Smooth', [{ time: 2000, value: -7 }]));
  activity.addStream(Stream.fromSamples('Grade Adjusted Speed', [{ time: 4000, value: 9 }]));
  generate(activity);
  expect(grade(activity).map(row => row[1])).toEqual(Array(8).fill(10));

  const supplied = Stream.fromSamples('Grade', [{ time: 2000, value: 17 }, { time: 4000, value: 42 }]);
  activity.editAndRecalculate(() => {
    activity.removeStream('Grade');
    activity.addStream(supplied);
  });
  activity.cropPrecise({ start: 1000, end: 7000 });
  const reopened = reopen(activity);

  expect(samples(reopened, 'Grade').map(row => [row.time, row.value])).toEqual([[1000, 17], [3000, 42]]);
  expect(samples(reopened, 'Grade Smooth').map(row => [row.time, row.value])).toEqual([[1000, -7]]);
  expect(samples(reopened, 'Grade Adjusted Speed').map(row => [row.time, row.value])).toEqual([[3000, 9]]);
});

it('uses the receiving clock and timer on a fractional partial transfer', () => {
  const source = make(8, true);
  source.addStream(Stream.fromSamples('Distance', counter(8)));
  source.addStream(Stream.fromSamples('Altitude', heights(8)));
  generate(source);
  const target = make(12, true), fresh = make(12, true);

  for (const activity of [target, fresh]) {
    activity.addEvent(new DataStopEvent(4));
    activity.addEvent(new DataStartEvent(5));
  }

  target.transferStreamsFrom(reopen(source), { alignment: { offsetMs: 2000.125 } });
  fresh.addStream(Stream.fromSamples('Distance', counter(8).map(row => ({ ...row, time: row.time + 2000.125 }))));
  fresh.addStream(Stream.fromSamples('Altitude', heights(8).map(row => ({ ...row, time: row.time + 2000.125 }))));
  generate(fresh);
  expect(grade(reopen(target))).toEqual(grade(fresh));
});

it('rejects an affected retained terrain edit when an original source is unavailable', () => {
  const source = make(8, true);
  source.addStream(Stream.fromSamples('Distance', counter(8)));
  source.addStream(Stream.fromSamples('Altitude', heights(8)));
  generate(source);
  const selected = reopen(source, ['Grade', 'Distance']);
  const before = selected.toJSON();

  expect(() => selected.editAndRecalculate(() => {
    selected.addEvent(new DataStopEvent(2));
    selected.addEvent(new DataStartEvent(3));
  })).toThrow(/terrain support requires/);
  expect(selected.toJSON()).toEqual(before);
});

it('tests retained explicit altitude support against its original anchor after clock refinement', () => {
  const activity = make(6);
  const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 2 } };

  const rows = Array.from({ length: 12 }, (_, index) => ({ time: Math.round((index + 1) / 2) * 1000,
    value: 100 + (index + 1) * .15, evidence: { acquisitionPosition: index + 1, interval: { direction: 'ending' as const, durationMs: 500 } } }));

  activity.addStream(Stream.fromSamples('Distance', counter(6)));
  activity.addStream(Stream.fromSamples('Altitude', rows, timing));
  generate(activity);
  activity.cropPrecise({ start: 250, end: 5750 });

  const grades = grade(reopen(activity));

  expect(grades[0]).toEqual([250, 10, 500, 'starting', 'calculated']);
  expect(grades.every(row => row[1] === 10)).toBe(true);
  const last = grades[grades.length - 1];

  expect(Number(last[0]) + Number(last[2])).toBeLessThanOrEqual(5250);
});

it.each([false, true])('closes and restarts terrain at the same timer timestamp (altitude smoothing %s)', smooth => {
  const build = (start: number, end: number) => {
    const activity = make(end - start, smooth);
    const rows = counter(8).slice(start, end + 1);
    activity.addStream(Stream.fromSamples('Distance', rows.map(row => ({ time: row.time - start * 1000, value: row.value }))));
    activity.addStream(Stream.fromSamples('Altitude', rows.map(row => ({ time: row.time - start * 1000,
      value: 100 + .3 * Math.min(row.time / 1000, 6 - row.time / 1000) }))));

    return activity;
  };

  const closing = build(0, 3), opening = build(3, 8), together = build(0, 8);
  together.addEvent(new DataStopEvent(3));
  together.addEvent(new DataStartEvent(3));

  for (const activity of [closing, opening, together]) generate(activity);

  for (const type of ['Grade', 'Grade Smooth']) {
    const expected = [...grade(closing, type), ...grade(opening, type).map(([time, ...rest]) => [Number(time) + 3000, ...rest])];

    expect(grade(together, type)).toEqual(expected);
    expect(grade(reopen(together), type)).toEqual(expected);
  }
});

it.each(['Grade Smooth', 'Grade Adjusted Speed'])('rebuilds selected %s without requiring the omitted raw grade stream', type => {
  const source = make(12, true);
  const rawAltitude = heights(12), rawDistance = counter(12);
  const rawSpeed = rawDistance.map(row => ({ time: row.time, value: 3 }));
  source.addStream(Stream.fromSamples('Altitude', rawAltitude));
  source.addStream(Stream.fromSamples('Distance', rawDistance));
  source.addStream(Stream.fromSamples('Speed', rawSpeed));
  generate(source);
  const select = () => reopen(source, ['Altitude Smooth', 'Distance', 'Speed', type]);
  const crop = select();
  expect(crop.getAllStreams().some(stream => stream.type === 'Grade')).toBe(false);
  crop.cropPrecise({ start: 2000, end: 10000 });
  const fresh = make(8, true);

  for (const [name, rows] of [['Altitude', rawAltitude], ['Distance', rawDistance], ['Speed', rawSpeed]] as const) {
    fresh.addStream(Stream.fromSamples(name, rows.slice(2, 11).map(row => ({ time: row.time - 2000, value: row.value }))));
  }

  generate(fresh);
  expect(grade(reopen(crop), type)).toEqual(grade(fresh, type));
  const target = make(16, true), reference = make(16, true);

  for (const activity of [target, reference]) {
    activity.addEvent(new DataStopEvent(5));
    activity.addEvent(new DataStartEvent(7));
  }

  target.transferStreamsFrom(select(), { alignment: { offsetMs: 2000 } });

  for (const [name, rows] of [['Altitude', rawAltitude], ['Distance', rawDistance], ['Speed', rawSpeed]] as const) {
    reference.addStream(Stream.fromSamples(name, rows.map(row => ({ time: row.time + 2000, value: row.value }))));
  }

  generate(reference);
  expect(grade(reopen(target), type)).toEqual(grade(reference, type));
});

it.each([false, true])('preserves selected adjusted values with no usable replacement movement (supplied smooth retained %s)', retainSmooth => {
  const source = make(12, true);
  source.addStream(Stream.fromSamples('Distance', [{ time: 0, value: 100 }]));
  source.addStream(Stream.fromSamples('Altitude', heights(12)));
  source.addStream(Stream.fromSamples('Speed', counter(12).map(row => ({ time: row.time, value: 4 }))));
  source.addStream(Stream.fromSamples('Grade Smooth', counter(12).map(row => ({ time: row.time, value: 3.75 }))));
  generate(source);
  const types = ['Altitude', 'Distance', 'Grade Adjusted Speed'];

  if (retainSmooth) types.push('Grade Smooth');
  const original = grade(source, 'Grade Adjusted Speed');
  const retained = reopen(source, types);
  const first = make(20, true), second = make(30, true);
  first.transferStreamsFrom(retained, { alignment: { offsetMs: 2000 } });
  second.transferStreamsFrom(reopen(first), { alignment: { offsetMs: 3000 } });
  const values = (activity: Activity) => samples(activity, 'Grade Adjusted Speed').filter(row => row.validity === 'valid').map(row => [row.time, row.value]);
  const expected = original.filter(row => row[1] !== null).map(row => [Number(row[0]) + 5000, row[1]]);

  expect(values(reopen(second))).toEqual(expected);
  retained.cropPrecise({ start: 2000, end: 10000 });
  expect(values(reopen(retained))).toEqual(original.filter(row => row[1] !== null && Number(row[0]) >= 2000 && Number(row[0]) < 10000).map(row => [Number(row[0]) - 2000, row[1]]));
  expect(retained.getAllStreams().some(stream => stream.type === 'Speed')).toBe(false);
});

it.each(['counter', 'raw', 0.05, 0.1] as const)('preserves an inherited shared timer endpoint in %s movement through transfer and recrop', sourceType => {
  const source = make(6), target = make(10), onward = make(14);
  const rows = Array.from({ length: 25 }, (_, index) => ({ time: index * 250, value: index * .75 }));

  if (sourceType === 'counter') source.addStream(Stream.fromSamples('Distance', rows));
  else {
    source.parseOptions.streams.smooth.geographicSmoothing = sourceType;
    source.addStream(Stream.fromSamples('Latitude', rows.map(row => ({ time: row.time, value: 0 }))));
    source.addStream(Stream.fromSamples('Longitude', rows.map(row => ({ time: row.time, value: row.value * 180 / (Math.PI * 6378137) }))));
  }

  source.addStream(Stream.fromSamples('Altitude', rows.map(row => ({ time: row.time, value: 100 + .3 * Math.min(row.time / 1000, 6 - row.time / 1000) }))));
  source.addEvent(new DataStopEvent(3));
  source.addEvent(new DataStartEvent(3));
  generate(source);
  target.transferStreamsFrom(reopen(source), { alignment: { offsetMs: 2000.125 } });
  onward.transferStreamsFrom(reopen(target), { alignment: { offsetMs: 1000 } });
  const cropped = reopen(onward);
  cropped.cropPrecise({ start: 3000.125, end: 9000.125 });

  for (const [result, shift] of [[target, 2000.125], [onward, 3000.125], [cropped, 0]] as const) {
    const restored = reopen(result);

    expect(restored.getDistance()?.getValue()).toBeCloseTo(18, 5);
    expect(grade(restored)).toEqual(grade(source).map(([time, ...rest]) => [Number(time) + shift, ...rest]));
  }
});

it.each(['one', 'same-second', 'early-distance', 'early-altitude', 'complete'])('replaces selected adjustments only with paired terrain in the retained window (%s)', kind => {
  const source = make(12, true);
  const distance = kind === 'early-distance' ? counter(1) : counter(12);

  const altitude = kind === 'one' ? [{ time: 6000, value: 150 }] : kind === 'same-second' ? [{ time: 5850, value: 150 }, { time: 6100, value: 150 }] :
    counter(kind === 'early-altitude' ? 1 : 12).map(row => ({ time: row.time, value: 150 }));

  source.addStream(Stream.fromSamples('Distance', distance));
  source.addStream(Stream.fromSamples('Altitude', altitude));
  source.addStream(Stream.fromSamples('Speed', counter(12).map(row => ({ time: row.time, value: 4 }))));
  source.addStream(Stream.fromSamples('Grade Smooth', counter(12).map(row => ({ time: row.time, value: 3.75 }))));
  generate(source);
  const selected = reopen(source, ['Altitude', 'Distance', 'Speed', 'Grade Adjusted Speed']);
  const original = samples(selected, 'Grade Adjusted Speed').filter(row => row.validity === 'valid').map(row => [row.time, row.value]);
  const crop = reopen(selected), target = make(20, true), onward = make(28, true);
  const before = selected.toJSON();
  target.addEvent(new DataStopEvent(1));
  target.addEvent(new DataStartEvent(4));
  target.transferStreamsFrom(selected, { alignment: { offsetMs: 2000.125 } });
  onward.transferStreamsFrom(reopen(target), { alignment: { offsetMs: 3000 } });
  crop.cropPrecise({ start: 2000.125, end: 10000.125 });

  for (const [result, shift] of [[crop, -2000.125], [target, 2000.125], [onward, 5000.125]] as const) {
    const restored = reopen(result);

    const interior = kind === 'complete' ? samples(restored, 'Grade Adjusted Speed').filter(row => row.validity === 'valid' && row.time - shift >= 5000 && row.time - shift < 9000).map(row => row.value) :
      samples(restored, 'Grade Adjusted Speed').filter(row => row.validity === 'valid' && row.time - shift >= 5000 && row.time - shift < 9000).map(row => [row.time - shift, row.value]);

    if (kind === 'complete') {
      expect(interior.length).toBeGreaterThan(0);
      expect(interior.every(value => value === 4)).toBe(true);
    } else expect(interior).toEqual(original.filter(([time]) => Number(time) >= 5000 && Number(time) < 9000));
    expect(restored.hasStaleCalculations()).toBe(false);
  }

  expect(selected.toJSON()).toEqual(before);
});

it('retains existing adjusted evidence until replacement terrain is attached and rolls back an interrupted replacement', () => {
  const source = make(12, true);
  source.addStream(Stream.fromSamples('Altitude', [{ time: 6000, value: 150 }]));
  source.addStream(Stream.fromSamples('Distance', counter(12)));
  source.addStream(Stream.fromSamples('Speed', counter(12).map(row => ({ time: row.time, value: 4 }))));
  source.addStream(Stream.fromSamples('Grade Smooth', counter(12).map(row => ({ time: row.time, value: 3.75 }))));
  generate(source);
  const selected = reopen(source, ['Altitude', 'Distance', 'Speed', 'Grade Adjusted Speed']);
  selected.cropPrecise({ start: 2000, end: 10000 });
  const before = selected.toJSON();

  const replace = () => {
    if (selected.getAllStreams().some(stream => stream.type === 'Grade Smooth')) selected.removeStream('Grade Smooth');
    selected.addStream(Stream.fromSamples('Grade Smooth', counter(8).map(row => ({ time: row.time, value: 0 }))));
  };

  expect(() => selected.editAndRecalculate(() => {
    replace();
    throw new Error('interrupted replacement');
  })).toThrow('interrupted replacement');
  expect(selected.toJSON()).toEqual(before);
  selected.editAndRecalculate(replace);
  expect(samples(reopen(selected), 'Grade Adjusted Speed').filter(row => row.validity === 'valid').map(row => row.value)).toEqual(Array(8).fill(4));
  selected.editAndRecalculate(() => selected.removeStream('Grade Smooth'));
  const adjusted = selected.getAllStreams().find(stream => stream.type === 'Grade Adjusted Speed');

  expect(!adjusted || isNativeStream(adjusted) && !adjusted.getSamples().some(row => row.validity === 'valid')).toBe(true);
});

it.each([
  { type: ActivityTypes.Running, grade: false, gradeSmooth: true },
  { type: ActivityTypes.Running, grade: true, gradeSmooth: false },
  { type: ActivityTypes.Walking, grade: true, gradeSmooth: true }
])('preserves selected adjustments when the receiving activity cannot regenerate them (%j)', settings => {
  const source = make(8, true);
  source.addStream(Stream.fromSamples('Altitude', heights(8)));
  source.addStream(Stream.fromSamples('Distance', counter(8)));
  source.addStream(Stream.fromSamples('Speed', counter(8).map(row => ({ time: row.time, value: 4 }))));
  source.addStream(Stream.fromSamples('Grade Smooth', counter(8).map(row => ({ time: row.time, value: 3.75 }))));
  generate(source);
  const donor = reopen(source, ['Altitude', 'Distance', 'Speed', 'Grade Adjusted Speed']);

  const receiver = new Activity(new Date(0), new Date(12000), settings.type, new Creator('Test'), new ActivityParsingOptions({
    generateUnitStreams: false, streams: { smooth: { grade: settings.grade, gradeSmooth: settings.gradeSmooth } }
  }));

  receiver.transferStreamsFrom(donor, { alignment: { offsetMs: 2000.125 } });
  const expected = samples(donor, 'Grade Adjusted Speed').filter(row => row.validity === 'valid').map(row => [row.time + 2000.125, row.value]);

  expect(samples(reopen(receiver), 'Grade Adjusted Speed').filter(row => row.validity === 'valid').map(row => [row.time, row.value])).toEqual(expected);
});

it.each(['Altitude', 'Distance'])('uses a retained restart when the other terrain input is attached later (%s)', type => {
  const source = make(8, true), target = make(14, true), fresh = make(14, true);
  const other = type === 'Altitude' ? 'Distance' : 'Altitude';

  const rows = (name: string, shift: number) => counter(8).map(row => ({ time: row.time + shift,
    value: name === 'Distance' ? row.value : 100 + .3 * Math.min(row.time / 1000, 6 - row.time / 1000) }));

  source.addStream(Stream.fromSamples(type, rows(type, 0)));
  source.addEvent(new DataStopEvent(3));
  source.addEvent(new DataStartEvent(3));
  generate(source);
  target.transferStreamsFrom(reopen(source), { alignment: { offsetMs: 2000.125 } });
  target.editAndRecalculate(() => target.addStream(Stream.fromSamples(other, rows(other, 2000.125))));
  fresh.addStream(Stream.fromSamples(type, rows(type, 2000.125)));
  fresh.addStream(Stream.fromSamples(other, rows(other, 2000.125)));
  fresh.addEvent(new DataStopEvent(5.000125));
  fresh.addEvent(new DataStartEvent(5.000125));
  generate(fresh);
  expect(grade(reopen(target))).toEqual(grade(fresh));
  expect(grade(reopen(target), 'Grade Smooth')).toEqual(grade(fresh, 'Grade Smooth'));
});

it.each(['starting', 'ending'] as const)('calculates native adjusted-speed intersections and exact lap summaries from %s intervals', direction => {
  const activity = make(3);

  const intervals = (rows: number[][]) => rows.map(([start, end, value]) => ({ time: direction === 'starting' ? start : end, value,
    evidence: { interval: { direction, durationMs: end - start } } }));

  const speed = Stream.fromSamples('Speed', intervals([[0, 1000, 4], [1000, 1500, 0], [1500, 3000, 2]]));
  const smooth = Stream.fromSamples('Grade Smooth', intervals([[0, 750.25, 0], [750.25, 2000.125, 10], [2000.125, 3000, -5]]));
  activity.addStream(speed);
  activity.addStream(smooth);
  const lap = new Lap(new Date(0), new Date(1280), 1, LapTypes.Manual);
  setRowBoundsOnClock(0, recordingTimeline(activity), lap, { start: 0, end: 1280.125 });
  activity.addLap(lap);
  const original = [speed.getSamples(), smooth.getSamples()];
  const preparations = jest.spyOn(measurementTiming, 'nativeMeasurementTiming');

  try {
    generate(activity);
    expect(preparations.mock.calls.filter(([owner, stream]) => owner === activity && stream === speed)).toHaveLength(1);
    expect(preparations.mock.calls.filter(([owner, stream]) => owner === activity && stream === smooth)).toHaveLength(1);
  } finally {
    preparations.mockRestore();
  }

  const expected = [[0, 4, 750.25], [750.25, 5.88, 249.75], [1000, 0, 500], [1500, 2.94, 500.125], [2000.125, 1.8, 999.875]];
  const mean = expected.reduce((sum, [, value, duration]) => sum + value * duration, 0) / 3000;
  const lapMean = (4 * 750.25 + 5.88 * 249.75) / 1280.125;

  for (const result of [activity, reopen(activity)]) {
    expect(grade(result, 'Grade Adjusted Speed')).toEqual(expected.map(row => [...row, 'starting', 'calculated']));
    expect(result.getStat<number>('Average Grade Adjusted Speed')?.getValue()).toBeCloseTo(mean, 10);
    expect(result.getLaps()[0].getStat<number>('Average Grade Adjusted Speed')?.getValue()).toBeCloseTo(lapMean, 10);
    expect(result.getLaps()[0].getStat('Minimum Grade Adjusted Speed')?.getValue()).toBe(0);
    expect(result.getLaps()[0].getStat('Maximum Grade Adjusted Speed')?.getValue()).toBe(5.88);
    expect([samples(result, 'Speed'), samples(result, 'Grade Smooth')]).toEqual(original);
  }
});

it('reuses exact native adjustment support only on the same ordered active windows', () => {
  const activity = make(8);
  setRecordingTimeline(activity, { originFractionMs: 0, start: 0.375, end: 8000.375 });
  activity.setAllEvents([new DataStopEvent(2.000125), new DataStartEvent(2.000125), new DataStopEvent(4.00025), new DataStartEvent(5.000375)]);

  const speed = Stream.fromSamples('Speed', [
    { time: 0.375, value: 3, evidence: { interval: { direction: 'starting', durationMs: 1000 } } },
    { time: 1000.375, value: 4, evidence: { interval: { direction: 'starting', durationMs: 999.75 } } }, { time: 1000.375, value: null },
    { time: 2000.125, value: 0 }, { time: 3000.375, value: 6 }, { time: 4000.25, value: 7 },
    { time: 5000.375, value: 2 }, { time: 6000.375, value: 3 }, { time: 8000.375, value: 9 }
  ], { discontinuities: [{ start: 3000.375, end: 3500.125 }] });

  const smooth = Stream.fromSamples('Grade Smooth', [
    { time: 0.375, value: 0, evidence: { interval: { direction: 'starting', durationMs: 2000 } } },
    { time: 2000.375, value: 5, evidence: { interval: { direction: 'starting', durationMs: 2000 } } },
    { time: 5000.375, value: -5, evidence: { interval: { direction: 'starting', durationMs: 3000 } } }
  ]);

  activity.addStreams([speed, smooth]);
  const adjustment = nativeAdjustedSpeedFromGrade(activity, speed, smooth), prepared = adjustment.preparation;

  if (!prepared?.speed || !prepared.grade) throw new Error('Expected native adjustment input support');
  expect(adjustment.supported).toBe(true);
  activity.addStream(adjustment.stream);
  const active = activeRecordingSegments(activity);
  expect(active).toEqual([{ start: 0.375, end: 2000.125 }, { start: 2000.125, end: 4000.25 }, { start: 5000.375, end: 8000.375 }]);
  expect(active).not.toBe(prepared.active);
  const rate = nativeSpeedRecording(activity, active, speed, prepared);
  const terrain = nativeTerrainTimings(activity, { active, adjustmentPreparation: prepared });
  expect(rate?.timing).toBe(prepared.speed.timing);
  expect(rate).toEqual(nativeSpeedRecording(activity, active, speed));
  expect(terrain.get(smooth.type)).toBe(prepared.grade.timing);
  expect(terrain).toEqual(nativeTerrainTimings(activity, { active }));
  const suspended = nativeTerrainTimings(activity, { active, adjustedActive: [], adjustmentPreparation: prepared });
  expect(suspended.get(smooth.type)).toBe(prepared.grade.timing);
  expect(suspended.get(adjustment.stream.type)?.intervals).toEqual([]);

  const joined = [{ start: active[0].start, end: active[1].end }, active[2]];
  const shifted = [active[0], { ...active[1], start: active[1].start + 0.125 }, active[2]];

  for (const changed of [joined, shifted]) {
    const newRate = nativeSpeedRecording(activity, changed, speed, prepared);
    const newTerrain = nativeTerrainTimings(activity, { active: changed, adjustmentPreparation: prepared });
    expect(newRate?.timing).not.toBe(prepared.speed.timing);
    expect(newRate).toEqual(nativeSpeedRecording(activity, changed, speed));
    expect(newTerrain.get(smooth.type)).not.toBe(prepared.grade.timing);
    expect(newTerrain).toEqual(nativeTerrainTimings(activity, { active: changed }));
  }
});

it('independently prepares edited, replaced, legacy and differently owned adjustment inputs', () => {
  const activity = make(6), rows = counter(6).map(({ time }) => ({ time, value: 3 }));
  const speed = Stream.fromSamples('Speed', rows), smooth = Stream.fromSamples('Grade Smooth', rows);
  activity.addStreams([speed, smooth]);
  const prepared = nativeAdjustedSpeedFromGrade(activity, speed, smooth).preparation;

  if (!prepared?.speed || !prepared.grade) throw new Error('Expected native adjustment input support');
  const active = activeRecordingSegments(activity);
  const signedStart = [{ ...active[0], start: -0 }];
  expect(nativeSpeedRecording(activity, signedStart, speed, prepared)?.timing).not.toBe(prepared.speed.timing);
  expect(nativeSpeedRecording(make(6), active, speed, prepared)?.timing).not.toBe(prepared.speed.timing);

  smooth.updateSample(1, -7);
  const edited = nativeTerrainTimings(activity, { active, adjustmentPreparation: prepared });
  expect(edited.get(smooth.type)).not.toBe(prepared.grade.timing);
  expect(edited).toEqual(nativeTerrainTimings(activity, { active }));

  const replacement = Stream.fromSamples('Speed', rows.map(row => ({ ...row, value: 5 })));
  expect(replacement.getRecordingRevision()).toBe(prepared.speed.revision);
  activity.removeStream(speed);
  activity.addStream(replacement);
  const replaced = nativeSpeedRecording(activity, active, undefined, prepared);
  expect(replaced?.timing).not.toBe(prepared.speed.timing);
  expect(replaced).toEqual(nativeSpeedRecording(activity, active));
  expect(nativeAdjustedSpeedFromGrade(activity, new Stream('Speed', [3, 3]), smooth).preparation?.speed).toBeUndefined();
  expect(nativeAdjustedSpeedFromGrade(activity, replacement, Stream.fromSamples('Grade', rows)).preparation?.grade).toBeUndefined();
});

it('retains the original native adjustment timing when abnormal speed correction only reshapes display', () => {
  const activity = make(6), rows = counter(6).map(({ time }, index) => ({ time, value: index % 2 ? 20 : 1 }));
  const speed = Stream.fromSamples('Speed', rows, { sourceId: 'gpx:speed' });
  const smooth = Stream.fromSamples('Grade Smooth', rows.map(row => ({ ...row, value: 0 })));
  activity.parseOptions!.streams.fixAbnormal.speed = true;
  activity.addStreams([speed, smooth, Stream.fromSamples('Latitude', rows.map(row => ({ ...row, value: 1 }))),
    Stream.fromSamples('Longitude', rows.map(row => ({ ...row, value: 1 })))]);
  const prepared = nativeAdjustedSpeedFromGrade(activity, speed, smooth).preparation;

  if (!prepared?.speed) throw new Error('Expected native speed support');
  const display = speed.getData(), observations = speed.getSamples();
  ActivityUtilities.fixAbnormalStreamData(activity);
  expect(activity.getStream(speed.type)).toBe(speed);
  expect(speed.getData()).not.toEqual(display);
  expect(speed.getSamples()).toEqual(observations);
  expect(speed.getRecordingRevision()).toBe(prepared.speed.revision);
  const corrected = nativeSpeedRecording(activity, undefined, undefined, prepared);
  expect(corrected?.timing).toBe(prepared.speed.timing);
  expect(corrected).toEqual(nativeSpeedRecording(activity));
});

it('retains historic adjusted intervals when available speed and rebuilt grade only touch', () => {
  const source = make(14);
  source.addStream(Stream.fromSamples('Altitude', [{ time: 4000, value: 150 }, { time: 5000, value: 150 }]));
  source.addStream(Stream.fromSamples('Distance', counter(14)));
  const speed = counter(9).slice(5).map(row => ({ time: row.time, value: 4 }));
  source.addStream(Stream.fromSamples('Speed', speed));
  source.addStream(Stream.fromSamples('Grade Smooth', counter(14).map(row => ({ time: row.time, value: 3.75 }))));
  generate(source);
  const selected = reopen(source, ['Altitude', 'Distance', 'Speed', 'Grade Adjusted Speed']);
  const expected = grade(selected, 'Grade Adjusted Speed');
  const target = make(21);
  target.transferStreamsFrom(selected, { alignment: { offsetMs: 2000.125 } });
  selected.cropPrecise({ start: 1000.125, end: 13000.125 });

  expect(grade(reopen(target), 'Grade Adjusted Speed')).toEqual(expected.map(([time, ...rest]) => [Number(time) + 2000.125, ...rest]));
  expect(grade(reopen(selected), 'Grade Adjusted Speed')).toEqual(expected.map(([time, ...rest]) => [Number(time) - 1000.125, ...rest]));
});

it.each([3, 9, 59])('preserves the exact adjacent adjusted-speed endpoint on a transferred %s Hz clock', frequency => {
  const source = make(6), target = make(11);
  const timing = { timestampPrecisionMs: 1, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: frequency } };

  const rows = Array.from({ length: 6 * frequency }, (_, index) => ({ time: Math.round(index * 1000 / frequency), value: index === 1 ? 7 : 4,
    evidence: { acquisitionPosition: index } }));

  source.addStream(Stream.fromSamples('Speed', rows, timing));
  source.addStream(Stream.fromSamples('Grade Smooth', rows.map(row => ({ ...row, value: 0 })), timing));
  generate(source);
  const selected = reopen(source, ['Speed', 'Grade Adjusted Speed']);
  const boundary = (2000 * frequency + 2000) / frequency;

  for (const delta of [-0.001, 0, 0.001]) {
    const start = boundary + delta;
    const lap = new Lap(new Date(Math.floor(start)), new Date(6000), Math.round(delta * 1000) + 2, LapTypes.Manual);
    setRowBoundsOnClock(0, recordingTimeline(target), lap, { start, end: 6000 });
    target.addLap(lap);
  }

  target.transferStreamsFrom(selected, { alignment: { offsetMs: 2000 } });

  for (const result of [target, target.clone(), reopen(reopen(target))]) {
    expect(result.getLaps().map(lap => lap.getStat('Maximum Speed')?.getValue())).toEqual([7, 4, 4]);
    expect(result.getLaps().map(lap => lap.getStat('Maximum Grade Adjusted Speed')?.getValue())).toEqual([7, 4, 4]);
    expect(result.getLaps().map(lap => lap.getStat<number>('Minimum Grade Adjusted Pace')?.getValue())).toEqual([1000 / 7, 250, 250]);
  }
});

it.each([false, true])('refreshes timer-clipped adjusted summaries with retained input grade=%s and restores their support on undo', retainGrade => {
  const source = make(6), target = make(10);
  const rows = Array.from({ length: 6 }, (_, index) => ({ time: index * 1000, value: 4 }));
  source.addStream(Stream.fromSamples('Speed', rows));
  source.addStream(Stream.fromSamples('Grade Smooth', rows.map((row, index) => ({ ...row, value: index === 1 ? 10 : 0 }))));
  generate(source);
  const types = ['Speed', 'Grade Adjusted Speed'];

  if (retainGrade) types.push('Grade Smooth');
  target.transferStreamsFrom(reopen(source, types), { alignment: { offsetMs: 2000 } });
  const original = samples(target, 'Grade Adjusted Speed');
  const clock = [new DataStopEvent(3), new DataStartEvent(4)];
  const before = target.toJSON();
  const average = (activity: Activity) => activity.getStat<number>('Average Grade Adjusted Speed')?.getValue();
  const maximum = (activity: Activity) => activity.getStat<number>('Maximum Grade Adjusted Speed')?.getValue();

  expect(average(target)).toBeCloseTo((5 * 4 + 5.88) / 6, 10);
  expect(maximum(target)).toBe(5.88);
  expect(() => target.editAndRecalculate(() => {
    target.setAllEvents(clock);
    throw new Error('rollback');
  })).toThrow('rollback');
  expect(target.toJSON()).toEqual(before);
  target.editAndRecalculate(() => target.setAllEvents(clock));
  expect(average(target)).toBe(4);
  expect(maximum(target)).toBe(4);

  if (!retainGrade) expect(samples(target, 'Grade Adjusted Speed')).toEqual(original);
  const reopened = reopen(target);
  expect(average(reopened)).toBe(4);
  reopened.editAndRecalculate(() => reopened.setAllEvents([]));
  expect(average(reopened)).toBeCloseTo((5 * 4 + 5.88) / 6, 10);
  expect(maximum(reopened)).toBe(5.88);
  expect(samples(reopen(reopened), 'Grade Adjusted Speed')).toEqual(original);
});

it.each([false, true])('refreshes grade-adjusted results when grade changes and rate source is detached=%s', detached => {
  const source = make(6), rows = counter(6).map(({ time }, index) => ({ time, value: index * 4 }));
  source.addStream(Stream.fromSamples('Distance', rows));
  source.addStream(Stream.fromSamples('Grade Smooth', rows.map(row => ({ time: row.time, value: 10 }))));
  source.addLap(new Lap(new Date(0), new Date(6000), 1, LapTypes.Manual));
  generate(source);
  const activity = detached ? reopen(source, ['Speed', 'Grade Smooth', 'Grade Adjusted Speed']) : source;
  const originalSpeed = samples(activity, 'Speed');
  const smooth = activity.getStream('Grade Smooth');

  if (!isNativeStream(smooth)) throw new Error('Expected native grade stream');
  expect(activity.getStat('Maximum Grade Adjusted Speed')?.getValue()).toBe(5.88);
  activity.editAndRecalculate(() => smooth.replaceSamples!(smooth.getSamples().map(row => ({ ...row, value: 0 }))));

  for (const result of [activity, reopen(activity)]) {
    expect(samples(result, 'Speed')).toEqual(originalSpeed);
    expect(samples(result, 'Grade Adjusted Speed').every(row => row.value === 4)).toBe(true);
    expect(result.getStat('Maximum Grade Adjusted Speed')?.getValue()).toBe(4);
    expect(result.getLaps()[0].getStat('Maximum Grade Adjusted Speed')?.getValue()).toBe(4);
    expect(result.getStat('Minimum Grade Adjusted Pace')?.getValue()).toBe(250);
    expect(result.hasStaleCalculations()).toBe(false);
  }
});

it.each(['Distance', 'Latitude'])('keeps independently measured speed adjustments when an unrelated %s input changes and grade is detached', type => {
  const source = make(6), rows = counter(6).map(({ time }) => ({ time, value: 4 }));
  source.addStream(Stream.fromSamples('Speed', rows));
  source.addStream(Stream.fromSamples('Distance', counter(6)));
  source.addStream(Stream.fromSamples('Grade Smooth', rows.map(row => ({ time: row.time, value: 10 }))));
  source.addLap(new Lap(new Date(0), new Date(6000), 1, LapTypes.Manual));
  generate(source);
  const activity = reopen(source, ['Speed', 'Grade Adjusted Speed', 'Distance']);
  const adjustment = samples(activity, 'Grade Adjusted Speed');
  activity.editAndRecalculate(() => {
    if (type === 'Latitude') activity.addStream(Stream.fromSamples(type, rows.map(row => ({ time: row.time, value: 1 }))));
    else activity.getStream('Distance').updateSample!(samples(activity, 'Distance')[1].id, 104);
  });

  for (const result of [activity, reopen(activity)]) {
    expect(samples(result, 'Grade Adjusted Speed')).toEqual(adjustment);
    expect(result.getStat('Maximum Grade Adjusted Speed')?.getValue()).toBe(5.88);
    expect(result.getLaps()[0].getStat('Maximum Grade Adjusted Speed')?.getValue()).toBe(5.88);
    expect(result.hasStaleCalculations()).toBe(false);
  }
});

it('recalculates the comparison pace from measured speed while retaining supplied adjusted speed and statistics', () => {
  const activity = make(6), rows = counter(6).map(({ time }) => ({ time, value: 3 }));
  activity.addStream(Stream.fromSamples('Speed', rows));
  activity.addStream(Stream.fromSamples('Grade Adjusted Speed', rows.map(row => ({ ...row, value: 4 }))));
  activity.addStat(new DataGradeAdjustedPaceMin(191.125));
  const lap = new Lap(new Date(0), new Date(6000), 1, LapTypes.Manual);
  lap.addStat(new DataGradeAdjustedSpeedMax(5.125));
  activity.addLap(lap);
  generate(activity);
  const supplied = samples(activity, 'Grade Adjusted Speed');
  const speed = activity.getStream('Speed');

  if (!isNativeStream(speed)) throw new Error('Expected native speed');
  expect(activity.getStat('Average Grade Adjusted Pace')?.getValue()).toBe(250);
  activity.editAndRecalculate(() => speed.replaceSamples!(speed.getSamples().map(row => ({ ...row, value: 5 }))));

  for (const result of [activity, reopen(activity)]) {
    expect(samples(result, 'Grade Adjusted Speed')).toEqual(supplied);
    expect(result.getStat('Average Grade Adjusted Speed')?.getValue()).toBe(4);
    expect(result.getStat('Average Grade Adjusted Pace')?.getValue()).toBe(200);
    expect(result.getStat('Minimum Grade Adjusted Pace')?.getValue()).toBe(191.125);
    expect(result.getLaps()[0].getStat('Maximum Grade Adjusted Speed')?.getValue()).toBe(5.125);
    expect(result.getLaps()[0].getStat('Average Grade Adjusted Pace')?.getValue()).toBe(200);
  }
});

it.each(['Latitude', 'Distance'])('retains detached adjusted intervals when a pause and unrelated %s edit are batched', type => {
  const source = make(6), rows = counter(6).map(({ time }) => ({ time, value: 4 }));
  source.addStream(Stream.fromSamples('Speed', rows));
  source.addStream(Stream.fromSamples('Distance', counter(6)));
  source.addStream(Stream.fromSamples('Grade Smooth', rows.map((row, index) => ({ ...row, value: index === 1 ? 10 : 0 }))));
  generate(source);
  const batch = reopen(source, ['Speed', 'Grade Adjusted Speed', 'Distance']), sequential = batch.clone();

  const change = (activity: Activity) => {
    if (type === 'Latitude') activity.addStream(Stream.fromSamples(type, rows.map(row => ({ time: row.time, value: 1 }))));
    else activity.getStream('Distance').updateSample!(samples(activity, 'Distance')[1].id, 104);
  };

  const pause = (activity: Activity) => activity.setAllEvents([new DataStopEvent(3.25), new DataStartEvent(4.75)]);
  batch.editAndRecalculate(() => {
    change(batch);
    pause(batch);
  });
  sequential.editAndRecalculate(() => change(sequential));
  sequential.editAndRecalculate(() => pause(sequential));

  for (const result of [batch, reopen(batch)]) {
    expect(samples(result, 'Grade Adjusted Speed')).toEqual(samples(sequential, 'Grade Adjusted Speed'));
    expect(result.getStat('Maximum Grade Adjusted Speed')?.getValue()).toBe(5.88);
    expect(result.getStat('Average Grade Adjusted Speed')?.getValue()).toBe(sequential.getStat('Average Grade Adjusted Speed')?.getValue());
  }
});

it.each([1, 4])('rebuilds calculated speed and grade adjustments on the receiving clock at %s Hz', frequency => {
  const source = make(6), rows = Array.from({ length: 6 * frequency + 1 }, (_, index) => ({ time: index * 1000 / frequency, value: 3 * index / frequency }));
  source.addStream(Stream.fromSamples('Distance', rows));
  source.addStream(Stream.fromSamples('Grade Smooth', rows.map(row => ({ time: row.time, value: row.time >= 1000 && row.time < 2000 ? 10 : 0 }))));
  generate(source);
  const donor = source.toJSON(), early = make(11), late = make(11), fresh = make(11);
  const pause = (activity: Activity) => activity.setAllEvents([new DataStopEvent(3.250125), new DataStartEvent(4.750125)]);
  pause(early);
  early.transferStreamsFrom(source, { alignment: { offsetMs: 2000 } });
  late.transferStreamsFrom(source, { alignment: { offsetMs: 2000 } });
  late.editAndRecalculate(() => pause(late));
  pause(fresh);

  for (const type of ['Distance', 'Grade Smooth']) fresh.addStream(Stream.fromSamples(type, samples(source, type).map(row => ({ time: row.time + 2000, value: row.value }))));
  generate(fresh);
  expect(source.toJSON()).toEqual(donor);

  for (const result of [early, late, reopen(early), reopen(late)]) {
    expect(result.getStat('Moving time')?.getValue()).toBe(fresh.getStat('Moving time')?.getValue());
    expect(result.getStat('Maximum Grade Adjusted Speed')?.getValue()).toBe(fresh.getStat('Maximum Grade Adjusted Speed')?.getValue());
    expect(grade(result, 'Speed')).toEqual(grade(fresh, 'Speed'));
    expect(grade(result, 'Grade Adjusted Speed')).toEqual(grade(fresh, 'Grade Adjusted Speed'));
    expect(result.hasStaleCalculations()).toBe(false);
  }
});

it.each([true, false])('withholds calculated rate summaries without complete displacement and retains detached grade=%s', retainGrade => {
  const source = make(6), rows = counter(6).map(({ time }, index) => ({ time, value: index * 3 }));
  source.addStream(Stream.fromSamples('Distance', rows));
  source.addStream(Stream.fromSamples('Grade Smooth', rows.map(row => ({ time: row.time, value: 10 }))));
  generate(source);
  const types = ['Distance', 'Speed', 'Grade Adjusted Speed'];

  if (retainGrade) types.push('Grade Smooth');
  const leg = reopen(source, types), pre = make(11), post = make(11);
  const pause = (activity: Activity) => activity.setAllEvents([new DataStopEvent(2.125), new DataStartEvent(7.875)]);
  pause(pre);
  pre.transferStreamsFrom(leg, { alignment: { offsetMs: 2000 } });
  post.transferStreamsFrom(leg, { alignment: { offsetMs: 2000 } });
  post.editAndRecalculate(() => pause(post));

  for (const result of [pre, post, reopen(pre), reopen(post)]) {
    expect(result.hasStreamData('Speed')).toBe(false);
    expect(result.getStat('Moving time')).toBeUndefined();
    expect(result.getStat('Average Grade Adjusted Speed')).toBeUndefined();
    expect(result.getStat('Maximum Grade Adjusted Speed')).toBeUndefined();
    expect(result.hasStreamData('Grade Adjusted Speed')).toBe(!retainGrade);
    result.editAndRecalculate(() => result.setAllEvents([]));
    expect(result.getStat('Moving time')?.getValue()).toBe(6);
    expect(result.getStat('Maximum Grade Adjusted Speed')?.getValue()).toBe(4.41);
  }
});

it.each([4, 10])('reassesses original generated terrain when active fragments cannot form grade pairs at %s Hz', frequency => {
  const source = make(6), rows = Array.from({ length: 6 * frequency + 1 }, (_, index) => ({ time: index * 1000 / frequency, value: 3 * index / frequency }));
  source.addStream(Stream.fromSamples('Distance', rows));
  source.addStream(Stream.fromSamples('Altitude', rows.map(row => ({ time: row.time, value: 100 }))));
  generate(source);
  const early = make(11), late = make(11), fresh = make(11);
  const pause = (activity: Activity) => activity.setAllEvents([new DataStopEvent(2.250125), new DataStartEvent(7.749875)]);
  pause(early);
  early.transferStreamsFrom(source, { alignment: { offsetMs: 2000 } });
  late.transferStreamsFrom(source, { alignment: { offsetMs: 2000 } });
  late.editAndRecalculate(() => pause(late));
  pause(fresh);
  fresh.transferStreamsFrom(reopen(source, ['Distance', 'Altitude']), { alignment: { offsetMs: 2000 } });

  for (const result of [early, late, reopen(early), reopen(late)]) {
    expect(result.getStat('Moving time')?.getValue()).toBe(fresh.getStat('Moving time')?.getValue());
    expect(result.getStat('Maximum Grade Adjusted Speed')).toBeUndefined();
    expect(result.getStat('Average Grade Adjusted Speed')).toBeUndefined();
    expect(samples(result, 'Grade Smooth')).toEqual(samples(fresh, 'Grade Smooth'));
    result.editAndRecalculate(() => result.setAllEvents([]));
    expect(result.getStat('Maximum Grade Adjusted Speed')?.getValue()).toBe(3);
    result.editAndRecalculate(() => pause(result));
    expect(result.getStat('Maximum Grade Adjusted Speed')).toBeUndefined();
  }
});


it.each([undefined, 0, 10])('reconciles omitted adjustment grade by its actual source after an alternate terrain calculation (%s)', supplied => {
  const source = make(6), rows = Array.from({ length: 25 }, (_, index) => ({ time: index * 250, value: index * .75 }));
  source.addStream(Stream.fromSamples('Distance', rows));
  source.addStream(Stream.fromSamples('Altitude', rows.map(row => ({ time: row.time, value: 100 }))));

  if (supplied !== undefined) source.addStream(Stream.fromSamples('Grade Smooth', rows.map(row => ({ time: row.time, value: supplied }))));
  generate(source);
  const expectedSource = supplied === undefined ? 'terrain' : 'supplied';
  const selected = reopen(source, ['Distance', 'Altitude', 'Speed', 'Grade Adjusted Speed']);
  expect(selected.toJSON().recording?.calculationState?.gradeAdjustmentSource).toBe(expectedSource);

  const alternate = new Activity(new Date(0), new Date(8000), ActivityTypes.Walking, new Creator('Test'), new ActivityParsingOptions({
    generateUnitStreams: false, streams: { smooth: { altitudeSmooth: false, grade: true, gradeSmooth: true } }
  }));

  alternate.transferStreamsFrom(selected, { alignment: { offsetMs: 1000 } });
  expect(samples(alternate, 'Grade Smooth').every(sample => sample.value === 0)).toBe(true);
  expect(alternate.toJSON().recording?.calculationState?.gradeAdjustmentSource).toBe(expectedSource);

  for (const donor of [selected, reopen(alternate), alternate.clone()]) {
    const target = make(11);
    target.setAllEvents([new DataStopEvent(2.25), new DataStartEvent(7.75)]);
    target.transferStreamsFrom(donor, { alignment: { offsetMs: donor === selected ? 2000 : 1000 } });

    for (const result of [target, reopen(target), target.clone()]) {
      const adjusted = samples(result, 'Grade Adjusted Speed');
      const expected = supplied === 10 ? 4.41 : 3;

      if (supplied === undefined) {
        expect(adjusted).toHaveLength(0);
        expect(result.getStat('Average Grade Adjusted Speed')).toBeUndefined();
      } else {
        expect(adjusted.length).toBeGreaterThan(0);
        expect(adjusted.every(row => row.value === expected)).toBe(true);
        expect(result.getStat('Average Grade Adjusted Speed')?.getValue()).toBe(expected);
      }

      expect(result.toJSON().recording?.calculationState?.gradeAdjustmentSource).toBe(expectedSource);
      expect(result.hasStaleCalculations()).toBe(false);
    }
  }

  if (supplied !== undefined) {
    const older = JSON.parse(JSON.stringify(alternate.toJSON()));
    delete older.recording.calculationState.gradeAdjustmentSource;
    const donor = EventImporterJSON.getActivityFromJSON(older);
    const target = make(11);
    target.setAllEvents([new DataStopEvent(2.25), new DataStartEvent(7.75)]);
    target.transferStreamsFrom(donor, { alignment: { offsetMs: 1000 } });
    expect(samples(reopen(target), 'Grade Adjusted Speed')).toHaveLength(24);
    expect(target.getStat('Average Grade Adjusted Speed')?.getValue()).toBe(supplied === 10 ? 4.41 : 3);
    expect(target.toJSON().recording?.calculationState?.gradeAdjustmentSource).toBeUndefined();
  }
});

it.each([false, true])('preserves omitted supplied terrain and its pace score during ordinary recalculation (earlier=%s)', earlier => {
  const source = make(90, true);
  const rows = Array.from({ length: 361 }, (_, index) => ({ time: index * 250, value: index * .75 }));
  const zones = new IntensityZones('Speed');
  zones.zone5LowerLimit = 3;
  zones.zone1Duration = zones.zone2Duration = zones.zone3Duration = zones.zone4Duration = zones.zone5Duration = 0;
  source.intensityZones.push(zones);
  source.addLap(new Lap(new Date(3000), new Date(83000), 1, LapTypes.Manual));
  source.addStreams([
    Stream.fromSamples('Distance', rows), Stream.fromSamples('Altitude', rows.map(row => ({ time: row.time, value: 100 }))),
    Stream.fromSamples('Speed', rows.map(row => ({ time: row.time, value: 3 }))),
    Stream.fromSamples('Grade Smooth', rows.map(row => ({ time: row.time, value: 9 }))), new Stream('Temperature', Array(91).fill(20))
  ]);
  source.recalculate();
  const recording = source.toJSON();

  if (earlier) delete recording.recording!.calculationState!.gradeAdjustmentSource;
  const fields = ['Average Grade Adjusted Speed', 'Minimum Grade Adjusted Speed', 'Maximum Grade Adjusted Speed', 'Average Grade Adjusted Pace'];
  const summaries = (activity: Activity) => [activity, ...activity.getLaps()].map(row => fields.map(type => row.getStat(type)?.getValue()));
  const score = source.getStat(DataTrainingStressScore.type)?.getValue();
  const base = ['Distance', 'Altitude', 'Speed', 'Temperature'];
  expect(source.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(TrainingStressScoreMethod.PACE);

  for (const retained of [base, [...base, 'Grade'], [...base, 'Grade Adjusted Speed'], [...base, 'Grade', 'Grade Adjusted Speed']]) {
    const selected = EventImporterJSON.getActivityFromJSON(recording, new ActivityParsingOptions({ streams: { includeTypes: retained } }));

    if (!(selected instanceof Activity)) throw new Error('Expected native activity');
    const expected = summaries(selected), original = base.slice(0, 3).map(type => samples(selected, type));
    const adjusted = selected.hasStreamData('Grade Adjusted Speed') ? samples(selected, 'Grade Adjusted Speed') : undefined;

    for (const activity of [selected, reopen(selected), selected.clone()]) {
      activity.editAndRecalculate(() => activity.replaceStreamData('Temperature', Array(91).fill(21)));
      activity.recalculate();
      expect(summaries(activity)).toEqual(expected);
      expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBe(score);
      expect(activity.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(TrainingStressScoreMethod.PACE);
      expect(base.slice(0, 3).map(type => samples(activity, type))).toEqual(original);
      expect(activity.hasStreamData('Grade Smooth')).toBe(false);
      expect(activity.hasStreamData('Grade Adjusted Speed') ? samples(activity, 'Grade Adjusted Speed') : undefined).toEqual(adjusted);
      expect(reopen(activity).toJSON()).toEqual(activity.toJSON());
      expect(activity.hasStaleCalculations()).toBe(false);
    }
  }
});

it('retains the proven earlier supplied grade during an unrelated pending source edit before selection', () => {
  const source = make(90, true);
  const rows = Array.from({ length: 361 }, (_, index) => ({ time: index * 250, value: index * .75 }));
  const zones = new IntensityZones('Speed');
  zones.zone5LowerLimit = 3;
  zones.zone1Duration = zones.zone2Duration = zones.zone3Duration = zones.zone4Duration = zones.zone5Duration = 0;
  source.intensityZones.push(zones);
  source.addStreams([
    Stream.fromSamples('Distance', rows), Stream.fromSamples('Altitude', rows.map(row => ({ time: row.time, value: 100 }))),
    Stream.fromSamples('Speed', rows.map(row => ({ time: row.time, value: 3 }))),
    Stream.fromSamples('Grade Smooth', rows.map(row => ({ time: row.time, value: 9 }))), new Stream('Temperature', Array(91).fill(20))
  ]);
  source.recalculate();
  const score = source.getStat(DataTrainingStressScore.type)?.getValue();
  const adjusted = samples(source, 'Grade Adjusted Speed');
  source.replaceStreamData('Temperature', Array(91).fill(21));
  const wire = source.toJSON();
  delete wire.recording!.calculationState!.gradeAdjustmentSource;
  // Earlier edit journals also listed derived pace summaries retired by the edit.
  delete wire.stats[DataGradeAdjustedPaceMin.type];
  wire.recording!.generatedStatTypes = wire.recording!.generatedStatTypes?.filter(type => type !== DataGradeAdjustedPaceMin.type);
  wire.recording!.calculationState!.changed.push(DataGradeAdjustedPaceMin.type);
  const options = new ActivityParsingOptions({ streams: { includeTypes: ['Distance', 'Altitude', 'Speed', 'Grade Adjusted Speed', 'Temperature'] } });
  const selected = EventImporterJSON.getActivityFromJSON(wire, options);

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  expect(selected.hasStaleCalculations()).toBe(true);
  expect(selected.toJSON().recording?.calculationState?.gradeAdjustmentSource).toBe('supplied');
  selected.recalculate();
  expect(samples(selected, 'Grade Adjusted Speed')).toEqual(adjusted);
  expect(selected.getStat(DataTrainingStressScore.type)?.getValue()).toBe(score);
  expect(selected.hasStreamData('Grade Smooth')).toBe(false);
  expect(reopen(selected).toJSON()).toEqual(selected.toJSON());

  const relevant = JSON.parse(JSON.stringify(wire));
  relevant.recording.calculationState.changed.push('Speed');
  expect(EventImporterJSON.getActivityFromJSON(relevant, options).toJSON().recording?.calculationState?.gradeAdjustmentSource).toBeUndefined();
});

it('validates grade adjustment source authority and retains a proven earlier independent grade before selection', () => {
  const source = make(4), rows = counter(4);
  source.addStream(Stream.fromSamples('Speed', rows.map(row => ({ time: row.time, value: 3 }))));
  source.addStream(Stream.fromSamples('Grade Smooth', rows.map(row => ({ time: row.time, value: 10 }))));
  generate(source);
  const wire = JSON.parse(JSON.stringify(source.toJSON()));
  expect(wire.recording.calculationState.gradeAdjustmentSource).toBe('supplied');
  expect(reopen(source, ['Speed']).toJSON().recording?.calculationState?.gradeAdjustmentSource).toBe('supplied');
  const invalid = JSON.parse(JSON.stringify(wire));
  invalid.recording.calculationState.gradeAdjustmentSource = 'another';
  expect(() => EventImporterJSON.getActivityFromJSON(invalid)).toThrow('Invalid native grade adjustment source');
  const impossibleTerrain = JSON.parse(JSON.stringify(wire));
  impossibleTerrain.recording.calculationState.gradeAdjustmentSource = 'terrain';

  for (const options of [undefined, ...[['Grade Adjusted Speed'], ['Grade Smooth'], ['Speed'], ['Heart Rate'], []].map(includeTypes => new ActivityParsingOptions({ streams: { includeTypes } }))]) {
    expect(() => EventImporterJSON.getActivityFromJSON(impossibleTerrain, options)).toThrow('Invalid native grade adjustment source');
  }

  const contradict = JSON.parse(JSON.stringify(wire));
  contradict.recording.calculationState.generatedStreams = contradict.recording.calculationState.generatedStreams.filter((type: string) => type !== 'Grade Adjusted Speed');
  expect(() => EventImporterJSON.getActivityFromJSON(contradict)).toThrow('Invalid native grade adjustment source');
  delete wire.recording.calculationState.gradeAdjustmentSource;
  const selected = EventImporterJSON.getActivityFromJSON(wire, new ActivityParsingOptions({ streams: { includeTypes: ['Speed', 'Grade Adjusted Speed'] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native Activity');
  const expected = samples(selected, 'Grade Adjusted Speed');
  selected.recalculate();
  expect(samples(reopen(selected), 'Grade Adjusted Speed')).toEqual(expected);
  expect(selected.toJSON().recording?.calculationState?.gradeAdjustmentSource).toBe('supplied');

  const detached = selected.toJSON();
  delete detached.recording!.calculationState!.gradeAdjustmentSource;
  const unresolved = EventImporterJSON.getActivityFromJSON(detached);
  expect(unresolved.toJSON().recording?.calculationState?.gradeAdjustmentSource).toBeUndefined();
});


it.each([
  { kind: 'end', offset: 0 }, { kind: 'gap', offset: 0 }, { kind: 'pause', offset: 0 },
  { kind: 'gap', offset: 1 }, { kind: 'pause', offset: 125 }
])('projects only an exact observed closing adjusted-speed point ($kind, offset=$offset)', ({ kind, offset }) => {
  const stop = 5, length = kind === 'end' ? stop : stop + 4;
  const leg = make(length), distance = counter(stop);
  leg.addStream(Stream.fromSamples('Distance', distance));
  leg.addStream(Stream.fromSamples('Altitude', distance.map(row => ({ time: row.time, value: 100 }))));
  leg.addStream(Stream.fromSamples('Speed', Array.from({ length: length + 1 }, (_, second) => ({
    time: second * 1000 + (second === stop ? offset : 0), value: second === stop ? 9 : 3
  }))));

  if (kind === 'pause') leg.setAllEvents([new DataStopEvent(stop), new DataStartEvent(stop + 2)]);
  generate(leg);

  for (const result of [leg, reopen(leg), leg.clone(), reopen(leg, ['Grade Adjusted Speed'])]) {
    const adjusted = result.getStream('Grade Adjusted Speed');
    expect(adjusted.getData()[stop]).toBe(offset === 0 ? 9 : null);
    expect(adjusted.getData().slice(stop + 1).every(value => value === null)).toBe(true);
    expect(recordedGrid(adjusted)[stop]).toBeNull();
    expect(samples(result, adjusted.type).every(row => row.time < stop * 1000 && row.origin === 'calculated')).toBe(true);
    expect(result.getStat('Average Grade Adjusted Speed')?.getValue()).toBe(3);
    expect(result.getStat(DataGradeAdjustedSpeedMax.type)?.getValue()).toBe(3);
  }
});


it.each([
  { readings: [0], expected: 0 }, { readings: [9, 0], expected: 0 },
  { readings: [9, null], expected: 9 }, { readings: [null, 9], expected: 9 },
  { readings: [9, NaN], expected: null }, { readings: [NaN, 9], expected: 9 },
  { readings: [-1], expected: null }, { readings: [null], expected: null }
])('resolves original closing point authority ($readings)', ({ readings, expected }) => {
  const stop = 5, speed = Array.from({ length: stop }, (_, second) => ({ time: second * 1000, value: 3 }));
  const grade = speed.map(({ time }) => ({ time, value: 0, evidence: { interval: { direction: 'starting' as const, durationMs: 1000 } } }));

  for (const paused of [false, true]) {
    const leg = make(paused ? stop + 4 : stop);
    leg.addStream(Stream.fromSamples('Speed', [...speed, ...readings.map(value => ({ time: stop * 1000, value }))]));
    leg.addStream(Stream.fromSamples('Grade Smooth', grade));

    if (paused) leg.setAllEvents([new DataStopEvent(stop), new DataStartEvent(stop + 2)]);
    generate(leg);

    for (const result of [leg, reopen(leg), leg.clone(), reopen(leg, ['Grade Adjusted Speed'])]) {
      const adjusted = result.getStream('Grade Adjusted Speed');
      expect(adjusted.getData()[stop]).toBe(expected);
      expect(recordedGrid(adjusted)[stop]).toBeNull();
      expect(samples(result, adjusted.type).every(row => row.time < stop * 1000)).toBe(true);
      expect(result.getStat('Average Grade Adjusted Speed')?.getValue()).toBe(3);
      expect(result.getStat(DataGradeAdjustedSpeedMax.type)?.getValue()).toBe(3);
    }
  }
});


it.each([0, 9])('retains the exact closing display through fractional alignment, selection and crop (%s m/s)', tail => {
  const leg = make(8), speed = Array.from({ length: 6 }, (_, index) => ({ time: index * 1000 + .375, value: index === 5 ? tail : 3 }));
  leg.parseOptions = new ActivityParsingOptions({ generateUnitStreams: true });
  leg.addStream(Stream.fromSamples('Speed', speed));
  leg.addStream(Stream.fromSamples('Grade Smooth', speed.slice(0, -1).map(({ time }) => ({ time, value: 0, evidence: { interval: { direction: 'starting' as const, durationMs: 1000 } } }))));
  leg.setAllEvents([new DataStopEvent(5.000375), new DataStartEvent(7)]);
  generate(leg);

  const speedType = 'Grade Adjusted Speed', paceType = 'Grade Adjusted Pace';

  const check = (result: Activity, time: number, expected: number) => {
    const stream = result.getStream(speedType), pace = result.getStream(paceType), index = Math.round(time / 1000);

    if (!isInternalStream(stream) || !isInternalStream(pace)) throw new Error('Expected native display');
    const wantedPace = expected === 0 ? Infinity : 1000 / expected;
    expect(stream.getClosingDisplayPoints()).toEqual([{ time, value: expected }]);
    expect(pace.getClosingDisplayPoints()).toEqual([{ time, value: wantedPace }]);
    expect(result.getStreamData(speedType)[index]).toBe(expected);
    expect(result.getStreamData(paceType)[index]).toBe(wantedPace);
    expect(recordedGrid(stream)[index]).toBeNull();
    expect(recordedGrid(pace)[index]).toBeNull();
    expect(stream.getSamples().some(sample => sample.time === time)).toBe(false);
    expect(pace.getSamples().some(sample => sample.time === time)).toBe(false);
    expect(result.getStat('Average Grade Adjusted Speed')?.getValue()).toBe(3);
    expect(stream.toJSON({ format: 'native' }).recording?.projection?.transform).toBeUndefined();
  };

  check(leg, 5000.375, tail);
  const selected = reopen(leg, [speedType, paceType]), receiver = make(10);
  receiver.transferStreamsFrom(selected, { alignment: { offsetMs: 499.75 } });
  check(receiver, 5500.125, tail);
  receiver.cropPrecise({ start: 1000.125, end: 8500 });

  for (const result of [receiver, receiver.clone(), reopen(receiver)]) check(result, 4500, tail);
  const source = leg.getStream('Speed');

  if (!isNativeStream(source)) throw new Error('Expected native speed');
  leg.editAndRecalculate(() => source.updateSample?.(5, 6));
  check(leg, 5000.375, 6);
});


it.each([2, 4, 10])('reprojects generated closing units from their retained %s Hz native base', hz => {
  const trail = (seconds: number) => new Activity(new Date(0), new Date(seconds * 1000), ActivityTypes.TrailRunning, new Creator('Test'),
    new ActivityParsingOptions({ generateUnitStreams: true }));

  const leg = trail(12), speedType = 'Grade Adjusted Speed', paceType = 'Grade Adjusted Pace';
  const milesType = 'Grade Adjusted Pace in minutes per mile', kmhType = 'Grade Adjusted Speed in kilometers per hour';
  leg.parseOptions = new ActivityParsingOptions({ generateUnitStreams: true });
  leg.addStream(Stream.fromSamples('Speed', Array.from({ length: 12 * hz + 1 }, (_, index) => ({ time: index * 1000 / hz, value: index === 12 * hz ? 9 : 3 }))));
  leg.addStream(Stream.fromSamples('Grade Smooth', Array.from({ length: 12 }, (_, index) => ({ time: index * 1000, value: 0,
    evidence: { interval: { direction: 'starting' as const, durationMs: 1000 } } }))));
  generate(leg);

  const detached = reopen(leg, [speedType, paceType, milesType, kmhType]);
  const target = trail(16);
  target.transferStreamsFrom(detached, { alignment: { offsetMs: 1500.125 } });
  const onward = trail(18);
  onward.transferStreamsFrom(reopen(target), { alignment: { offsetMs: 999.875 } });

  for (const [result, index] of [[target, 14], [target.clone(), 14], [reopen(target), 14], [onward, 15], [reopen(onward), 15]] as const) {
    expect(result.getStreamData(speedType)[index]).toBe(9);
    expect(result.getStreamData(paceType)[index]).toBe(1000 / 9);
    expect(result.getStreamData(milesType)[index]).toBe(1000 / 9 * 1.60934);
    expect(result.getStreamData(kmhType)[index]).toBe(9 * 3.6);
    expect(recordedGrid(result.getStream(paceType))[index]).toBeNull();
  }

  const supplied = leg.clone();
  supplied.editAndRecalculate(() => supplied.getStream(paceType).setData(Array(13).fill(777)));
  const independent = trail(16);
  independent.transferStreamsFrom(reopen(supplied, [speedType, paceType]), { alignment: { offsetMs: 1500.125 } });
  expect(independent.getStreamData(paceType)[14]).toBe(777);
  expect(independent.getStreamData(speedType)[14]).toBe(9);
});


it('validates and counts closing display points before selective native stream admission', () => {
  const leg = make(5), rows = Array.from({ length: 6 }, (_, index) => ({ time: index * 1000, value: index === 5 ? 9 : 3 }));
  leg.addStream(Stream.fromSamples('Speed', rows));
  leg.addStream(Stream.fromSamples('Grade Smooth', rows.slice(0, -1).map(({ time }) => ({ time, value: 0,
    evidence: { interval: { direction: 'starting' as const, durationMs: 1000 } } }))));
  generate(leg);
  const wire = JSON.parse(JSON.stringify(leg.toJSON()));
  const index = wire.streams.findIndex((stream: { type: string }) => stream.type === 'Grade Adjusted Speed');
  const less = JSON.parse(JSON.stringify(wire));
  expect(wire.streams[index].recording.projection.closingPoints).toEqual([{ time: 5000, value: 9 }]);
  delete less.streams[index].recording.projection.closingPoints;
  expect(validateNativeActivityJSON(wire) - validateNativeActivityJSON(less)).toBe(1);

  for (const invalid of [null, {}, new Array(1), [{ time: -1, value: 9 }], [{ time: 6000, value: 9 }], [{ time: 5000, value: '9' }],
    [{ time: 5000, value: 9 }, { time: 4999, value: 9 }]]) {
    const broken = JSON.parse(JSON.stringify(wire));
    broken.streams[index].recording.projection.closingPoints = invalid;

    for (const options of [undefined, new ActivityParsingOptions({ streams: { includeTypes: ['Speed'] } })]) {
      expect(() => EventImporterJSON.getActivityFromJSON(broken, options)).toThrow();
    }
  }
});


it.each([ActivityTypes.Walking, ActivityTypes.Cycling, ActivityTypes.Swimming])('replays retained generated units independently of the receiving sport (%s)', sport => {
  const leg = make(6), rows = Array.from({ length: 25 }, (_, index) => ({ time: index * 250, value: 2 + index % 5 }));
  leg.parseOptions = new ActivityParsingOptions({ generateUnitStreams: true });
  leg.addStream(Stream.fromSamples('Speed', rows));
  leg.addStream(Stream.fromSamples('Grade Smooth', rows.slice(0, -1).map(({ time }) => ({ time, value: 0,
    evidence: { interval: { direction: 'starting' as const, durationMs: 250 } } }))));
  generate(leg);

  const types = ['Speed', 'Pace', 'Grade Adjusted Speed', 'Grade Adjusted Pace', 'Grade Adjusted Pace in minutes per mile'];
  const source = reopen(leg, types), mid = new Activity(new Date(0), new Date(6000), sport, new Creator('Test'), new ActivityParsingOptions({ generateUnitStreams: false }));
  mid.transferStreamsFrom(source);
  const saved = mid.toJSON();
  expect(saved.recording?.rebuildStreams?.some(unit => unit.type === 'Grade Adjusted Pace')).toBe(true);
  const onward = make(10);
  onward.transferStreamsFrom(reopen(mid), { alignment: { offsetMs: 1500.125 } });

  for (const result of [mid, reopen(mid), onward, onward.clone(), reopen(onward)]) {
    for (const [speed, pace] of [['Speed', 'Pace'], ['Grade Adjusted Speed', 'Grade Adjusted Pace']]) {
      expect(result.getStreamData(pace)).toEqual(result.getStreamData(speed).map(value => value == null ? null : value === 0 ? Infinity : 1000 / value));
    }

    expect(result.getStreamData(types[4])).toEqual(result.getStreamData(types[3]).map(value => value == null ? null : value * 1.60934));
  }
});


it.each([ActivityTypes.Running, ActivityTypes.Cycling])('preserves the original per-mile conversion parent when measured speed and supplied pace coexist (%s)', sport => {
  const leg = new Activity(new Date(0), new Date(6000), sport, new Creator('Test'), new ActivityParsingOptions({ generateUnitStreams: true }));
  const rows = Array.from({ length: 25 }, (_, index) => ({ time: index * 250, value: index % 4 === 3 ? 5 : 4 }));
  const mile = 'Pace in minutes per mile';
  leg.addStream(Stream.fromSamples('Speed', rows));
  leg.addStream(Stream.fromSamples('Pace', rows.map(({ time }) => ({ time, value: 250 }))));
  generate(leg);

  // Both projections agree at the original seconds, but after a fractional
  // shift the speed and supplied pace no longer imply the same conversion.
  const original = leg.getStreamData(mile);
  expect(original).toEqual(Array(7).fill(250 * 1.60934));
  expect(reopen(leg, [mile]).getStreamData(mile)).toEqual(original);

  for (const source of [leg, reopen(leg)]) {
    const receiver = new Activity(new Date(0), new Date(9000), sport, new Creator('Test'), new ActivityParsingOptions({ generateUnitStreams: true }));
    receiver.transferStreamsFrom(source, { alignment: { offsetMs: 1500.125 } });

    for (const result of [receiver, receiver.clone(), reopen(receiver)]) {
      const basis = result.getStreamData(sport === ActivityTypes.Running ? 'Speed' : 'Pace');
      const expected = basis.map(value => value === null ? null : (sport === ActivityTypes.Running ? 1000 / value : value) * 1.60934);
      expect(result.getStreamData(mile)).toEqual(expected);
      expect(result.getStreamData('Pace').filter(value => value !== null)).toEqual(expect.arrayContaining([250]));
    }
  }
});


it.each([ActivityTypes.Running, ActivityTypes.Cycling])('retains the competing unit conversion parent through a different sport and native JSON (%s)', sport => {
  const create = (seconds: number, type: ActivityTypes) => new Activity(new Date(0), new Date(seconds * 1000), type,
    new Creator('Test'), new ActivityParsingOptions({ generateUnitStreams: true }));

  const leg = create(6, sport), mile = 'Pace in minutes per mile';
  const rows = Array.from({ length: 25 }, (_, index) => ({ time: index * 250, value: index % 4 === 3 ? 5 : 4 }));
  leg.addStream(Stream.fromSamples('Speed', rows));
  leg.addStream(Stream.fromSamples('Pace', rows.map(({ time }) => ({ time, value: 250 }))));
  generate(leg);

  const parent = sport === ActivityTypes.Running ? 'Speed' : 'Pace';
  const middle = create(6, sport === ActivityTypes.Running ? ActivityTypes.Cycling : ActivityTypes.Running);
  middle.transferStreamsFrom(leg);
  expect(middle.toJSON().recording?.unitConversionParents).toContainEqual({ type: mile, parent });
  const direct = create(10, sport);
  direct.transferStreamsFrom(leg, { alignment: { offsetMs: 1500.125 } });

  for (const result of [middle, middle.clone(), reopen(middle), reopen(middle, ['Speed', 'Pace', mile])]) {
    const receiver = create(10, sport);
    receiver.transferStreamsFrom(result, { alignment: { offsetMs: 1500.125 } });
    expect(receiver.getStreamData(mile)).toEqual(direct.getStreamData(mile));
    expect(reopen(receiver).getStreamData(mile)).toEqual(direct.getStreamData(mile));
  }

  const saved = middle.toJSON();
  const association = saved.recording!.unitConversionParents!.find(item => item.type === mile)!;
  association.parent = 'Heart Rate';
  expect(() => EventImporterJSON.getActivityFromJSON(saved, new ActivityParsingOptions({ streams: { includeTypes: ['Speed'] } }))).toThrow('Invalid native unit conversion parent');
  const detached = reopen(middle, [mile]);
  expect(detached.toJSON().recording?.unitConversionParents).toContainEqual({ type: mile, parent });
  const unit = detached.getStream(mile);

  if (!isInternalStream(unit)) throw new Error('Expected library unit stream');
  detached.editAndRecalculate(() => unit.setDataAtIndex(2, 777));
  expect(detached.toJSON().recording?.unitConversionParents?.some(item => item.type === mile) ?? false).toBe(false);
});


it('rejects a declared competing parent that cannot reproduce a retained unit, even during selective admission', () => {
  const leg = new Activity(new Date(0), new Date(6000), ActivityTypes.Cycling, new Creator('Test'), new ActivityParsingOptions({ generateUnitStreams: true }));
  const rows = Array.from({ length: 7 }, (_, index) => ({ time: index * 1000, value: 4 }));
  const mile = 'Pace in minutes per mile';
  leg.addStream(Stream.fromSamples('Speed', rows));
  leg.addStream(Stream.fromSamples('Pace', rows.map(({ time }) => ({ time, value: 350 }))));
  leg.addStream(Stream.fromSamples('Heart Rate', rows.map(({ time }) => ({ time, value: 120 }))));
  generate(leg);

  // An unrelated filter keeps the original unit recording in the envelope.
  leg.getStream('Heart Rate').useFilter({ filterData: values => values.slice() });
  const wire = leg.toJSON();
  expect(wire.recording?.unitConversionParents).toContainEqual({ type: mile, parent: 'Pace' });
  expect(Array.isArray(wire.streams) && wire.streams.some(stream => stream.type === mile)).toBe(true);
  wire.recording!.unitConversionParents!.find(item => item.type === mile)!.parent = 'Speed';

  for (const options of [undefined, new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } })]) {
    expect(() => EventImporterJSON.getActivityFromJSON(wire, options)).toThrow('Invalid native unit conversion parent');
  }
});


it.each([ActivityTypes.Running, ActivityTypes.Cycling])('saves a filtered fractional transfer without asserting an unsupported unit parent (%s)', sport => {
  const create = (seconds: number) => new Activity(new Date(0), new Date(seconds * 1000), sport, new Creator('Test'), new ActivityParsingOptions({ generateUnitStreams: true }));
  const donor = create(6), mile = 'Pace in minutes per mile';
  const rows = Array.from({ length: 25 }, (_, index) => ({ time: index * 250, value: 2 + index % 5 }));
  donor.addStream(Stream.fromSamples('Speed', rows));
  donor.addStream(Stream.fromSamples('Pace', rows.map(({ time }, index) => ({ time, value: 220 + index % 7 }))));
  donor.addStream(Stream.fromSamples('Heart Rate', rows.map(({ time }) => ({ time, value: 120 }))));
  generate(donor);

  const parent = donor.getStream(sport === ActivityTypes.Running ? 'Speed' : 'Pace');
  parent.useFilter({ filterData: values => values.map(value => value === null ? null : value + 1) });
  const receiver = create(10);
  receiver.transferStreamsFrom(donor, { alignment: { offsetMs: 1500.125 } });
  receiver.getStream('Heart Rate').useFilter({ filterData: values => values.map(value => value === null ? null : value + 1) });
  const original = recordedGrid(receiver.getStream(mile));
  const wire = receiver.toJSON();
  expect(wire.recording?.unitConversionParents?.some(item => item.type === mile) ?? false).toBe(false);

  for (const result of [reopen(receiver), reopen(receiver, [mile])]) expect(recordedGrid(result.getStream(mile))).toEqual(original);
});


it.each([ActivityTypes.Running, ActivityTypes.Cycling])('refreshes only the actual competing unit parent through a pending edit and sport change (%s)', sport => {
  const create = (type: ActivityTypes) => new Activity(new Date(0), new Date(6000), type,
    new Creator('Test'), new ActivityParsingOptions({ generateUnitStreams: true }));

  const donor = create(sport), mile = 'Pace in minutes per mile';
  const rows = Array.from({ length: 7 }, (_, index) => ({ id: index, time: index * 1000, value: 4 }));
  donor.addStream(Stream.fromSamples('Speed', rows));
  donor.addStream(Stream.fromSamples('Pace', rows.map(row => ({ ...row, value: 350 }))));
  generate(donor);

  const parent = sport === ActivityTypes.Running ? 'Speed' : 'Pace', other = parent === 'Speed' ? 'Pace' : 'Speed';
  const middle = create(sport === ActivityTypes.Running ? ActivityTypes.Cycling : ActivityTypes.Running);
  middle.transferStreamsFrom(donor);
  const independent = reopen(middle, [other, mile]);
  const original = independent.getStreamData(mile);
  const unrelated = independent.getStream(other);

  if (!isNativeStream(unrelated)) throw new Error('Expected native parent');
  independent.editAndRecalculate(() => unrelated.updateSample?.(3, other === 'Speed' ? 5 : 320));
  expect(independent.getStreamData(mile)).toEqual(original);

  const selected = reopen(middle, [parent, mile]), changed = selected.getStream(parent);

  if (!isNativeStream(changed)) throw new Error('Expected native parent');
  changed.updateSample?.(3, parent === 'Speed' ? 5 : 320);
  const pending = selected.toJSON();
  expect(pending.recording?.calculationState?.stale).toBe(true);
  expect(pending.recording?.unitConversionParents).toContainEqual({ type: mile, parent });
  const detached = reopen(selected, [mile]), before = detached.toJSON();
  expect(() => detached.recalculate()).toThrow('requires its original');
  expect(detached.toJSON()).toEqual(before);
  const reopened = reopen(selected);
  reopened.recalculate();
  expect(reopened.getStreamData(mile)[3]).toBe((parent === 'Speed' ? 200 : 320) * 1.60934);
  expect(reopen(reopened).getStreamData(mile)).toEqual(reopened.getStreamData(mile));

  const full = middle.clone(), fullParent = full.getStream(parent);

  if (!isNativeStream(fullParent)) throw new Error('Expected native parent');
  fullParent.updateSample?.(3, parent === 'Speed' ? 5 : 320);
  const competing = reopen(full, [other, mile]), pendingCompeting = competing.toJSON();
  expect(() => competing.recalculate()).toThrow('requires its original');
  expect(competing.toJSON()).toEqual(pendingCompeting);
  expect(() => competing.cropPrecise({ start: 1000, end: 5000 })).toThrow('requires its original');
  expect(competing.toJSON()).toEqual(pendingCompeting);

  for (const offset of [0, 1500.125]) {
    const receiver = new Activity(new Date(0), new Date(offset ? 9000 : 6000), middle.type, new Creator('Test'));
    receiver.addStream(Stream.fromSamples('Heart Rate', rows));
    generate(receiver);
    const prior = receiver.toJSON();
    expect(() => receiver.transferStreamsFrom(competing, { alignment: { offsetMs: offset } })).toThrow('requires its original');
    expect(receiver.toJSON()).toEqual(prior);
    expect(competing.toJSON()).toEqual(pendingCompeting);
  }

  const forged = full.toJSON();
  const association = forged.recording!.unitConversionParents!.find(item => item.type === mile)!;
  association.parent = other;
  expect(() => EventImporterJSON.getActivityFromJSON(forged)).toThrow('Invalid native unit conversion parent');
  expect(() => EventImporterJSON.getActivityFromJSON(forged, new ActivityParsingOptions({ streams: { includeTypes: [mile] } }))).toThrow('Invalid native unit conversion parent');
});


it.each([ActivityTypes.Running, ActivityTypes.Cycling])('rejects a contradictory pending parent when the original projections coincided (%s)', sport => {
  for (const [rate, pace] of [['Speed', 'Pace'], ['Grade Adjusted Speed', 'Grade Adjusted Pace']]) {
    const activity = new Activity(new Date(0), new Date(6000), sport, new Creator('Test'), new ActivityParsingOptions({ generateUnitStreams: true }));
    const mile = `${pace} in minutes per mile`;
    const rows = Array.from({ length: 7 }, (_, index) => ({ id: index, time: index * 1000, value: 4 }));
    activity.addStream(Stream.fromSamples(rate, rows));
    activity.addStream(Stream.fromSamples(pace, rows.map(row => ({ ...row, value: 250 }))));
    generate(activity);
    const parent = sport === ActivityTypes.Running ? rate : pace, other = parent === rate ? pace : rate;
    const edited = activity.getStream(parent);

    if (!isNativeStream(edited)) throw new Error('Expected native parent');
    edited.updateSample?.(3, parent === rate ? 5 : 320);
    const before = activity.toJSON();
    const valid = reopen(activity, [parent, mile]);
    valid.recalculate();
    expect(valid.getStreamData(mile)[3]).toBe((parent === rate ? 200 : 320) * 1.60934);
    const forged = activity.toJSON();
    forged.recording!.unitConversionParents!.find(item => item.type === mile)!.parent = other;
    expect(() => EventImporterJSON.getActivityFromJSON(forged)).toThrow('Invalid native unit conversion parent');
    expect(() => EventImporterJSON.getActivityFromJSON(forged,
      new ActivityParsingOptions({ streams: { includeTypes: [mile] } }))).toThrow('Invalid native unit conversion parent');
    expect(activity.toJSON()).toEqual(before);
  }
});


it.each([ActivityTypes.Running, ActivityTypes.Cycling])('saves regenerated units before recalculating the remaining summaries (%s)', sport => {
  for (const editInput of [false, true]) {
    const activity = new Activity(new Date(0), new Date(6000), sport, new Creator('Test'), new ActivityParsingOptions({ generateUnitStreams: true }));
    const mile = 'Pace in minutes per mile';
    const rows = Array.from({ length: 7 }, (_, index) => ({ id: index, time: index * 1000, value: 4 }));
    activity.addStream(Stream.fromSamples('Speed', rows));
    activity.addStream(Stream.fromSamples('Pace', rows.map(row => ({ ...row, value: 250 }))));
    activity.addStream(Stream.fromSamples('Heart Rate', rows.map(row => ({ ...row, value: 120 }))));
    generate(activity);
    activity.removeStream(mile);
    const edited = activity.getStream(editInput ? 'Speed' : 'Heart Rate');

    if (!isNativeStream(edited)) throw new Error('Expected native input');
    edited.updateSample?.(3, editInput ? 5 : 130);
    ActivityUtilities.generateMissingStreams(activity);
    const expected = activity.getStreamData(mile);
    const wire = activity.toJSON();
    expect(wire.recording?.calculationState?.stale).toBe(true);
    expect(wire.recording?.calculationState?.changed).toContain(edited.type);
    expect(wire.recording?.calculationState?.changed).not.toContain(mile);
    expect(wire.recording?.rebuildStreams?.some(item => item.type === mile)).toBe(true);

    // Earlier writers retained the removed unit's change marker even after
    // proving its new projection through their normal rebuilding instruction.
    wire.recording!.calculationState!.changed.push(mile);
    const legacy = EventImporterJSON.getActivityFromJSON(wire);

    if (!(legacy instanceof Activity)) throw new Error('Expected activity');
    expect(legacy.hasStaleCalculations()).toBe(true);
    expect(legacy.getStreamData(mile)).toEqual(expected);
    expect(legacy.toJSON().recording?.calculationState?.changed).not.toContain(mile);
    expect(legacy.toJSON().recording?.calculationState?.changed).toContain(edited.type);
    legacy.recalculate();
    expect(legacy.hasStaleCalculations()).toBe(false);
    expect(reopen(legacy).getStreamData(mile)).toEqual(expected);

    // Earlier native writers had no separate competing-parent declaration.
    // Their exact reconstruction still establishes a current unit.
    delete wire.recording!.unitConversionParents;
    const selected = EventImporterJSON.getActivityFromJSON(wire, new ActivityParsingOptions({ streams: { includeTypes: [mile] } }));
    const selectedWire = selected.toJSON();
    expect(selectedWire.recording?.calculationState?.changed).not.toContain(mile);
    const detached = EventImporterJSON.getActivityFromJSON(selectedWire);
    const beforeTransfer = detached.toJSON();
    expect(detached.getStreamData(mile)).toEqual(expected);
    const receiver = new Activity(new Date(0), new Date(6000), sport, new Creator('Test'));
    receiver.transferStreamsFrom(detached);
    expect(receiver.getStreamData(mile)).toEqual(expected);
    expect(reopen(receiver).getStreamData(mile)).toEqual(expected);
    expect(detached.toJSON()).toEqual(beforeTransfer);

    if (!editInput) {
      // A filter on an unrelated stream keeps the freshly regenerated unit
      // in the native envelope, with its own marker already resolved.
      activity.getStream('Heart Rate').useFilter({ filterData: values => values.slice() });
      const retained = activity.toJSON();
      expect(Array.isArray(retained.streams) && retained.streams.some(stream => stream.type === mile)).toBe(true);
      expect(retained.recording?.calculationState?.changed).not.toContain(mile);
      const reopened = EventImporterJSON.getActivityFromJSON(retained);
      expect(reopened.getStreamData(mile)).toEqual(expected);
      expect(reopened.toJSON().recording?.calculationState?.changed).not.toContain(mile);
    }
  }
});
