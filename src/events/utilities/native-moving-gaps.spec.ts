import { FitBaseType as B, FitEncoder } from 'fit-file-parser/encoder';
import { Activity } from '../../activities/activity';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { ActivityTypes } from '../../activities/activity.types';
import { Creator } from '../../creators/creator';
import { DataDistance } from '../../data/data.distance';
import { DataDuration } from '../../data/data.duration';
import { DataHeartRate } from '../../data/data.heart-rate';
import { DataMovingTime } from '../../data/data.moving-time';
import { DataSpeed } from '../../data/data.speed';
import { DataSpeedAvg } from '../../data/data.speed-avg';
import { DataStartEvent } from '../../data/data.start-event';
import { DataStopEvent } from '../../data/data.stop-event';
import { DataTimerTime } from '../../data/data.timer-time';
import { Stream } from '../../streams/stream';
import { Lap } from '../../laps/lap';
import { LapTypes } from '../../laps/lap.types';
import { Event } from '../event';
import { FileType } from '../adapters/file-type.enum';
import type { NativeSampleInput, NativeTimingEvidence } from '../../streams/native-stream';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { EventImporterFIT } from '../adapters/importers/fit/fit-importer';
import { ActivityUtilities, getEventSummaryStats } from './activity.utilities';

const generate = ActivityUtilities.generateMissingStreamsAndStatsForActivity.bind(ActivityUtilities);
const moving = (activity: Activity) => activity.getStat<number>(DataMovingTime.type)?.getValue();
const speedRow = (second: number, value = 3): NativeSampleInput => ({ time: second * 1000, value });
const gapTimes = [0, 1, 2, 3, 4, 8, 9, 10, 11, 12];
const gapSpeed = gapTimes.map(second => speedRow(second));
const denseDistance = Array.from({ length: 13 }, (_, second) => speedRow(second, second * 3));

function activity(duration = 12) {
  return new Activity(new Date(0), new Date(duration * 1000), ActivityTypes.Running, new Creator('Synthetic'),
    new ActivityParsingOptions({ generateUnitStreams: false }));
}

function recording(speed: readonly NativeSampleInput[], distance?: readonly NativeSampleInput[], options: {
  duration?: number; speedTiming?: NativeTimingEvidence; distanceTiming?: NativeTimingEvidence;
  pause?: [number, number]; moving?: number; timer?: number; suppliedDuration?: number; laps?: readonly Lap[]; sport?: ActivityTypes;
} = {}) {
  const a = activity(options.duration ?? 12);

  if (options.sport !== undefined) a.type = options.sport;
  a.addStream(Stream.fromSamples(DataSpeed.type, speed, options.speedTiming));

  if (distance) a.addStream(Stream.fromSamples(DataDistance.type, distance, options.distanceTiming));

  if (options.pause) a.setAllEvents([new DataStopEvent(options.pause[0]), new DataStartEvent(options.pause[1])]);

  if (options.moving !== undefined) a.addStat(new DataMovingTime(options.moving));

  if (options.timer !== undefined) a.addStat(new DataTimerTime(options.timer));

  if (options.suppliedDuration !== undefined) a.addStat(new DataDuration(options.suppliedDuration));

  for (const lap of options.laps ?? []) a.addLap(lap);
  generate(a);

  return a;
}

function reopen(a: Activity, includeTypes?: string[]): Activity {
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())),
    new ActivityParsingOptions({ generateUnitStreams: false, streams: { includeTypes } }));

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');

  return reopened;
}

it.each([false, true])('four-second gaps require closely spaced original distance observations (dense=%s)', dense => {
  const distance = dense ? denseDistance : gapTimes.map(second => speedRow(second, second * 3));
  const control = recording(gapSpeed);
  const result = recording(gapSpeed, distance);

  expect(moving(control)).toBe(9);
  expect(moving(result)).toBe(dense ? 12 : 9);
  expect(result.getStream(DataSpeed.type).toJSON()).toEqual(control.getStream(DataSpeed.type).toJSON());
  expect(result.getStat(DataSpeedAvg.type)?.getValue()).toBe(control.getStat(DataSpeedAvg.type)?.getValue());
  expect(result.getStat(DataDistance.type)?.getValue()).toBe(36);
  expect(moving(reopen(result))).toBe(dense ? 12 : 9);
});

it('recovers ten uncovered seconds on a continuous 30-second recording', () => {
  const speed = Array.from({ length: 31 }, (_, second) => second).filter(second => second % 6 < 4).map(second => speedRow(second));
  const distance = Array.from({ length: 31 }, (_, second) => speedRow(second, second * 3));

  expect(moving(recording(speed, undefined, { duration: 30 }))).toBe(20);
  expect(moving(recording(speed, distance, { duration: 30 }))).toBe(30);
  expect(moving(recording(speed, speed.map(sample => ({ ...sample, value: sample.time * 3 / 1000 })), { duration: 30 }))).toBe(28);
  expect(moving(recording(distance.map(sample => ({ ...sample, value: 3 })), distance, { duration: 30 }))).toBe(30);
});

it('rejects a stopped or resetting interior counter and a contradictory endpoint rate', () => {
  const stalled = denseDistance.map(sample => sample.time === 5000 ? { ...sample, value: 12 } : sample);
  const reset = denseDistance.map(sample => sample.time === 5000 ? { ...sample, value: 0 } : sample);
  const mismatch = denseDistance.map(sample => ({ ...sample, value: sample.value! * 2 }));

  for (const distance of [stalled, reset, mismatch]) expect(moving(recording(gapSpeed, distance))).toBe(9);
});

it.each([[4, 8], [5, 6], [6, 6]])('does not corroborate a gap across a timer stop/restart (%s–%s)', (stop, start) => {
  const pause: [number, number] = [stop, start];
  const options = { pause };

  expect(moving(recording(gapSpeed, denseDistance, options))).toBe(moving(recording(gapSpeed, undefined, options)));
});

it('retains independent supplied moving time including zero and the timer limit', () => {
  for (const supplied of [0, 11]) expect(moving(recording(gapSpeed, denseDistance, { moving: supplied }))).toBe(supplied);
  expect(moving(recording(gapSpeed, denseDistance, { timer: 10 }))).toBe(9);
});

it('keeps a regular sparse speed recording and a large unsupported gap unchanged', () => {
  const regular = [0, 3, 6, 9, 12].map(second => speedRow(second));
  const long = [0, 1, 2, 3, 9, 10, 11, 12].map(second => speedRow(second));

  expect(moving(recording(regular, denseDistance))).toBe(12);
  expect(moving(recording(long, denseDistance))).toBe(moving(recording(long)));
});

it('keeps endpoint-only evidence conservative for a longer indistinguishable stop-and-go span', () => {
  const times = Array.from({ length: 17 }, (_, second) => second).filter(second => second < 5 || second > 9);
  const speed = times.map(second => speedRow(second));
  const distance = times.map(second => speedRow(second, second * 3));

  expect(moving(recording(speed, distance, { duration: 16 }))).toBe(moving(recording(speed, undefined, { duration: 16 })));
});

it('retains the inclusive rate bound and the original fractional clock', () => {
  const speed = gapTimes.map(second => speedRow(second, 1));
  const distance = denseDistance.map(sample => ({ ...sample, value: sample.time / 1000 * 1.1 }));

  expect(moving(recording(speed, distance))).toBe(12);
  expect(moving(recording(speed, distance.map(sample => ({ ...sample, value: sample.value! * 1.001 }))))).toBe(9);
  const fractionalSpeed = gapSpeed.map(sample => ({ ...sample, time: sample.time * 0.2505 }));
  const fractionalDistance = denseDistance.map(sample => ({ ...sample, time: sample.time * 0.2505, value: sample.value! * 0.2505 }));

  expect(moving(recording(fractionalSpeed, undefined, { duration: 3.006 }))).toBe(2.2545);
  expect(moving(recording(fractionalSpeed, fractionalDistance, { duration: 3.006 }))).toBe(3.006);
});

it('does not corroborate tied, invalid, edited or explicitly timed speed endpoints', () => {
  const rows: NativeSampleInput[][] = [
    [...gapSpeed.slice(0, 5), speedRow(4), ...gapSpeed.slice(5)],
    [...gapSpeed.slice(0, 5), { time: 6000, value: null, validity: 'invalid' }, ...gapSpeed.slice(5)],
    gapSpeed.map(sample => sample.time === 4000 ? { ...sample, origin: 'edited' } : sample),
    gapSpeed.map(sample => sample.time === 4000 ? { ...sample, evidence: { interval: { direction: 'starting', durationMs: 1000 } } } : sample),
    gapSpeed.map(sample => sample.time === 8000 ? { ...sample, evidence: { sourceId: 'other' } } : sample),
    gapSpeed.map(sample => sample.time === 8000 ? { ...sample, value: 0 } : sample)
  ];

  for (const speed of rows) expect(moving(recording(speed, denseDistance))).toBe(moving(recording(speed)));
});

it('rejects ambiguous counter rows, source changes and incompatible known sensor metadata', () => {
  const rows: NativeSampleInput[][] = [
    [...denseDistance.slice(0, 5), speedRow(4, 12), ...denseDistance.slice(5)],
    denseDistance.map(sample => sample.time === 6000 ? { ...sample, value: null, validity: 'invalid' } : sample),
    denseDistance.map(sample => sample.time === 6000 ? { ...sample, origin: 'calculated' } : sample),
    denseDistance.map(sample => sample.time === 6000 ? { ...sample, evidence: { sourceId: 'other' } } : sample),
    denseDistance.map(sample => sample.time === 6000 ? { ...sample, evidence: { sourceClockTimeMs: 6500 } } : sample)
  ];

  for (const distance of rows) expect(moving(recording(gapSpeed, distance))).toBe(9);

  const speedTiming = { sourceId: 'fit:record:enhanced_speed', sensorId: '1' };
  const distanceTiming = { sourceId: 'fit:record:distance', sensorId: '1' };

  expect(moving(recording(gapSpeed, denseDistance, { speedTiming, distanceTiming }))).toBe(12);
  expect(moving(recording(gapSpeed, denseDistance, { speedTiming, distanceTiming: { ...distanceTiming, sensorId: '2' } }))).toBe(9);
  const speed = gapSpeed.map(sample => ({ ...sample, evidence: { sourceTrackId: 1, sourceLapId: 1 } }));

  for (const evidence of [{ sourceTrackId: 2, sourceLapId: 1 }, { sourceTrackId: 1, sourceLapId: 2 }]) {
    const distance = denseDistance.map(sample => ({ ...sample, evidence }));

    expect(moving(recording(speed, distance))).toBe(9);
  }
});

it('does not extend movement across inherited stops, recording breaks or unsupported clocks', () => {
  for (const timing of [{ inheritedTimerStopsMs: [6000] }, { discontinuities: [{ start: 6000, end: 6000, sharedEndpoint: true as const }] },
    { acquisitionClock: { verified: false, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 1 } }]) {
    expect(moving(recording(gapSpeed, denseDistance, { speedTiming: timing }))).toBe(moving(recording(gapSpeed, undefined, { speedTiming: timing })));
    expect(moving(recording(gapSpeed, denseDistance, { distanceTiming: timing }))).toBe(9);
  }

  const speed = gapSpeed.map(sample => sample.time === 4000 ? { ...sample, evidence: { sourceClockTimeMs: 4500 } } : sample);

  expect(moving(recording(speed, denseDistance))).toBe(moving(recording(speed)));
});

it('retains generated and supplied mixed lap movement within the activity timer', () => {
  for (const [timer, expectedLap, expected] of [[12, 6, 11], [10, 4, 9]]) {
    const first = new Lap(new Date(0), new Date(6000), 1, LapTypes.Manual);
    const second = new Lap(new Date(6000), new Date(12000), 2, LapTypes.Manual);

    first.addStat(new DataMovingTime(5));
    const a = recording(gapSpeed, denseDistance, { timer, laps: [first, second] });

    expect(first.getStat(DataMovingTime.type)?.getValue()).toBe(5);
    expect(second.getStat(DataMovingTime.type)?.getValue()).toBe(expectedLap);
    expect(moving(a)).toBe(expected);
  }
});

it('preserves a saved selected result but refuses affected crops, transfers and timer edits atomically', () => {
  const source = recording(gapSpeed, denseDistance);
  const selected = reopen(source, [DataSpeed.type]);
  const original = JSON.stringify(source.toJSON());

  expect(moving(selected)).toBe(12);
  expect(selected.hasStreamData(DataDistance.type)).toBe(false);
  selected.recalculate();
  expect(moving(selected)).toBe(12);
  const before = JSON.stringify(selected.toJSON());

  expect(() => selected.cropPrecise({ start: 1000, end: 12000 })).toThrow(/original native distance/i);
  expect(() => selected.editAndRecalculate(() => selected.setAllEvents([new DataStopEvent(1), new DataStartEvent(2)]))).toThrow(/original native distance/i);
  expect(JSON.stringify(selected.toJSON())).toBe(before);

  for (const target of [activity(), activity(13)]) {
    const previous = JSON.stringify(target.toJSON());

    expect(() => target.transferStreamsFrom(selected, { alignment: 'relative' })).toThrow(/original native distance/i);
    expect(JSON.stringify(target.toJSON())).toBe(previous);
    expect(JSON.stringify(selected.toJSON())).toBe(before);
  }

  selected.editAndRecalculate(() => selected.addStream(Stream.fromSamples(DataHeartRate.type, [speedRow(0, 120), speedRow(1, 120)])));
  expect(moving(selected)).toBe(12);
  expect(JSON.stringify(source.toJSON())).toBe(original);

  const distanceOnly = reopen(source, [DataDistance.type]);

  expect(moving(distanceOnly)).toBe(12);
  distanceOnly.recalculate();
  expect(moving(distanceOnly)).toBe(12);
});

it.each([1, 2, 3])('allows a whole transfer of uniformly sampled selected speed (%ss)', period => {
  const speed = Array.from({ length: 12 / period + 1 }, (_, index) => speedRow(index * period));
  const selected = reopen(recording(speed, denseDistance), [DataSpeed.type]);
  const target = activity();

  target.transferStreamsFrom(selected);
  expect(moving(target)).toBe(12);
});

it('allows a whole transfer of selected generated speed', () => {
  const source = activity();

  source.addStream(Stream.fromSamples(DataDistance.type, denseDistance));
  generate(source);
  const selected = reopen(source, [DataSpeed.type]);
  const target = activity();

  target.transferStreamsFrom(selected);
  expect(moving(target)).toBe(moving(source));
});

it.each([false, true])('requires the original counter even on a whole transfer of supplied zero (lap=%s)', withLap => {
  const original = recording(gapSpeed, denseDistance, { moving: 0 });
  const supplied = reopen(original, [DataSpeed.type]);
  const target = activity();
  const lap = new Lap(new Date(0), new Date(12000), 1, LapTypes.Manual);

  if (withLap) target.addLap(lap);
  const before = JSON.stringify(target.toJSON());
  const incoming = JSON.stringify(supplied.toJSON());

  expect(moving(supplied)).toBe(0);
  expect(() => target.transferStreamsFrom(supplied)).toThrow(/original native distance/i);
  expect(JSON.stringify(target.toJSON())).toBe(before);
  expect(JSON.stringify(supplied.toJSON())).toBe(incoming);
  target.transferStreamsFrom(original);
  expect(moving(target)).toBe(0);

  if (withLap) expect(lap.getStat(DataMovingTime.type)?.getValue()).toBe(12);
  else {
    target.cropPrecise({ start: 1000, end: 11000 });
    expect(moving(target)).toBe(10);
  }
});

it('recalculates the estimate when the distance input is edited, replaced or removed', () => {
  const source = recording(gapSpeed, denseDistance);
  const speed = source.getStream(DataSpeed.type).toJSON();
  const counter = source.getStream(DataDistance.type);

  if (!(counter instanceof Stream)) throw new Error('Expected native counter');
  const sample = counter.getSamples().find(point => point.time === 5000)!;

  source.editAndRecalculate(() => counter.updateSample(sample.id, 12));
  expect(moving(source)).toBe(9);
  source.editAndRecalculate(() => {
    source.removeStream(DataDistance.type);
    source.addStream(Stream.fromSamples(DataDistance.type, denseDistance));
  });
  expect(moving(source)).toBe(12);
  source.editAndRecalculate(() => source.removeStream(DataDistance.type));
  expect(moving(source)).toBe(9);
  expect(source.getStream(DataSpeed.type).toJSON()).toEqual(speed);
});

it('keeps the saved moving summary on event reads with incomplete laps and selected-out distance', () => {
  const lap = new Lap(new Date(0), new Date(6000), 1, LapTypes.Manual);

  lap.addStat(new DataMovingTime(5));
  const source = recording(gapSpeed, denseDistance, { laps: [lap] });
  const selected = reopen(source, [DataSpeed.type]);

  for (const a of [source, selected]) {
    const event = new Event('Synthetic', a.startDate, a.endDate, FileType.FIT);
    event.addActivity(a);
    expect(getEventSummaryStats(event).find(stat => stat.getType() === DataMovingTime.type)?.getValue()).toBe(12);
  }
});

it('cannot distinguish a hidden stop and compensating acceleration within three sparse periods', () => {
  const times = Array.from({ length: 31 }, (_, second) => second).filter(second => second % 6 < 4);
  const speed = times.map(second => speedRow(second));
  let counter = 0;

  const stoppedDistance = Array.from({ length: 31 }, (_, second) => {
    if (second) counter += second % 6 === 4 ? 0 : second % 6 === 5 ? 6 : 3;

    return speedRow(second, counter);
  });

  const sparse = stoppedDistance.filter(sample => times.includes(sample.time / 1000));

  expect(sparse).toEqual(times.map(second => speedRow(second, second * 3)));
  expect(moving(recording(speed, stoppedDistance, { duration: 30 }))).toBe(20);
  expect(moving(recording(speed, sparse, { duration: 30 }))).toBe(28);
});

it('corroborates omitted FIT speed fields before final stream selection', async () => {
  const encoder = new FitEncoder();
  const start = FitEncoder.toFitTimestamp(new Date('2026-01-01T10:00:00Z'));

  const field = (number: number, value: number, baseType = B.Uint8) => ({
    number, value, baseType, size: baseType === B.Uint32 ? 4 : baseType === B.Uint16 ? 2 : 1
  });

  encoder.writeMessage(0, [field(0, 4, B.Enum), field(1, 1, B.Uint16), field(4, start, B.Uint32)]);

  for (let second = 0; second <= 30; second++) encoder.writeMessage(20,
    [field(253, start + second, B.Uint32), field(5, second * 300, B.Uint32), ...(second % 6 < 4 ? [field(6, 3000, B.Uint16)] : [])], 1);

  encoder.writeMessage(18, [field(254, 0, B.Uint16), field(2, start, B.Uint32), field(253, start + 30, B.Uint32),
    field(5, 1, B.Enum), field(7, 30000, B.Uint32), field(8, 30000, B.Uint32)], 2);
  const bytes = new Uint8Array(encoder.close()).buffer;

  for (const includeTypes of [undefined, [DataSpeed.type]]) {
    const event = await EventImporterFIT.getFromArrayBuffer(bytes, new ActivityParsingOptions({ generateUnitStreams: false, streams: { includeTypes } }));
    const a = event.getFirstActivity();

    expect(a.getStat(DataMovingTime.type)?.getValue()).toBe(30);
    expect(a.getStat(DataDistance.type)?.getValue()).toBe(90);
    expect(a.getStat(DataSpeedAvg.type)?.getValue()).toBe(3);
    expect(a.hasStreamData(DataDistance.type)).toBe(includeTypes === undefined);
  }
});

it.each([[10, undefined, 5, 4, 9], [8, 4, 4, 4, 8]] as const)('uses the eventual default timer from supplied duration %s before adding lap estimates',
  (duration, supplied, expectedFirst, expectedSecond, expected) => {
    const first = new Lap(new Date(0), new Date(6000), 1, LapTypes.Manual);
    const second = new Lap(new Date(6000), new Date(12000), 2, LapTypes.Manual);

    if (supplied !== undefined) first.addStat(new DataMovingTime(supplied));
    const a = recording(gapSpeed, denseDistance, { suppliedDuration: duration, laps: [first, second] });

    expect(first.getStat(DataMovingTime.type)?.getValue()).toBe(expectedFirst);
    expect(second.getStat(DataMovingTime.type)?.getValue()).toBe(expectedSecond);
    expect(moving(a)).toBe(expected);
  });

it('requires the detached distance for a transfer to a sport with a lower moving threshold', () => {
  const speed = gapTimes.map(second => speedRow(second, 0.8));
  const distance = denseDistance.map(sample => ({ ...sample, value: sample.time / 1000 * 0.8 }));
  const source = recording(speed, distance, { sport: ActivityTypes.Cycling });
  const selected = reopen(source, [DataSpeed.type]);
  const target = activity(13);
  const before = JSON.stringify(target.toJSON());

  expect(moving(source)).toBe(0);
  expect(moving(selected)).toBe(0);
  expect(() => target.transferStreamsFrom(selected, { alignment: 'relative' })).toThrow(/original native distance/i);
  expect(JSON.stringify(target.toJSON())).toBe(before);
});

it('requires two matching measured speed steps on both sides of endpoint-only distance gaps', () => {
  const regular = [0, 1, 2, 3, 6, 7, 8, 9, 10, 11, 12];
  const speed = regular.map(second => speedRow(second));
  const sparse = regular.map(second => speedRow(second, second * 3));

  expect(moving(recording(speed))).toBe(10);
  expect(moving(recording(speed, sparse))).toBe(12);

  const variable = [0, 1, 2, 3, 6, 7, 9, 10, 11, 12];
  const variableSpeed = variable.map(second => speedRow(second));
  const variableDistance = variable.map(second => speedRow(second, second * 3));

  expect(moving(recording(variableSpeed, variableDistance))).toBe(moving(recording(variableSpeed)));
  expect(moving(recording(variableSpeed, denseDistance))).toBeGreaterThan(moving(recording(variableSpeed))!);
});

it('does not use a different recording cadence or an interrupted flank to qualify sparse distance', () => {
  const transition = [0, 1, 2, 3, 6, 8, 10, 12];
  const changingSpeed = transition.map(second => speedRow(second));
  const sparse = transition.map(second => speedRow(second, second * 3));

  expect(moving(recording(changingSpeed, sparse))).toBe(moving(recording(changingSpeed)));

  const regular = [0, 1, 2, 3, 6, 7, 8, 9, 10, 11, 12];
  const speed = regular.map(second => speedRow(second));
  const distance = regular.map(second => speedRow(second, second * 3));
  const pause: [number, number] = [1.25, 1.75];
  const options = { pause };

  expect(moving(recording(speed, distance, options))).toBe(moving(recording(speed, undefined, options)));
});

it.each([false, true])('an unresolved complete new mixed lap total cannot reuse the saved moving time (reverse=%s)', reverse => {
  const source = recording(gapSpeed, denseDistance);
  const full = reopen(source);
  const selected = reopen(source, [DataSpeed.type]);

  for (const [a, expected] of [[full, 6], [selected, undefined]] as const) {
    const first = new Lap(new Date(0), new Date(6000), 1, LapTypes.Manual);
    const second = new Lap(new Date(6000), new Date(12000), 2, LapTypes.Manual);

    first.addStat(new DataMovingTime(0));

    for (const lap of reverse ? [second, first] : [first, second]) a.addLap(lap);
    const before = JSON.stringify(a.toJSON());
    const event = new Event('Synthetic', a.startDate, a.endDate, FileType.FIT);

    event.addActivity(a);
    expect(getEventSummaryStats(event).find(stat => stat.getType() === DataMovingTime.type)?.getValue()).toBe(expected);
    expect(moving(a)).toBe(12);
    expect(JSON.stringify(a.toJSON())).toBe(before);
  }
});

it.each([[4, 8], [6, 6]])('requires a detached counter before transferring a recording with a temporary pause (%s–%s)', (stop, start) => {
  const pause: [number, number] = [stop, start];
  const original = recording(gapSpeed, denseDistance, { pause });
  const selected = reopen(original, [DataSpeed.type]);
  const target = activity();
  const previous = JSON.stringify(target.toJSON());
  const incoming = JSON.stringify(selected.toJSON());

  expect(() => target.transferStreamsFrom(selected)).toThrow(/original native distance/i);
  expect(JSON.stringify(target.toJSON())).toBe(previous);
  expect(JSON.stringify(selected.toJSON())).toBe(incoming);
  target.transferStreamsFrom(original);
  const full = reopen(target);

  full.editAndRecalculate(() => full.setAllEvents([]));
  expect(moving(full)).toBe(12);
});

it('requires the original counter before transferring a recording with a cadence transition', () => {
  const times = [0, 1, 2, 3, 4, 8, 10, 12, 14, 16, 18, 20, 22, 24];
  const speed = times.map(second => speedRow(second));
  const distance = Array.from({ length: 25 }, (_, second) => speedRow(second, second * 3));
  const original = recording(speed, distance, { duration: 24 });
  const selected = reopen(original, [DataSpeed.type]);
  const target = activity(24);
  const before = JSON.stringify(target.toJSON());
  const incoming = JSON.stringify(selected.toJSON());

  expect(() => target.transferStreamsFrom(selected)).toThrow(/original native distance/i);
  expect(JSON.stringify(target.toJSON())).toBe(before);
  expect(JSON.stringify(selected.toJSON())).toBe(incoming);
  target.transferStreamsFrom(original);

  const paused = reopen(target);
  paused.editAndRecalculate(() => paused.setAllEvents([new DataStopEvent(11), new DataStartEvent(12)]));
  expect(moving(paused)).toBe(21);
  const cropped = reopen(target);

  cropped.cropPrecise({ start: 1000, end: 11000 });
  expect(moving(cropped)).toBe(8);
});

it.each(['positions', 'omissions'] as const)('requires the counter when uniform speed has explicit timing %s', kind => {
  const speed = Array.from({ length: 13 }, (_, second) => speedRow(second)).map(sample => {
    if (kind !== 'positions' || sample.time !== 4000 && sample.time !== 6000) return sample;

    return { ...sample, evidence: { acquisitionPosition: sample.time === 4000 ? 4 : 8 } };
  });

  const distance = Array.from({ length: 25 }, (_, index) => speedRow(index / 2, index * 1.5));
  const speedTiming = kind === 'omissions' ? { omittedMeasurements: [{ times: [4500, 5500, 6500] }] } : undefined;
  const original = recording(speed, distance, { speedTiming });
  const selected = reopen(original, [DataSpeed.type]);
  const target = activity();
  const lap = new Lap(new Date(0), new Date(12000), 1, LapTypes.Manual);

  target.addLap(lap);
  const before = JSON.stringify(target.toJSON());
  const incoming = JSON.stringify(selected.toJSON());

  expect(() => target.transferStreamsFrom(selected)).toThrow(/original native distance/i);
  expect(JSON.stringify(target.toJSON())).toBe(before);
  expect(JSON.stringify(selected.toJSON())).toBe(incoming);
  target.transferStreamsFrom(original);
  expect(lap.getStat(DataMovingTime.type)?.getValue()).toBe(12);
});

it('distinguishes confirmed sparse acquisition positions and nominal cadence from conflicting declarations', () => {
  const speed = Array.from({ length: 13 }, (_, second) => speedRow(second)).map(sample =>
    sample.time === 4000 || sample.time === 6000 ? { ...sample, evidence: { acquisitionPosition: sample.time / 1000 } } : sample);

  const regular = reopen(recording(speed, denseDistance, { speedTiming: { nominalFrequencyHz: 1 } }), [DataSpeed.type]);

  const verified = reopen(recording(speed, denseDistance, { speedTiming: {
    acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 1 }
  } }), [DataSpeed.type]);

  const contradiction = reopen(recording(speed, denseDistance, { speedTiming: { nominalFrequencyHz: 2 } }), [DataSpeed.type]);
  const target = activity();

  for (const source of [regular, verified]) {
    target.transferStreamsFrom(source);
    expect(moving(target)).toBe(12);
  }

  const before = JSON.stringify(target.toJSON());

  expect(() => target.transferStreamsFrom(contradiction)).toThrow(/original native distance/i);
  expect(JSON.stringify(target.toJSON())).toBe(before);
});

it.each(['unknown', 'edited'] as const)('uses original-time %s speed observations when assessing transfer cadence', origin => {
  const speed = gapSpeed.map(sample => ({ ...sample, origin: sample.time === 4000 || sample.time === 8000 ? 'recorded' as const : origin }));
  const distance = Array.from({ length: 25 }, (_, index) => speedRow(index / 2, index * 1.5));
  const original = recording(speed, distance);
  const selected = reopen(original, [DataSpeed.type]);
  const target = activity();
  const lap = new Lap(new Date(0), new Date(12000), 1, LapTypes.Manual);

  target.addLap(lap);
  const before = JSON.stringify(target.toJSON());
  const incoming = JSON.stringify(selected.toJSON());

  expect(moving(original)).toBe(12);
  expect(() => target.transferStreamsFrom(selected)).toThrow(/original native distance/i);
  expect(JSON.stringify(target.toJSON())).toBe(before);
  expect(JSON.stringify(selected.toJSON())).toBe(incoming);
  target.transferStreamsFrom(original);
  expect(lap.getStat(DataMovingTime.type)?.getValue()).toBe(12);

  const noPair = speed.map(sample => ({ ...sample, origin: sample.time === 8000 ? origin : sample.origin }));
  const detached = reopen(recording(noPair, distance), [DataSpeed.type]);
  const receiver = activity();

  receiver.transferStreamsFrom(detached);
  expect(moving(receiver)).toBe(9);
});
