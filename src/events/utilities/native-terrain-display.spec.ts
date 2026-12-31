import { Activity } from '../../activities/activity';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { ActivityTypes } from '../../activities/activity.types';
import { Creator } from '../../creators/creator';
import { Stream } from '../../streams/stream';
import type { NativeSampleInput } from '../../streams/native-stream';
import { DataStartEvent } from '../../data/data.start-event';
import { DataStopEvent } from '../../data/data.stop-event';
import { DataDuration } from '../../data/data.duration';
import { DataDistance } from '../../data/data.distance';
import { DataMovingTime } from '../../data/data.moving-time';
import { DataTimerTime } from '../../data/data.timer-time';
import { DataTrainingStressScore } from '../../data/data.training-stress-score';
import { DataTrainingStressScoreMethod, TrainingStressScoreMethod } from '../../data/data.training-stress-score-method';
import { IntensityZones } from '../../intensity-zones/intensity-zones';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { Lap } from '../../laps/lap';
import { LapTypes } from '../../laps/lap.types';
import { Event } from '../event';
import { FileType } from '../adapters/file-type.enum';
import { filteredGrid, isInternalStream, recordedGrid } from '../../streams/stream-views';
import { ActivityUtilities, getEventSummaryStats } from './activity.utilities';
import { analyzeActivityDurability, calculateActivityDurabilitySourceFingerprint } from './activity-durability';
import { GradeCalculator } from './grade-calculator/grade-calculator';
import { nativeAdjustedSpeedFromGrade, streamMeasurementTiming } from './native-terrain-overlap';

const adjustedType = 'Grade Adjusted Speed';
const smoothType = 'Grade Smooth';

const make = (seconds: number) => new Activity(new Date(0), new Date(seconds * 1000), ActivityTypes.Running,
  new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: true }));

function irregularRecording(sport = ActivityTypes.Running, duration = 20): Activity {
  const activity = make(duration);

  activity.type = sport;
  const terrain = Array.from({ length: duration + 1 }, (_, second) => ({ time: second * 1000, value: second * 10 }));

  const speed = Stream.fromSamples('Speed', [
    ...[0, 1, 2, 3, 4].map(second => ({ time: second * 1000, value: 3 })),
    { time: 6000, value: 6, evidence: { discontinuityBefore: true } },
    { time: 7000, value: 0 }, { time: 9000, value: 8 }, { time: 12000, value: 5 }, { time: 16000, value: 3 },
    ...Array.from({ length: duration > 20 ? duration - 19 : 0 }, (_, i) => ({ time: (i + 20) * 1000, value: 3,
      ...(i === 0 && { evidence: { discontinuityBefore: true } }) }))
  ]);

  const zones = new IntensityZones('Speed');
  zones.zone5LowerLimit = 3;
  zones.zone1Duration = zones.zone2Duration = zones.zone3Duration = zones.zone4Duration = zones.zone5Duration = 0;
  activity.intensityZones.push(zones);
  activity.addLap(new Lap(new Date(0), new Date(3000), 1, LapTypes.Manual));
  activity.addLap(new Lap(new Date(3000), new Date(duration * 1000), 2, LapTypes.Manual));
  activity.addStreams([speed, Stream.fromSamples('Distance', terrain),
    Stream.fromSamples('Altitude', terrain.map(({ time }, second) => ({ time, value: 100 + second })))]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

  return activity;
}

it('displays original positive and zero speed against generated smooth terrain without assigning duration', () => {
  const activity = irregularRecording();

  const speed = activity.getStream('Speed'), smooth = activity.getStream(smoothType), adjusted = activity.getStream(adjustedType);
  const timing = streamMeasurementTiming(activity, speed);
  const terrain = streamMeasurementTiming(activity, smooth);

  expect(timing.intervals.some(interval => interval.sample.time === 6000 || interval.sample.time === 7000)).toBe(false);
  expect(timing.issues.filter(issue => issue.kind === 'insufficient-context').map(issue => issue.start)).toEqual(expect.arrayContaining([6000, 7000]));
  const slope = terrain.intervals.find(interval => interval.start <= 6000 && interval.end > 6000)?.sample.value;
  expect(slope).toBeGreaterThan(0);
  const expected = Math.round(GradeCalculator.estimateAdjustedSpeed(6, slope!) * 100) / 100;
  expect([speed.getData()[6], speed.getData()[7]]).toEqual([6, 0]);
  expect([recordedGrid(adjusted)[6], recordedGrid(adjusted)[7]]).toEqual([null, null]);
  expect([adjusted.getData()[6], adjusted.getData()[7]]).toEqual([expected, 0]);
  const maximum = Math.max(...streamMeasurementTiming(activity, adjusted).intervals.map(interval => interval.sample.value!));
  expect(maximum).toBeLessThan(expected);
  expect(activity.getStat('Maximum Grade Adjusted Speed')?.getValue()).toBe(maximum);
});

it('requires precise terrain coverage at an unsupported speed point', () => {
  const activity = make(10);
  const speed = Stream.fromSamples('Speed', [{ time: 1100, value: 3 }, { time: 2350, value: 4 }]);
  const grade = (time: number) => Stream.fromSamples(smoothType, [{ time, value: 10, evidence: { interval: { direction: 'starting', durationMs: 200 } } }]);
  const matched = nativeAdjustedSpeedFromGrade(activity, speed, grade(1000));
  const later = nativeAdjustedSpeedFromGrade(activity, speed, grade(1200));

  expect(matched.supported).toBe(false);
  expect(matched.stream.getSamples()).toEqual([]);
  expect(matched.stream.getData()[1]).toBe(4.41);
  expect(matched.stream.getClosingDisplayPoints()).toEqual([{ time: 1100, value: 4.41 }]);
  expect(later.stream.getData()[1]).toBeNull();
});

const slopeInterval = (time = 0, durationMs = 10000, value: number | null = 10) => Stream.fromSamples(smoothType,
  [{ time, value, evidence: { interval: { direction: 'starting', durationMs } } }]);

const adjust = (rows: NativeSampleInput[], terrain = slopeInterval(), activity = make(10)) =>
  nativeAdjustedSpeedFromGrade(activity, Stream.fromSamples('Speed', rows), terrain).stream;

it.each([
  { readings: [3, 0], expected: 0 }, { readings: [null, 3], expected: 4.41 }, { readings: [3, null], expected: 4.41 },
  { readings: [3, NaN], expected: null }, { readings: [NaN, 3], expected: 4.41 },
  { readings: [-1], expected: null }, { readings: [null], expected: null }
])('uses the ordinary exact duplicate owner ($readings)', ({ readings, expected }) => {
  const adjusted = adjust([...readings.map(value => ({ time: 1100, value })), { time: 2350, value: 4 }]);

  expect(adjusted.getData()[1]).toBe(expected);
  expect(recordedGrid(adjusted)[1]).toBeNull();
  expect(adjusted.getSamples()).toEqual([]);
});

it('uses the final original chart-cell owner on a fractional clock and preserves calculated support', () => {
  const rows = [{ time: 1100, value: 3 }, { time: 1400, value: 4 }, { time: 2350, value: 5 }];
  const adjusted = adjust(rows);

  expect(adjusted.getData()[1]).toBe(5.88);
  expect(adjusted.getClosingDisplayPoints()?.filter(point => Math.round(point.time / 1000) === 1)).toEqual([{ time: 1400, value: 5.88 }]);
  expect(adjust(rows, slopeInterval(1000, 250)).getData()[1]).toBeNull();
  expect(adjust([{ time: 1100, value: 3 }, { time: 1400, value: NaN }, rows[2]]).getData()[1]).toBeNull();

  const supported = adjust([{ time: 1100, value: 3 }, { time: 1400, value: 4, evidence: { interval: { direction: 'starting', durationMs: 200 } } }]);
  expect(supported.getData()[1]).toBe(5.88);
  expect(recordedGrid(supported)[1]).toBe(5.88);
  expect(supported.getClosingDisplayPoints()).toBeUndefined();
});

it.each([0, 3])('needs finite, same-section terrain even at %s m/s', value => {
  const rows = [{ time: 1100, value }, { time: 2350, value: 4 }];

  for (const terrain of [slopeInterval(0, 1100), slopeInterval(1200), slopeInterval(0, 10000, null), slopeInterval(0, 10000, NaN)]) {
    expect(adjust(rows, terrain).getData()[1]).toBeNull();
  }

  expect(adjust([{ ...rows[0], evidence: { discontinuityBefore: true } }, rows[1]], slopeInterval(1000)).getData()[1]).toBeNull();
  expect(adjust([{ ...rows[0], evidence: { discontinuityBefore: true } }, rows[1]], slopeInterval(1100)).getData()[1]).toBe(value === 0 ? 0 : 4.41);
  expect(adjust([{ ...rows[0], origin: 'calculated' }, rows[1]]).getData()[1]).toBeNull();
  expect(adjust([{ ...rows[0], origin: 'edited', evidence: { timestampEdited: true } }, rows[1]]).getData()[1]).toBeNull();
});

it('uses the new active section at starts and restarts, excluding unsupported stops, pause interiors and the final end', () => {
  const leg = make(12);
  leg.setAllEvents([new DataStopEvent(3), new DataStartEvent(6)]);
  const rows = [0, 1100, 3000, 4300, 6000, 7350, 9300, 12000].map(time => ({ time, value: time === 0 || time === 6000 ? 0 : 3 }));

  const terrain = Stream.fromSamples(smoothType, [0, 6000].map(time => ({ time, value: 10,
    evidence: { interval: { direction: 'starting' as const, durationMs: 6000 } } })));

  const adjusted = adjust(rows, terrain, leg);
  expect(adjust(rows, slopeInterval(0, 12000), leg).getData()[6]).toBeNull();

  expect(adjusted.getData()[0]).toBe(0);
  expect(adjusted.getData()[1]).toBe(4.41);
  expect(adjusted.getData()[3]).toBeNull();
  expect(adjusted.getData()[4]).toBeNull();
  expect(adjusted.getData()[6]).toBe(0);
  expect(adjusted.getData()[7]).toBe(4.41);
  expect(adjusted.getData()[12]).toBeNull();
  expect(adjusted.getSamples()).toEqual([]);
});

it('retains the existing ending-interval direction for distance-derived speed without another endpoint display', () => {
  const adjusted = adjust([{ time: 3000, value: 3, origin: 'calculated', evidence: { interval: { direction: 'ending', durationMs: 1000 } } }]);

  expect(adjusted.getSamples().map(sample => [sample.time, sample.value, sample.evidence?.interval?.durationMs])).toEqual([[2000, 4.41, 1000]]);
  expect(adjusted.getData()[2]).toBe(4.41);
  expect(adjusted.getData()[3]).toBeNull();
  expect(adjusted.getClosingDisplayPoints()).toBeUndefined();
});

function reopen(activity: Activity, includeTypes?: string[]): Activity {
  const result = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(activity.toJSON())),
    includeTypes ? new ActivityParsingOptions({ generateUnitStreams: true, streams: { includeTypes } }) : undefined);

  if (!(result instanceof Activity)) throw new Error('Expected native activity');

  return result;
}

const units = ['Grade Adjusted Pace', 'Grade Adjusted Pace in minutes per mile', 'Grade Adjusted Speed in kilometers per hour'];

it('retains sparse original-time display through native selection, clone, alignment, crop and derived units', () => {
  const leg = irregularRecording(ActivityTypes.TrailRunning), expected = leg.getStreamData(adjustedType)[6]!;
  const selected = reopen(leg, [adjustedType, ...units]);

  const check = (result: Activity, index: number, time: number) => {
    const expectedUnits = [expected, 1000 / expected, 1000 / expected * 1.60934, expected * 3.6];
    const zeros = [0, Infinity, Infinity, 0];

    for (const [position, type] of [adjustedType, ...units].entries()) {
      const stream = result.getStream(type);

      if (!isInternalStream(stream)) throw new Error('Expected native stream');

      expect(stream.getData()[index]).toBe(expectedUnits[position]);
      expect(stream.getData()[index + 1]).toBe(zeros[position]);
      expect(recordedGrid(stream)[index]).toBeNull();
      expect(filteredGrid(stream)[index]).toBeNull();
      expect(stream.getSamples().some(sample => sample.time === time)).toBe(false);
      expect(stream.getClosingDisplayPoints()).toContainEqual({ time, value: expectedUnits[position] });
    }
  };

  for (const result of [leg, leg.clone(), reopen(leg), selected, reopen(selected)]) check(result, 6, 6000);
  const receiver = make(25);
  receiver.transferStreamsFrom(selected, { alignment: { offsetMs: 750.125 } });
  check(receiver, 7, 6750.125);
  receiver.cropPrecise({ start: 1000.125, end: 22000 });
  check(receiver, 6, 5750);
  check(reopen(receiver), 6, 5750);
});

it('refreshes recovered display after speed edits and timer changes with the original inputs attached', () => {
  const leg = irregularRecording(), speed = leg.getStream('Speed');
  const original = leg.getStreamData(adjustedType)[6]!;

  if (!isInternalStream(speed)) throw new Error('Expected native speed');
  leg.editAndRecalculate(() => speed.updateSample(5, 9));
  expect(leg.getStreamData(adjustedType)[6]).toBeGreaterThan(original);
  expect(recordedGrid(leg.getStream(adjustedType))[6]).toBeNull();
  leg.editAndRecalculate(() => leg.setAllEvents([new DataStopEvent(5.5), new DataStartEvent(8)]));
  expect(leg.getStreamData(adjustedType)[6]).toBeNull();
  expect(leg.getStreamData(adjustedType)[7]).toBeNull();
  expect(reopen(leg).getStreamData(adjustedType)[6]).toBeNull();
  leg.editAndRecalculate(() => leg.setAllEvents([]));
  expect(leg.getStreamData(adjustedType)[6]).toBeGreaterThan(original);
});

it('keeps restored sparse displays separate from interval summaries, laps, scoring and multisport totals', () => {
  const leg = irregularRecording(ActivityTypes.Running, 300), control = irregularRecording(ActivityTypes.Running, 300);
  const adjustControl = control.getStream(adjustedType);

  if (!isInternalStream(adjustControl)) throw new Error('Expected native adjustment');
  adjustControl.setClosingDisplayPoints([]);

  for (const type of units) {
    const stream = control.getAllStreams().find(candidate => candidate.type === type);

    if (stream && isInternalStream(stream)) stream.setClosingDisplayPoints([]);
  }

  leg.recalculate();
  control.recalculate();
  expect(control.getStreamData(adjustedType)[6]).toBeNull();
  expect(leg.getStreamData(adjustedType)[6]).not.toBeNull();
  expect(streamMeasurementTiming(leg, leg.getStream(adjustedType))).toEqual(streamMeasurementTiming(control, adjustControl));
  const runningStats = ['Average Grade Adjusted Speed', 'Maximum Grade Adjusted Speed', 'Minimum Grade Adjusted Speed', DataDistance.type, DataMovingTime.type, DataTimerTime.type, DataTrainingStressScore.type];
  const values = (result: Activity) => runningStats.map(type => result.getStat(type)?.getValue());

  expect(values(leg)).toEqual(values(control));

  for (const type of runningStats) {
    const value = leg.getStat<number>(type)?.getValue();

    expect({ type, value }).toEqual({ type, value: expect.any(Number) });
    expect(Number.isFinite(value)).toBe(true);
  }

  expect(leg.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(TrainingStressScoreMethod.PACE);
  expect(leg.generateTimeStream([adjustedType]).getData()).toEqual(control.generateTimeStream([adjustedType]).getData());
  expect(leg.generateDurationStream([adjustedType]).getData()).toEqual(control.generateDurationStream([adjustedType]).getData());

  for (const lap of leg.getLaps()) {
    expect(lap.getStat('Average Grade Adjusted Speed')?.getValue()).toBeGreaterThan(0);
    expect(lap.getStat(DataMovingTime.type)?.getValue()).toBeGreaterThan(0);
  }

  expect(leg.getLaps().map(lap => lap.toJSON())).toEqual(control.getLaps().map(lap => lap.toJSON()));
  const cycling = new Activity(leg.endDate, new Date(+leg.endDate + 10000), ActivityTypes.Cycling, new Creator('Synthetic'));
  cycling.addStreams([Stream.fromSamples('Speed', Array.from({ length: 11 }, (_, i) => ({ time: i * 1000, value: 5 }))),
    Stream.fromSamples(DataDistance.type, Array.from({ length: 11 }, (_, i) => ({ time: i * 1000, value: i * 5 })))]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(cycling);

  const eventStats = (running: Activity) => {
    const event = new Event('Synthetic', new Date(0), cycling.endDate, FileType.FIT);
    event.addActivities([running, cycling]);

    return getEventSummaryStats(event).map(stat => stat.toJSON());
  };

  const totals = eventStats(leg);

  expect(totals).toEqual(eventStats(control));

  for (const type of [DataDistance.type, DataMovingTime.type, DataTimerTime.type, 'Average Grade Adjusted Speed']) {
    expect(Object.assign({}, ...totals)[type]).toBeGreaterThan(0);
  }
});

it('keeps new display points outside native sampling, durability duration and source fingerprints', () => {
  const duration = 3600, long = make(duration);
  long.addStat(new DataDuration(duration));
  long.addStream(new Stream('Heart Rate', Array(duration + 1).fill(130)));

  const speed = Stream.fromSamples('Speed', [
    ...Array.from({ length: 1200 }, (_, i) => ({ time: i * 1000, value: 3, evidence: { interval: { direction: 'starting' as const, durationMs: 1000 } } })),
    { time: 1200000, value: 9 }, { time: 1203000, value: 8 },
    ...Array.from({ length: duration - 1205 }, (_, i) => ({ time: (i + 1205) * 1000, value: 3, evidence: { interval: { direction: 'starting' as const, durationMs: 1000 } } }))
  ]);

  const adjusted = nativeAdjustedSpeedFromGrade(long, speed, slopeInterval(0, duration * 1000, 0)).stream;
  long.addStream(adjusted);
  // The first point is a previous interval's closing display; the second is newly recovered.
  expect(adjusted.getData()[1203]).toBe(8);
  expect(recordedGrid(adjusted)[1203]).toBeNull();
  expect(adjusted.getData({ resolution: 1000, start: 1203000, end: 1204000 })).toEqual([null]);
  expect(adjusted.getIntervalSupport()?.durations[1203]).toBeNull();

  const before = analyzeActivityDurability(long).summary, fingerprint = calculateActivityDurabilitySourceFingerprint(long);

  expect(before?.qualifyingDurationSeconds).toBe(2695);
  const control = adjusted.clone();
  control.setClosingDisplayPoints([]);
  long.removeStream(adjusted);
  long.addStream(control);
  expect(analyzeActivityDurability(long).summary).toEqual(before);
  expect(calculateActivityDurabilitySourceFingerprint(long)).toBe(fingerprint);
  long.removeStream(control);
  long.addStream(adjusted);
  ActivityUtilities.shapeStream(adjustedType, long, values => values.map(value => value * 4 / 3));
  expect(adjusted.getData()[1203]).toBe(8);
  const transformed = analyzeActivityDurability(long).summary, transformedFingerprint = calculateActivityDurabilitySourceFingerprint(long);

  expect(transformed?.qualifyingDurationSeconds).toBe(before?.qualifyingDurationSeconds);
  expect(transformedFingerprint).not.toBe(fingerprint);
  adjusted.setClosingDisplayPoints([]);
  expect(analyzeActivityDurability(long).summary).toEqual(transformed);
  expect(calculateActivityDurabilitySourceFingerprint(long)).toBe(transformedFingerprint);
});

it('retires detached sparse adjustment displays inside a newly paused section', () => {
  const leg = make(20);
  const speed = irregularRecording().getStream('Speed');
  leg.addStreams([speed, Stream.fromSamples(smoothType, Array.from({ length: 20 }, (_, i) => ({ time: i * 1000, value: 10,
    evidence: { interval: { direction: 'starting' as const, durationMs: 1000 } } })))]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(leg);
  const selected = reopen(leg, ['Speed', adjustedType, units[0]]);

  const stopped = selected.clone(), receiver = make(25);

  expect(selected.getStreamData(adjustedType)[7]).toBe(0);
  stopped.editAndRecalculate(() => stopped.setAllEvents([new DataStopEvent(7), new DataStartEvent(7.5)]));
  expect(stopped.getStreamData(adjustedType)[7]).toBeNull();
  expect(reopen(stopped).getStreamData(units[0])[7]).toBeNull();
  receiver.setAllEvents([new DataStopEvent(7.5), new DataStartEvent(8.5)]);
  receiver.transferStreamsFrom(selected, { alignment: { offsetMs: 1000 } });
  expect(receiver.getStreamData(adjustedType)[8]).toBeNull();
  expect(reopen(receiver).getStreamData(units[0])[8]).toBeNull();
  expect(selected.hasStreamData(smoothType)).toBe(false);
  selected.editAndRecalculate(() => selected.setAllEvents([new DataStopEvent(6.5), new DataStartEvent(7.5)]));

  for (const result of [selected, reopen(selected)]) {
    expect(result.getStreamData(adjustedType)[6]).not.toBeNull();
    expect(result.getStreamData(adjustedType)[7]).toBeNull();
    expect(result.getStreamData(units[0])[7]).toBeNull();
    expect(recordedGrid(result.getStream(adjustedType))[7]).toBeNull();
  }
});

it('generates and retains pace and units when the adjusted stream contains only display points', () => {
  const leg = make(10);
  leg.type = ActivityTypes.TrailRunning;
  leg.addStreams([Stream.fromSamples('Speed', [{ time: 1100, value: 3 }, { time: 2350, value: 0 }]), slopeInterval()]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(leg);

  for (const result of [leg, leg.clone(), reopen(leg), reopen(leg, [adjustedType, ...units])]) {
    expect(result.getStreamData(adjustedType)[1]).toBe(4.41);
    expect(result.getStreamData(units[0])[1]).toBe(1000 / 4.41);
    expect(result.getStreamData(units[1])[1]).toBe(1000 / 4.41 * 1.60934);
    expect(result.getStreamData(units[2])[1]).toBe(4.41 * 3.6);
    expect(result.getStreamData(units[0])[2]).toBe(Infinity);
    expect(result.getStat('Average Grade Adjusted Speed')).toBeUndefined();
    expect(result.getStat('Average Grade Adjusted Pace')).toBeUndefined();

    for (const type of [adjustedType, ...units]) expect(recordedGrid(result.getStream(type)).every(value => value === null)).toBe(true);
  }

  leg.recalculate();
  expect(leg.getStreamData(units[0])[1]).toBe(1000 / 4.41);
  const detached = reopen(leg, [adjustedType]);
  detached.recalculate();
  expect(detached.getStreamData(units[0])[1]).toBe(1000 / 4.41);
  expect(detached.getStat('Average Grade Adjusted Speed')).toBeUndefined();

  const independent = make(10);
  independent.addStreams([leg.getStream(adjustedType), new Stream(units[0], Array(11).fill(777))]);
  independent.recalculate();
  expect(independent.getStreamData(units[0])[1]).toBe(777);
  expect(independent.getStreamData(units[1])[1]).toBe(777 * 1.60934);
  independent.editAndRecalculate(() => independent.setAllEvents([new DataStopEvent(1), new DataStartEvent(1.5)]));
  expect(independent.getStreamData(adjustedType)[1]).toBe(4.41);
  expect(reopen(independent).getStreamData(units[1])[1]).toBe(777 * 1.60934);
});

it('does not use a clipped explicit grade at an exact invalid terrain observation', () => {
  const terrain = Stream.fromSamples(smoothType, [
    { time: 0, value: 10, evidence: { interval: { direction: 'starting', durationMs: 10000 } } }, { time: 1100, value: NaN }
  ]);

  const rows = [{ time: 1100, value: 3 }, { time: 2350, value: 4 }];
  const timing = streamMeasurementTiming(make(10), terrain);
  expect(timing.intervals.some(interval => interval.start === 1100 && interval.end > 1100)).toBe(true);
  expect(adjust(rows, terrain).getData()[1]).toBeNull();

  const laterRows = [{ time: 1200, value: 3 }, { time: 2350, value: 4 }];

  expect(adjust(laterRows, terrain).getData()[1]).toBeNull();

  const fresh = Stream.fromSamples(smoothType, [{ time: 1100, value: NaN }, { time: 1200, value: 10,
    evidence: { interval: { direction: 'starting', durationMs: 1000 } } }]);

  expect(adjust(laterRows, fresh).getData()[1]).toBe(4.41);
});

it('rejects new display values based on contradictory native acquisition clocks', () => {
  const leg = make(10);
  const clock = { acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 1 }, timestampPrecisionMs: 1 };
  const rate = Stream.fromSamples('Speed', [{ time: 1100, value: 3 }, { time: 2350, value: 4, evidence: { acquisitionPosition: 1 } }], clock);

  const terrain = Stream.fromSamples(smoothType, [{ time: 1000, value: 10, evidence: { acquisitionPosition: 0,
    interval: { direction: 'starting', durationMs: 5000 } } }], clock);

  const rates = streamMeasurementTiming(leg, rate), grades = streamMeasurementTiming(leg, terrain);

  expect(rates.issues).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'source-conflict', start: 2350 })]));
  expect(grades.issues).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'source-conflict', start: 1000 })]));
  expect(nativeAdjustedSpeedFromGrade(leg, rate, slopeInterval()).stream.getClosingDisplayPoints()).toBeUndefined();
  expect(adjust([{ time: 1100, value: 3 }, { time: 2350, value: 4 }], terrain).getClosingDisplayPoints()).toBeUndefined();
});

it('keeps an existing supported closing display when a later timer stop lands on it', () => {
  const leg = make(10);
  const rows = Array.from({ length: 6 }, (_, i) => ({ time: i * 1000, value: i === 5 ? 9 : 3 }));

  leg.addStreams([Stream.fromSamples('Speed', rows), slopeInterval(0, 5000, 0)]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(leg);
  const detached = reopen(leg, ['Speed', adjustedType, units[0]]);

  expect(detached.getStreamData(adjustedType)[5]).toBe(9);
  expect(recordedGrid(detached.getStream(adjustedType))[5]).toBeNull();
  detached.editAndRecalculate(() => detached.setAllEvents([new DataStopEvent(5), new DataStartEvent(7)]));
  expect(reopen(detached).getStreamData(adjustedType)[5]).toBe(9);
  expect(reopen(detached).getStreamData(units[0])[5]).toBe(1000 / 9);
});

it('retains the declared independent display-only pace unit parent when generated adjustment is reassessed', () => {
  const donor = make(10), receiver = make(10);
  const rows = (value: number) => [{ time: 1100, value }, { time: 2350, value }];

  donor.addStreams([Stream.fromSamples('Speed', rows(6)), slopeInterval(0, 10000, 0)]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(donor);
  receiver.addStreams([Stream.fromSamples('Speed', rows(3)), slopeInterval(0, 10000, 0), donor.getStream(units[0])]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(receiver);
  const expected = 1000 / 6, mile = expected * 1.60934;
  const association = { type: units[1], parent: units[0] };

  for (const result of [receiver, reopen(receiver)]) {
    expect(result.getStreamData(adjustedType)[1]).toBe(3);
    expect(result.getStreamData(units[0])[1]).toBe(expected);
    expect(result.getStreamData(units[1])[1]).toBe(mile);
    expect(result.toJSON().recording?.unitConversionParents).toContainEqual(association);
    result.editAndRecalculate(() => result.setAllEvents([new DataStopEvent(1), new DataStartEvent(1.5)]));

    for (const edited of [result, reopen(result)]) {
      expect(edited.getStreamData(adjustedType)[1]).toBeNull();
      expect(edited.getStreamData(units[0])[1]).toBe(expected);
      expect(edited.getStreamData(units[1])[1]).toBe(mile);
      expect(edited.toJSON().recording?.unitConversionParents).toContainEqual(association);
      expect(recordedGrid(edited.getStream(units[1]))[1]).toBeNull();
    }
  }
});

it.each([false, true])('does not preserve a generated pace conversion just because its parent was selected out (terrain retained=%s)', retainGrade => {
  const leg = make(10);

  leg.parseOptions = new ActivityParsingOptions({ generateUnitStreams: false });
  leg.addStreams([Stream.fromSamples('Speed', [{ time: 1100, value: 3 }, { time: 2350, value: 3 }]), slopeInterval(0, 10000, 0)]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(leg);
  leg.parseOptions = new ActivityParsingOptions({ generateUnitStreams: true });
  leg.recalculate();
  const association = { type: units[1], parent: units[0] };

  expect(leg.toJSON().recording?.calculationState?.generatedStreams).toContain(units[0]);
  expect(leg.toJSON().recording?.unitConversionParents).toContainEqual(association);
  const selected = reopen(leg, ['Speed', adjustedType, units[1], ...retainGrade ? [smoothType] : []]);

  expect(selected.hasStreamData(units[0])).toBe(false);
  expect(selected.toJSON().recording?.unitConversionParents).toContainEqual(association);
  expect(selected.getStreamData(units[1])[1]).toBe(1000 / 3 * 1.60934);
  selected.editAndRecalculate(() => selected.setAllEvents([new DataStopEvent(1), new DataStartEvent(1.5)]));

  for (const result of [selected, reopen(selected)]) {
    expect(result.getStreamData(adjustedType)[1]).toBeNull();
    expect(result.getStreamData(units[1])[1]).toBeNull();
    expect(result.getStreamData(units[1])[2]).toBe(1000 / 3 * 1.60934);
    expect(result.toJSON().recording?.unitConversionParents).toContainEqual(association);
    expect(result.hasStreamData(units[0])).toBe(false);
  }
});

it.each([false, true])('preserves a detached declared pace conversion outside a later pause (terrain retained=%s)', retainGrade => {
  const donor = make(10), receiver = make(10);
  const rows = (value: number) => [{ time: 1100, value }, { time: 2350, value }];

  const terrain = () => Stream.fromSamples(smoothType, [1000, 2000].map(time => ({ time, value: 0,
    evidence: { interval: { direction: 'starting' as const, durationMs: 1000 } } })));

  donor.addStreams([Stream.fromSamples('Speed', rows(6)), terrain()]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(donor);
  receiver.addStreams([Stream.fromSamples('Speed', rows(3)), terrain(), donor.getStream(units[0])]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(receiver);
  const mile = 1000 / 6 * 1.60934, association = { type: units[1], parent: units[0] };
  const selected = reopen(receiver, ['Speed', adjustedType, units[1], ...retainGrade ? [smoothType] : []]);

  expect(selected.hasStreamData(units[0])).toBe(false);
  expect(selected.getStreamData(units[1])[2]).toBe(mile);
  expect(selected.toJSON().recording?.unitConversionParents).toContainEqual(association);

  for (const result of [selected, reopen(selected)]) {
    result.editAndRecalculate(() => result.setAllEvents([new DataStopEvent(1), new DataStartEvent(1.5)]));

    const restored = reopen(result);
    restored.recalculate();
    const editedResults = [result, restored];

    expect(editedResults.map(edited => ({ outside: edited.getStreamData(units[1])[2],
      parent: edited.toJSON().recording?.unitConversionParents?.find(item => item.type === units[1]) })))
      .toEqual(Array(2).fill({ outside: mile, parent: association }));

    for (const edited of editedResults) {
      expect(edited.getStreamData(adjustedType)[1]).toBeNull();
      expect(edited.getStreamData(units[1])[1]).toBeNull();
      expect(edited.hasStreamData(units[0])).toBe(false);
      expect(recordedGrid(edited.getStream(units[1]))[2]).toBeNull();
    }

    restored.editAndRecalculate(() => restored.addStream(donor.getStream(units[0])));
    expect(reopen(restored).getStreamData(units[1])[2]).toBe(mile);
    expect(restored.toJSON().recording?.unitConversionParents).toContainEqual(association);
  }
});

it('retains the established non-sparse conversion behavior when an adjusted pace parent is selected out', () => {
  const leg = make(10);
  leg.type = ActivityTypes.Cycling;
  const rows = Array.from({ length: 10 }, (_, i) => ({ time: i * 1000, value: 3 }));

  leg.addStreams([Stream.fromSamples('Speed', rows), slopeInterval(0, 10000, 0), new Stream(units[0], Array(11).fill(1000 / 6))]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(leg);
  const original = leg.getStream(units[1]);

  if (!isInternalStream(original)) throw new Error('Expected native library unit');

  expect(original.getData()[2]).toBe(1000 / 6 * 1.60934);
  expect(original.getClosingDisplayPoints()).toBeUndefined();
  expect(leg.toJSON().recording?.unitConversionParents).toContainEqual({ type: units[1], parent: units[0] });
  leg.type = ActivityTypes.Running;
  const selected = reopen(leg, ['Speed', smoothType, adjustedType, units[1]]);

  selected.editAndRecalculate(() => selected.setAllEvents([new DataStopEvent(4.1), new DataStartEvent(4.5)]));

  // The accepted M4.12 build regenerates this earlier non-sparse family.
  for (const result of [selected, reopen(selected)]) {
    const unit = result.getStream(units[1]);

    if (!isInternalStream(unit)) throw new Error('Expected native library unit');

    expect(unit.getData()[2]).toBe(1000 / 3 * 1.60934);
    expect(unit.getClosingDisplayPoints()).toBeUndefined();
    expect(result.hasStreamData(units[0])).toBe(true);
    expect(result.toJSON().recording?.unitConversionParents?.some(item => item.type === units[1]) ?? false).toBe(false);
  }
});

it('regenerates a declared generated pace parent and its sparse unit after the original speed is edited', () => {
  const leg = make(10);

  leg.parseOptions = new ActivityParsingOptions({ generateUnitStreams: false });
  leg.addStreams([Stream.fromSamples('Speed', [{ time: 1100, value: 3 }, { time: 2350, value: 3 }]), slopeInterval(0, 10000, 0)]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(leg);
  leg.parseOptions = new ActivityParsingOptions({ generateUnitStreams: true });
  leg.recalculate();
  const association = { type: units[1], parent: units[0] };

  expect(leg.toJSON().recording?.unitConversionParents).toContainEqual(association);

  for (const result of [leg, reopen(leg)]) {
    const speed = result.getStream('Speed');

    if (!isInternalStream(speed)) throw new Error('Expected native speed');
    result.editAndRecalculate(() => speed.updateSample(0, 6));

    for (const edited of [result, reopen(result)]) {
      expect(edited.getStreamData(adjustedType)[1]).toBe(6);
      expect(edited.getStreamData(units[0])[1]).toBe(1000 / 6);
      expect(edited.getStreamData(units[1])[1]).toBe(1000 / 6 * 1.60934);
      expect(edited.getStreamData(units[1])[2]).toBe(1000 / 3 * 1.60934);
      expect(edited.toJSON().recording?.unitConversionParents).toContainEqual(association);
    }
  }
});

it.each([false, true])('regenerates a selected-out generated pace parent after speed changes (rate retained=%s)', retainAdjustment => {
  const leg = make(10);

  leg.parseOptions = new ActivityParsingOptions({ generateUnitStreams: false });
  leg.addStreams([Stream.fromSamples('Speed', [{ time: 1100, value: 3 }, { time: 2350, value: 3 }]), slopeInterval(0, 10000, 0)]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(leg);
  leg.parseOptions = new ActivityParsingOptions({ generateUnitStreams: true });
  leg.recalculate();
  const association = { type: units[1], parent: units[0] };
  const selected = reopen(leg, ['Speed', smoothType, units[1], ...retainAdjustment ? [adjustedType] : []]);

  expect(selected.hasStreamData(units[0])).toBe(false);
  expect(selected.toJSON().recording?.unitConversionParents).toContainEqual(association);
  expect(selected.getStreamData(units[1])[1]).toBe(1000 / 3 * 1.60934);

  for (const result of [selected, reopen(selected)]) {
    const speed = result.getStream('Speed');

    if (!isInternalStream(speed)) throw new Error('Expected native speed');
    result.editAndRecalculate(() => speed.updateSample(0, 8));
    const editedResults = [result, reopen(result)];

    expect(editedResults.map(edited => edited.getStreamData(adjustedType)[1])).toEqual([8, 8]);
    expect(editedResults.map(edited => edited.getStreamData(units[1])[1])).toEqual(Array(2).fill(1000 / 8 * 1.60934));
    expect(editedResults.map(edited => edited.getStreamData(units[1])[2])).toEqual(Array(2).fill(1000 / 3 * 1.60934));
  }
});

function mixedAdjustmentRecording(independent: boolean): Activity {
  const leg = make(10), rows = (value: number) => Array.from({ length: 6 }, (_, i) => ({ time: i * 1000, value }));

  leg.parseOptions = new ActivityParsingOptions({ generateUnitStreams: false });
  leg.addStreams([Stream.fromSamples('Speed', rows(3)), slopeInterval(0, 5000, 0)]);

  if (independent) {
    const donor = make(10);

    donor.addStreams([Stream.fromSamples('Speed', rows(6)), slopeInterval(0, 5000, 0)]);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(donor);
    leg.addStream(donor.getStream(units[0]));
  }

  ActivityUtilities.generateMissingStreamsAndStatsForActivity(leg);
  leg.type = ActivityTypes.Cycling;
  leg.parseOptions = new ActivityParsingOptions({ generateUnitStreams: true });
  leg.recalculate();
  leg.type = ActivityTypes.Running;

  return leg;
}

it('regenerates supported adjustment measurements when a detached unit also contains a genuine closing display', () => {
  const leg = mixedAdjustmentRecording(false), original = leg.getStream(units[1]);

  if (!isInternalStream(original)) throw new Error('Expected native library unit');

  expect(original.getClosingDisplayPoints()).toContainEqual({ time: 5000, value: 1000 / 3 * 1.60934 });
  expect(recordedGrid(original)[2]).toBe(1000 / 3 * 1.60934);
  expect(leg.toJSON().recording?.unitConversionParents).toContainEqual({ type: units[1], parent: units[0] });
  const selected = reopen(leg, ['Speed', smoothType, adjustedType, units[1]]);

  selected.editAndRecalculate(() => selected.setAllEvents([new DataStopEvent(1.1), new DataStartEvent(2.9)]));
  const editedResults = [selected, reopen(selected)];

  expect(editedResults.map(edited => recordedGrid(edited.getStream(adjustedType))[2])).toEqual([null, null]);
  expect(editedResults.map(edited => recordedGrid(edited.getStream(units[1]))[2])).toEqual([null, null]);
});

it('selection cannot distinguish an independently supplied coincident display-only pace from a generated pace', () => {
  const create = (independent: boolean) => {
    const leg = make(10);

    const add = (activity: Activity) => activity.addStreams([Stream.fromSamples('Speed', [{ time: 1100, value: 3 }, { time: 2350, value: 3 }]),
      slopeInterval(0, 10000, 0)]);

    leg.parseOptions = new ActivityParsingOptions({ generateUnitStreams: false });
    add(leg);

    if (independent) {
      const donor = make(10);

      add(donor);
      ActivityUtilities.generateMissingStreamsAndStatsForActivity(donor);
      leg.addStream(donor.getStream(units[0]));
    }

    ActivityUtilities.generateMissingStreamsAndStatsForActivity(leg);
    leg.parseOptions = new ActivityParsingOptions({ generateUnitStreams: true });
    leg.recalculate();
    expect(leg.toJSON().recording?.calculationState?.generatedStreams?.includes(units[0])).toBe(!independent);

    return reopen(leg, ['Speed', smoothType, adjustedType, units[1]]);
  };

  const generated = create(false), coincidentIndependent = create(true);

  expect(generated.toJSON()).toEqual(coincidentIndependent.toJSON());

  for (const result of [generated, coincidentIndependent]) {
    const speed = result.getStream('Speed');

    if (!isInternalStream(speed)) throw new Error('Expected native speed');
    result.editAndRecalculate(() => speed.updateSample(0, 8));
    expect(reopen(result).getStreamData(units[1])[1]).toBe(1000 / 8 * 1.60934);
  }
});

it.each([false, true])('preserves a demonstrably different sparse pace conversion on a speed edit (parent retained=%s)', retainParent => {
  const donor = make(10), receiver = make(10);
  const rows = (value: number) => [{ time: 1100, value }, { time: 2350, value }];

  donor.addStreams([Stream.fromSamples('Speed', rows(6)), slopeInterval(0, 10000, 0)]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(donor);
  receiver.addStreams([Stream.fromSamples('Speed', rows(3)), slopeInterval(0, 10000, 0), donor.getStream(units[0])]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(receiver);
  const selected = reopen(receiver, ['Speed', smoothType, adjustedType, units[1], ...retainParent ? [units[0]] : []]);
  const association = { type: units[1], parent: units[0] };

  for (const result of [selected, reopen(selected)]) {
    const speed = result.getStream('Speed');

    if (!isInternalStream(speed)) throw new Error('Expected native speed');
    // The edit makes the rate coincide at this point, but is not an edit of the pace parent.
    result.editAndRecalculate(() => speed.updateSample(0, 6));

    for (const edited of [result, reopen(result)]) {
      expect(edited.getStreamData(adjustedType)[1]).toBe(6);
      expect(edited.getStreamData(units[1])[1]).toBe(1000 / 6 * 1.60934);
      expect(edited.getStreamData(units[1])[2]).toBe(1000 / 6 * 1.60934);
      expect(edited.toJSON().recording?.unitConversionParents).toContainEqual(association);
      expect(edited.hasStreamData(units[0])).toBe(retainParent);
    }
  }
});

it.each([
  { independent: false, retainParent: false }, { independent: false, retainParent: true },
  { independent: true, retainParent: false }, { independent: true, retainParent: true }
])('preserves mixed recording ownership through pauses and source edits (independent=$independent, parent retained=$retainParent)', ({ independent, retainParent }) => {
  const leg = mixedAdjustmentRecording(independent);
  const selected = reopen(leg, ['Speed', smoothType, adjustedType, units[1], ...retainParent ? [units[0]] : []]);
  const independentRetained = independent && retainParent;

  expect(recordedGrid(selected.getStream(units[1]))[2]).toBe(1000 / (independent ? 6 : 3) * 1.60934);
  selected.editAndRecalculate(() => selected.setAllEvents([new DataStopEvent(1.1), new DataStartEvent(2.9)]));

  for (const result of [selected, reopen(selected)]) {
    expect(recordedGrid(result.getStream(adjustedType))[2]).toBeNull();
    expect(recordedGrid(result.getStream(units[1]))[2]).toBe(independentRetained ? 1000 / 6 * 1.60934 : null);
    const speed = result.getStream('Speed');

    if (!isInternalStream(speed)) throw new Error('Expected native speed');
    result.editAndRecalculate(() => speed.updateSample(3, 8));

    for (const edited of [result, reopen(result)]) {
      expect(recordedGrid(edited.getStream(adjustedType))[2]).toBeNull();
      expect(recordedGrid(edited.getStream(adjustedType))[3]).toBe(8);
      expect(recordedGrid(edited.getStream(units[1]))[2]).toBe(independentRetained ? 1000 / 6 * 1.60934 : null);
      expect(recordedGrid(edited.getStream(units[1]))[3]).toBe(1000 / (independentRetained ? 6 : 8) * 1.60934);
    }
  }
});

it.each([false, true])('refreshes a pending mixed unit through its actual generated pace parent (batched pause=%s)', batchedPause => {
  const leg = mixedAdjustmentRecording(false), speed = leg.getStream('Speed');
  const association = { type: units[1], parent: units[0] };

  expect(leg.toJSON().recording?.unitConversionParents).toContainEqual(association);
  expect(recordedGrid(leg.getStream(units[1]))[3]).toBe(1000 / 3 * 1.60934);

  if (!isInternalStream(speed)) throw new Error('Expected native speed');
  leg.editAndRecalculate(() => {
    speed.updateSample(3, 8);

    if (batchedPause) leg.setAllEvents([new DataStopEvent(4.5), new DataStartEvent(6)]);
  });

  for (const result of [leg, reopen(leg)]) {
    expect(recordedGrid(result.getStream(adjustedType))[3]).toBe(8);
    expect(recordedGrid(result.getStream(units[0]))[3]).toBe(1000 / 8);
    expect(recordedGrid(result.getStream(units[1]))[3]).toBe(1000 / 8 * 1.60934);
    expect(result.toJSON().recording?.unitConversionParents).toContainEqual(association);

    if (batchedPause) expect(result.getStreamData(units[1])[5]).toBeNull();
  }
});
