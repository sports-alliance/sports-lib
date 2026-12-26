import { DataTimerTime } from '../../data/data.timer-time';
import { DataPace } from '../../data/data.pace';
import { DataPaceAvg } from '../../data/data.pace-avg';
import { DataPaceMax } from '../../data/data.pace-max';
import { DataHeartRate } from '../../data/data.heart-rate';
import { DataHeartRateMax } from '../../data/data.heart-rate-max';
import { DataHeartRateAvg } from '../../data/data.heart-rate-avg';
import { DataPower } from '../../data/data.power';
import { DataPowerWork } from '../../data/data.power-work';
import { Lap } from '../../laps/lap';
import { LapTypes } from '../../laps/lap.types';
import { Activity } from '../../activities/activity';
import { activeRecordingDurationMs } from '../../activities/active-recording-timeline';
import { setRowBoundsOnClock } from '../../activities/activity-recording-timeline';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { ActivityTypes } from '../../activities/activity.types';
import { Creator } from '../../creators/creator';
import { DynamicDataLoader } from '../../data/data.store';
import { dependentMovementStream, movementSummaryFields } from '../../activities/activity-movement-families';
import { DataDistance } from '../../data/data.distance';
import { DataGNSSDistance } from '../../data/data.gnss-distance';
import { DataLatitudeDegrees } from '../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../data/data.longitude-degrees';
import { DataSpeed, DataSpeedKilometersPerHour } from '../../data/data.speed';
import { DataSpeedAvg } from '../../data/data.speed-avg';
import { DataSpeedMax } from '../../data/data.speed-max';
import { DataSpeedMin } from '../../data/data.speed-min';
import { DataMovingTime } from '../../data/data.moving-time';
import { DataStartPosition } from '../../data/data.start-position';
import { DataEndPosition } from '../../data/data.end-position';
import { DataStartEvent } from '../../data/data.start-event';
import { DataStopEvent } from '../../data/data.stop-event';
import { Stream } from '../../streams/stream';
import { cloneRecording, isNativeStream } from '../../streams/stream-views';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { ActivityUtilities } from './activity.utilities';
import { nativeSpeedRecording, nativeSpeedSummary } from './native-speed';
import { nativeCumulativeDistance, nativeGeographicDistance } from './native-movement';
import { nativeMovementClockIssues } from './native-movement-clock';
import type { ActivityInterface } from '../../activities/activity.interface';
import { isGeneratedStat } from '../../stats/generated-stat-ownership';
import type { NativeSampleInput, NativeTimingEvidence } from '../../streams/native-stream';

const longitudeForMeters = (meters: number) => meters * 180 / (6378137 * Math.PI);
const generate = ActivityUtilities.generateMissingStreamsAndStatsForActivity.bind(ActivityUtilities);

function activity(duration: number) {
  return new Activity(new Date(0), new Date(duration), ActivityTypes.Running, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));
}

function samples(a: ActivityInterface, type: string) {
  const stream = a.getStream(type);

  if (!isNativeStream(stream)) throw new Error('Expected native stream');

  return stream.getSamples();
}

function coordinates(a: Activity, latitude: readonly NativeSampleInput[], longitude: readonly NativeSampleInput[], timing?: NativeTimingEvidence) {
  a.addStream(Stream.fromSamples(DataLatitudeDegrees.type, latitude, timing));
  a.addStream(Stream.fromSamples(DataLongitudeDegrees.type, longitude, timing));
}

it.each(['counter', 'coordinates'])('requires an original distance interval for %s summaries', family => {
  const cases: { points: NativeSampleInput[]; expected?: number; pause?: boolean }[] = [
    { points: [] },
    { points: [{ time: 0, value: null }, { time: 1000, value: null }] },
    { points: [{ time: 0, value: 5 }] },
    { points: [{ time: 0, value: 5 }, { time: 1000, value: null, validity: 'invalid' }, { time: 2000, value: 7 }] },
    { points: [{ time: 0, value: 5 }, { time: 2000, value: 7, evidence: { discontinuityBefore: true } }] },
    { points: [{ time: 0, value: 5 }, { time: 1000, value: null }, { time: 2000, value: 7 }], expected: 2 },
    { points: [{ time: 0, value: 5 }, { time: 2000, value: 5 }], expected: 0 },
    { points: [{ time: 0, value: 5 }, { time: 2000, value: 7 }], expected: 0, pause: true }
  ];

  for (const { points, expected, pause } of cases) {
    const a = activity(3000);

    if (family === 'coordinates') coordinates(a, points.map(point => ({ ...point, value: point.value === null ? null : 0 })),
      points.map(point => ({ ...point, value: point.value === null ? null : longitudeForMeters(point.value) })));
    else a.addStream(Stream.fromSamples(DataDistance.type, points));

    if (pause) a.setAllEvents([new DataStopEvent(0)]);
    generate(a);
    const selected = new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } });

    for (const candidate of [a, a.clone(), EventImporterJSON.getActivityFromJSON(a.toJSON()), EventImporterJSON.getActivityFromJSON(a.toJSON(), selected)]) {
      generate(candidate);
      expect(candidate.getStat(DataDistance.type)?.getValue()).toBe(expected);

      if (family === 'coordinates') expect(candidate.getStat(DataGNSSDistance.type)?.getValue()).toBe(expected);
    }
  }
});

it.each([false, true])('retains the original path eligibility of a paused geographic counter (structural=%s)', broken => {
  const a = activity(3000);
  const points = [0, 1000, 2000].map((time, index) => ({ time, value: longitudeForMeters(index * 4), evidence: broken && index ? { discontinuityBefore: true } : undefined }));
  coordinates(a, points.map(point => ({ ...point, value: 0 })), points);
  a.setAllEvents([new DataStopEvent(0), new DataStartEvent(3)]);
  generate(a);
  const expected = broken ? undefined : 0;

  expect(a.getDistance()?.getValue()).toBe(expected);
  expect(a.getStat(DataGNSSDistance.type)?.getValue()).toBe(expected);
  expect(samples(a, DataDistance.type).slice(1).map(point => point.evidence?.discontinuityBefore)).toEqual([broken ? true : undefined, broken ? true : undefined]);

  for (const includeTypes of [[DataDistance.type], [DataGNSSDistance.type], [DataDistance.type, DataGNSSDistance.type]]) {
    const receiver = EventImporterJSON.getActivityFromJSON(a.toJSON(), new ActivityParsingOptions({ streams: { includeTypes } }));

    if (!(receiver instanceof Activity)) throw new Error('Expected native activity');
    receiver.transferStreamsFrom(receiver.clone());
    expect(receiver.getDistance()?.getValue()).toBe(expected);
    expect(receiver.getStat(DataGNSSDistance.type)?.getValue()).toBe(expected);
    expect(nativeSpeedRecording(receiver)).toBeNull();
  }
});

it.each([1, 4, 100])('keeps 420 m of movement at %s Hz, with native steps and repeated one-second fixes', hz => {
  for (const repeated of [false, true]) {
    const a = activity(120000);
    const points = Array.from({ length: 120 * hz + 1 }, (_, index) => ({ time: index * 1000 / hz, value: longitudeForMeters((repeated ? Math.floor(index / hz) : index / hz) * 3.5) }));

    coordinates(a, points.map(point => ({ ...point, value: 0 })), points);
    generate(a);
    const distance = samples(a, DataDistance.type), speed = samples(a, DataSpeed.type);

    expect(distance[0]).toMatchObject({ time: 0, value: 0 });
    expect(distance[distance.length - 1].value).toBeCloseTo(420, 10);
    expect(a.getStat(DataDistance.type)?.getValue()).toBe(420);
    expect(a.getStat(DataGNSSDistance.type)?.getValue()).toBe(420);
    expect(speed).toHaveLength(120 * hz);
    expect(speed[0].evidence?.interval).toEqual({ direction: 'ending', durationMs: 1000 / hz });
    const recording = nativeSpeedRecording(a)!;

    expect(nativeSpeedSummary(recording).average).toBeCloseTo(3.5, 10);
    expect(activeRecordingDurationMs(recording.timing.intervals)).toBe(120000);

    for (let second = 0; second < 120; second++) expect(nativeSpeedSummary(recording, { start: second * 1000, end: (second + 1) * 1000 }).average).toBeCloseTo(3.5, 8);
    expect(a.getStat(DataSpeedMax.type)?.getValue()).toBeCloseTo(repeated ? 3.5 * hz : 3.5, 8);
    expect(a.getStat(DataStartPosition.type)?.getValue()).toEqual({ latitudeDegrees: 0, longitudeDegrees: 0 });
    expect(a.getStat(DataEndPosition.type)?.getValue()).toEqual({ latitudeDegrees: 0, longitudeDegrees: longitudeForMeters(420) });
  }
});

it('requalifies legacy generated movement from complete native positions in one explicit refresh', () => {
  const types = [DataDistance.type, DataGNSSDistance.type, DataSpeed.type];
  const points = Array.from({ length: 17 }, (_, index) => ({ time: index * 250, value: longitudeForMeters(index * .75 + (index % 4 === 1 ? .35 : 0)) }));

  const create = (legacy: boolean) => {
    const result = activity(4000);
    coordinates(result, points.map(point => ({ ...point, value: 0 })), points);
    result.addStream(new Stream('Temperature', Array(5).fill(20)));
    result.addLap(new Lap(new Date(500), new Date(3500), 1, LapTypes.Manual));

    if (legacy) result.addStreams([new Stream(DataDistance.type, [0, 3, 6, 9, 12]),
      new Stream(DataGNSSDistance.type, [0, 3, 6, 9, 12]), new Stream(DataSpeed.type, [3, 3, 3, 3, null])]);
    result.recalculate();

    return result;
  };

  const fresh = create(false), earlier = create(true), wire = earlier.toJSON();
  const calculation = wire.recording!.calculationState!;
  calculation.generatedStreams.push(...types);
  delete calculation.movementSources;
  const original = EventImporterJSON.getActivityFromJSON(wire);
  const partial = EventImporterJSON.getActivityFromJSON(wire, new ActivityParsingOptions({ streams: { includeTypes: types } }));

  if (!(original instanceof Activity) || !(partial instanceof Activity)) throw new Error('Expected native activities');
  const saved = types.map(type => partial.getStream(type).getData().slice());
  const originals = [DataLatitudeDegrees.type, DataLongitudeDegrees.type].map(type => samples(original, type));

  original.editAndRecalculate(() => original.replaceStreamData('Temperature', Array(5).fill(21)));
  expect(types.map(type => original.getStream(type).getData())).toEqual(saved);
  partial.recalculate();
  expect(types.map(type => partial.getStream(type).getData())).toEqual(saved);
  original.recalculate();
  expect(types.map(type => samples(original, type))).toEqual(types.map(type => samples(fresh, type)));
  expect([DataLatitudeDegrees.type, DataLongitudeDegrees.type].map(type => samples(original, type))).toEqual(originals);
  expect(original.getStat(DataDistance.type)?.getValue()).toBe(fresh.getStat(DataDistance.type)?.getValue());
  expect(original.getLaps()[0].getStat(DataDistance.type)?.getValue()).toBe(fresh.getLaps()[0].getStat(DataDistance.type)?.getValue());
  const settled = original.toJSON();
  original.recalculate();
  expect(original.toJSON()).toEqual(settled);
});

it('requalifies earlier generated cumulative distance totals from complete independent counter support', () => {
  const source = activity(4000);
  source.addStream(Stream.fromSamples(DataDistance.type, Array.from({ length: 17 }, (_, index) => ({ time: index * 250, value: index * .25 }))));
  source.addLap(new Lap(new Date(1000), new Date(3000), 1, LapTypes.Manual));
  source.recalculate();
  const prior = source.toJSON();
  prior.stats[DataDistance.type] = 3.75;
  prior.laps![0].stats[DataDistance.type] = 1.75;
  const result = EventImporterJSON.getActivityFromJSON(prior);

  if (!(result instanceof Activity)) throw new Error('Expected native activity');
  expect(result.getStat(DataDistance.type)?.getValue()).toBe(3.75);
  result.recalculate();
  expect(result.getStat(DataDistance.type)?.getValue()).toBe(4);
  expect(result.getLaps()[0].getStat(DataDistance.type)?.getValue()).toBe(2);
  expect(samples(result, DataDistance.type)).toEqual(samples(source, DataDistance.type));

  const supplied = EventImporterJSON.getActivityFromJSON(prior);

  if (!(supplied instanceof Activity)) throw new Error('Expected native activity');
  supplied.addStat(new DataDistance(3.75));
  supplied.recalculate();
  expect(supplied.getStat(DataDistance.type)?.getValue()).toBe(3.75);
});

it('derives ending speed from precise independent distance endpoints without GPS or a grid clock', () => {
  const a = activity(5000);

  a.addStream(Stream.fromSamples(DataDistance.type, [{ time: 100.1, value: 100 }, { time: 4100.1, value: 112 }]));
  generate(a);
  expect(samples(a, DataSpeed.type)).toMatchObject([{ time: 4100.1, value: 3, origin: 'calculated', evidence: { interval: { direction: 'ending', durationMs: 4000 } } }]);
  expect(a.getStat(DataSpeedAvg.type)?.getValue()).toBe(3);
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(12);
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));
  const target = new Activity(new Date(6000), new Date(11000), ActivityTypes.Running, new Creator('Synthetic'));

  target.transferStreamsFrom(reopened, { alignment: 'relative' });
  expect(samples(reopened, DataSpeed.type)).toEqual(samples(a, DataSpeed.type));
  expect(samples(target, DataSpeed.type)).toMatchObject([{ time: 4100.1, value: 3, evidence: { interval: { direction: 'ending', durationMs: 4000 } } }]);
});

it('breaks movement at a longitude-only discontinuity, invalid fix and located pause', () => {
  const a = activity(8000);
  const times = Array.from({ length: 9 }, (_, index) => index * 1000);
  const lat = times.map(time => ({ time, value: 0 }));
  const lon = times.map((time, index) => ({ time, value: longitudeForMeters(index * 10), evidence: index === 2 ? { discontinuityBefore: true } : index === 4 ? { coordinateQuality: { fix: 'none' } } : undefined }));

  coordinates(a, lat, lon);
  a.setAllEvents([new DataStopEvent(5.5), new DataStartEvent(6.5)]);
  generate(a);
  expect(samples(a, DataSpeed.type).map(sample => sample.time)).toEqual([1000, 3000, 8000]);
  expect(nativeGeographicDistance(a)).toBeCloseTo(30, 10);
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(30);
  expect(samples(a, DataLongitudeDegrees.type)[4].evidence?.coordinateQuality).toEqual({ fix: 'none' });
});

it('resolves tied coordinates by shared record identity, including reversed component order', () => {
  const a = activity(2000);
  const point = (time: number, value: number, sourceRecordId: number) => ({ time, value, evidence: { sourceRecordId } });

  coordinates(a, [point(0, 0, 0), point(1000, 0, 1), point(1000, 0, 2), point(2000, 0, 3)],
    [point(0, 0, 0), point(1000, longitudeForMeters(10), 2), point(1000, longitudeForMeters(100), 1), point(2000, longitudeForMeters(20), 3)]);
  generate(a);
  const speed = samples(a, DataSpeed.type);

  expect(speed).toHaveLength(2);

  for (const sample of speed) expect(sample.value).toBeCloseTo(10, 10);
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(20);
  expect(samples(a, DataLatitudeDegrees.type)).toHaveLength(4);
  expect(samples(a, DataLongitudeDegrees.type)).toHaveLength(4);
});

it('does not pair independent stream-level sensor clocks', () => {
  const a = activity(1000);

  a.addStream(Stream.fromSamples(DataLatitudeDegrees.type, [{ time: 0, value: 0 }, { time: 1000, value: 0 }], { sensorId: 'a' }));
  a.addStream(Stream.fromSamples(DataLongitudeDegrees.type, [{ time: 0, value: 0 }, { time: 1000, value: 0.1 }], { sensorId: 'b' }));
  generate(a);
  expect(a.hasStreamData(DataSpeed.type)).toBe(false);
  expect(a.getStat(DataStartPosition.type)).toBeUndefined();
});

it('keeps the legitimate reported counter total while replacing its corroborated defective rates', () => {
  for (const corroborated of [true, false]) {
    const a = activity(120000);
    const counter = [{ time: 0, value: 0 }, { time: 276, value: 10790 }, ...Array.from({ length: 120 }, (_, index) => ({ time: (index + 1) * 1000, value: 10790 }))];

    a.addStream(Stream.fromSamples(DataDistance.type, counter));

    if (corroborated) {
      const points = Array.from({ length: 121 }, (_, index) => ({ time: index * 1000, value: longitudeForMeters(index * 10790.3 / 120) }));
      coordinates(a, points.map(point => ({ ...point, value: 0 })), points);
    }

    a.setDistance(new DataDistance(10790));
    generate(a);
    expect(samples(a, DataDistance.type).map(sample => sample.value)).toEqual(counter.map(sample => sample.value));
    expect(a.getStat(DataDistance.type)?.getValue()).toBe(10790);
    const maximum = nativeSpeedSummary(nativeSpeedRecording(a)!).extrema[1];

    expect(maximum).toBeCloseTo(corroborated ? 10790.3 / 120 : 10790 / .276, 7);
  }
});

it('retains the short path across the date line and genuinely stationary intervals', () => {
  const a = activity(2000);

  coordinates(a, [0, 1000, 2000].map(time => ({ time, value: 0 })), [{ time: 0, value: 179.999 }, { time: 1000, value: -179.999 }, { time: 2000, value: -179.999 }]);
  generate(a);
  const speed = samples(a, DataSpeed.type);

  expect(speed[0].value).toBeCloseTo(222.6389816, 6);
  expect(speed[1].value).toBe(0);
  expect(nativeGeographicDistance(a)).toBeCloseTo(222.6389816, 6);
});

it('retains a device zero distance and original recorded speed independently of changing geography', () => {
  const a = activity(2000);
  const supplied = new DataDistance(0);

  coordinates(a, [{ time: 0, value: 0 }, { time: 2000, value: 0 }], [{ time: 0, value: 0 }, { time: 2000, value: longitudeForMeters(100) }]);
  a.addStream(Stream.fromSamples(DataSpeed.type, [{ time: 0, value: 2 }, { time: 1000, value: 2 }, { time: 2000, value: 2 }]));
  a.setDistance(supplied);
  generate(a);
  expect(a.getStat(DataDistance.type)).toBe(supplied);
  expect(a.getStat(DataGNSSDistance.type)?.getValue()).toBe(100);
  expect(samples(a, DataSpeed.type).map(sample => sample.value)).toEqual([2, 2, 2]);
  expect(a.getStat(DataSpeedAvg.type)?.getValue()).toBe(2);
});

it('keeps sub-metre movement and turns even with wider stated coordinate accuracy', () => {
  const a = activity(750);
  const times = [0, 250, 500, 750], coordinateQuality = { horizontalAccuracy: 10, hdop: 2, fix: '3d' };

  coordinates(a, times.map((time, index) => ({ time, value: longitudeForMeters(index === 2 || index === 3 ? 0.25 : 0), evidence: { coordinateQuality } })),
    times.map((time, index) => ({ time, value: longitudeForMeters(index === 1 || index === 2 ? 0.25 : 0), evidence: { coordinateQuality } })));
  generate(a);
  expect(nativeGeographicDistance(a)).toBeCloseTo(0.75, 12);
  expect(samples(a, DataSpeed.type)).toHaveLength(3);

  for (const sample of samples(a, DataSpeed.type)) expect(sample.value).toBeCloseTo(1, 10);
  expect(samples(a, DataLatitudeDegrees.type)[2].evidence?.coordinateQuality).toEqual(coordinateQuality);
});


it.each([3, 6, 19, 30])('keeps exact verified rational endpoint support at %s Hz', hz => {
  const a = activity(2000);
  const observations = Array.from({ length: 2 * hz + 1 }, (_, index) => ({ time: Math.round(index * 1000 / hz), value: index * 3 / hz, evidence: { acquisitionPosition: index } }));

  a.addStream(Stream.fromSamples(DataDistance.type, observations, { timestampPrecisionMs: 1,
    acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: hz } }));
  generate(a);
  const speed = nativeSpeedRecording(a)!;

  expect(activeRecordingDurationMs(speed.timing.intervals)).toBe(2000);
  expect(nativeSpeedSummary(speed).average).toBeCloseTo(3, 10);
});


it.each([4, 100])('falls back to the original paired clock when a verified %s Hz declaration conflicts', hz => {
  for (const conflicting of [false, true]) {
    const a = activity(120000);
    const timeline = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: hz } };

    const positions = Array.from({ length: 120 * hz + 1 }, (_, index) => ({ time: (conflicting ? Math.floor(index / hz) : Math.round(index / hz)) * 1000,
      value: longitudeForMeters(3.5 * index / hz), evidence: { acquisitionPosition: index } }));

    coordinates(a, positions.map(point => ({ ...point, value: 0 })), positions, timeline);
    generate(a);
    const distance = nativeGeographicDistance(a)!;
    expect(distance).toBeCloseTo(conflicting ? 0 : 420, 8);

    if (conflicting) expect(a.hasStreamData(DataSpeed.type)).toBe(false);
    else expect(nativeSpeedSummary(nativeSpeedRecording(a)!).extrema[1]).toBeCloseTo(3.5, 8);
    expect(nativeMovementClockIssues(a, DataLatitudeDegrees.type).length > 0).toBe(conflicting);
    expect(nativeMovementClockIssues(a, DataLongitudeDegrees.type).length > 0).toBe(conflicting);
  }
});

it('uses the same resolved verified cumulative clock for the rate and supported 21 m total', () => {
  const a = activity(6000);

  const observations = Array.from({ length: 25 }, (_, index) => ({ time: Math.round(index / 4) * 1000, value: index * 0.875,
    evidence: { acquisitionPosition: index } }));

  a.addStream(Stream.fromSamples(DataDistance.type, observations, { timestampPrecisionMs: 1000,
    acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 250, periodDenominator: 1 } }));
  generate(a);
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(21);
  expect(nativeSpeedSummary(nativeSpeedRecording(a)!).average).toBe(3.5);
  expect(samples(a, DataDistance.type)).toHaveLength(25);
});

it('does not turn unsupported repaired cumulative endpoints into independent rates or distance', () => {
  const a = activity(4000);

  a.addStream(Stream.fromSamples(DataDistance.type, [0, 2, 100, 6, 8].map((value, index) => ({ time: index * 1000, value,
    origin: index === 2 ? 'repaired' : 'recorded' }))));
  generate(a);
  expect(samples(a, DataDistance.type)[2]).toMatchObject({ time: 2000, value: 100, origin: 'repaired' });
  expect(samples(a, DataSpeed.type).map(sample => [sample.time, sample.value])).toEqual([[1000, 2], [4000, 2]]);
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(4);
  expect(a.getStat(DataSpeedMax.type)?.getValue()).toBe(2);
});

it.each([false, true])('refreshes timer-owned native distance and speed on both pause edits and reopening (supplied=%s)', supplied => {
  const a = activity(4000);
  const points = Array.from({ length: 5 }, (_, index) => ({ time: index * 1000, value: longitudeForMeters(index * 2) }));

  coordinates(a, points.map(point => ({ ...point, value: 0 })), points);

  if (supplied) {
    a.setDistance(new DataDistance(8));
    a.addStat(new DataSpeedAvg(2.5));
  }

  generate(a);
  const opened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(opened instanceof Activity)) throw new Error('Expected native activity');
  opened.editAndRecalculate(() => opened.setAllEvents([new DataStopEvent(0.5), new DataStartEvent(3.5)]));
  expect(opened.getStat(DataDistance.type)?.getValue()).toBe(supplied ? 8 : 0);
  expect(opened.getStat(DataGNSSDistance.type)?.getValue()).toBe(0);
  expect(opened.getStat(DataSpeedAvg.type)?.getValue()).toBe(supplied ? 2.5 : undefined);
  expect(opened.hasStreamData(DataSpeed.type)).toBe(false);
  expect(opened.getStat(DataMovingTime.type)).toBeUndefined();
  const paused = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(opened.toJSON())));

  if (!(paused instanceof Activity)) throw new Error('Expected native activity');
  paused.editAndRecalculate(() => paused.setAllEvents([]));
  expect(paused.getStat(DataDistance.type)?.getValue()).toBe(8);
  expect(paused.getStat(DataGNSSDistance.type)?.getValue()).toBe(8);
  expect(paused.getStat(DataSpeedAvg.type)?.getValue()).toBeCloseTo(supplied ? 2.5 : 2);
  expect(paused.getStat(DataMovingTime.type)?.getValue()).toBe(4);
});


it.each([false, true])('retains independently verified intervals outside one conflicting raw clock group (paused=%s)', paused => {
  const a = activity(6000);
  const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 250, periodDenominator: 1 } };

  const positions = Array.from({ length: 25 }, (_, index) => ({ time: (index >= 8 && index < 12 ? Math.floor(index / 4) : Math.round(index / 4)) * 1000,
    value: longitudeForMeters(3.5 * index / 4), evidence: { acquisitionPosition: index } }));

  coordinates(a, positions.map(point => ({ ...point, value: 0 })), positions, timing);

  if (paused) a.setAllEvents([new DataStopEvent(5.25), new DataStartEvent(5.75)]);
  generate(a);
  const speed = nativeSpeedRecording(a)!;
  const intervals = speed.timing.intervals;

  expect(intervals.every(interval => interval.end <= 1250 || interval.start >= 3000)).toBe(true);
  expect(intervals[intervals.length - 1]).toMatchObject({ start: 5750, end: 6000 });
  expect(activeRecordingDurationMs(intervals)).toBe(paused ? 3750 : 4250);
  expect(nativeSpeedSummary(speed).average).toBeCloseTo(3.5, 10);
  expect(nativeMovementClockIssues(a, DataLatitudeDegrees.type)).toHaveLength(1);
});


it('keeps independently verified cumulative rates on either side of one unresolved raw timestamp group', () => {
  const a = activity(6000);

  const observations = Array.from({ length: 25 }, (_, index) => ({ time: (index >= 8 && index < 12 ? Math.floor(index / 4) : Math.round(index / 4)) * 1000,
    value: 3.5 * index / 4, evidence: { acquisitionPosition: index } }));

  a.addStream(Stream.fromSamples(DataDistance.type, observations, { timestampPrecisionMs: 1000,
    acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 250, periodDenominator: 1 } }));
  generate(a);
  const speed = nativeSpeedRecording(a)!;

  expect(activeRecordingDurationMs(speed.timing.intervals)).toBe(4250);
  expect(nativeSpeedSummary(speed).average).toBe(3.5);
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(14.875);
  expect(nativeMovementClockIssues(a, DataDistance.type)).toHaveLength(1);
});

it('retains independently recorded cumulative ownership over a tied repaired alternative', () => {
  const a = activity(2000);

  a.addStream(Stream.fromSamples(DataDistance.type, [{ time: 0, value: 0 }, { time: 1000, value: 2 },
    { time: 1000, value: 100, origin: 'repaired' }, { time: 2000, value: 4 }]));
  generate(a);
  expect(samples(a, DataSpeed.type).map(sample => sample.value)).toEqual([2, 2]);
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(4);
});

it('uses shared clock-group boundaries when only longitude has a conflicting verified timestamp', () => {
  const a = activity(6000);
  const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 250, periodDenominator: 1 } };

  const positions = Array.from({ length: 25 }, (_, index) => ({ time: Math.round(index / 4) * 1000,
    value: longitudeForMeters(3.5 * index / 4), evidence: { acquisitionPosition: index, sourceRecordId: index } }));

  coordinates(a, positions.map(point => ({ ...point, value: 0 })), positions.map((point, index) => index >= 8 && index < 12 ? { ...point, time: 2000 } : point), timing);
  generate(a);
  const speed = nativeSpeedRecording(a)!;

  expect(activeRecordingDurationMs(speed.timing.intervals)).toBe(4250);
  expect(nativeGeographicDistance(a)).toBeCloseTo(14.875, 9);
  expect(nativeSpeedSummary(speed).extrema[1]).toBeCloseTo(3.5, 9);
  expect(nativeMovementClockIssues(a, DataLatitudeDegrees.type)).toHaveLength(0);
  expect(nativeMovementClockIssues(a, DataLongitudeDegrees.type)).toHaveLength(1);
});


it('retains independently calculated pool-length distance without inferring an unsupported sensor speed', () => {
  const a = new Activity(new Date(0), new Date(20000), ActivityTypes.Swimming, new Creator('Synthetic'));

  a.addStream(Stream.fromSamples(DataDistance.type, [{ time: 0, value: 0, origin: 'calculated' }, { time: 20000, value: 25, origin: 'calculated' }], { sourceId: 'fit:length' }));
  generate(a);
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(25);
  expect(a.hasStreamData(DataSpeed.type)).toBe(false);
});

it.each(['missing', 'repaired'] as const)('ignores a tied %s alternative without independent acquisition evidence', kind => {
  const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 1 } };
  const recorded = Array.from({ length: 5 }, (_, index) => ({ time: index * 1000, value: index * 3.5, evidence: { acquisitionPosition: index } }));
  const alternative: NativeSampleInput = kind === 'missing' ? { time: 2000, value: null, validity: 'missing' } : { time: 2000, value: 100, origin: 'repaired' };

  for (const geographic of [false, true]) for (const before of [false, true]) {
    const a = activity(4000);
    const row = recorded.slice();
    const observations: NativeSampleInput[] = [...row.slice(0, before ? 2 : 3), alternative, ...row.slice(before ? 2 : 3)];

    if (geographic) coordinates(a, recorded.map(point => ({ ...point, value: 0 })), observations.map(point => ({ ...point, value: point.value == null ? null : longitudeForMeters(point.value) })), timing);
    else a.addStream(Stream.fromSamples(DataDistance.type, observations, timing));
    generate(a);
    expect(a.getStat(DataDistance.type)?.getValue()).toBe(14);
    expect(nativeSpeedSummary(nativeSpeedRecording(a)!).average).toBeCloseTo(3.5, 10);
    const source = geographic ? DataLongitudeDegrees.type : DataDistance.type;

    expect(nativeMovementClockIssues(a, source)).toHaveLength(0);
    expect(samples(a, source)).toHaveLength(6);
    const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

    expect(restored.getStat(DataDistance.type)?.getValue()).toBe(14);
  }
});

it('retains explicit invalid clock boundaries despite tied valid observations', () => {
  const a = activity(4000);
  const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 1 } };
  const observations: NativeSampleInput[] = Array.from({ length: 5 }, (_, index) => ({ time: index * 1000, value: index * 3.5, evidence: { acquisitionPosition: index } }));

  observations.splice(3, 0, { time: 2000, value: null, validity: 'invalid' });
  a.addStream(Stream.fromSamples(DataDistance.type, observations, timing));
  generate(a);
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(7);
  expect(nativeMovementClockIssues(a, DataDistance.type).length).toBeGreaterThan(0);
});

it('does not discard the only retained counter-derived speed on an effective timer edit', () => {
  const a = activity(4000);

  a.addStream(Stream.fromSamples(DataDistance.type, Array.from({ length: 5 }, (_, index) => ({ time: index * 1000, value: index * 2 }))));
  generate(a);
  const selected = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())), new ActivityParsingOptions({ streams: { includeTypes: [DataSpeed.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');

  const before = selected.toJSON();

  expect(() => selected.setAllEvents([new DataStopEvent(1), new DataStartEvent(2)])).toThrow('original native distance');
  expect(selected.toJSON()).toEqual(before);
  expect(selected.hasStaleCalculations()).toBe(false);
});

it.each([false, true])('preserves credible fractional crop edges when timer support changes (geography=%s)', geographic => {
  const a = activity(6000);
  const points = Array.from({ length: 7 }, (_, index) => ({ id: index, time: index * 1000, value: index * 2 }));

  if (geographic) coordinates(a, points.map(point => ({ ...point, value: 0 })), points.map(point => ({ ...point, value: longitudeForMeters(point.value) })));
  else a.addStream(Stream.fromSamples(DataDistance.type, points));
  generate(a);
  a.cropPrecise({ start: 500, end: 5500 });
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(10);
  expect(a.getStat(DataMovingTime.type)?.getValue()).toBe(5);
  const source = geographic ? DataLongitudeDegrees.type : DataDistance.type;
  const retained = samples(a, source);

  expect(retained.map(sample => sample.time)).toEqual([0, 500, 1500, 2500, 3500, 4500, 5000]);
  expect(retained.filter(sample => sample.origin === 'recorded').map(sample => sample.id)).toEqual([1, 2, 3, 4, 5]);
  expect(retained.filter(sample => sample.evidence?.cropBoundary).map(sample => sample.origin)).toEqual(['calculated', 'calculated']);

  if (geographic) {
    expect(a.getStat(DataStartPosition.type)?.getValue()).toEqual({ latitudeDegrees: 0, longitudeDegrees: longitudeForMeters(2) });
    expect(a.getStat(DataEndPosition.type)?.getValue()).toEqual({ latitudeDegrees: 0, longitudeDegrees: longitudeForMeters(10) });
  }

  const opened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(opened instanceof Activity)) throw new Error('Expected native activity');
  expect(samples(opened, source)).toEqual(retained);
  opened.editAndRecalculate(() => opened.setAllEvents([new DataStopEvent(1.5), new DataStartEvent(2.5)]));
  expect(opened.getStat(DataMovingTime.type)?.getValue()).toBe(4);
  expect(opened.getStat(DataDistance.type)?.getValue()).toBe(8);
  const clone = opened.clone();
  clone.editAndRecalculate(() => clone.setAllEvents([]));
  expect(clone.getStat(DataMovingTime.type)?.getValue()).toBe(5);
  expect(clone.getStat(DataDistance.type)?.getValue()).toBe(10);
  expect(opened.getStat(DataDistance.type)?.getValue()).toBe(8);
  expect(nativeSpeedSummary(nativeSpeedRecording(clone)!).average).toBeCloseTo(2, 10);
});

it('proportionally clips cumulative distance, rebases the calculated boundary and retains original values', () => {
  const a = activity(6000);

  a.addStream(Stream.fromSamples(DataDistance.type, [{ time: 0, value: 100 }, { time: 2000, value: 110 }, { time: 6000, value: 130 }]));
  generate(a);
  const first = a.clone(), second = a.clone();

  first.cropPrecise({ start: 0, end: 1250 });
  second.cropPrecise({ start: 1250, end: 6000 });
  expect(first.getStat(DataDistance.type)?.getValue()).toBe(6.25);
  expect(second.getStat(DataDistance.type)?.getValue()).toBe(23.75);
  expect(samples(second, DataDistance.type).map(sample => [sample.value, sample.origin, sample.evidence?.sourceValue])).toEqual([
    [0, 'calculated', undefined], [3.75, 'recorded', 110], [23.75, 'recorded', 130]
  ]);
  second.cropPrecise({ start: 100, end: 500 });
  expect(second.getStat(DataDistance.type)?.getValue()).toBe(2);
  expect(samples(second, DataDistance.type).every(sample => sample.evidence?.cropBoundary)).toBe(true);
});

it.each([false, true])('crops resolved acquisition positions without overwriting rounded source timestamps (geography=%s)', geographic => {
  const a = activity(6000);

  const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 250, periodDenominator: 1 },
    recordingSegments: [{ id: 1, start: 0, end: 6000 }] };

  const points = Array.from({ length: 25 }, (_, index) => ({ id: index, time: Math.round(index / 4) * 1000, value: index * 0.5,
    evidence: { acquisitionPosition: index, segmentId: 1 } }));

  if (geographic) coordinates(a, points.map(point => ({ ...point, value: 0 })), points.map(point => ({ ...point, value: longitudeForMeters(point.value) })), timing);
  else a.addStream(Stream.fromSamples(DataDistance.type, points, timing));
  generate(a);
  a.cropPrecise({ start: 125, end: 5875 });
  const source = geographic ? DataLongitudeDegrees.type : DataDistance.type;
  const originals = samples(a, source).filter(sample => sample.origin === 'recorded');

  expect(originals.map(sample => sample.id)).toEqual(Array.from({ length: 23 }, (_, index) => index + 1));
  expect(originals[0].time).toBe(-125);
  expect(originals[originals.length - 1].time).toBe(5875);
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(11.5);
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(restored instanceof Activity)) throw new Error('Expected native activity');
  restored.editAndRecalculate(() => restored.setAllEvents([new DataStopEvent(1.125), new DataStartEvent(2.125)]));
  expect(restored.getStat(DataDistance.type)?.getValue()).toBe(9.5);
  restored.editAndRecalculate(() => restored.setAllEvents([]));
  expect(restored.getStat(DataDistance.type)?.getValue()).toBe(11.5);
  expect(restored.getStat(DataMovingTime.type)?.getValue()).toBe(5.75);
});

it('uses length-owned cumulative distance even when an empty lap requests native support', () => {
  for (const withLap of [false, true]) {
    const a = new Activity(new Date(0), new Date(20000), ActivityTypes.Swimming, new Creator('Synthetic'));

    const points: NativeSampleInput[] = [
      { time: 0, value: 0, origin: 'calculated', evidence: { sourceId: 'fit:length' } },
      { time: 0, value: 0, evidence: { sourceId: 'fit:record:distance' } },
      { time: 20000, value: 25, origin: 'calculated', evidence: { sourceId: 'fit:length' } },
      { time: 20000, value: 11, evidence: { sourceId: 'fit:record:distance' } }
    ];

    if (withLap) a.addLap(new Lap(new Date(0), new Date(20000), 1, LapTypes.Manual));
    a.addStream(Stream.fromSamples(DataDistance.type, points));
    generate(a);
    expect(a.getStat(DataDistance.type)?.getValue()).toBe(25);

    if (withLap) expect(a.getLaps()[0].getStat(DataDistance.type)?.getValue()).toBe(25);
  }
});

it('uses selected geographic rate support for missing laps when GNSS distance is independently recorded', () => {
  const a = activity(120000);
  const times = [0, 276, ...Array.from({ length: 120 }, (_, index) => (index + 1) * 1000)];

  coordinates(a, times.map(time => ({ time, value: 0 })), times.map(time => ({ time, value: longitudeForMeters(time * 10790.3 / 120000) })));
  a.addStream(Stream.fromSamples(DataDistance.type, times.map(time => ({ time, value: time === 0 ? 0 : 10790 }))));
  a.addStream(Stream.fromSamples(DataGNSSDistance.type, [{ time: 0, value: 0 }, { time: 120000, value: 5 }]));
  a.setDistance(new DataDistance(10790));
  a.addLap(new Lap(new Date(0), new Date(60000), 1, LapTypes.Manual));
  a.addLap(new Lap(new Date(60000), new Date(120000), 2, LapTypes.Manual));
  generate(a);
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(10790);
  expect(a.getStat(DataGNSSDistance.type)?.getValue()).toBe(5);
  expect(a.getLaps().map(row => row.getStat(DataDistance.type)?.getValue())).toEqual([5395.15, 5395.15]);
});

it.each(['missing', 'repaired'] as const)('does not combine complementary tied coordinate rows (%s)', kind => {
  for (const extraIdentity of [false, true]) {
    const a = activity(4000);
    const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 1 } };
    const original = Array.from({ length: 5 }, (_, index) => ({ time: index * 1000, value: longitudeForMeters(index * 2), evidence: { acquisitionPosition: index } }));
    const alternative: NativeSampleInput = kind === 'missing' ? { time: 2000, value: null, validity: 'missing' } : { time: 2000, value: 0, origin: 'repaired' };
    const latitude: NativeSampleInput[] = original.map(sample => ({ ...sample, value: 0 }));
    const longitude: NativeSampleInput[] = original.slice();

    latitude.splice(2, 1, { time: 2000, value: 0, evidence: { acquisitionPosition: 2 } }, alternative);
    longitude.splice(2, 1, alternative, { time: 2000, value: longitudeForMeters(100), evidence: { acquisitionPosition: 2 } });

    if (extraIdentity) {
      const empty = { time: 2000, value: null, evidence: { sourceRecordId: 8 } };

      latitude.splice(4, 0, empty);
      longitude.splice(4, 0, empty);
    }

    coordinates(a, latitude, longitude, timing);
    generate(a);
    expect(a.getStat(DataDistance.type)?.getValue()).toBe(4);
    expect(nativeSpeedSummary(nativeSpeedRecording(a)!).extrema[1]).toBeCloseTo(2, 10);
  }
});

it('retains the original row association even when conflicting component positions refine to the same time', () => {
  const a = activity(4000);
  const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 500, periodDenominator: 1 } };
  const points = Array.from({ length: 9 }, (_, index) => ({ time: Math.round(index / 2) * 1000, value: longitudeForMeters(index), evidence: { acquisitionPosition: index } }));
  const lat: NativeSampleInput[] = points.map(sample => ({ ...sample, value: 0 }));
  const lon: NativeSampleInput[] = points.slice();

  lat.splice(1, 2, { time: 1000, value: 0, evidence: { acquisitionPosition: 1 } }, { time: 1000, value: null, evidence: { acquisitionPosition: 2 } });
  lon.splice(1, 2, { time: 1000, value: null, evidence: { acquisitionPosition: 2 } }, { time: 1000, value: longitudeForMeters(100), evidence: { acquisitionPosition: 1 } });
  coordinates(a, lat, lon, timing);
  generate(a);
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(5);
  expect(nativeSpeedSummary(nativeSpeedRecording(a)!).extrema[1]).toBeCloseTo(2);
});

it('retires old geographic ownership when original coordinates are replaced by an independent native counter', () => {
  const a = activity(4000);
  const points = Array.from({ length: 5 }, (_, index) => ({ time: index * 1000, value: longitudeForMeters(index * 2) }));

  coordinates(a, points.map(point => ({ ...point, value: 0 })), points);
  generate(a);
  a.editAndRecalculate(() => {
    a.removeStream(DataLatitudeDegrees.type);
    a.removeStream(DataLongitudeDegrees.type);
    a.removeStream(DataDistance.type);
    a.addStream(Stream.fromSamples(DataDistance.type, points.map((point, index) => ({ time: point.time, value: index * 3 }))));
  });
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(12);
  const opened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  for (const variant of [a, opened]) {
    if (!(variant instanceof Activity)) throw new Error('Expected native activity');
    variant.editAndRecalculate(() => variant.setAllEvents([new DataStopEvent(1), new DataStartEvent(3)]));
    expect(variant.getStat(DataDistance.type)?.getValue()).toBe(6);
    variant.clearStreams().recalculate();
    expect(() => variant.setAllEvents([])).not.toThrow();
  }
});

it('protects retained counter-derived Pace through selective transfer and pending timer serialization', () => {
  const full = activity(4000);

  full.addStream(Stream.fromSamples(DataDistance.type, Array.from({ length: 5 }, (_, index) => ({ time: index * 1000, value: index * 2 }))));
  generate(full);
  const selected = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(full.toJSON())), new ActivityParsingOptions({ streams: { includeTypes: [DataPace.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  const absolute = activity(4000), relative = new Activity(new Date(1000), new Date(5000), ActivityTypes.Running, new Creator('Synthetic'));

  absolute.transferStreamsFrom(selected, { alignment: 'absolute' });
  relative.transferStreamsFrom(selected, { alignment: 'relative' });

  for (const variant of [selected.clone(), EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(selected.toJSON()))), absolute, relative]) {
    if (!(variant instanceof Activity)) throw new Error('Expected native activity');
    const prior = JSON.parse(JSON.stringify(variant.toJSON()));

    expect(variant.getAllStreams().map(stream => stream.type)).toContain(DataPace.type);
    expect(() => variant.addEvent(new DataStopEvent(1))).toThrow('original native distance');
    expect(JSON.parse(JSON.stringify(variant.toJSON()))).toEqual(prior);
    variant.getAllEvents().push(new DataStopEvent(1));
    expect(variant.hasStaleCalculations()).toBe(true);
    expect(() => variant.recalculate()).toThrow('original native distance');
    const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(variant.toJSON())));

    if (!(restored instanceof Activity)) throw new Error('Expected native activity');
    expect(restored.hasStaleCalculations()).toBe(true);
    expect(() => restored.recalculate()).toThrow('original native distance');
    expect(restored.hasStreamData(DataPace.type)).toBe(true);
    restored.getAllEvents().pop();
    restored.recalculate();
    expect(restored.hasStaleCalculations()).toBe(false);
    expect(restored.hasStreamData(DataPace.type)).toBe(true);
  }
});

it.each([false, true])('rebases monotonic counter sections without losing a genuine reset (explicit break=%s)', segmented => {
  const a = activity(6000);
  const values = [2, 4, 6, 0, 3, 6, 9];
  const points = values.map((value, index) => ({ id: index, time: index * 1000, value, evidence: segmented ? { segmentId: index < 3 ? 0 : 1 } : undefined }));
  const timing = segmented ? { recordingSegments: [{ id: 0, start: 0, end: 2000 }, { id: 1, start: 3000, end: 6000 }] } : undefined;

  a.addStream(Stream.fromSamples(DataDistance.type, points, timing));
  generate(a);
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(13);
  a.cropPrecise({ start: 200, end: 5800 });
  expect(a.getStat(DataDistance.type)?.getValue()).toBeCloseTo(12, 12);
  const retained = samples(a, DataDistance.type);

  expect(retained.filter(sample => sample.origin === 'recorded').map(sample => sample.evidence?.sourceValue)).toEqual([4, 6, 0, 3, 6]);
  expect(retained.find(sample => sample.id === 3)?.value).toBe(0);
  expect(retained.every(sample => sample.value! >= 0)).toBe(true);
  const opened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(opened instanceof Activity)) throw new Error('Expected native activity');
  opened.editAndRecalculate(() => opened.setAllEvents([new DataStopEvent(3.8), new DataStartEvent(4.8)]));
  expect(opened.getStat(DataDistance.type)?.getValue()).toBeCloseTo(9, 12);
  opened.editAndRecalculate(() => opened.setAllEvents([]));
  expect(opened.getStat(DataDistance.type)?.getValue()).toBeCloseTo(12, 12);
});

it.each([false, true])('retains the inclusive half-precision clock through fractional crops and full-window reopening (geography=%s)', geographic => {
  const a = activity(6000);

  const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 500, periodDenominator: 1 },
    recordingSegments: [{ id: 1, start: 0, end: 6000 }] };

  const points = Array.from({ length: 13 }, (_, index) => ({ id: index, time: Math.round(index / 2) * 1000, value: index,
    evidence: { acquisitionPosition: index, segmentId: 1 } }));

  if (geographic) coordinates(a, points.map(point => ({ ...point, value: 0 })), points.map(point => ({ ...point, value: longitudeForMeters(point.value) })), timing);
  else a.addStream(Stream.fromSamples(DataDistance.type, points, timing));
  generate(a);
  a.cropPrecise({ start: .3, end: 5999.7 });
  const source = geographic ? DataLongitudeDegrees.type : DataDistance.type;

  expect(nativeMovementClockIssues(a, source)).toHaveLength(0);
  expect(a.getStat(DataDistance.type)?.getValue()).toBeCloseTo(11.9988, geographic ? 2 : 10);
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(restored instanceof Activity)) throw new Error('Expected native activity');
  const identities = samples(restored, source).filter(sample => sample.origin === 'recorded').map(sample => sample.id);

  restored.cropPrecise({ start: 0, end: 5999.4 });
  expect(samples(restored, source).filter(sample => sample.origin === 'recorded').map(sample => sample.id)).toEqual(identities);
  expect(nativeMovementClockIssues(restored, source)).toHaveLength(0);
  restored.cropPrecise({ start: .05, end: 5999.35 });
  expect(nativeMovementClockIssues(restored, source)).toHaveLength(0);
  expect(restored.getStat(DataDistance.type)?.getValue()).toBeCloseTo(11.9986, geographic ? 2 : 10);
});

it('retains explicit segment membership on a fractional verified six-hertz crop', () => {
  const a = activity(6000);

  const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 6 },
    recordingSegments: [{ id: 1, start: 0, end: 6000 }] };

  const points = Array.from({ length: 37 }, (_, index) => ({ id: index, time: Math.round(index / 6) * 1000, value: index / 3,
    evidence: { acquisitionPosition: index, segmentId: 1 } }));

  a.addStream(Stream.fromSamples(DataDistance.type, points, timing));
  generate(a);
  a.cropPrecise({ start: 1000 / 6, end: 6000 - 1000 / 6 });
  expect(samples(a, DataDistance.type).filter(sample => sample.origin === 'recorded').map(sample => sample.id)).toEqual(Array.from({ length: 35 }, (_, index) => index + 1));
  expect(a.getStat(DataDistance.type)?.getValue()).toBeCloseTo(34 / 3, 10);
  const opened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(opened instanceof Activity)) throw new Error('Expected native activity');
  opened.cropPrecise({ start: 0, end: opened.getRecordingTimeline().end });
  expect(samples(opened, DataDistance.type).map(sample => sample.id)).toEqual(samples(a, DataDistance.type).map(sample => sample.id));
  expect(opened.getStat(DataDistance.type)?.getValue()).toBeCloseTo(34 / 3, 10);
});

it('retains the original precise counter clock over a non-grid fractional crop', () => {
  const a = activity(6000);
  const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 250, periodDenominator: 1 } };
  const points = Array.from({ length: 25 }, (_, index) => ({ time: Math.round(index / 4) * 1000, value: index * .5, evidence: { acquisitionPosition: index } }));

  a.addStream(Stream.fromSamples(DataDistance.type, points, timing));
  generate(a);
  a.cropPrecise({ start: 250.05, end: 5487.92 });
  expect(a.getStat(DataDistance.type)?.getValue()).toBeCloseTo(10.47574, 10);
  expect(nativeMovementClockIssues(a, DataDistance.type)).toHaveLength(0);
});

it('preserves actual negative counters and ignores repaired anchors while rebasing eligible sections', () => {
  const a = activity(4000);

  a.addStream(Stream.fromSamples(DataDistance.type, [{ time: 0, value: 50, origin: 'repaired' }, { time: 1000, value: -3 },
    { time: 2000, value: 100 }, { time: 3000, value: 104 }, { time: 4000, value: 108 }]));
  generate(a);
  a.cropPrecise({ start: 500, end: 3500 });
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(6);
  expect(samples(a, DataDistance.type).map(sample => sample.value)).toEqual([-3, 0, 4, 6]);
});

function frontLoadedCounter(recordedSpeed: boolean, laps = false, genuine = false): Activity {
  const a = activity(120000);
  const times = [0, 276, ...Array.from({ length: 120 }, (_, index) => (index + 1) * 1000)];

  coordinates(a, times.map(time => ({ time, value: 0 })), times.map(time => ({ time, value: longitudeForMeters(time * 10790.3 / 120000) })));
  a.addStream(Stream.fromSamples(DataDistance.type, times.map(time => ({ time, value: genuine ? time * .002 : time === 0 ? 0 : 10790 }))));

  if (recordedSpeed) a.addStream(Stream.fromSamples(DataSpeed.type, times.map(time => ({ time, value: 5 }))));

  if (laps) {
    a.addLap(new Lap(new Date(0), new Date(60000), 1, LapTypes.Manual));
    a.addLap(new Lap(new Date(60000), new Date(120000), 2, LapTypes.Manual));
  }

  return a;
}

it.each([false, true])('derives consistent selected distance independently of measured speed and missing laps (%s)', recordedSpeed => {
  for (const withLaps of [false, true]) {
    const a = frontLoadedCounter(recordedSpeed, withLaps);

    generate(a);
    expect(a.getStat(DataDistance.type)?.getValue()).toBe(10790.3);
    expect(a.getStat(DataSpeedMax.type)?.getValue()).toBeCloseTo(recordedSpeed ? 5 : 10790.3 / 120, 7);

    if (withLaps) expect(a.getLaps().map(row => row.getStat(DataDistance.type)?.getValue())).toEqual([5395.15, 5395.15]);
    const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

    if (!(restored instanceof Activity)) throw new Error('Expected native activity');

    if (recordedSpeed) restored.editAndRecalculate(() => restored.removeStream(DataSpeed.type));
    restored.editAndRecalculate(() => restored.setAllEvents([new DataStopEvent(30), new DataStartEvent(60)]));
    expect(restored.getStat(DataDistance.type)?.getValue()).toBeCloseTo(10790.3 * .75, 1);
    expect(restored.getStat(DataSpeedMax.type)?.getValue()).toBeCloseTo(10790.3 / 120, 7);
    restored.editAndRecalculate(() => restored.setAllEvents([]));
    expect(restored.getStat(DataDistance.type)?.getValue()).toBe(10790.3);
    expect(restored.getStat(DataSpeedMax.type)?.getValue()).toBeCloseTo(10790.3 / 120, 7);
  }
});

it.each([[100, 60200], [10000, 70000], [60000, 119900]])('clips the independently selected geometry of a rejected counter (%s to %s)', (start, end) => {
  const a = frontLoadedCounter(false);

  a.setDistance(new DataDistance(10790));
  generate(a);
  a.cropPrecise({ start, end });
  const expected = (end - start) * 10790.3 / 120000;

  expect(a.getStat(DataDistance.type)?.getValue()).toBeCloseTo(expected, 1);
  expect(samples(a, DataDistance.type).every(sample => sample.origin === 'recorded' && sample.value === 10790)).toBe(true);
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(restored instanceof Activity)) throw new Error('Expected native activity');
  restored.editAndRecalculate(() => restored.setAllEvents([new DataStopEvent(20), new DataStartEvent(30)]));
  expect(restored.getStat(DataSpeedMax.type)?.getValue()).toBeCloseTo(10790.3 / 120, 7);
  restored.editAndRecalculate(() => restored.setAllEvents([]));
  expect(restored.getStat(DataDistance.type)?.getValue()).toBeCloseTo(expected, 1);
});

it('binds counter assessment to native sources and rejects a changed verdict on reopening', () => {
  for (const genuine of [false, true]) {
    const a = frontLoadedCounter(true, true, genuine);

    generate(a);
    const json = JSON.parse(JSON.stringify(a.toJSON()));
    const association = json.recording.calculationState.counterMovement;

    expect(association.kind).toBe(genuine ? 'counter' : 'geographic');
    association.kind = genuine ? 'geographic' : 'counter';
    expect(() => EventImporterJSON.getActivityFromJSON(json)).toThrow('counter movement association');
  }
});

it('reassesses a formerly rejected counter after an independent source replacement', () => {
  const a = frontLoadedCounter(false, true);

  generate(a);
  a.editAndRecalculate(() => {
    a.removeStream(DataDistance.type);
    a.addStream(Stream.fromSamples(DataDistance.type, Array.from({ length: 121 }, (_, index) => ({ time: index * 1000, value: index * 2 }))));
  });
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(240);
  expect(a.getStat(DataSpeedMax.type)?.getValue()).toBe(2);
});

it.each([6, 11, 24, 30])('sums contiguous moving support on the same fractional timeline as the timer (%s Hz)', hz => {
  const a = activity(6000);
  const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: hz } };
  const points = Array.from({ length: 6 * hz + 1 }, (_, index) => ({ time: Math.round(index / hz) * 1000, value: 193 + 2 * index / hz, evidence: { acquisitionPosition: index } }));

  a.addStream(Stream.fromSamples(DataDistance.type, points, timing));
  generate(a);
  a.cropPrecise({ start: 1000 / (2 * hz), end: 6000 - 1000 / (2 * hz) });
  a.editAndRecalculate(() => a.setAllEvents([new DataStopEvent(1), new DataStartEvent(2)]));
  a.editAndRecalculate(() => a.setAllEvents([]));
  expect(a.getStat(DataMovingTime.type)?.getValue()).toBe(a.getTimer()?.getValue());
});

it('retains the independent selected path after editing the generated GNSS stream, including native reopening', () => {
  const a = frontLoadedCounter(true, true);

  generate(a);
  const gnss = a.getStream(DataGNSSDistance.type);

  if (!isNativeStream(gnss)) throw new Error('Expected native geographic stream');
  const midpoint = gnss.getSamples().find(sample => sample.time === 60000)!;

  a.editAndRecalculate(() => gnss.updateSample?.(midpoint.id, 5340));
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');

  for (const variant of [a, reopened]) {
    variant.getLaps().forEach(row => row.removeStat(DataDistance.type));
    variant.recalculate();
    expect(variant.getLaps().map(row => row.getStat(DataDistance.type)?.getValue())).toEqual([5395.15, 5395.15]);
  }
});

it('retains a corroborated rejected counter on native selection and reassesses if the verdict was removed', () => {
  const a = frontLoadedCounter(true, true);

  generate(a);
  const json = JSON.parse(JSON.stringify(a.toJSON()));
  delete json.recording.calculationState.counterMovement;
  const reopened = EventImporterJSON.getActivityFromJSON(json);

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
  reopened.editAndRecalculate(() => reopened.removeStream(DataSpeed.type));
  expect(reopened.getStat(DataSpeedMax.type)?.getValue()).toBeCloseTo(10790.3 / 120, 7);
  const selected = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(reopened.toJSON())), new ActivityParsingOptions({ streams: { includeTypes: [DataSpeed.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  expect(selected.getStat(DataSpeedMax.type)?.getValue()).toBeCloseTo(10790.3 / 120, 7);
  expect(() => selected.setAllEvents([new DataStopEvent(30)])).toThrow('original native coordinates');
});

it('keeps exact moving time at the two separated verified fractional active runs', () => {
  const a = activity(6000);
  const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 6 }, recordingSegments: [{ id: 1, start: 0, end: 6000 }] };
  const points = Array.from({ length: 37 }, (_, index) => ({ time: Math.round(index / 6) * 1000, value: 193 + 2 * index / 6, evidence: { acquisitionPosition: index, segmentId: 1 } }));

  a.addStream(Stream.fromSamples(DataDistance.type, points, timing));
  generate(a);
  a.cropPrecise({ start: 333.3333333333333, end: 5666.666666666667 });
  a.editAndRecalculate(() => a.setAllEvents([new DataStopEvent(1.6666666666666667), new DataStartEvent(2.6666666666666665)]));
  expect(a.getStat(DataMovingTime.type)?.getValue()).toBe(a.getTimer()?.getValue());
});

it('reassesses independently edited geographic evidence instead of reusing an old counter rejection', () => {
  const a = frontLoadedCounter(false);

  generate(a);
  expect(a.getStat(DataSpeedMax.type)?.getValue()).toBeCloseTo(10790.3 / 120, 7);
  const longitude = a.getStream(DataLongitudeDegrees.type);

  if (!isNativeStream(longitude)) throw new Error('Expected native coordinates');
  a.editAndRecalculate(() => longitude.replaceSamples?.(longitude.getSamples().map(sample => ({ ...sample, value: 0 }))));
  expect(a.getStat(DataSpeedMax.type)?.getValue()).toBeCloseTo(10790 / .276, 6);
});

it.each([6, 14])('does not round separate fractional moving runs before combining them (%s Hz)', hz => {
  for (const geographic of [false, true]) {
    const a = activity(6000);
    const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: hz }, recordingSegments: [{ id: 1, start: 0, end: 6000 }] };
    const points = Array.from({ length: 6 * hz + 1 }, (_, index) => ({ time: Math.round(index / hz) * 1000, value: 193 + 2 * index / hz, evidence: { acquisitionPosition: index, segmentId: 1 } }));

    if (geographic) coordinates(a, points.map(point => ({ ...point, value: 0 })), points.map(point => ({ ...point, value: longitudeForMeters(point.value) })), timing);
    else a.addStream(Stream.fromSamples(DataDistance.type, points, timing));
    generate(a);
    a.cropPrecise({ start: 125.001, end: 5874.999 });
    const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

    if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
    reopened.editAndRecalculate(() => reopened.setAllEvents([new DataStopEvent(1.874999), new DataStartEvent(2.874999)]));
    reopened.editAndRecalculate(() => reopened.setAllEvents([]));
    expect(reopened.getStat(DataMovingTime.type)?.getValue()).toBe(5.749998);
    expect(reopened.getTimer()?.getValue()).toBe(5.749998);
  }
});

it('still rejects moving time genuinely longer than a supplied positive timer', () => {
  const a = activity(1000);

  a.addStream(Stream.fromSamples(DataSpeed.type, [{ time: 0, value: 2, evidence: { interval: { direction: 'starting', durationMs: 1000 } } }]));
  const shorter = a.clone();

  a.setTimer(new DataTimerTime(1));
  generate(a);
  expect(a.getStat(DataMovingTime.type)?.getValue()).toBe(1);
  shorter.setTimer(new DataTimerTime(.9999999999999999));
  generate(shorter);
  expect(shorter.getStat(DataMovingTime.type)).toBeUndefined();
});

it.each([false, true])('preserves a complete tied coordinate row with an extra missing or repaired field (record identity=%s)', identified => {
  const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 1 } };
  const points = Array.from({ length: 5 }, (_, index) => ({ time: index * 1000, value: longitudeForMeters(index * 2), evidence: { acquisitionPosition: index, sourceRecordId: identified ? index : undefined } }));

  for (const repaired of [false, true]) for (const before of [false, true]) {
    const a = activity(4000);
    const latitude = points.map(sample => ({ ...sample, value: 0 }));
    const longitude: NativeSampleInput[] = points.slice();
    const evidence = { acquisitionPosition: 2, sourceRecordId: identified ? 2 : undefined };

    longitude.splice(before ? 2 : 3, 0, repaired ? { time: 2000, value: longitudeForMeters(100), origin: 'repaired', evidence } : { time: 2000, value: null, evidence });
    coordinates(a, latitude, longitude, timing);
    generate(a);
    expect(a.getStat(DataDistance.type)?.getValue()).toBe(8);
    expect(nativeSpeedSummary(nativeSpeedRecording(a)!).extrema[1]).toBeCloseTo(2, 10);
    expect(samples(a, DataLongitudeDegrees.type)).toHaveLength(6);
    expect(nativeMovementClockIssues(a, DataLongitudeDegrees.type)).toHaveLength(0);
  }
});

it.each([false, true])('interrupts support on a missing field carrying an explicit source break (geography=%s)', geographic => {
  for (const identified of [false, true]) {
    const a = activity(4000);
    const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 1 } };
    const points = Array.from({ length: 5 }, (_, index) => ({ time: index * 1000, value: index * 2, evidence: { acquisitionPosition: index, sourceRecordId: identified ? 2 * index : undefined } }));
    const raw: NativeSampleInput[] = points.slice();

    raw.splice(2, 0, { time: 2000, value: null, evidence: { acquisitionPosition: 2, sourceRecordId: identified ? 3 : undefined, discontinuityBefore: true } });

    if (geographic) coordinates(a, points.map(sample => ({ ...sample, value: 0 })), raw.map(sample => ({ ...sample, value: sample.value == null ? null : longitudeForMeters(sample.value) })), timing);
    else a.addStream(Stream.fromSamples(DataDistance.type, raw, timing));
    generate(a);
    expect(a.getStat(DataDistance.type)?.getValue()).toBe(6);
    expect(a.getStat(DataMovingTime.type)?.getValue()).toBe(3);
  }
});

it.each([DataSpeed.type, DataPace.type])('requires full geographic source restoration before an effective timer edit of selected %s', type => {
  const original = activity(4000);
  const points = Array.from({ length: 5 }, (_, index) => ({ time: index * 1000, value: longitudeForMeters(index * 2) }));

  coordinates(original, points.map(sample => ({ ...sample, value: 0 })), points);
  generate(original);
  const selected = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(original.toJSON())), new ActivityParsingOptions({ streams: { includeTypes: [type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  const prior = JSON.parse(JSON.stringify(selected.toJSON()));
  const latitude = original.getStream(DataLatitudeDegrees.type), longitude = original.getStream(DataLongitudeDegrees.type);
  const pause = [new DataStopEvent(1), new DataStartEvent(3)];

  expect(() => selected.editAndRecalculate(() => {
    selected.addStream(cloneRecording(latitude));
    selected.setAllEvents(pause);
  })).toThrow('original native coordinates');
  expect(JSON.parse(JSON.stringify(selected.toJSON()))).toEqual(prior);
  const disposed = selected.clone();

  disposed.editAndRecalculate(() => disposed.clearStreams().setAllEvents(pause));
  expect(disposed.hasStaleCalculations()).toBe(false);
  selected.editAndRecalculate(() => {
    selected.addStream(cloneRecording(latitude));
    selected.addStream(cloneRecording(longitude));
    selected.setAllEvents(pause);
  });
  expect(selected.getStat(DataDistance.type)?.getValue()).toBe(4);
});

it('preserves a pending full-source timer edit across native JSON before recalculation', () => {
  const a = activity(4000);
  const points = Array.from({ length: 5 }, (_, index) => ({ time: index * 1000, value: longitudeForMeters(index * 2) }));

  coordinates(a, points.map(sample => ({ ...sample, value: 0 })), points);
  generate(a);
  a.getAllEvents().push(new DataStopEvent(1), new DataStartEvent(3));
  expect(a.hasStaleCalculations()).toBe(true);
  const opened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(opened instanceof Activity)) throw new Error('Expected native activity');
  expect(opened.hasStaleCalculations()).toBe(true);
  opened.recalculate();
  expect(opened.getStat(DataDistance.type)?.getValue()).toBe(4);
  expect(opened.getStat(DataMovingTime.type)?.getValue()).toBe(2);
  expect(opened.hasStaleCalculations()).toBe(false);
});


it.each([false, true])('assesses an original rejected counter before its first precise crop (generated=%s)', generated => {
  const a = frontLoadedCounter(false, true);

  if (generated) {
    generate(a);
    const longitude = a.getStream(DataLongitudeDegrees.type);

    if (!isNativeStream(longitude)) throw new Error('Expected native coordinates');
    const point = longitude.getSamples().find(sample => sample.time === 20000)!;

    longitude.updateSample?.(point.id, point.value! + longitudeForMeters(1));
  }

  a.cropPrecise({ start: 100, end: 60200 });
  expect(a.getStat(DataDistance.type)?.getValue()).toBeCloseTo(5404.14, 2);
  expect(samples(a, DataDistance.type).every(sample => sample.value === 10790)).toBe(true);
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
  expect(reopened.getStat(DataDistance.type)?.getValue()).toBeCloseTo(5404.14, 2);
  const longitude = reopened.getStream(DataLongitudeDegrees.type);

  if (!isNativeStream(longitude)) throw new Error('Expected native coordinates');
  const point = longitude.getSamples().find(sample => sample.time === 19900)!;

  reopened.editAndRecalculate(() => longitude.updateSample?.(point.id, point.value! + longitudeForMeters(1)));
  expect(reopened.getStat(DataDistance.type)?.getValue()).toBeCloseTo(5404.14, 2);
  expect(reopened.getStat(DataSpeedMax.type)?.getValue()).toBeLessThan(100);
});

it.each([false, true])('treats a consumer-edited generated distance as an independent counter (laps=%s)', laps => {
  const a = activity(4000);
  const points = Array.from({ length: 5 }, (_, index) => ({ time: index * 1000, value: longitudeForMeters(index * 2) }));

  coordinates(a, points.map(sample => ({ ...sample, value: 0 })), points);

  if (laps) a.addLap(new Lap(new Date(0), new Date(4000), 1, LapTypes.Manual));
  generate(a);
  const distance = a.getStream(DataDistance.type);

  if (!isNativeStream(distance)) throw new Error('Expected native distance');
  const rows = distance.getSamples(), last = rows[rows.length - 1];

  a.editAndRecalculate(() => distance.updateSample?.(last.id, 8.125));
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(8.125);
  expect(a.getStat(DataGNSSDistance.type)?.getValue()).toBe(8);

  if (laps) expect(a.getLaps()[0].getStat(DataDistance.type)?.getValue()).toBe(8.125);
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
  reopened.recalculate();
  expect(reopened.getStat(DataDistance.type)?.getValue()).toBe(8.125);
});

it('uses retained generated geographic distance for selective cropping and rejects an edited fallback speed', () => {
  const a = frontLoadedCounter(false, true);

  generate(a);
  const json = JSON.parse(JSON.stringify(a.toJSON()));
  const gnss = EventImporterJSON.getActivityFromJSON(json, new ActivityParsingOptions({ streams: { includeTypes: [DataGNSSDistance.type] } }));
  const selective = EventImporterJSON.getActivityFromJSON(json, new ActivityParsingOptions({ streams: { includeTypes: [DataDistance.type, DataSpeed.type] } }));

  if (!(gnss instanceof Activity) || !(selective instanceof Activity)) throw new Error('Expected native activity');
  gnss.cropPrecise({ start: 100, end: 60200 });
  expect(gnss.getStat(DataDistance.type)?.getValue()).toBeCloseTo(5404.14, 2);
  const speed = selective.getStream(DataSpeed.type);

  if (!isNativeStream(speed)) throw new Error('Expected native speed');
  selective.editAndRecalculate(() => speed.updateSample?.(speed.getSamples()[15].id, 1));
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(selective.toJSON())));

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
  const before = JSON.parse(JSON.stringify(reopened.toJSON()));

  expect(() => reopened.cropPrecise({ start: 100, end: 60200 })).toThrow('requires the original native coordinates');
  expect(JSON.parse(JSON.stringify(reopened.toJSON()))).toEqual(before);
});


it.each([6, 60])('shares the final native moving and timer duration rounding at %s Hz', hz => {
  const a = activity(6000);
  const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: hz }, recordingSegments: [{ id: 1, start: 0, end: 6000 }] };
  const points = Array.from({ length: 6 * hz + 1 }, (_, index) => ({ time: Math.round(index / hz) * 1000, value: 2 * index / hz, evidence: { acquisitionPosition: index, segmentId: 1 } }));
  const cut = 2000 / hz;

  a.addStream(Stream.fromSamples(DataDistance.type, points, timing));
  generate(a);
  a.cropPrecise({ start: cut, end: 6000 - cut });
  a.editAndRecalculate(() => a.setAllEvents(hz === 6 ? [new DataStopEvent(.3333333333333333), new DataStartEvent(.6666666666666667)] : [new DataStopEvent((2000-cut)/1000), new DataStartEvent((3000-cut)/1000)]));
  expect(a.getStat(DataMovingTime.type)?.getValue()).toBe(a.getTimer()?.getValue());
});


it('does not treat an unrelated added pace stream as disposal of retained geographic summaries', () => {
  const a = activity(4000);
  const points = Array.from({ length: 5 }, (_, index) => ({ time: index * 1000, value: longitudeForMeters(index * 2) }));

  coordinates(a, points.map(sample => ({ ...sample, value: 0 })), points);
  a.addStream(Stream.fromSamples(DataHeartRate.type, points.map(sample => ({ ...sample, value: 120 }))));
  generate(a);
  const selected = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())), new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  const before = JSON.parse(JSON.stringify(selected.toJSON()));

  expect(() => selected.editAndRecalculate(() => {
    selected.addStream(Stream.fromSamples(DataPace.type, points.map(sample => ({ ...sample, value: 500 }))));
    selected.setAllEvents([new DataStopEvent(1), new DataStartEvent(3)]);
  })).toThrow('original native coordinates');
  expect(JSON.parse(JSON.stringify(selected.toJSON()))).toEqual(before);
});

it('retains the pending timer key for recorded speed even with independently supplied moving time', () => {
  const a = activity(10000);
  const points = Array.from({ length: 11 }, (_, index) => ({ time: index * 1000, value: index >= 3 && index < 6 ? 10 : 2 }));

  a.addStream(Stream.fromSamples(DataSpeed.type, points));
  a.addStat(new DataMovingTime(7));
  generate(a);
  expect(a.getStat(DataSpeedMax.type)?.getValue()).toBe(10);
  a.getAllEvents().push(new DataStopEvent(3), new DataStartEvent(6));
  expect(a.hasStaleCalculations()).toBe(true);
  const opened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(opened instanceof Activity)) throw new Error('Expected native activity');
  opened.recalculate();
  expect(opened.getStat(DataSpeedAvg.type)?.getValue()).toBe(2);
  expect(opened.getStat(DataSpeedMax.type)?.getValue()).toBe(2);
  expect(opened.getStat(DataMovingTime.type)?.getValue()).toBe(7);
});


it('reassesses a complete original counter even after a whole-window precise crop and reopening', () => {
  const a = frontLoadedCounter(false, true);

  generate(a);
  a.cropPrecise({ start: 0, end: 120000 });
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
  const longitude = reopened.getStream(DataLongitudeDegrees.type);

  if (!isNativeStream(longitude)) throw new Error('Expected native coordinates');
  reopened.editAndRecalculate(() => {
    reopened.removeStream(DataLongitudeDegrees.type);
    reopened.addStream(Stream.fromSamples(DataLongitudeDegrees.type, longitude.getSamples().map(sample => ({ ...sample, value: 0 }))));
  });
  expect(reopened.getStat(DataDistance.type)?.getValue()).toBe(10790);
});

it('binds ordinary distance and retained alternate movement to their encoded observation columns', () => {
  const original = (rate: number) => {
    const a = activity(4000);

    a.addStream(Stream.fromSamples(DataDistance.type, Array.from({ length: 5 }, (_, index) => ({ time: index * 1000, value: index * rate }))));
    generate(a);

    return JSON.parse(JSON.stringify(a.toJSON()));
  };

  const a = original(2), b = original(3);
  const distanceIndex = a.streams.findIndex((stream: { type: string }) => stream.type === DataDistance.type);

  a.streams[distanceIndex] = b.streams.find((stream: { type: string }) => stream.type === DataDistance.type);
  expect(() => EventImporterJSON.getActivityFromJSON(a)).toThrow('counter movement association');
  const rejected = frontLoadedCounter(false, true);

  generate(rejected);
  const json = JSON.parse(JSON.stringify(rejected.toJSON()));

  for (const type of [DataGNSSDistance.type, DataSpeed.type]) {
    const selected = EventImporterJSON.getActivityFromJSON(json, new ActivityParsingOptions({ streams: { includeTypes: [type] } }));
    const retained = JSON.parse(JSON.stringify(selected.toJSON()));

    expect(retained.recording.calculationState.counterMovement.inputs.map((input: { type: string }) => input.type)).toContain(type);
    expect(() => EventImporterJSON.getActivityFromJSON(retained)).not.toThrow();
    retained.streams.find((stream: { type: string }) => stream.type === type).data[0] = 100;

    if (type === DataSpeed.type) {
      expect(() => EventImporterJSON.getActivityFromJSON(retained)).toThrow('Native speed aggregation does not match the original recording support');
      const contextIndex = retained.streams.findIndex((stream: { role?: string }) => stream.role === 'source-context');
      const context = retained.streams[contextIndex].sourceContext;
      const evidence = context.calculationEvidence;
      const aggregations = evidence.aggregations.filter((item: { family: string }) => item.family !== DataSpeedAvg.type);

      // The counter association must reject the same tampering even without the new speed proof.
      if (aggregations.length || evidence.powerCapacityWitness) context.calculationEvidence = { ...evidence, aggregations };
      else delete context.calculationEvidence;

      if (!Object.keys(context).length) retained.streams.splice(contextIndex, 1);
    }

    expect(() => EventImporterJSON.getActivityFromJSON(retained)).toThrow('counter movement association');
  }
});

it('rejects a whole-window crop atomically when a rejected counter is the only retained movement', () => {
  const a = frontLoadedCounter(false, true);

  generate(a);
  const selected = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())), new ActivityParsingOptions({ streams: { includeTypes: [DataDistance.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  const before = JSON.parse(JSON.stringify(selected.toJSON()));

  expect(() => selected.cropPrecise({ start: 0, end: 120000 })).toThrow('requires the original native coordinates');
  expect(JSON.parse(JSON.stringify(selected.toJSON()))).toEqual(before);
});

it.each([false, true])('preserves actual raw mixed-identity coordinate order (complete=%s)', complete => {
  const a = activity(4000);
  const original = Array.from({ length: 5 }, (_, index) => ({ time: index * 1000, value: longitudeForMeters(index * 2) }));
  const latitude: NativeSampleInput[] = original.map(sample => ({ ...sample, value: 0 }));
  const longitude: NativeSampleInput[] = original.slice();

  latitude.splice(2, 1, { time: 2000, value: 0 }, { time: 2000, value: complete ? 0 : null, evidence: { sourceRecordId: 5 } });
  longitude.splice(2, 1, complete ? { time: 2000, value: longitudeForMeters(100) } : { time: 2000, value: null, evidence: { sourceRecordId: 4 } },
    complete ? { time: 2000, value: longitudeForMeters(4), evidence: { sourceRecordId: 5 } } : { time: 2000, value: longitudeForMeters(100) });
  coordinates(a, latitude, longitude);
  generate(a);
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(complete ? 8 : 4);
  expect(a.getStat(DataSpeedMax.type)?.getValue()).toBeCloseTo(2, 10);
});

it.each([false, true])('discards all repeated missing row members while retaining original breaks (break=%s)', broken => {
  const a = activity(4000);
  const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 1 } };
  const original = Array.from({ length: 5 }, (_, index) => ({ time: index * 1000, value: longitudeForMeters(index * 2), evidence: { acquisitionPosition: index, sourceRecordId: 2 * index } }));
  const latitude: NativeSampleInput[] = original.map(sample => ({ ...sample, value: 0 })), longitude: NativeSampleInput[] = original.slice();
  const empty = { time: 2000, value: null, evidence: { acquisitionPosition: 2, sourceRecordId: 3, discontinuityBefore: broken } };

  latitude.splice(2, 0, empty, empty);
  longitude.splice(2, 0, empty, empty);
  coordinates(a, latitude, longitude, timing);
  generate(a);
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(broken ? 6 : 8);
  expect(a.getStat(DataMovingTime.type)?.getValue()).toBe(broken ? 3 : 4);
});

it('retains the original complete coordinate against wall-clock repair alternatives', () => {
  const a = activity(4000);
  const original = Array.from({ length: 5 }, (_, index) => ({ time: index * 1000, value: longitudeForMeters(index * 2) }));
  const latitude: NativeSampleInput[] = original.map(sample => ({ ...sample, value: 0 })), longitude: NativeSampleInput[] = original.slice();

  latitude.splice(3, 0, { time: 2000, value: 0, origin: 'repaired' });
  longitude.splice(3, 0, { time: 2000, value: longitudeForMeters(100), origin: 'repaired' });
  coordinates(a, latitude, longitude);
  generate(a);
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(8);
  expect(a.getStat(DataSpeedMax.type)?.getValue()).toBeCloseTo(2, 10);
});

it.each([false, true])('protects retained movement source through separate pace addition and lap-only summaries (geography=%s)', geographic => {
  const a = activity(4000);
  const original = Array.from({ length: 5 }, (_, index) => ({ time: index * 1000, value: index * 3 }));

  if (geographic) coordinates(a, original.map(sample => ({ ...sample, value: 0 })), original.map(sample => ({ ...sample, value: longitudeForMeters(sample.value) })));
  else a.addStream(Stream.fromSamples(DataDistance.type, original));
  a.addStream(Stream.fromSamples(DataHeartRate.type, original.map(sample => ({ ...sample, value: 120 }))));
  a.addLap(new Lap(new Date(0), new Date(4000), 1, LapTypes.Manual));
  generate(a);
  const summary = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())), new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } }));

  if (!(summary instanceof Activity)) throw new Error('Expected native activity');
  const lapOnly = summary.clone();

  lapOnly.addStat(new DataDistance(12));
  lapOnly.addStat(new DataSpeedAvg(3));
  lapOnly.addStat(new DataSpeedMax(3));
  lapOnly.addStat(new DataSpeedMin(3));
  lapOnly.addStat(new DataMovingTime(4));

  if (geographic) lapOnly.addStat(new DataGNSSDistance(12));
  const pause = [new DataStopEvent(1), new DataStartEvent(3)];
  const priorLap = JSON.parse(JSON.stringify(lapOnly.toJSON()));

  expect(() => lapOnly.editAndRecalculate(() => lapOnly.setAllEvents(pause))).toThrow('requires the original native');
  expect(JSON.parse(JSON.stringify(lapOnly.toJSON()))).toEqual(priorLap);
  summary.editAndRecalculate(() => summary.addStream(Stream.fromSamples(DataPace.type, original.map(sample => ({ ...sample, value: 500 })))));
  const prior = JSON.parse(JSON.stringify(summary.toJSON()));

  expect(() => summary.editAndRecalculate(() => summary.setAllEvents(pause))).toThrow('requires the original native');
  expect(JSON.parse(JSON.stringify(summary.toJSON()))).toEqual(prior);
});

it('reconstructs an intentional summary-only counter activity without its original stream payload', () => {
  const a = activity(4000);

  a.addStream(Stream.fromSamples(DataDistance.type, Array.from({ length: 5 }, (_, index) => ({ time: index * 1000, value: index * 2 }))));
  generate(a);
  const json = JSON.parse(JSON.stringify(a.toJSON()));

  delete json.streams;
  const summary = EventImporterJSON.getActivityFromJSON(json);

  expect(summary.getAllStreams()).toHaveLength(0);
  expect(summary.getStat(DataDistance.type)?.getValue()).toBe(8);
  expect(EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(summary.toJSON()))).getStat(DataDistance.type)?.getValue()).toBe(8);
});

it('distinguishes a pre-rebase counter edit from independent replacement of the rebased origin', () => {
  const a = activity(4000);
  const points = Array.from({ length: 5 }, (_, index) => ({ time: index * 1000, value: longitudeForMeters(index * 2) }));

  coordinates(a, points.map(sample => ({ ...sample, value: 0 })), points);
  a.addStream(Stream.fromSamples(DataDistance.type, [101, 108, 108, 108, 108].map((value, index) => ({ time: index * 1000, value }))));
  generate(a);
  const counter = a.getStream(DataDistance.type);

  if (!isNativeStream(counter)) throw new Error('Expected native counter');
  const first = counter.getSamples()[0].id;

  a.editAndRecalculate(() => counter.updateSample?.(first, 100));
  a.cropPrecise({ start: 0, end: 4000 });
  expect(samples(a, DataDistance.type)[0]).toMatchObject({ id: first, value: 0, origin: 'edited', evidence: { sourceValue: 100 } });
  const opened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(opened instanceof Activity)) throw new Error('Expected native activity');
  const retained = opened.getStream(DataDistance.type);

  if (!isNativeStream(retained)) throw new Error('Expected native counter');
  expect(opened.getStat(DataSpeedMax.type)?.getValue()).toBe(8);
  opened.editAndRecalculate(() => retained.updateSample?.(first, 0));
  expect(samples(opened, DataDistance.type)[0].evidence?.sourceValue).toBeUndefined();
  expect(opened.getStat(DataSpeedMax.type)?.getValue()).toBeCloseTo(2, 10);
});

it('binds an ordinary-counter retained GNSS path and protects independently selected whole-crop summaries', () => {
  const a = activity(4000);
  const points = Array.from({ length: 5 }, (_, index) => ({ time: index * 1000, value: index * 2 }));

  a.addStream(Stream.fromSamples(DataDistance.type, points));
  coordinates(a, points.map(sample => ({ ...sample, value: 0 })), points.map(sample => ({ ...sample, value: longitudeForMeters(sample.value * 1.5) })));
  a.addStream(Stream.fromSamples(DataSpeed.type, points.map(sample => ({ ...sample, value: 4 }))));
  generate(a);
  const json = JSON.parse(JSON.stringify(a.toJSON()));
  const gnss = EventImporterJSON.getActivityFromJSON(json, new ActivityParsingOptions({ streams: { includeTypes: [DataGNSSDistance.type] } }));
  const retained = JSON.parse(JSON.stringify(gnss.toJSON()));

  expect(retained.recording.calculationState.counterMovement.inputs.map((input: { type: string }) => input.type)).toContain(DataGNSSDistance.type);
  retained.streams.find((stream: { type: string }) => stream.type === DataGNSSDistance.type).data[2] = 100;
  expect(() => EventImporterJSON.getActivityFromJSON(retained)).toThrow('counter movement association');

  for (const types of [[DataLatitudeDegrees.type, DataLongitudeDegrees.type], [DataDistance.type]]) {
    const selected = EventImporterJSON.getActivityFromJSON(json, new ActivityParsingOptions({ streams: { includeTypes: types } }));

    if (!(selected instanceof Activity)) throw new Error('Expected native activity');
    const before = JSON.parse(JSON.stringify(selected.toJSON()));

    expect(() => selected.cropPrecise({ start: 0, end: 4000 })).toThrow('requires the original native');
    expect(JSON.parse(JSON.stringify(selected.toJSON()))).toEqual(before);
  }

  const rejected = frontLoadedCounter(false, true);

  generate(rejected);
  const selected = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(rejected.toJSON())), new ActivityParsingOptions({ streams: { includeTypes: [DataDistance.type, DataGNSSDistance.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  const before = JSON.parse(JSON.stringify(selected.toJSON()));

  expect(() => selected.cropPrecise({ start: 0, end: 120000 })).toThrow('requires the original native coordinates');
  expect(JSON.parse(JSON.stringify(selected.toJSON()))).toEqual(before);
});

it.each([false, true])('preserves breaks from genuine duplicate coordinate fields sharing an original row (verified=%s)', verified => {
  const a = activity(4000);
  const original = Array.from({ length: 5 }, (_, index) => ({ time: index * 1000, value: longitudeForMeters(index * 2), evidence: { sourceRecordId: index, acquisitionPosition: index } }));
  const longitude: NativeSampleInput[] = original.slice();
  const timing = verified ? { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 1 } } : undefined;

  longitude.splice(2, 0, { ...original[2], evidence: { ...original[2].evidence, discontinuityBefore: true } });
  coordinates(a, original.map(sample => ({ ...sample, value: 0 })), longitude, timing);
  generate(a);
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(6);
  expect(a.getStat(DataMovingTime.type)?.getValue()).toBe(3);
});

it.each([false, true])('protects omitted independent counter or speed through both activity and lap generated summaries (supplied distance=%s)', suppliedDistance => {
  const a = activity(4000);
  const points = Array.from({ length: 5 }, (_, index) => ({ time: index * 1000, value: index * 2 }));

  a.addStream(Stream.fromSamples(DataDistance.type, points));
  a.addStream(Stream.fromSamples(DataSpeed.type, points.map(sample => ({ ...sample, value: 4 }))));
  a.addStream(Stream.fromSamples(DataHeartRate.type, points.map(sample => ({ ...sample, value: 120 }))));
  const row = new Lap(new Date(0), new Date(4000), 1, LapTypes.Manual);

  a.addLap(row);

  if (suppliedDistance) a.setDistance(new DataDistance(40));
  else for (const target of [a, row]) {
    target.addStat(new DataSpeedAvg(4));
    target.addStat(new DataSpeedMin(4));
    target.addStat(new DataSpeedMax(4));
    target.addStat(new DataMovingTime(4));
  }

  generate(a);
  const summary = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())), new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } }));

  if (!(summary instanceof Activity)) throw new Error('Expected native activity');
  const before = JSON.parse(JSON.stringify(summary.toJSON()));
  const pause = [new DataStopEvent(1), new DataStartEvent(3)];

  expect(() => summary.editAndRecalculate(() => summary.setAllEvents(pause))).toThrow('requires the original native');
  expect(JSON.parse(JSON.stringify(summary.toJSON()))).toEqual(before);
  summary.editAndRecalculate(() => {
    summary.addStream(cloneRecording(a.getStream(DataDistance.type)));
    summary.addStream(cloneRecording(a.getStream(DataSpeed.type)));
    summary.setAllEvents(pause);
  });
  expect(summary.getStat(DataDistance.type)?.getValue()).toBe(suppliedDistance ? 40 : 4);
  expect(summary.getLaps()[0].getStat(DataDistance.type)?.getValue()).toBe(4);
  a.getAllEvents().push(...pause);
  expect(a.hasStaleCalculations()).toBe(true);
  const opened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(opened instanceof Activity)) throw new Error('Expected native activity');
  opened.recalculate();
  expect(opened.getStat(DataDistance.type)?.getValue()).toBe(suppliedDistance ? 40 : 4);
});

it.each([false, true])('does not interpret replacing generated pace with its clone as disposing movement (geography=%s)', geographic => {
  const a = activity(4000);
  const points = Array.from({ length: 5 }, (_, index) => ({ time: index * 1000, value: index * 2 }));

  if (geographic) coordinates(a, points.map(sample => ({ ...sample, value: 0 })), points.map(sample => ({ ...sample, value: longitudeForMeters(sample.value) })));
  else a.addStream(Stream.fromSamples(DataDistance.type, points));
  a.addStream(Stream.fromSamples(DataHeartRate.type, points.map(sample => ({ ...sample, value: 120 }))));
  a.addLap(new Lap(new Date(0), new Date(4000), 1, LapTypes.Manual));
  generate(a);
  const summary = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())), new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type, DataPace.type] } }));

  if (!(summary instanceof Activity)) throw new Error('Expected native activity');
  const pace = cloneRecording(summary.getStream(DataPace.type)), before = JSON.parse(JSON.stringify(summary.toJSON()));

  expect(() => summary.editAndRecalculate(() => {
    summary.removeStream(DataPace.type);
    summary.addStream(pace);
    summary.setAllEvents([new DataStopEvent(1), new DataStartEvent(3)]);
  })).toThrow('requires the original native');
  expect(JSON.parse(JSON.stringify(summary.toJSON()))).toEqual(before);
});

it('allows whole crops on complete independent lap moving time without any original speed source', () => {
  const a = activity(4000);
  const row = new Lap(new Date(0), new Date(4000), 1, LapTypes.Manual);

  row.addStat(new DataMovingTime(3));
  a.addLap(row);
  a.addStream(Stream.fromSamples(DataHeartRate.type, [{ time: 0, value: 120 }, { time: 4000, value: 120 }]));
  generate(a);
  a.cropPrecise({ start: 0, end: 4000 });
  expect(a.getStat(DataMovingTime.type)?.getValue()).toBe(3);
});

it('preserves an unchanged identified bulk replacement on a clipped rejected counter', () => {
  const a = frontLoadedCounter(false, true);

  generate(a);
  a.cropPrecise({ start: 1000, end: 4000 });
  const opened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(opened instanceof Activity)) throw new Error('Expected native activity');
  const counter = opened.getStream(DataDistance.type);

  if (!isNativeStream(counter)) throw new Error('Expected native counter');
  const prior = JSON.parse(JSON.stringify(opened.toJSON()));

  opened.editAndRecalculate(() => counter.replaceSamples?.(counter.getSamples()));
  expect(opened.getStat(DataDistance.type)?.getValue()).toBe(prior.stats[DataDistance.type]);
  expect(counter.getRecordingRevision()).toBe(prior.streams.find((stream: { type: string }) => stream.type === DataDistance.type).recording.revision);
});

it('rejects supplied wire counter grids even when hydration chooses another metric', () => {
  const a = frontLoadedCounter(false, true);

  generate(a);
  const json = JSON.parse(JSON.stringify(a.toJSON()));

  for (const type of [DataDistance.type, DataLatitudeDegrees.type, DataLongitudeDegrees.type]) {
    const altered = JSON.parse(JSON.stringify(json));
    const index = altered.streams.findIndex((stream: { type: string }) => stream.type === type);

    altered.streams[index] = new Stream(type, [0, 100, 200, 300, 400]).toJSON({ format: 'native' });
    expect(() => EventImporterJSON.getActivityFromJSON(altered, new ActivityParsingOptions({ streams: { includeTypes: [type] } }))).toThrow('counter movement association');
  }

  const empty = { ...json, streams: [] };

  expect(() => EventImporterJSON.getActivityFromJSON(empty)).toThrow('counter movement association');
});

it.each([[2, .3], [10, 1]] as const)('compares exact independent lap moving time to the supplied timer (%s laps)', (count, timer) => {
  const a = activity(count * 1000);

  for (let index = 0; index < count; index++) {
    const lap = new Lap(new Date(index * 1000), new Date((index + 1) * 1000), index + 1, LapTypes.Manual);

    lap.addStat(new DataMovingTime(count === 2 && index === 1 ? .2 : .1));
    a.addLap(lap);
  }

  a.setTimer(new DataTimerTime(timer));
  const shorter = a.clone();

  shorter.setTimer(new DataTimerTime(timer === 1 ? .9999999999999999 : .29999999999999993));
  generate(a);
  generate(shorter);
  expect(a.getStat(DataMovingTime.type)?.getValue()).toBe(timer);
  expect(shorter.getStat(DataMovingTime.type)).toBeUndefined();
});

it('rebases only resolved original counter owners despite a repaired tied alternative', () => {
  const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 100, periodNumeratorMs: 500, periodDenominator: 1 } };
  const original: NativeSampleInput[] = [0, 1000, 1000, 2000, 2000].map((time, index) => ({ time, value: 100 + index, evidence: { acquisitionPosition: index } }));

  original.splice(3, 0, { time: 1000, value: 999, origin: 'repaired' });
  const a = activity(2200);

  a.addStream(Stream.fromSamples(DataDistance.type, original, timing));
  generate(a);
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(4);
  const clipped = a.clone();

  a.cropPrecise({ start: 0, end: 2200 });
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(4);
  clipped.cropPrecise({ start: 200.5, end: 2000.5 });
  expect(clipped.getStat(DataDistance.type)?.getValue()).toBeCloseTo(3.6, 12);
  expect(samples(clipped, DataDistance.type).find(sample => sample.origin === 'repaired')?.evidence?.movementCropRole).toBeUndefined();
  expect(samples(clipped, DataDistance.type).some(sample => sample.origin === 'repaired')).toBe(true);
});

it('retains a real alternate cumulative baseline after deleting the former tied owner', () => {
  const a = activity(2000);

  a.addStream(Stream.fromSamples(DataDistance.type, [100, 102, 105, 107].map((value, index) => ({ time: Math.max(0, index - 1) * 1000, value }))));
  generate(a);
  a.cropPrecise({ start: 0, end: 2000 });
  expect(samples(a, DataDistance.type).map(sample => sample.value)).toEqual([-2, 0, 3, 5]);
  const opened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(opened instanceof Activity)) throw new Error('Expected native activity');
  const counter = opened.getStream(DataDistance.type);

  if (!isNativeStream(counter)) throw new Error('Expected native counter');
  opened.editAndRecalculate(() => counter.removeSample?.(counter.getSamples()[1].id));
  expect(opened.getStat(DataDistance.type)?.getValue()).toBe(7);
});

it.each([false, true])('preserves a conflicting acquisition interruption after clipping away one member (geography=%s)', geographic => {
  const a = activity(4000);
  const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 1 } };
  const points = [0, 700, 1000, 2000, 3000, 4000].map((time, index) => ({ time, value: Math.max(0, index - 1) * 2, evidence: { acquisitionPosition: index === 1 ? 1 : Math.max(0, index - 1) } }));

  if (geographic) coordinates(a, points.map(sample => ({ ...sample, value: 0 })), points.map(sample => ({ ...sample, value: longitudeForMeters(sample.value) })), timing);
  else a.addStream(Stream.fromSamples(DataDistance.type, points, timing));
  generate(a);
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(4);
  a.cropPrecise({ start: 800, end: 4000 });
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(4);
  const opened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(opened instanceof Activity)) throw new Error('Expected native activity');
  opened.editAndRecalculate(() => opened.setAllEvents([new DataStopEvent(1.2), new DataStartEvent(2.2)]));
  opened.editAndRecalculate(() => opened.setAllEvents([]));
  expect(opened.getStat(DataDistance.type)?.getValue()).toBe(4);
});


it('crops measured speed, power and HR on verified acquisition positions and preserves intact source segment admission', () => {
  const a = activity(6000);
  const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 500, periodDenominator: 1 }, recordingSegments: [{ id: 1, start: 0, end: 6000 }] };
  const points = Array.from({ length: 13 }, (_, index) => ({ id: index, time: Math.round(index / 2) * 1000, evidence: { acquisitionPosition: index, segmentId: 1 } }));

  a.addStream(Stream.fromSamples(DataSpeed.type, points.map((sample, index) => ({ ...sample, value: index === 11 ? 4 : 2 })), timing));
  a.addStream(Stream.fromSamples(DataPower.type, points.map(sample => ({ ...sample, value: 250 })), timing));
  a.addStream(Stream.fromSamples(DataHeartRate.type, points.map((sample, index) => ({ ...sample, value: index === 11 ? 160 : 120 })), timing));
  generate(a);
  a.cropPrecise({ start: 0, end: 5999.7 });
  expect(a.getStat(DataMovingTime.type)?.getValue()).toBe(5.9997);
  expect(a.getStat(DataSpeedMax.type)?.getValue()).toBe(4);
  expect(a.getStat(DataHeartRateMax.type)?.getValue()).toBe(160);
  expect(a.getStat(DataPowerWork.type)?.getValue()).toBeCloseTo(1.499925, 10);
  const types = [DataSpeed.type, DataPower.type, DataHeartRate.type];

  for (const type of types) {
    expect(samples(a, type).map(sample => sample.id)).toEqual(Array.from({ length: 12 }, (_, index) => index));
  }

  a.editAndRecalculate(() => {
    for (const type of types) {
      const stream = a.getStream(type);

      if (!isNativeStream(stream)) throw new Error('Expected native measurement');
      stream.removeSample?.(4);
      expect(stream.getNativeTimingEvidence()?.acquisitionClock?.verified).toBe(false);
      expect(stream.getSamples().map(sample => sample.id)).toContain(11);
    }
  });
  const opened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(opened instanceof Activity)) throw new Error('Expected native activity');

  for (const type of types) expect(samples(opened, type).map(sample => sample.id)).toEqual(samples(a, type).map(sample => sample.id));
});


it('retires the omitted measured speed requirement after a partial crop regenerates from the retained counter', () => {
  const a = activity(4000);
  const points = Array.from({ length: 5 }, (_, index) => ({ time: index * 1000, value: index * 2 }));

  a.addStream(Stream.fromSamples(DataDistance.type, points));
  a.addStream(Stream.fromSamples(DataSpeed.type, points.map(sample => ({ ...sample, value: 4 }))));
  generate(a);
  const selected = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())), new ActivityParsingOptions({ streams: { includeTypes: [DataDistance.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  selected.cropPrecise({ start: 500, end: 3500 });
  expect(selected.getStat(DataDistance.type)?.getValue()).toBe(6);
  expect(selected.getStat(DataSpeedAvg.type)?.getValue()).toBe(2);
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(selected.toJSON())));

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
  reopened.cropPrecise({ start: 0, end: 3000 });
  reopened.editAndRecalculate(() => reopened.setAllEvents([new DataStopEvent(.5), new DataStartEvent(1.5)]));
  expect(reopened.getStat(DataDistance.type)?.getValue()).toBe(4);
  expect(reopened.getStat(DataSpeedAvg.type)?.getValue()).toBe(2);
});

it('retains independent measured speed requirements in summary reconstruction and unrelated source reattachment', () => {
  const a = activity(4000);
  const points = Array.from({ length: 5 }, (_, index) => ({ time: index * 1000, value: index * 2 }));

  a.addStream(Stream.fromSamples(DataDistance.type, points));
  a.addStream(Stream.fromSamples(DataSpeed.type, points.map((sample, index) => ({ ...sample, value: index === 2 ? 10 : 4, evidence: { interval: { direction: 'starting' as const, durationMs: 1000 } } }))));
  a.addLap(new Lap(new Date(0), new Date(4000), 1, LapTypes.Manual));
  generate(a);
  const saved = JSON.parse(JSON.stringify(a.toJSON()));

  delete saved.streams;
  const summary = EventImporterJSON.getActivityFromJSON(saved);

  if (!(summary instanceof Activity)) throw new Error('Expected native activity');
  const pause = [new DataStopEvent(1), new DataStartEvent(3)];
  const before = JSON.parse(JSON.stringify(summary.toJSON()));

  expect(() => summary.editAndRecalculate(() => summary.setAllEvents(pause))).toThrow('requires the original native');
  expect(JSON.parse(JSON.stringify(summary.toJSON()))).toEqual(before);
  summary.editAndRecalculate(() => summary.addStream(cloneRecording(a.getStream(DataDistance.type))));
  expect(summary.getStat(DataSpeedAvg.type)?.getValue()).toBe(a.getStat(DataSpeedAvg.type)?.getValue());
  expect(() => summary.editAndRecalculate(() => summary.setAllEvents(pause))).toThrow('requires the original native speed');
  summary.editAndRecalculate(() => {
    summary.addStream(cloneRecording(a.getStream(DataSpeed.type)));
    summary.setAllEvents(pause);
  });
  expect(summary.getStat(DataSpeedAvg.type)?.getValue()).toBe(4);
  expect(summary.getLaps()[0].getStat(DataSpeedAvg.type)?.getValue()).toBe(4);
});

it.each([false, true])('retains generated speed requirements when a selected derived pace is removed separately (geography=%s)', geographic => {
  const a = activity(4000);
  const points = Array.from({ length: 5 }, (_, index) => ({ time: index * 1000, value: index * 2 }));

  if (geographic) coordinates(a, points.map(sample => ({ ...sample, value: 0 })), points.map(sample => ({ ...sample, value: longitudeForMeters(sample.value) })));
  else a.addStream(Stream.fromSamples(DataDistance.type, points));
  a.addStream(Stream.fromSamples(DataHeartRate.type, points.map(sample => ({ ...sample, value: 120 }))));
  const lap = new Lap(new Date(0), new Date(4000), 1, LapTypes.Manual);

  a.addLap(lap);
  a.setDistance(new DataDistance(8));
  lap.addStat(new DataDistance(8));
  generate(a);
  const summary = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())), new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type, DataPace.type] } }));

  if (!(summary instanceof Activity)) throw new Error('Expected native activity');
  const pace = cloneRecording(summary.getStream(DataPace.type));

  summary.editAndRecalculate(() => summary.removeStream(DataPace.type));
  expect(summary.getStat(DataSpeedAvg.type)?.getValue()).toBe(a.getStat(DataSpeedAvg.type)?.getValue());
  expect(summary.getLaps()[0].getStat(DataSpeedAvg.type)?.getValue()).toBe(a.getLaps()[0].getStat(DataSpeedAvg.type)?.getValue());
  expect(() => summary.editAndRecalculate(() => summary.setAllEvents([new DataStopEvent(1), new DataStartEvent(3)]))).toThrow('requires the original native');
  summary.editAndRecalculate(() => summary.addStream(pace));
  expect(() => summary.editAndRecalculate(() => summary.setAllEvents([new DataStopEvent(1), new DataStartEvent(3)]))).toThrow('requires the original native');
});

it.each([-.0008, 0, .0008])('uses the exact native lap boundaries to establish complete moving summary support (%s s gap)', offset => {
  const a = activity(300);
  const first = new Lap(new Date(0), new Date(100), 1, LapTypes.Manual);
  const second = new Lap(new Date(100), new Date(300), 2, LapTypes.Manual);
  const clock = a.getRecordingTimeline();

  first.addStat(new DataMovingTime(.1005));
  second.addStat(new DataMovingTime(offset > 0 ? .1987 : .1995));
  setRowBoundsOnClock(0, clock, first, { start: 0, end: 100.5 });
  // Both public Dates are 100ms, but a real fractional gap/overlap is visible natively.
  const start = 100.5 + offset * 1000;

  second.startDate = new Date(Math.floor(start));
  setRowBoundsOnClock(0, clock, second, { start, end: 300 });
  a.addLap(first);
  a.addLap(second);
  a.setTimer(new DataTimerTime(.3));
  generate(a);
  expect(a.getStat(DataMovingTime.type)?.getValue()).toBe(offset === 0 ? .3 : undefined);
});

it('retires accepted counter ownership when selected coordinates establish a new cropped result', () => {
  const a = activity(4000);
  const points = Array.from({ length: 5 }, (_, i) => ({ time: i * 1000, value: i * 3 }));

  coordinates(a, points.map(point => ({ ...point, value: 0 })), points.map(point => ({ ...point, value: longitudeForMeters(point.value) })));
  a.addStream(Stream.fromSamples(DataDistance.type, points.map((point, i) => ({ ...point, value: i * 2 }))));
  generate(a);
  const selected = EventImporterJSON.getActivityFromJSON(a.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataLatitudeDegrees.type, DataLongitudeDegrees.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  selected.cropPrecise({ start: 500, end: 3500 });
  expect(selected.getStat(DataDistance.type)?.getValue()).toBe(9);
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(selected.toJSON())));

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
  reopened.cropPrecise({ start: 0, end: 3000 });
  reopened.editAndRecalculate(() => reopened.setAllEvents([new DataStopEvent(.5), new DataStartEvent(1.5)]));
  expect(reopened.getStat(DataDistance.type)?.getValue()).toBe(6);
  expect(reopened.getStat(DataSpeedAvg.type)?.getValue()).toBeCloseTo(3, 10);
});

it.each([false, true])('preserves established geographic fallback after coordinate-only selection (laps=%s)', withLaps => {
  const original = frontLoadedCounter(false, withLaps);

  generate(original);
  const selected = EventImporterJSON.getActivityFromJSON(original.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataLatitudeDegrees.type, DataLongitudeDegrees.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  selected.cropPrecise({ start: 0, end: 120000 });
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(selected.toJSON())));

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');

  for (const scope of [reopened, ...reopened.getLaps()]) {
    expect(scope.getStat(DataSpeedAvg.type)?.getValue()).toBeCloseTo(10790.3 / 120, 8);
    expect(scope.getStat(DataMovingTime.type)?.getValue()).toBe(scope === reopened ? 120 : 60);
  }

  expect(reopened.getStat(DataDistance.type)?.getValue()).toBe(10790.3);
});

it.each([false, true])('retains measured pace across an unrelated geography edit (supplied=%s)', supplied => {
  const a = activity(4000);
  const points = Array.from({ length: 5 }, (_, i) => ({ time: i * 1000, value: i * 2 }));

  coordinates(a, points.map(point => ({ ...point, value: 0 })), points.map(point => ({ ...point, value: longitudeForMeters(point.value) })));
  a.addStream(Stream.fromSamples(DataDistance.type, points));
  a.addStream(Stream.fromSamples(DataSpeed.type, points.map(point => ({ ...point, value: 4, evidence: { interval: { direction: 'starting' as const, durationMs: 1000 } } }))));

  if (supplied) {
    a.addStat(new DataSpeedAvg(4));
    a.addStat(new DataSpeedMin(4));
    a.addStat(new DataSpeedMax(4));
    a.addStat(new DataMovingTime(4));
  }

  generate(a);
  const selected = EventImporterJSON.getActivityFromJSON(a.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataDistance.type, DataPace.type, DataLatitudeDegrees.type, DataLongitudeDegrees.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  const pace = samples(selected, DataPace.type);
  const longitude = selected.getStream(DataLongitudeDegrees.type);

  if (!isNativeStream(longitude)) throw new Error('Expected native longitude');
  selected.editAndRecalculate(() => longitude.updateSample?.(longitude.getSamples()[2].id, longitudeForMeters(5)));
  expect(samples(selected, DataPace.type)).toEqual(pace);
  expect(selected.getStat(DataSpeedAvg.type)?.getValue()).toBe(4);
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(selected.toJSON())));

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
  expect(samples(reopened, DataPace.type)).toEqual(pace);
  expect(() => reopened.editAndRecalculate(() => reopened.setAllEvents([new DataStopEvent(1), new DataStartEvent(3)]))).toThrow('requires the original native speed');
});

it('permits deliberate measured speed disposal and a timer change in one batch', () => {
  const a = activity(4000);

  a.addStream(Stream.fromSamples(DataSpeed.type, Array.from({ length: 5 }, (_, i) => ({ time: i * 1000, value: 4 }))));
  generate(a);
  const selected = EventImporterJSON.getActivityFromJSON(a.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataSpeed.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  selected.editAndRecalculate(() => selected.clearStreams().setAllEvents([new DataStopEvent(1), new DataStartEvent(3)]));
  expect(selected.getAllStreams()).toHaveLength(0);
  expect(selected.getStat(DataSpeedAvg.type)).toBeUndefined();
  expect(selected.hasStaleCalculations()).toBe(false);
});

it('accepts a canonical fractional lap duration and rejects the next represented value', () => {
  const a = activity(43000);

  a.addLap(new Lap(new Date(0), new Date(43000), 1, LapTypes.Manual));
  generate(a);
  a.cropPrecise({ start: 0, end: 550000 / 13 });
  const timer = 42.30769230769231;

  expect(a.getTimer()?.getValue()).toBe(timer);
  const b = a.clone(), shorter = a.clone();

  a.getLaps()[0].addStat(new DataMovingTime(timer));
  generate(a);
  expect(a.getStat(DataMovingTime.type)?.getValue()).toBe(timer);
  const longer = 42.307692307692314;

  b.setTimer(new DataTimerTime(longer));
  b.getLaps()[0].addStat(new DataMovingTime(longer));
  b.recalculate();
  expect(b.getStat(DataMovingTime.type)).toBeUndefined();
  shorter.setTimer(new DataTimerTime(42.3076923076923));
  shorter.getLaps()[0].addStat(new DataMovingTime(timer));
  shorter.recalculate();
  expect(shorter.getStat(DataMovingTime.type)).toBeUndefined();
});

it.each([false, true])('retains a clipped movement interval when only a non-owner remains at the raw timestamp (geography=%s)', geographic => {
  const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 100, periodNumeratorMs: 500, periodDenominator: 1 } };

  for (const missing of [false, true]) {
    const a = activity(2200);
    const points: NativeSampleInput[] = [0, 1000, 1000, 2000, 2000].map((time, index) => ({ time, value: 100 + index, evidence: { acquisitionPosition: index } }));
    const alternative = { time: 1000, value: missing ? null : 999, origin: missing ? 'recorded' as const : 'repaired' as const, validity: missing ? 'missing' as const : 'valid' as const };

    points.splice(3, 0, alternative);

    if (geographic) coordinates(a, points.map(point => ({ ...point, value: point.value === null ? null : 0 })), points.map(point => ({ ...point, value: point.value === null ? null : longitudeForMeters(point.value) })), timing);
    else a.addStream(Stream.fromSamples(DataDistance.type, points, timing));
    generate(a);
    expect(a.getStat(DataDistance.type)?.getValue()).toBe(4);
    a.cropPrecise({ start: 700, end: 1050 });
    expect(a.getStat(DataDistance.type)?.getValue()).toBeCloseTo(.7, 10);
    const type = geographic ? DataLongitudeDegrees.type : DataDistance.type;

    expect(samples(a, type).some(point => point.origin === alternative.origin && point.validity === alternative.validity && point.evidence?.movementCropRole === 'non-owner')).toBe(true);
    const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

    if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
    reopened.editAndRecalculate(() => reopened.setAllEvents([new DataStopEvent(.1), new DataStartEvent(.2)]));
    reopened.editAndRecalculate(() => reopened.setAllEvents([]));
    expect(reopened.getStat(DataDistance.type)?.getValue()).toBeCloseTo(.7, 10);
    expect(reopened.getStat(DataMovingTime.type)?.getValue()).toBe(.35);
  }
});

it.each([102, -2])('rebases the current eligible alternate before interpolating a later crop (former owner=%s)', formerOwner => {
  const a = activity(2000);

  a.addStream(Stream.fromSamples(DataDistance.type, [100, formerOwner, 105, 107].map((value, i) => ({ time: Math.max(0, i - 1) * 1000, value }))));
  generate(a);
  a.cropPrecise({ start: 0, end: 2000 });
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
  const counter = reopened.getStream(DataDistance.type);

  if (!isNativeStream(counter)) throw new Error('Expected native counter');
  reopened.editAndRecalculate(() => counter.removeSample?.(counter.getSamples()[1].id));
  expect(reopened.getStat(DataDistance.type)?.getValue()).toBe(7);

  for (const [start, end, expected] of [[0, 250, 1.25], [100, 2000, 6.5]]) {
    const cropped = reopened.clone();

    cropped.cropPrecise({ start, end });
    expect(cropped.getStat(DataDistance.type)?.getValue()).toBeCloseTo(expected, 12);
    const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(cropped.toJSON())));

    expect(restored.getStat(DataDistance.type)?.getValue()).toBeCloseTo(expected, 12);
  }
});

it.each([false, true])('does not refine an unresolved acquisition after clipping its later conflicting member (geography=%s)', geographic => {
  const a = activity(4000);
  const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 1 } };
  const positions = [0, 1, 1, 2, 3, 4], values = [0, 1, 2, 4, 6, 8];
  const points = [0, 1100, 1300, 2000, 3000, 4000].map((time, i) => ({ time, value: values[i], evidence: { acquisitionPosition: positions[i] } }));

  if (geographic) coordinates(a, points.map(point => ({ ...point, value: 0 })), points.map(point => ({ ...point, value: longitudeForMeters(point.value) })), timing);
  else a.addStream(Stream.fromSamples(DataDistance.type, points, timing));
  generate(a);
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(4);
  a.cropPrecise({ start: 0, end: 1200 });
  // The crop retains no continuous source interval and cannot support a distance total.
  expect(a.getStat(DataDistance.type)).toBeUndefined();
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
  reopened.editAndRecalculate(() => reopened.setAllEvents([new DataStopEvent(.25), new DataStartEvent(.5)]));
  reopened.editAndRecalculate(() => reopened.setAllEvents([]));
  expect(reopened.getStat(DataDistance.type)).toBeUndefined();
});

it.each(['starting', 'ending'] as const)('uses verified acquisition bounds for explicit %s power, speed and HR intervals through crops', direction => {
  const a = activity(6000);
  const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 500, periodDenominator: 1 }, recordingSegments: [{ id: 1, start: 0, end: 6000 }] };
  const points = Array.from({ length: 13 }, (_, i) => ({ id: i, time: Math.round(i / 2) * 1000, evidence: { acquisitionPosition: i, segmentId: 1, interval: { direction, durationMs: 500 } } }));

  a.addStream(Stream.fromSamples(DataSpeed.type, points.map((point, i) => ({ ...point, value: i === 11 ? 4 : 2 })), timing));
  a.addStream(Stream.fromSamples(DataPower.type, points.map(point => ({ ...point, value: 250 })), timing));
  a.addStream(Stream.fromSamples(DataHeartRate.type, points.map((point, i) => ({ ...point, value: i === 11 ? 160 : 120 })), timing));
  generate(a);
  expect(a.getStat(DataMovingTime.type)?.getValue()).toBe(6);
  const partial = a.clone();

  a.cropPrecise({ start: 0, end: 6000 });
  expect(a.getStat(DataMovingTime.type)?.getValue()).toBe(6);
  expect(a.getStat(DataPowerWork.type)?.getValue()).toBe(1.5);
  expect(a.getStat(DataHeartRateMax.type)?.getValue()).toBe(160);
  expect(a.getStat(DataSpeedMax.type)?.getValue()).toBe(4);
  partial.cropPrecise({ start: 0, end: 5999.7 });
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(partial.toJSON())));

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
  expect(reopened.getStat(DataMovingTime.type)?.getValue()).toBe(5.9997);
  expect(reopened.getStat(DataPowerWork.type)?.getValue()).toBeCloseTo(1.499925, 12);
  expect(reopened.getStat(DataHeartRateMax.type)?.getValue()).toBe(160);
  expect(reopened.getStat(DataSpeedMax.type)?.getValue()).toBe(4);
  const power = samples(reopened, DataPower.type);
  expect(power.map(point => point.id)).toEqual(Array.from({ length: direction === 'starting' ? 12 : 13 }, (_, i) => i));

  if (direction === 'ending') expect(power[0].evidence?.interval?.support).toEqual({ startOffsetMs: 0, endOffsetMs: 0 });
  const speed = reopened.getStream(DataSpeed.type);

  if (!isNativeStream(speed)) throw new Error('Expected native speed');
  reopened.editAndRecalculate(() => speed.removeSample?.(4));
  expect(speed.getNativeTimingEvidence()?.acquisitionClock?.verified).toBe(false);
  expect(() => EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(reopened.toJSON())))).not.toThrow();
});

it.each([false, true])('uses actual raw timing after a clock is revoked except for required source-segment admission (%s)', segmented => {
  const a = activity(6000);
  const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 500, periodDenominator: 1 }, recordingSegments: segmented ? [{ id: 1, start: 0, end: 6000 }] : undefined };
  const points = Array.from({ length: 13 }, (_, i) => ({ id: i, time: Math.round(i / 2) * 1000, evidence: { acquisitionPosition: i, segmentId: segmented ? 1 : undefined } }));

  a.addStream(Stream.fromSamples(DataSpeed.type, points.map((point, i) => ({ ...point, value: i === 1 ? 4 : 2 })), timing));
  a.addStream(Stream.fromSamples(DataHeartRate.type, points.map((point, i) => ({ ...point, value: i === 1 ? 160 : 120 })), timing));
  generate(a);
  a.cropPrecise({ start: 0, end: 5999.7 });
  const types = [DataSpeed.type, DataHeartRate.type];

  a.editAndRecalculate(() => {
    for (const type of types) {
      const stream = a.getStream(type);

      if (!isNativeStream(stream)) throw new Error('Expected native stream');
      stream.removeSample?.(4);
    }
  });
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
  reopened.cropPrecise({ start: 800, end: 5999.7 });

  for (const type of types) expect(samples(reopened, type).find(point => point.id === 1)?.time).toBe(200);
  expect(() => EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(reopened.toJSON())))).not.toThrow();
});

it.each([3, 6, 19, 30])('retains explicit fractional support at verified %s Hz through repeated crops and reopening', hz => {
  for (const direction of ['starting', 'ending'] as const) {
    const a = activity(6000);
    const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: hz }, recordingSegments: [{ id: 1, start: 0, end: 6000 }] };
    const points = Array.from({ length: 6 * hz + 1 }, (_, i) => ({ time: Math.round(i / hz) * 1000, evidence: { acquisitionPosition: i, segmentId: 1, interval: { direction, durationMs: 1000 / hz } } }));

    a.addStream(Stream.fromSamples(DataPower.type, points.map(point => ({ ...point, value: 250 })), timing));
    a.addStream(Stream.fromSamples(DataSpeed.type, points.map(point => ({ ...point, value: 2 })), timing));
    generate(a);
    a.cropPrecise({ start: 125.001, end: 5874.999 });
    expect(a.getStat(DataMovingTime.type)?.getValue()).toBe(5.749998);
    expect(a.getStat(DataPowerWork.type)?.getValue()).toBeCloseTo(1.4374995, 12);
    const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

    if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
    reopened.cropPrecise({ start: .1, end: 5749.9 });
    const timer = reopened.getTimer()?.getValue();

    expect(reopened.getStat(DataMovingTime.type)?.getValue()).toBe(timer);
    expect(reopened.getStat(DataPowerWork.type)?.getValue()).toBeCloseTo(timer! * .25, 12);
  }
});

it.each([DataSpeed.type, DataPace.type])('replaces an omitted counter-derived %s consistently after a changed coordinate crop', speedType => {
  const a = activity(4000);
  const points = Array.from({ length: 5 }, (_, i) => ({ time: i * 1000, value: i * 3 }));

  coordinates(a, points.map(point => ({ ...point, value: 0 })), points.map(point => ({ ...point, value: longitudeForMeters(point.value) })));
  a.addStream(Stream.fromSamples(DataDistance.type, points.map((point, i) => ({ ...point, value: i * 2 }))));
  a.addLap(new Lap(new Date(0), new Date(4000), 1, LapTypes.Manual));
  generate(a);
  const selected = EventImporterJSON.getActivityFromJSON(a.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataLatitudeDegrees.type, DataLongitudeDegrees.type, speedType] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  selected.cropPrecise({ start: 500, end: 3500 });
  expect(selected.getStat(DataDistance.type)?.getValue()).toBe(9);
  expect(selected.getStat(DataSpeedAvg.type)?.getValue()).toBeCloseTo(3, 10);
  expect(samples(selected, DataPace.type).filter(point => point.validity === 'valid').map(point => point.value).every(value => Math.abs(value! - 1000 / 3) < 1e-8)).toBe(true);
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(selected.toJSON())));

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');

  for (const variant of [selected, reopened]) {
    variant.editAndRecalculate(() => variant.setAllEvents([new DataStopEvent(.5), new DataStartEvent(1.5)]));
    expect(variant.getStat(DataDistance.type)?.getValue()).toBe(6);
    expect(variant.getStat(DataSpeedAvg.type)?.getValue()).toBeCloseTo(3, 10);
    expect(variant.getLaps()[0].getStat(DataSpeedAvg.type)?.getValue()).toBeCloseTo(3, 10);
  }
});

it.each([false, true])('preserves counter-derived summaries after attaching an unrelated coordinate to a partial recording (summary=%s)', summary => {
  const a = activity(4000);
  const points = Array.from({ length: 5 }, (_, i) => ({ time: i * 1000, value: i * 2 }));

  a.addStream(Stream.fromSamples(DataDistance.type, points));
  a.addLap(new Lap(new Date(0), new Date(4000), 1, LapTypes.Manual));
  generate(a);
  const wire = JSON.parse(JSON.stringify(a.toJSON()));

  if (summary) delete wire.streams;
  const selected = EventImporterJSON.getActivityFromJSON(wire, new ActivityParsingOptions({ streams: { includeTypes: [DataPace.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  const pace = summary ? undefined : samples(selected, DataPace.type);

  selected.editAndRecalculate(() => selected.addStream(Stream.fromSamples(DataLatitudeDegrees.type, points.map(point => ({ ...point, value: 0 })))));
  expect(selected.getStat(DataSpeedAvg.type)?.getValue()).toBe(2);
  expect(selected.getStat(DataMovingTime.type)?.getValue()).toBe(4);
  expect(selected.getLaps()[0].getStat(DataSpeedAvg.type)?.getValue()).toBe(2);

  if (pace) expect(samples(selected, DataPace.type)).toEqual(pace);
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(selected.toJSON())));

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
  expect(() => reopened.editAndRecalculate(() => reopened.setAllEvents([new DataStopEvent(1), new DataStartEvent(3)]))).toThrow('requires the original native distance');
});

it.each([DataSpeed.type, DataPace.type])('keeps independently counter-derived %s when retained coordinates change without the counter', speedType => {
  const a = activity(4000);
  const points = Array.from({ length: 17 }, (_, i) => ({ time: i * 250, value: i * .75 }));

  coordinates(a, points.map(point => ({ ...point, value: 0 })), points.map(point => ({ ...point, value: longitudeForMeters(point.value) })));
  a.addStream(Stream.fromSamples(DataDistance.type, points.map((point, i) => ({ ...point, value: i * .5 }))));
  a.addLap(new Lap(new Date(0), new Date(4000), 1, LapTypes.Manual));
  generate(a);
  const selected = EventImporterJSON.getActivityFromJSON(a.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataLatitudeDegrees.type, DataLongitudeDegrees.type, speedType] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  const previous = samples(selected, speedType);
  const latitude = selected.getStream(DataLatitudeDegrees.type);

  if (!isNativeStream(latitude)) throw new Error('Expected native latitude');
  selected.editAndRecalculate(() => latitude.updateSample?.(latitude.getSamples()[7].id, longitudeForMeters(.05)));
  expect(samples(selected, speedType)).toEqual(previous);
  expect(selected.getStat(DataSpeedAvg.type)?.getValue()).toBe(2);
  expect(selected.getLaps()[0].getStat(DataSpeedAvg.type)?.getValue()).toBe(2);
  expect(() => EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(selected.toJSON())))).not.toThrow();
});

it('permits a deliberate measured speed removal during an effective timer edit with a retained counter', () => {
  const a = activity(4000);
  const points = Array.from({ length: 5 }, (_, i) => ({ time: i * 1000, value: i * 2 }));

  a.addStream(Stream.fromSamples(DataDistance.type, points));
  a.addStream(Stream.fromSamples(DataSpeed.type, points.map(point => ({ ...point, value: 4 }))));
  generate(a);
  a.editAndRecalculate(() => a.removeStream(DataSpeed.type).setAllEvents([new DataStopEvent(1), new DataStartEvent(3)]));
  expect(a.getStat(DataSpeedAvg.type)?.getValue()).toBe(2);
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(4);
  expect(a.hasStaleCalculations()).toBe(false);
});

it('permits clearing a coordinate-only selection and changing timer support in one batch', () => {
  const a = activity(4000);
  const points = Array.from({ length: 5 }, (_, i) => ({ time: i * 1000, value: longitudeForMeters(i * 2) }));

  coordinates(a, points.map(point => ({ ...point, value: 0 })), points);
  generate(a);
  const selected = EventImporterJSON.getActivityFromJSON(a.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataLatitudeDegrees.type, DataLongitudeDegrees.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  selected.editAndRecalculate(() => selected.clearStreams().setAllEvents([new DataStopEvent(1), new DataStartEvent(3)]));
  expect(selected.getAllStreams()).toHaveLength(0);
  expect(selected.getStat(DataSpeedAvg.type)).toBeUndefined();
  expect(selected.hasStaleCalculations()).toBe(false);
});

it.each([9, 11])('keeps exact verified %s Hz interval support under a fractional shifted crop', hz => {
  for (const direction of ['starting', 'ending'] as const) {
    const a = activity(6000);
    const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: hz }, recordingSegments: [{ id: 1, start: 0, end: 6000 }] };

    const points = Array.from({ length: 6 * hz }, (_, index) => {
      const position = index + Number(direction === 'ending');

      return { time: Math.round(position / hz) * 1000, evidence: { acquisitionPosition: position, segmentId: 1, interval: { direction, durationMs: 1000 / hz } } };
    });

    a.addStream(Stream.fromSamples(DataPower.type, points.map(point => ({ ...point, value: 250 })), timing));
    a.addStream(Stream.fromSamples(DataSpeed.type, points.map(point => ({ ...point, value: 2 })), timing));
    generate(a);
    const whole = a.clone();

    whole.cropPrecise({ start: 0, end: 6000 });

    for (const variant of [a, whole]) {
      variant.cropPrecise({ start: .1, end: 5999.85 });
      expect(variant.getStat(DataMovingTime.type)?.getValue()).toBe(5.99975);
      expect(variant.getStat(DataPowerWork.type)?.getValue()).toBeCloseTo(1.4999375, 12);
      const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(variant.toJSON())));

      if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
      expect(reopened.getStat(DataPowerWork.type)?.getValue()).toBeCloseTo(1.4999375, 12);
    }
  }
});

it('preserves an eligible HR closing anchor exactly at the start of an ending-interval crop', () => {
  const a = activity(6000);
  const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 500, periodDenominator: 1 } };
  const points = Array.from({ length: 12 }, (_, i) => ({ time: Math.round((i + 1) / 2) * 1000, value: i === 0 ? 160 : 125, evidence: { acquisitionPosition: i + 1, interval: { direction: 'ending' as const, durationMs: 500 } } }));

  a.addStream(Stream.fromSamples(DataHeartRate.type, points, timing));
  generate(a);
  a.cropPrecise({ start: 500, end: 5500 });
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  expect(a.getStat(DataHeartRateMax.type)?.getValue()).toBe(160);
  expect(reopened.getStat(DataHeartRateMax.type)?.getValue()).toBe(160);
  expect(a.getStat(DataHeartRateAvg.type)?.getValue()).toBe(127);
  expect(reopened.getStat(DataHeartRateAvg.type)?.getValue()).toBe(127);
  const anchor = samples(a, DataHeartRate.type).find(point => point.evidence?.acquisitionPosition === 1);

  expect(anchor?.evidence?.interval?.support?.startOffsetMs).toBe(anchor?.evidence?.interval?.support?.endOffsetMs);
});

it('clips verified intervals by their owning source segment before retaining them', () => {
  const a = activity(3000);
  const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 500, periodDenominator: 1 }, recordingSegments: [{ id: 1, start: 0, end: 2250 }, { id: 2, start: 2250, end: 3000 }] };
  const points = Array.from({ length: 6 }, (_, index) => ({ id: index + 1, time: Math.round((index + 1) / 2) * 1000, evidence: { acquisitionPosition: index + 1, segmentId: index < 4 ? 1 : 2, interval: { direction: 'ending' as const, durationMs: 500 } } }));

  a.addStream(Stream.fromSamples(DataSpeed.type, points.map(point => ({ ...point, value: 2 })), timing));
  a.addStream(Stream.fromSamples(DataPower.type, points.map(point => ({ ...point, value: 250 })), timing));
  a.addStream(Stream.fromSamples(DataHeartRate.type, points.map(point => ({ ...point, value: 125 })), timing));
  generate(a);
  a.cropPrecise({ start: 0, end: 2200 });
  expect(a.getStat(DataMovingTime.type)?.getValue()).toBe(2);
  expect(a.getStat(DataPowerWork.type)).toBeUndefined();

  for (const type of [DataSpeed.type, DataPower.type, DataHeartRate.type]) expect(samples(a, type).map(point => point.id)).toEqual([1, 2, 3, 4]);
  expect(() => EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())))).not.toThrow();
});

it('retains a verified clipped interval across an aligned fractional transfer and another crop', () => {
  const a = activity(6000);
  const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 3 } };
  const points = Array.from({ length: 18 }, (_, i) => ({ time: Math.round((i + 1) / 3) * 1000, value: 250, evidence: { acquisitionPosition: i + 1, interval: { direction: 'ending' as const, durationMs: 1000 / 3 } } }));

  a.addStream(Stream.fromSamples(DataPower.type, points, timing));
  generate(a);
  a.cropPrecise({ start: .1, end: 5999.85 });
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  for (const source of [a, reopened]) {
    const target = activity(10000);

    target.transferStreamsFrom(source, { alignment: { offsetMs: 2000.375 } });
    target.cropPrecise({ start: 2002.75, end: 7997.75 });
    expect(target.getStat(DataPowerWork.type)?.getValue()).toBeCloseTo(1.49875, 12);
  }
});

it.each([false, true])('reconciles an inferred counter reset when deleting the original tied owner (bulk=%s)', bulk => {
  const a = activity(2000);

  a.addStream(Stream.fromSamples(DataDistance.type, [100, 108, 105, 107].map((value, i) => ({ time: Math.max(0, i - 1) * 1000, value }))));
  generate(a);
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(2);
  a.cropPrecise({ start: 0, end: 2000 });
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
  const counter = reopened.getStream(DataDistance.type);

  if (!isNativeStream(counter)) throw new Error('Expected native counter');
  const original = counter.getSamples();
  expect(original[2].evidence?.counterResetBefore).toBe(true);
  expect(original[2].evidence?.discontinuityBefore).toBeUndefined();
  reopened.editAndRecalculate(() => bulk ? counter.replaceSamples?.(original.filter(sample => sample.id !== original[1].id)) : counter.removeSample?.(original[1].id));
  expect(reopened.getStat(DataDistance.type)?.getValue()).toBe(7);
  expect(reopened.getStat(DataMovingTime.type)?.getValue()).toBe(2);
  expect(counter.getSamples().map(sample => sample.evidence?.sourceValue)).toEqual([100, 105, 107]);
  expect(counter.getSamples().every(sample => sample.evidence?.counterResetBefore === undefined)).toBe(true);
  const second = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(reopened.toJSON())));

  if (!(second instanceof Activity)) throw new Error('Expected native activity');
  second.cropPrecise({ start: 100, end: 2000 });
  expect(second.getStat(DataDistance.type)?.getValue()).toBeCloseTo(6.5, 12);
});

it.each([false, true])('keeps a genuine reset or supplied source break after tied-owner removal (supplied=%s)', supplied => {
  const a = activity(2000);
  const values = supplied ? [100, 108, 105, 107] : [100, 108, 5, 7];

  a.addStream(Stream.fromSamples(DataDistance.type, values.map((value, i) => ({ time: Math.max(0, i - 1) * 1000, value, evidence: supplied && i === 2 ? { discontinuityBefore: true } : undefined }))));
  generate(a);
  a.cropPrecise({ start: 0, end: 2000 });
  const counter = a.getStream(DataDistance.type);

  if (!isNativeStream(counter)) throw new Error('Expected native counter');
  a.editAndRecalculate(() => counter.removeSample?.(counter.getSamples()[1].id));
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(2);
  expect(counter.getSamples()[1].evidence?.discontinuityBefore).toBe(supplied ? true : undefined);
  expect(counter.getSamples()[1].evidence?.counterResetBefore).toBe(supplied ? undefined : true);
});

it.each([
  { times: [0, 1, 1, 2, 3, 3, 4, 5], values: [0, 2, 9, 4, 5, 11, 7, 10] },
  { times: [0, 1, 2, 2, 3], values: [0, 6, 8, 3, 11] }
])('preserves current original counter ownership in every section after a whole crop', ({ times, values }) => {
  const end = times[times.length - 1] * 1000;
  const original = activity(end);

  original.addStream(Stream.fromSamples(DataDistance.type, times.map((second, i) => ({ id: i, time: second * 1000, value: 50 + values[i] }))));
  generate(original);

  for (let removed = 0; removed < times.length; removed++) {
    const direct = original.clone(), cropped = original.clone();
    const directCounter = direct.getStream(DataDistance.type);

    if (!isNativeStream(directCounter)) throw new Error('Expected native counter');
    direct.editAndRecalculate(() => directCounter.removeSample?.(removed));
    cropped.cropPrecise({ start: 0, end });
    const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(cropped.toJSON())));

    if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
    const counter = reopened.getStream(DataDistance.type);

    if (!isNativeStream(counter)) throw new Error('Expected native counter');
    reopened.editAndRecalculate(() => counter.removeSample?.(removed));
    expect(reopened.getStat(DataDistance.type)?.getValue()).toBe(direct.getStat(DataDistance.type)?.getValue());
    expect(reopened.getStat(DataMovingTime.type)?.getValue()).toBe(direct.getStat(DataMovingTime.type)?.getValue());
  }
});

it.each([1, 4])('replaces a selected generated speed with edited native speed and consistent pace at %s Hz', hz => {
  const a = activity(4000);
  const points = Array.from({ length: 4 * hz + 1 }, (_, index) => ({ time: index * 1000 / hz, value: index * 2 / hz }));

  a.addStream(Stream.fromSamples(DataDistance.type, points));
  a.addLap(new Lap(new Date(0), new Date(4000), 1, LapTypes.Manual));
  generate(a);
  const selected = EventImporterJSON.getActivityFromJSON(a.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataSpeed.type, DataPace.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  const speed = selected.getStream(DataSpeed.type);

  if (!isNativeStream(speed)) throw new Error('Expected native speed');
  selected.editAndRecalculate(() => speed.replaceSamples?.(speed.getSamples().map(sample => ({ ...sample, value: 4 }))));

  for (const variant of [selected, EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(selected.toJSON())))]) {
    expect(variant.getStat(DataSpeedAvg.type)?.getValue()).toBe(4);
    expect(variant.getLaps()[0].getStat(DataSpeedAvg.type)?.getValue()).toBe(4);
    const pace = samples(variant, DataPace.type).filter(sample => sample.validity === 'valid').map(sample => sample.value);
    expect(pace.length).toBeGreaterThan(0);
    expect(new Set(pace)).toEqual(new Set([250]));
  }
});

it.each([1, 4])('reassociates edited geographic Distance with credible cumulative speed at %s Hz', hz => {
  const a = activity(4000);
  const points = Array.from({ length: 4 * hz + 1 }, (_, index) => ({ time: index * 1000 / hz, value: longitudeForMeters(index * 3 / hz) }));

  coordinates(a, points.map(point => ({ ...point, value: 0 })), points);
  a.addLap(new Lap(new Date(0), new Date(4000), 1, LapTypes.Manual));
  generate(a);
  const selected = EventImporterJSON.getActivityFromJSON(a.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataDistance.type, DataSpeed.type, DataPace.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  const counter = selected.getStream(DataDistance.type);

  if (!isNativeStream(counter)) throw new Error('Expected native distance');
  selected.editAndRecalculate(() => counter.updateSample?.(counter.getSamples()[4 * hz].id, 16));
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(selected.toJSON())));

  for (const variant of [selected, reopened]) {
    expect(variant.getStat(DataDistance.type)?.getValue()).toBe(16);
    expect(variant.getStat(DataSpeedAvg.type)?.getValue()).toBe(4);
    expect(variant.getLaps()[0].getStat(DataSpeedAvg.type)?.getValue()).toBe(4);
    expect(Math.min(...samples(variant, DataPace.type).flatMap(sample => sample.validity === 'valid' && sample.value !== null ? [sample.value] : []))).toBeCloseTo(1000 / (3 + 4 * hz), 8);
  }
});

it('retains the detached actual counter after an unrelated coordinate attachment and removal', () => {
  const a = activity(4000);
  const points = Array.from({ length: 5 }, (_, i) => ({ time: i * 1000, value: i * 2 }));

  a.addStream(Stream.fromSamples(DataDistance.type, points));
  a.addLap(new Lap(new Date(0), new Date(4000), 1, LapTypes.Manual));
  generate(a);
  const wire = JSON.parse(JSON.stringify(a.toJSON()));
  delete wire.streams;
  const selected = EventImporterJSON.getActivityFromJSON(wire);

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  selected.editAndRecalculate(() => selected.addStream(Stream.fromSamples(DataLatitudeDegrees.type, points.map(point => ({ ...point, value: 0 })))));
  selected.editAndRecalculate(() => selected.removeStream(DataLatitudeDegrees.type));
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(selected.toJSON())));

  for (const variant of [selected, reopened]) {
    if (!(variant instanceof Activity)) throw new Error('Expected native activity');
    expect(variant.getStat(DataDistance.type)?.getValue()).toBe(8);
    expect(variant.getStat(DataSpeedAvg.type)?.getValue()).toBe(2);
    const before = variant.toJSON();
    expect(() => variant.editAndRecalculate(() => variant.setAllEvents([new DataStopEvent(1), new DataStartEvent(3)]))).toThrow('requires the original native distance');
    expect(variant.toJSON()).toEqual(before);
  }
});

it.each([1, 4])('retains supported speed when sparse replacement coordinates lie outside the retained range at %s Hz', hz => {
  const a = activity(4000);
  const points = Array.from({ length: 4 * hz + 1 }, (_, index) => ({ time: index * 1000 / hz, value: index * 2 / hz }));

  a.addStream(Stream.fromSamples(DataDistance.type, points));
  coordinates(a, [{ time: 0, value: 0 }, { time: 1000, value: 0 }], [{ time: 0, value: 0 }, { time: 1000, value: longitudeForMeters(3) }]);
  a.addLap(new Lap(new Date(0), new Date(4000), 1, LapTypes.Manual));
  generate(a);
  const selected = EventImporterJSON.getActivityFromJSON(a.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataLatitudeDegrees.type, DataLongitudeDegrees.type, DataSpeed.type, DataPace.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  selected.cropPrecise({ start: 1500, end: 3500 });
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(selected.toJSON())));

  for (const variant of [selected, reopened]) {
    if (!(variant instanceof Activity)) throw new Error('Expected native activity');
    expect(variant.getStat(DataSpeedAvg.type)?.getValue()).toBe(2);
    expect(variant.getStat(DataMovingTime.type)?.getValue()).toBe(2);
    expect(variant.getLaps()[0].getStat(DataSpeedAvg.type)?.getValue()).toBe(2);
    expect(samples(variant, DataPace.type).filter(sample => sample.validity === 'valid').every(sample => sample.value === 500)).toBe(true);
    expect(() => variant.editAndRecalculate(() => variant.setAllEvents([new DataStopEvent(.5), new DataStartEvent(1.5)]))).toThrow('requires the original native distance');
  }
});

it.each([null, NaN])('repositions retained precise interval evidence for an unavailable reading on aligned transfer (%s)', unavailable => {
  const a = activity(6000);
  const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 11 } };
  const points = Array.from({ length: 66 }, (_, index) => ({ id: index + 1, time: Math.round((index + 1) / 11) * 1000, evidence: { acquisitionPosition: index + 1, interval: { direction: 'ending' as const, durationMs: 1000 / 11 } } }));
  const types = [DataPower.type, DataSpeed.type, DataHeartRate.type];

  for (const [index, type] of types.entries()) a.addStream(Stream.fromSamples(type, points.map(point => ({ ...point, value: [250, 2, 125][index] })), timing));
  generate(a);
  a.cropPrecise({ start: .1, end: 5999.85 });
  a.editAndRecalculate(() => {
    for (const type of types) {
      const stream = a.getStream(type);

      if (!isNativeStream(stream)) throw new Error('Expected native intervals');
      stream.updateSample?.(66, unavailable);
    }
  });
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  for (const source of [a, reopened]) {
    const target = activity(10000);

    target.transferStreamsFrom(source, { alignment: { offsetMs: 2000.375 } });
    const roundTrip = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(target.toJSON())));

    for (const variant of [target, roundTrip]) {
      for (const type of types) {
        const last = samples(variant, type).find(sample => sample.id === 66)!;
        expect(last.time).toBe(8000.275);
        expect(last.validity).toBe(unavailable === null ? 'missing' : 'invalid');
        expect(last.evidence?.interval?.support).toBeDefined();
      }

      expect(nativeSpeedRecording(variant)?.timing.intervals.some(interval => interval.sample.id === 66)).toBe(false);
      expect(variant.getStat(DataPowerWork.type)).toBeUndefined();
    }
  }
});

it.each([false, true])('retains the final movement interval on exact recrop after an offset transfer (geographic=%s)', geographic => {
  const source = activity(4000);
  const points = Array.from({ length: 5 }, (_, i) => ({ time: i * 1000, value: i * 2 }));

  if (geographic) coordinates(source, points.map(point => ({ ...point, value: 0 })), points.map(point => ({ ...point, value: longitudeForMeters(point.value) })));
  else source.addStream(Stream.fromSamples(DataDistance.type, points));
  generate(source);
  const target = activity(10000);

  target.transferStreamsFrom(source, { alignment: { offsetMs: 2000.375 } });
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(target.toJSON())));

  for (const variant of [target, reopened]) {
    if (!(variant instanceof Activity)) throw new Error('Expected native activity');
    variant.cropPrecise({ start: 2000.375, end: 6000.375 });
    expect(variant.getStat(DataDistance.type)?.getValue()).toBe(8);
    expect(variant.getStat(DataMovingTime.type)?.getValue()).toBe(4);
    expect(EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(variant.toJSON()))).getStat(DataDistance.type)?.getValue()).toBe(8);
  }
});

it.each([DataDistance.type, DataGNSSDistance.type])('preserves the current counter basis across repeated crops and relative edits (%s)', type => {
  for (const section of ['continuous', 'explicit', 'reset']) for (const partial of [false, true]) for (const bulk of [false, true]) {
    const a = activity(6000);
    const values = section === 'reset' ? [50, 52, 54, 1, 3, 5, 7] : [50, 52, 54, 56, 58, 60, 62];

    a.addStream(Stream.fromSamples(type, values.map((value, index) => ({ id: index, time: index * 1000, value,
      evidence: section === 'explicit' && index === 3 ? { discontinuityBefore: true } : undefined }))));
    generate(a);
    const span = partial ? 5999.5 : 6000;

    a.cropPrecise(partial ? { start: .125, end: 5999.625 } : { start: 0, end: span });
    const counter = a.getStream(type);

    if (!isNativeStream(counter)) throw new Error('Expected native counter');
    const before = nativeCumulativeDistance(a, type)!;
    const edited = counter.getSamples().find(sample => sample.id === 1)!;

    a.editAndRecalculate(() => bulk ? counter.replaceSamples?.(counter.getSamples().map(sample => sample.id === edited.id ? { ...sample, value: 2.25 } : sample)) : counter.updateSample?.(edited.id, 2.25));
    expect(samples(a, type).find(sample => sample.id === 1)?.evidence?.sourceValue).toBeUndefined();
    const initial = a.getStat(type)?.getValue();
    const reloaded = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

    if (!(reloaded instanceof Activity)) throw new Error('Expected native activity');

    for (let i = 0; i < 2; i++) {
      reloaded.cropPrecise({ start: 0, end: span });
      expect(reloaded.getStat(type)?.getValue()).toBe(initial);
      expect(nativeCumulativeDistance(reloaded, type)!).toBeCloseTo(before, 8);
      expect(samples(reloaded, type).find(sample => sample.id === 1)?.evidence?.sourceValue).toBeUndefined();
    }
  }
});

it.each([false, true])('reconciles an earlier reset independently of insertion in a subsequent declared section (new basis=%s)', newSection => {
  const a = activity(4000);
  const values = [100, 108, 105, 107, 0, 2], times = [0, 0, 1000, 2000, 3000, 4000];

  a.addStream(Stream.fromSamples(DataDistance.type, values.map((value, index) => ({ id: index, time: times[index], value, evidence: index === 4 ? { discontinuityBefore: true } : undefined }))));
  generate(a);
  a.cropPrecise({ start: 0, end: 4000 });
  const counter = a.getStream(DataDistance.type);

  if (!isNativeStream(counter)) throw new Error('Expected native counter');
  const previous = counter.getSamples();

  const subsequent = newSection ? [{ time: 3000, value: 0, evidence: { discontinuityBefore: true } }, { time: 3500, value: 1 }, { time: 4000, value: 2 }] :
    [previous[4], { time: 3500, value: 1 }, previous[5]];

  a.editAndRecalculate(() => counter.replaceSamples?.([previous[0], previous[2], previous[3], ...subsequent]));
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(9);
  expect(counter.getSamples().find(sample => sample.time === 3000)?.evidence?.discontinuityBefore).toBe(true);
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
  reopened.cropPrecise({ start: 0, end: 4000 });
  expect(reopened.getStat(DataDistance.type)?.getValue()).toBe(9);
});

it.each(['invalid', 'negative', 'repaired'])('reconciles a separated counter basis when the intervening %s observation is removed', kind => {
  const a = activity(3000);

  const second: NativeSampleInput = kind === 'invalid' ? { time: 1000, value: null, validity: 'invalid' } :
    kind === 'negative' ? { time: 1000, value: -2 } : { time: 1000, value: 250, origin: 'repaired' };

  a.addStream(Stream.fromSamples(DataDistance.type, [{ time: 0, value: 100 }, second, { time: 2000, value: 105 }, { time: 3000, value: 107 }]));
  generate(a);
  a.cropPrecise({ start: 0, end: 3000 });
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
  const counter = reopened.getStream(DataDistance.type);

  if (!isNativeStream(counter)) throw new Error('Expected native counter');
  reopened.editAndRecalculate(() => counter.removeSample?.(counter.getSamples()[1].id));
  expect(reopened.getStat(DataDistance.type)?.getValue()).toBe(7);
  reopened.cropPrecise({ start: 0, end: 3000 });
  expect(reopened.getStat(DataDistance.type)?.getValue()).toBe(7);
});

it.each([1, 4])('retains the current counter speed family after removing its generated speed stream at %s Hz', hz => {
  const a = activity(4000);
  const points = Array.from({ length: 4 * hz + 1 }, (_, index) => ({ time: index * 1000 / hz, value: index * 2 / hz }));

  a.addStream(Stream.fromSamples(DataDistance.type, points));
  a.addLap(new Lap(new Date(0), new Date(4000), 1, LapTypes.Manual));
  generate(a);
  const selection = (types: string[]) => EventImporterJSON.getActivityFromJSON(a.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: types } }));

  for (const batch of [false, true]) {
    const selected = selection([DataSpeed.type, DataPace.type]);

    if (!(selected instanceof Activity)) throw new Error('Expected native activity');
    const speed = cloneRecording(selected.getStream(DataSpeed.type));
    const pace = samples(selected, DataPace.type);
    const attachLatitude = (variant: Activity) => variant.addStream(Stream.fromSamples(DataLatitudeDegrees.type, points.map(point => ({ ...point, value: 0 }))));

    if (batch) selected.editAndRecalculate(() => { selected.removeStream(DataSpeed.type); attachLatitude(selected); });
    else selected.editAndRecalculate(() => selected.removeStream(DataSpeed.type));
    const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(selected.toJSON())));

    if (!(reopened instanceof Activity)) throw new Error('Expected native activity');

    if (!batch) reopened.editAndRecalculate(() => attachLatitude(reopened));
    expect(samples(reopened, DataPace.type)).toEqual(pace);
    expect(reopened.getStat(DataSpeedAvg.type)?.getValue()).toBe(2);
    expect(reopened.getLaps()[0].getStat(DataSpeedAvg.type)?.getValue()).toBe(2);
    expect(reopened.getStat(DataMovingTime.type)?.getValue()).toBe(4);
    expect(() => reopened.editAndRecalculate(() => reopened.setAllEvents([new DataStopEvent(1), new DataStartEvent(3)]))).toThrow('requires the original native distance');
    reopened.editAndRecalculate(() => reopened.addStream(speed));
    const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(reopened.toJSON())));

    expect(restored.getStat(DataSpeedAvg.type)?.getValue()).toBe(2);
    expect(restored.getStat(DataMovingTime.type)?.getValue()).toBe(4);
  }
});

it.each([false, true])('removing an independently attached GNSS family cannot dispose an omitted counter (batch=%s)', batch => {
  const a = activity(4000);
  const points = Array.from({ length: 5 }, (_, i) => ({ time: i * 1000, value: i * 2 }));

  a.addStream(Stream.fromSamples(DataDistance.type, points));
  a.addLap(new Lap(new Date(0), new Date(4000), 1, LapTypes.Manual));
  generate(a);
  const wire = JSON.parse(JSON.stringify(a.toJSON()));
  delete wire.streams;
  const selected = EventImporterJSON.getActivityFromJSON(wire);

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  const attach = () => selected.addStream(Stream.fromSamples(DataGNSSDistance.type, points.map(point => ({ ...point, value: point.value * 2 }))));

  if (batch) selected.editAndRecalculate(() => { attach(); selected.removeStream(DataGNSSDistance.type); });
  else {
    selected.editAndRecalculate(attach);
    selected.editAndRecalculate(() => selected.removeStream(DataGNSSDistance.type));
  }

  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(selected.toJSON())));

  for (const variant of [selected, reopened]) {
    if (!(variant instanceof Activity)) throw new Error('Expected native activity');
    expect(variant.getStat(DataDistance.type)?.getValue()).toBe(8);
    expect(variant.getStat(DataSpeedAvg.type)?.getValue()).toBe(2);
    const before = variant.toJSON();
    expect(() => variant.editAndRecalculate(() => variant.setAllEvents([new DataStopEvent(1), new DataStartEvent(3)]))).toThrow('requires the original native distance');
    expect(variant.toJSON()).toEqual(before);
  }
});

it.each([1, 4])('requires usable priority-source support before replacing omitted measured speed at %s Hz', hz => {
  const a = activity(4000);
  const points = Array.from({ length: 4 * hz + 1 }, (_, index) => ({ time: index * 1000 / hz, value: index * 3 / hz }));

  a.addStream(Stream.fromSamples(DataDistance.type, points.filter(point => point.time <= 1000).map(point => ({ ...point, value: point.value * 2 / 3 }))));
  a.addStream(Stream.fromSamples(DataSpeed.type, points.map(point => ({ ...point, value: 4 }))));
  coordinates(a, points.map(point => ({ ...point, value: 0 })), points.map(point => ({ ...point, value: longitudeForMeters(point.value) })));
  a.addLap(new Lap(new Date(0), new Date(4000), 1, LapTypes.Manual));
  generate(a);
  const selected = EventImporterJSON.getActivityFromJSON(a.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataDistance.type, DataPace.type, DataLatitudeDegrees.type, DataLongitudeDegrees.type] } }));
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(selected.toJSON())));

  for (const variant of [selected, reopened]) {
    if (!(variant instanceof Activity)) throw new Error('Expected native activity');
    const before = variant.toJSON();
    expect(() => variant.cropPrecise({ start: 1500, end: 3500 })).toThrow('requires an original native speed source');
    expect(variant.toJSON()).toEqual(before);
  }
});

it.each([false, true])('preserves a terminal point break independently of a trailing transfer gap (geographic=%s)', geographic => {
  const source = activity(4000);
  const points = Array.from({ length: 5 }, (_, i) => ({ time: i * 1000, value: i * 2 }));
  const timing = { discontinuities: [{ start: 4000, end: 4000 }] };

  if (geographic) coordinates(source, points.map(point => ({ ...point, value: 0 })), points.map(point => ({ ...point, value: longitudeForMeters(point.value) })), timing);
  else source.addStream(Stream.fromSamples(DataDistance.type, points, timing));
  generate(source);
  expect(source.getStat(DataDistance.type)?.getValue()).toBe(6);
  const target = activity(10000);

  target.transferStreamsFrom(source, { alignment: { offsetMs: 2000.375 } });
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(target.toJSON())));

  for (const variant of [target, reopened]) {
    if (!(variant instanceof Activity)) throw new Error('Expected native activity');
    expect(variant.getStat(DataDistance.type)?.getValue()).toBe(6);
    expect(variant.getStat(DataMovingTime.type)?.getValue()).toBe(3);
    variant.cropPrecise({ start: 2000.375, end: 6000.375 });
    expect(variant.getStat(DataDistance.type)?.getValue()).toBe(6);
    expect(variant.getStat(DataMovingTime.type)?.getValue()).toBe(3);
  }
});

it.each([null, NaN])('restores explicit interval support equally before or after an aligned recrop (%s)', unavailable => {
  const source = activity(4000);
  const rows = Array.from({ length: 4 }, (_, index) => ({ id: index + 1, time: (index + 1) * 1000, evidence: { interval: { direction: 'ending' as const, durationMs: 1000 } } }));
  const types = [DataPower.type, DataSpeed.type];

  for (const [index, type] of types.entries()) source.addStream(Stream.fromSamples(type, rows.map(row => ({ ...row, value: index === 0 ? 250 : 2 }))));
  generate(source);
  source.editAndRecalculate(() => {
    for (const type of types) {
      const stream = source.getStream(type);

      if (!isNativeStream(stream)) throw new Error('Expected native measurement');
      stream.updateSample?.(4, unavailable);
    }
  });
  const target = activity(10000);
  target.transferStreamsFrom(source, { alignment: { offsetMs: 2000.375 } });
  const reloaded = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(target.toJSON())));

  if (!(reloaded instanceof Activity)) throw new Error('Expected native activity');

  for (const restoreBeforeCrop of [false, true]) {
    const variant = reloaded.clone();

    const restore = () => variant.editAndRecalculate(() => {
      for (const [index, type] of types.entries()) {
        const stream = variant.getStream(type);

        if (!isNativeStream(stream)) throw new Error('Expected native measurement');
        stream.updateSample?.(4, index === 0 ? 250 : 2);
      }
    });

    if (restoreBeforeCrop) restore();
    variant.cropPrecise({ start: 2000.375, end: 6000.375 });

    if (!restoreBeforeCrop) {
      expect(variant.getStat(DataMovingTime.type)?.getValue()).toBe(3);
      expect(variant.getStat(DataPowerWork.type)).toBeUndefined();
      restore();
    }

    expect(variant.getStat(DataMovingTime.type)?.getValue()).toBe(4);
    expect(variant.getStat(DataPowerWork.type)?.getValue()).toBe(1);
    expect(EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(variant.toJSON()))).getStat(DataPowerWork.type)?.getValue()).toBe(1);
  }
});

it.each([DataDistance.type, DataGNSSDistance.type])('promotes an edited tied alternate after a later rebase without losing its actual edited basis (%s)', type => {
  for (const bulk of [false, true]) {
    const a = activity(3000);
    const values = [100, 102, 105, 107, 109], times = [0, 1000, 1000, 2000, 3000];

    a.addStream(Stream.fromSamples(type, values.map((value, index) => ({ id: index, time: times[index], value }))));
    generate(a);
    a.cropPrecise({ start: 0, end: 3000 });
    const counter = a.getStream(type);

    if (!isNativeStream(counter)) throw new Error('Expected native counter');
    a.editAndRecalculate(() => bulk ? counter.replaceSamples?.(counter.getSamples().map(sample => sample.id === 1 ? { ...sample, value: 3 } : sample)) : counter.updateSample?.(1, 3));
    a.cropPrecise({ start: 1000, end: 3000 });
    const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

    for (const variant of [a, reopened]) {
      if (!(variant instanceof Activity)) throw new Error('Expected native activity');
      const stream = variant.getStream(type);

      if (!isNativeStream(stream)) throw new Error('Expected native counter');
      const alternate = stream.getSamples().find(sample => sample.id === 1)!;
      expect(alternate).toMatchObject({ value: -2, origin: 'edited', evidence: { relativeCounterValue: 3 } });
      expect(alternate.evidence?.sourceValue).toBeUndefined();
      variant.editAndRecalculate(() => bulk ? stream.replaceSamples?.(stream.getSamples().filter(sample => sample.id !== 2)) : stream.removeSample?.(2));
      expect(variant.getStat(type)?.getValue()).toBe(6);
      variant.cropPrecise({ start: 0, end: 2000 });
      expect(variant.getStat(type)?.getValue()).toBe(6);
      const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(variant.toJSON())));

      if (!(restored instanceof Activity)) throw new Error('Expected native activity');
      const current = restored.getStream(type);

      if (!isNativeStream(current)) throw new Error('Expected native counter');
      restored.editAndRecalculate(() => bulk ? current.replaceSamples?.(current.getSamples().map(sample => sample.id === 1 ? { ...sample, value: -2 } : sample)) : current.updateSample?.(1, -2));
      expect(current.getSamples().find(sample => sample.id === 1)?.evidence?.relativeCounterValue).toBeUndefined();
      expect(restored.getStat(type)?.getValue()).toBe(2);
    }
  }
});

it.each([DataDistance.type, DataGNSSDistance.type])('reconciles separated counter bases when an invalid field becomes an omission (%s)', type => {
  for (const bulk of [false, true]) {
    const a = activity(3000);

    a.addStream(Stream.fromSamples(type, [100, -2, 105, 107].map((value, index) => ({ id: index, time: index * 1000, value }))));
    generate(a);
    a.cropPrecise({ start: 0, end: 3000 });
    const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

    for (const variant of [a, reopened]) {
      if (!(variant instanceof Activity)) throw new Error('Expected native activity');
      const counter = variant.getStream(type);

      if (!isNativeStream(counter)) throw new Error('Expected native counter');
      expect(variant.getStat(type)?.getValue()).toBe(2);
      variant.editAndRecalculate(() => bulk ? counter.replaceSamples?.(counter.getSamples().map(sample => sample.id === 1 ? { ...sample, value: null, validity: 'missing' } : sample)) : counter.updateSample?.(1, null));
      expect(variant.getStat(type)?.getValue()).toBe(7);
      expect(counter.getSamples().find(sample => sample.id === 1)?.validity).toBe('missing');
      expect(EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(variant.toJSON()))).getStat(type)?.getValue()).toBe(7);
    }
  }
});

it.each([1, 4])('preserves actual geographic Distance and detached counter Speed associations through two round trips at %s Hz', hz => {
  const a = activity(4000);
  const points = Array.from({ length: 4 * hz + 1 }, (_, index) => ({ time: index * 1000 / hz, value: index * 2 / hz }));

  a.addStream(Stream.fromSamples(DataDistance.type, points));
  generate(a);
  const selected = EventImporterJSON.getActivityFromJSON(a.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataSpeed.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  selected.cropPrecise({ start: 500, end: 3500 });
  const fixes = Array.from({ length: 3 * hz + 1 }, (_, index) => ({ time: index * 1000 / hz, value: longitudeForMeters(index * 3 / hz) }));

  selected.editAndRecalculate(() => coordinates(selected, fixes.map(point => ({ ...point, value: 0 })), fixes));
  expect(selected.getStat(DataDistance.type)?.getValue()).toBe(9);
  expect(selected.getStat(DataSpeedAvg.type)?.getValue()).toBe(2);
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(selected.toJSON())));
  const reopenedTwice = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(reopened.toJSON())));

  expect(reopenedTwice.getStat(DataDistance.type)?.getValue()).toBe(9);
  expect(reopenedTwice.getStat(DataSpeedAvg.type)?.getValue()).toBe(2);
  expect(samples(reopenedTwice, DataSpeed.type)).toEqual(samples(selected, DataSpeed.type));
});

it.each([1, 4])('does not fabricate a counter distance dependency when reopening a measured Speed-only crop at %s Hz', hz => {
  const a = activity(4000);
  const points = Array.from({ length: 4 * hz + 1 }, (_, index) => ({ time: index * 1000 / hz, value: index * 2 / hz }));

  a.addStream(Stream.fromSamples(DataDistance.type, points));
  a.addStream(Stream.fromSamples(DataSpeed.type, points.map(point => ({ ...point, value: 4 }))));
  generate(a);
  const selected = EventImporterJSON.getActivityFromJSON(a.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataSpeed.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  selected.cropPrecise({ start: 1000, end: 3000 });
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(selected.toJSON())));
  const openedTwice = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(reopened.toJSON())));

  const resultingSupport: (number | undefined)[][] = [];

  for (const variant of [selected, reopened, openedTwice]) {
    if (!(variant instanceof Activity)) throw new Error('Expected native activity');
    const withFixes = variant.clone();
    const points = Array.from({ length: 2 * hz + 1 }, (_, i) => ({ time: i * 1000 / hz, value: longitudeForMeters(i * 3 / hz) }));

    withFixes.editAndRecalculate(() => coordinates(withFixes, points.map(point => ({ ...point, value: 0 })), points));
    expect(withFixes.getStat(DataDistance.type)?.getValue()).toBe(6);
    expect(withFixes.getStat(DataSpeedAvg.type)?.getValue()).toBe(4);
    variant.editAndRecalculate(() => variant.setAllEvents([new DataStopEvent(.5), new DataStartEvent(1.5)]));
    expect(variant.hasStaleCalculations()).toBe(false);
    resultingSupport.push([variant.getStat<number>(DataSpeedAvg.type)?.getValue(), variant.getStat<number>(DataMovingTime.type)?.getValue()]);
  }

  expect(resultingSupport[1]).toEqual(resultingSupport[0]);
  expect(resultingSupport[2]).toEqual(resultingSupport[0]);
});

it.each([false, true])('preserves detached source summaries when a single generated output is removed independently of other attachments (geographic=%s)', geographic => {
  const a = activity(4000);
  const points = Array.from({ length: 5 }, (_, i) => ({ time: i * 1000, value: i * 2 }));

  if (geographic) coordinates(a, points.map(point => ({ ...point, value: 0 })), points.map(point => ({ ...point, value: longitudeForMeters(point.value) })));
  else a.addStream(Stream.fromSamples(DataDistance.type, points));
  a.addStream(Stream.fromSamples(DataHeartRate.type, points.map(point => ({ ...point, value: 125 }))));
  a.addLap(new Lap(new Date(0), new Date(4000), 1, LapTypes.Manual));
  a.setDistance(new DataDistance(8));
  a.getLaps()[0].addStat(new DataDistance(8));
  generate(a);

  for (const type of geographic ? [DataPace.type, DataSpeed.type, DataDistance.type] : [DataPace.type, DataSpeed.type]) for (const withHR of [false, true]) {
    const retained = withHR ? [type, DataHeartRate.type] : [type];
    const selected = EventImporterJSON.getActivityFromJSON(a.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: retained } }));

    if (!(selected instanceof Activity)) throw new Error('Expected native activity');
    selected.editAndRecalculate(() => selected.removeStream(type));
    const opened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(selected.toJSON())));

    if (!(opened instanceof Activity)) throw new Error('Expected native activity');
    opened.editAndRecalculate(() => opened.addStream(Stream.fromSamples(DataLatitudeDegrees.type, points.map(point => ({ ...point, value: 0 })))));
    expect(opened.getStat<number>(DataSpeedAvg.type)?.getValue()).toBeCloseTo(2, 10);
    expect(opened.getStat(DataMovingTime.type)?.getValue()).toBe(4);
    expect(opened.getLaps()[0].getStat<number>(DataSpeedAvg.type)?.getValue()).toBeCloseTo(2, 10);
    expect(() => opened.editAndRecalculate(() => opened.setAllEvents([new DataStopEvent(1), new DataStartEvent(3)]))).toThrow('requires the original native');
  }
});

it.each([DataPace.type, DataSpeedKilometersPerHour.type])('retires detached %s ownership when only independent summary conversions survive', type => {
  const points = Array.from({ length: 17 }, (_, index) => ({ time: index * 250, value: 4 }));
  const incoming = activity(4000);

  incoming.addStream(Stream.fromSamples(DataSpeed.type, points));
  incoming.addStream(Stream.fromSamples(DataHeartRate.type, points.map(point => ({ ...point, value: 120 }))));
  incoming.parseOptions!.generateUnitStreams = true;
  generate(incoming);
  incoming.removeStat(DataMovingTime.type);
  const selected = EventImporterJSON.getActivityFromJSON(incoming.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [type, DataHeartRate.type] } }));
  const unrelated = activity(4000);

  unrelated.addStream(Stream.fromSamples(DataHeartRate.type, points.map(point => ({ ...point, value: 120 }))));
  generate(unrelated);

  for (const stat of [DataSpeedAvg, DataSpeedMax]) for (const value of [0, 2.25]) for (const lapOnly of [false, true]) for (const transfer of [false, true]) for (const partial of [false, true]) {
    const target = activity(partial ? 6000 : 4000);
    const lap = new Lap(new Date(0), target.endDate, 1, LapTypes.Manual);

    target.addLap(lap);
    (lapOnly ? lap : target).addStat(new stat(value));
    generate(target);
    target.transferStreamsFrom(selected, { alignment: partial ? { offsetMs: 1000 } : 'relative' });
    const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(target.toJSON())));

    for (const current of [target, reopened]) {
      if (!(current instanceof Activity)) throw new Error('Expected native activity');

      if (transfer) current.transferStreamsFrom(unrelated, { alignment: 'relative' });
      else current.editAndRecalculate(() => current.removeStream(type));
      current.editAndRecalculate(() => current.setAllEvents([new DataStopEvent(1), new DataStartEvent(2)]));
      expect((lapOnly ? current.getLaps()[0] : current).getStat(stat.type)?.getValue()).toBe(value);
      expect(current.hasStaleCalculations()).toBe(false);
    }
  }
});

it.each([false, true])('treats a deliberate clear followed by unrelated reattachment equivalently in a batch or sequentially (batch=%s)', batch => {
  const a = activity(4000);
  const points = Array.from({ length: 5 }, (_, i) => ({ time: i * 1000, value: i * 2 }));

  a.addStream(Stream.fromSamples(DataDistance.type, points));
  generate(a);
  const selected = EventImporterJSON.getActivityFromJSON(a.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataPace.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  const addHR = () => selected.addStream(Stream.fromSamples(DataHeartRate.type, points.map(point => ({ ...point, value: 125 }))));
  const pause = () => selected.setAllEvents([new DataStopEvent(1), new DataStartEvent(3)]);

  if (batch) selected.editAndRecalculate(() => { selected.clearStreams(); addHR(); pause(); });
  else {
    selected.editAndRecalculate(() => selected.clearStreams());
    selected.editAndRecalculate(addHR);
    selected.editAndRecalculate(pause);
  }

  expect(selected.getStat(DataSpeedAvg.type)).toBeUndefined();
  expect(selected.getStat(DataMovingTime.type)).toBeUndefined();
  expect(selected.hasStaleCalculations()).toBe(false);
  expect(() => EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(selected.toJSON())))).not.toThrow();
});

it('replaces omitted measured speed consistently for a complete lap inside a changed crop', () => {
  const a = activity(4000);
  const points = Array.from({ length: 5 }, (_, i) => ({ time: i * 1000, value: i * 2 }));

  a.addStream(Stream.fromSamples(DataDistance.type, points));
  a.addStream(Stream.fromSamples(DataSpeed.type, points.map(point => ({ ...point, value: 4 }))));
  a.addLap(new Lap(new Date(0), new Date(2000), 1, LapTypes.Manual));
  a.addLap(new Lap(new Date(2000), new Date(4000), 2, LapTypes.Manual));
  generate(a);

  for (const types of [[DataDistance.type], [DataDistance.type, DataPace.type]]) {
    const selected = EventImporterJSON.getActivityFromJSON(a.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: types } }));

    if (!(selected instanceof Activity)) throw new Error('Expected native activity');
    selected.cropPrecise({ start: 2000, end: 4000 });
    expect(selected.getStat(DataSpeedAvg.type)?.getValue()).toBe(2);
    expect(selected.getLaps()[0].getStat(DataSpeedAvg.type)?.getValue()).toBe(2);
    expect(EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(selected.toJSON()))).getLaps()[0].getStat(DataSpeedAvg.type)?.getValue()).toBe(2);
  }
});

it.each([DataDistance.type, DataGNSSDistance.type])('preserves nonfinite edited tied counter readings without assigning finite source evidence (%s)', type => {
  for (const value of [NaN, Infinity, -Infinity]) for (const bulk of [false, true]) {
    const a = activity(3000);
    const values = [100, 102, 2, 4, 6], times = [0, 1000, 1000, 2000, 3000];

    a.addStream(Stream.fromSamples(type, values.map((reading, index) => ({ id: index, time: times[index], value: reading }))));
    generate(a);
    const counter = a.getStream(type);

    if (!isNativeStream(counter)) throw new Error('Expected native counter');
    a.editAndRecalculate(() => bulk ? counter.replaceSamples?.(counter.getSamples().map(sample => sample.id === 1 ? { ...sample, value, validity: 'invalid' } : sample)) : counter.updateSample?.(1, value));
    const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

    if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
    reopened.cropPrecise({ start: 0, end: 3000 });
    expect(reopened.getStat(type)?.getValue()).toBe(4);
    const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(reopened.toJSON())));
    const invalid = samples(restored, type).find(sample => sample.id === 1)!;

    expect(Object.is(invalid.value, value)).toBe(true);
    expect(invalid.validity).toBe('invalid');
    expect(invalid.origin).toBe('edited');
    expect(invalid.evidence?.sourceValue).toBeUndefined();
  }
});

it.each([DataDistance.type, DataGNSSDistance.type])('preserves a declared section when its first tied carrier is deleted before or after a crop (%s)', type => {
  for (const cropFirst of [false, true]) for (const bulk of [false, true]) {
    const a = activity(3000);
    const values = [100, 102, 105, 107, 109], times = [0, 1000, 1000, 2000, 3000];

    a.addStream(Stream.fromSamples(type, values.map((value, index) => ({ id: index, time: times[index], value,
      evidence: index === 1 ? { discontinuityBefore: true } : undefined }))));
    generate(a);

    if (cropFirst) a.cropPrecise({ start: 0, end: 3000 });
    const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

    if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
    const counter = reopened.getStream(type);

    if (!isNativeStream(counter)) throw new Error('Expected native counter');
    reopened.editAndRecalculate(() => bulk ? counter.replaceSamples?.(counter.getSamples().filter(sample => sample.id !== 1)) : counter.removeSample?.(1));
    expect(reopened.getStat(type)?.getValue()).toBe(4);
    expect(counter.getSamples().find(sample => sample.id === 2)?.evidence?.discontinuityBefore).toBe(true);
    reopened.cropPrecise({ start: 0, end: 3000 });
    expect(reopened.getStat(type)?.getValue()).toBe(4);
    const again = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(reopened.toJSON())));

    expect(again.getStat(type)?.getValue()).toBe(4);
    expect(samples(again, type).find(sample => sample.id === 2)?.evidence?.discontinuityBefore).toBe(true);
  }
});


it.each([1, 4])('replaces every affected movement family on a complete retained geographic lap at %s Hz', hz => {
  const a = activity(4000);
  const points = Array.from({ length: 4 * hz + 1 }, (_, index) => ({ time: index * 1000 / hz, value: index * 2 / hz }));

  a.addStream(Stream.fromSamples(DataDistance.type, points));
  coordinates(a, points.map(point => ({ ...point, value: 0 })), points.map(point => ({ ...point, value: longitudeForMeters(point.value * 1.5) })));
  a.addLap(new Lap(new Date(0), new Date(2000), 1, LapTypes.Manual));
  a.addLap(new Lap(new Date(2000), new Date(4000), 2, LapTypes.Manual));
  generate(a);

  for (const speedType of [undefined, DataSpeed.type, DataPace.type]) {
    const types = [DataLatitudeDegrees.type, DataLongitudeDegrees.type, ...(speedType ? [speedType] : [])];
    const selected = EventImporterJSON.getActivityFromJSON(a.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: types } }));

    if (!(selected instanceof Activity)) throw new Error('Expected native activity');
    selected.cropPrecise({ start: 2000, end: 4000 });
    const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(selected.toJSON())));

    for (const variant of [selected, reopened]) {
      expect(variant.getStat(DataDistance.type)?.getValue()).toBe(6);
      expect(variant.getLaps()[0].getStat(DataDistance.type)?.getValue()).toBe(6);
      expect(variant.getStat<number>(DataSpeedAvg.type)?.getValue()).toBeCloseTo(3, 10);
      expect(variant.getLaps()[0].getStat<number>(DataSpeedAvg.type)?.getValue()).toBeCloseTo(3, 10);
    }
  }
});

it.each([DataDistance.type, DataGNSSDistance.type])('assigns the declared tied boundary in the actual replacement order (%s)', type => {
  const permutations = [[2, 3, 4], [2, 4, 3], [3, 2, 4], [3, 4, 2], [4, 2, 3], [4, 3, 2]];

  for (const cropFirst of [false, true]) for (const order of [...permutations, [4, 3, 2, 1]]) {
    const a = activity(3000);
    const values = [100, 102, 105, 105, 105, 107, 109], times = [0, 1000, 1000, 1000, 1000, 2000, 3000];

    a.addStream(Stream.fromSamples(type, values.map((value, index) => ({ id: index, time: times[index], value,
      evidence: index === 1 ? { discontinuityBefore: true } : undefined }))));
    generate(a);

    if (cropFirst) a.cropPrecise({ start: 0, end: 3000 });
    const stream = a.getStream(type);

    if (!isNativeStream(stream)) throw new Error('Expected native counter');
    const rows = new Map(stream.getSamples().map(sample => [sample.id, sample]));

    a.editAndRecalculate(() => stream.replaceSamples?.([0, ...order, 5, 6].map(id => rows.get(id)!)));
    expect(a.getStat(type)?.getValue()).toBe(order.includes(1) ? 7 : 4);
    expect(stream.getSamples().filter(sample => sample.evidence?.discontinuityBefore).map(sample => sample.id)).toEqual([order[0]]);
    const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

    expect(restored.getStat(type)?.getValue()).toBe(order.includes(1) ? 7 : 4);
    expect(samples(restored, type).filter(sample => sample.evidence?.discontinuityBefore).map(sample => sample.id)).toEqual([order[0]]);
  }
});

it.each([false, true])('transfers unrelated HR without moving detached source or destination movement ownership (shifted=%s)', shifted => {
  const points = Array.from({ length: 5 }, (_, i) => ({ time: i * 1000, value: i * 2 }));
  const selection = new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } });
  const reopen = (value: ActivityInterface) => EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(value.toJSON())));

  const create = (counter: boolean, source = false) => {
    const a = activity(source && shifted ? 3000 : 4000);
    const readings = source && shifted ? points.slice(0, -1) : points;

    a.addStream(Stream.fromSamples(DataHeartRate.type, readings.map(point => ({ ...point, value: source ? 150 : 125 }))));

    if (counter) a.addStream(Stream.fromSamples(DataDistance.type, readings.map(point => ({ ...point, value: point.value * (source ? 2 : 1) }))));
    a.addLap(new Lap(new Date(0), a.endDate, 1, LapTypes.Manual));
    generate(a);

    return EventImporterJSON.getActivityFromJSON(a.toJSON(), selection);
  };

  const pause = [new DataStopEvent(1), new DataStartEvent(3)];

  for (const sourceCounter of [false, true]) for (const targetCounter of [false, true]) for (const timing of sourceCounter && !shifted ? ['generated', 'absent'] : ['unchanged']) {
    const source = create(sourceCounter, true), target = create(targetCounter);

    // Whole transfer copies timing. Keep this control an unrelated HR-only
    // replacement, without copying a recording-derived moving-time result.
    if (timing === 'absent') source.removeStat(DataMovingTime.type);

    if (!(target instanceof Activity)) throw new Error('Expected native activity');
    target.transferStreamsFrom(source, { alignment: shifted ? { offsetMs: 500 } : 'relative' });
    let restored = target;

    for (let round = 0; round < 3; round++) {
      if (timing === 'generated') expect(restored.getStat(DataMovingTime.type)?.getValue()).toBe(4);

      if (targetCounter) {
        expect(restored.getStat(DataDistance.type)?.getValue()).toBe(8);
        expect(restored.getStat(DataSpeedAvg.type)?.getValue()).toBe(2);
        expect(restored.getLaps()[0].getStat(DataDistance.type)?.getValue()).toBe(8);
        expect(restored.getLaps()[0].getStat(DataSpeedAvg.type)?.getValue()).toBe(2);
        const before = restored.toJSON();

        expect(() => restored.editAndRecalculate(() => restored.setAllEvents(pause))).toThrow('requires the original native distance');
        expect(restored.toJSON()).toEqual(before);
      } else {
        expect(restored.getStat(DataSpeedAvg.type)).toBeUndefined();

        if (timing === 'generated') {
          const before = restored.toJSON();

          expect(() => restored.editAndRecalculate(() => restored.setAllEvents(pause))).toThrow('requires the original native distance');
          expect(restored.toJSON()).toEqual(before);
        } else {
          restored.editAndRecalculate(() => restored.setAllEvents(pause));
          restored.editAndRecalculate(() => restored.setAllEvents([]));
        }
      }

      const opened = reopen(restored);

      if (!(opened instanceof Activity)) throw new Error('Expected native activity');
      restored = opened;
    }
  }
});

it.each([DataDistance.type, DataSpeed.type])('accepts a transferred independent %s after selection detached the destination counter', type => {
  const target = activity(4000), source = activity(4000);
  const points = Array.from({ length: 5 }, (_, i) => ({ time: i * 1000, value: i * 2 }));

  target.addStream(Stream.fromSamples(DataDistance.type, points));
  target.addStream(Stream.fromSamples(DataHeartRate.type, points.map(point => ({ ...point, value: 125 }))));
  generate(target);
  const selected = EventImporterJSON.getActivityFromJSON(target.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  source.addStream(Stream.fromSamples(type, points.map(point => ({ ...point, value: type === DataSpeed.type ? 3 : point.value * 1.5 }))));
  generate(source);
  selected.transferStreamsFrom(source, { alignment: 'relative' });
  expect(selected.getStat(DataSpeedAvg.type)?.getValue()).toBe(3);
  const opened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(selected.toJSON())));

  if (!(opened instanceof Activity)) throw new Error('Expected native activity');
  expect(opened.getStat(DataSpeedAvg.type)?.getValue()).toBe(3);

  if (type === DataDistance.type) {
    opened.editAndRecalculate(() => opened.setAllEvents([new DataStopEvent(1), new DataStartEvent(3)]));
    expect(opened.getStat(DataDistance.type)?.getValue()).toBe(6);
  } else {
    // Measured speed replaces the speed family, but the omitted distance is
    // still independently needed for the retained destination distance total.
    expect(opened.getStat(DataDistance.type)?.getValue()).toBe(8);
    expect(() => opened.editAndRecalculate(() => opened.setAllEvents([new DataStopEvent(1), new DataStartEvent(3)]))).toThrow('requires the original native distance');
  }
});

it.each([DataDistance.type, DataGNSSDistance.type])('keeps a single declared break when a missing tied counter row comes first (%s)', type => {
  const a = activity(3000);
  const values = [100, 105, null, 107, 109], times = [0, 1000, 1000, 2000, 3000];

  a.addStream(Stream.fromSamples(type, values.map((value, id) => ({ id, time: times[id], value, evidence: id === 1 ? { discontinuityBefore: true } : undefined }))));
  generate(a);

  const reorder = (variant: Activity, order: number[]) => {
    const stream = variant.getStream(type);

    if (!isNativeStream(stream)) throw new Error('Expected native counter');
    const rows = new Map(stream.getSamples().map(sample => [sample.id, sample]));

    variant.editAndRecalculate(() => stream.replaceSamples?.(order.map(id => rows.get(id)!)));
    expect(variant.getStat(type)?.getValue()).toBe(4);
    expect(stream.getSamples().filter(sample => sample.evidence?.discontinuityBefore).map(sample => sample.id)).toEqual([order[1]]);
  };

  reorder(a, [0, 2, 1, 3, 4]);
  a.cropPrecise({ start: 0, end: 3000 });
  expect(samples(a, type).filter(sample => sample.evidence?.discontinuityBefore).map(sample => sample.id)).toEqual([2]);
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');

  for (const variant of [a, reopened]) {
    reorder(variant, [0, 1, 2, 3, 4]);
    variant.cropPrecise({ start: 0, end: 3000 });
    expect(variant.getStat(type)?.getValue()).toBe(4);
    expect(samples(variant, type).filter(sample => sample.evidence?.discontinuityBefore).map(sample => sample.id)).toEqual([1]);
  }
});

it.each([DataDistance.type, DataGNSSDistance.type])('keeps the original source break on tied survivors when a missing carrier is retimed (%s)', type => {
  for (const reversed of [false, true]) {
    const a = activity(3000);
    const values = [100, 105, null, 107, 109], times = [0, 1000, 1000, 2000, 3000];

    a.addStream(Stream.fromSamples(type, values.map((value, id) => ({ id, time: times[id], value, evidence: id === 1 ? { discontinuityBefore: true } : undefined }))));
    generate(a);
    const stream = a.getStream(type);

    if (!isNativeStream(stream)) throw new Error('Expected native counter');

    if (reversed) {
      const rows = stream.getSamples();
      a.editAndRecalculate(() => stream.replaceSamples?.([rows[0], rows[2], rows[1], rows[3], rows[4]]));
    }

    a.editAndRecalculate(() => stream.replaceSamples?.(stream.getSamples().map(sample => sample.id === 2 ? { ...sample, time: 1500 } : sample).sort((a, b) => a.time - b.time)));
    expect(a.getStat(type)?.getValue()).toBe(4);
    expect(stream.getSamples().filter(sample => sample.evidence?.discontinuityBefore).map(sample => sample.id)).toEqual([1]);
    const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

    if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
    reopened.cropPrecise({ start: 0, end: 3000 });
    expect(reopened.getStat(type)?.getValue()).toBe(4);
    expect(samples(reopened, type).filter(sample => sample.evidence?.discontinuityBefore).map(sample => sample.id)).toEqual([1]);
  }
});

it.each([false, true].flatMap(partial => [false, true].map(supplied => ({ partial, supplied }))))('retires detached generated speed summaries on unit replacement (partial=$partial, supplied=$supplied)', ({ partial, supplied }) => {
  const source = activity(4000), target = activity(partial ? 6000 : 4000);
  source.parseOptions!.generateUnitStreams = true;
  source.addStream(Stream.fromSamples(DataDistance.type, Array.from({ length: 5 }, (_, i) => ({ time: i * 1000, value: i }))));
  target.addStream(Stream.fromSamples(DataDistance.type, Array.from({ length: partial ? 7 : 5 }, (_, i) => ({ time: i * 1000, value: i * 4 }))));
  target.addStream(Stream.fromSamples(DataHeartRate.type, [{ time: 0, value: 125 }, { time: 4000, value: 125 }]));
  target.addLap(new Lap(new Date(0), target.endDate, 1, LapTypes.Manual));
  generate(source);
  generate(target);

  if (supplied) {
    target.addStat(new DataSpeedAvg(4));
    target.getLaps()[0].addStat(new DataSpeedAvg(4));
  }

  const unitOnly = EventImporterJSON.getActivityFromJSON(source.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataSpeedKilometersPerHour.type] } }));
  const selected = EventImporterJSON.getActivityFromJSON(target.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  expect(selected.getStat(DataSpeedAvg.type)?.getValue()).toBe(4);
  selected.transferStreamsFrom(unitOnly, { alignment: partial ? { offsetMs: 1000 } : 'relative' });
  let candidate: ActivityInterface = selected;

  for (let round = 0; round < 3; round++) {
    expect(samples(candidate, DataSpeedKilometersPerHour.type).every(sample => sample.value === 3.6)).toBe(true);
    expect(candidate.getStat(DataSpeedAvg.type)?.getValue()).toBe(supplied ? 4 : undefined);
    expect(candidate.getLaps()[0].getStat(DataSpeedAvg.type)?.getValue()).toBe(supplied ? 4 : undefined);
    expect(candidate.getStat(DataDistance.type)?.getValue()).toBe(partial ? 24 : 16);
    candidate = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(candidate.toJSON())));
  }
});

it.each([false, true])('installs incoming calculated or supplied moving time after removed target streams invalidate their summaries (supplied=%s)', supplied => {
  const source = activity(4000);
  source.addStream(Stream.fromSamples(DataSpeed.type, Array.from({ length: 5 }, (_, i) => ({ time: i * 1000, value: 2 }))));
  source.addStream(Stream.fromSamples(DataHeartRate.type, [{ time: 0, value: 125 }, { time: 4000, value: 125 }]));
  generate(source);

  if (supplied) source.addStat(new DataMovingTime(3));
  const hrOnly = EventImporterJSON.getActivityFromJSON(source.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } }));

  for (const withSpeed of [false, true]) {
    const target = activity(4000);
    target.addStream(Stream.fromSamples(DataHeartRate.type, [{ time: 0, value: 125 }, { time: 4000, value: 125 }]));

    if (withSpeed) target.addStream(Stream.fromSamples(DataSpeed.type, [{ time: 0, value: 3 }, { time: 1000, value: 0 }, { time: 4000, value: 0 }]));
    generate(target);
    target.transferStreamsFrom(hrOnly, { alignment: 'relative' });
    let candidate: ActivityInterface = target;

    for (let round = 0; round < 3; round++) {
      expect(candidate.getStat(DataMovingTime.type)?.getValue()).toBe(supplied ? 3 : 4);
      expect(candidate.getStat(DataSpeedAvg.type)).toBeUndefined();
      candidate = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(candidate.toJSON())));
    }
  }
});

it.each([DataDistance.type, DataGNSSDistance.type])('recovers original counter bases when retiming changes section membership (%s)', type => {
  const cases = [
    { values: [100, 105, 105, 107, 109], times: [0, 1000, 1000, 2000, 3000], boundary: 1, moved: 1, time: 500, expected: 9 },
    { values: [100, 102, 105, 107, 109], times: [0, 1000, 2000, 3000, 4000], boundary: 2, moved: 3, time: 1500, expected: 11 },
    { values: [100, 102, 105, 107, 109], times: [0, 1000, 2000, 3000, 4000], boundary: 2, moved: 1, time: 2500, expected: 7 },
    { values: [100, 102, 105, 107, 109], times: [0, 1000, 2000, 3000, 4000], boundary: 2, moved: 2, time: 500, expected: 7 },
    { values: [100, 102, 105, 107, 109], times: [0, 1000, 2000, 3000, 4000], boundary: 2, moved: 2, time: 3500, expected: 11 }
  ];

  for (const { values, times, boundary, moved, time, expected } of cases) for (const cropFirst of [false, true]) {
    const end = times[times.length - 1], a = activity(end);

    a.addStream(Stream.fromSamples(type, values.map((value, id) => ({ id, time: times[id], value, evidence: id === boundary ? { discontinuityBefore: true } : undefined }))));
    generate(a);

    if (cropFirst) a.cropPrecise({ start: 0, end });
    const opened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

    if (!(opened instanceof Activity)) throw new Error('Expected native activity');
    const stream = opened.getStream(type);

    if (!isNativeStream(stream)) throw new Error('Expected native counter');
    opened.editAndRecalculate(() => stream.replaceSamples?.(stream.getSamples().map(sample => sample.id === moved ? { ...sample, time } : sample).sort((a, b) => a.time - b.time)));
    expect(opened.getStat(type)?.getValue()).toBe(expected);
    opened.cropPrecise({ start: 0, end });
    expect(opened.getStat(type)?.getValue()).toBe(expected);
    expect(EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(opened.toJSON()))).getStat(type)?.getValue()).toBe(expected);
  }
});

it.each([DataSpeedKilometersPerHour.type, DataPace.type])('retires replaced speed before validating an incoming pause, preserving other detached requirements (%s)', type => {
  const source = activity(4000);
  source.parseOptions!.generateUnitStreams = true;
  source.addStream(Stream.fromSamples(DataDistance.type, Array.from({ length: 5 }, (_, i) => ({ time: i * 1000, value: i }))));
  source.setAllEvents([new DataStopEvent(1), new DataStartEvent(3)]);
  generate(source);
  const incoming = EventImporterJSON.getActivityFromJSON(source.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [type] } }));

  for (const withDistance of [false, true]) for (const selective of [false, true]) {
    const target = activity(4000);
    target.addStream(Stream.fromSamples(DataSpeed.type, Array.from({ length: 5 }, (_, i) => ({ time: i * 1000, value: 4 }))));
    target.addStream(Stream.fromSamples(DataHeartRate.type, [{ time: 0, value: 125 }, { time: 4000, value: 125 }]));

    if (withDistance) target.addStream(Stream.fromSamples(DataDistance.type, Array.from({ length: 5 }, (_, i) => ({ time: i * 1000, value: i * 4 }))));
    generate(target);
    const candidate = selective ? EventImporterJSON.getActivityFromJSON(target.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } })) : target;

    if (!(candidate instanceof Activity)) throw new Error('Expected native activity');

    if (withDistance && selective) {
      const previous = candidate.toJSON();
      expect(() => candidate.transferStreamsFrom(incoming, { alignment: 'relative' })).toThrow('requires the original native distance');
      expect(candidate.toJSON()).toEqual(previous);
      continue;
    }

    candidate.transferStreamsFrom(incoming, { alignment: 'relative' });
    expect(candidate.getStat(DataSpeedAvg.type)).toBeUndefined();
    expect(candidate.getStat(DataMovingTime.type)?.getValue()).toBe(2);
    let opened: ActivityInterface = candidate;

    for (let round = 0; round < 2; round++) {
      opened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(opened.toJSON())));
      expect(opened.getStat(DataMovingTime.type)?.getValue()).toBe(2);
      expect(opened.getStat(DataSpeedAvg.type)).toBeUndefined();
      expect(samples(opened, type).every(sample => sample.value === (type === DataPace.type ? 1000 : 3.6))).toBe(true);
    }
  }
});

it.each([DataDistance.type, DataGNSSDistance.type])('preserves literal relative counter edits when an unrelated clock change leaves the basis unchanged (%s)', type => {
  for (const bulk of [false, true]) for (const insertMissing of [false, true]) for (const exactValue of [0, 1e-12, -.125, 0.6000000000000001]) {
    const a = activity(4000);
    const values = [100, 102, 105, 107, 109], times = [0, 1440, 2000, 3000, 4000];

    a.addStream(Stream.fromSamples(type, values.map((value, id) => ({ id, time: times[id], value }))));
    generate(a);
    a.cropPrecise({ start: 0, end: 4000 });
    const stream = a.getStream(type);

    if (!isNativeStream(stream)) throw new Error('Expected native counter');
    a.editAndRecalculate(() => bulk ? stream.replaceSamples?.(stream.getSamples().map(sample => sample.id === 1 ? { ...sample, value: exactValue } : sample)) : stream.updateSample?.(1, exactValue));
    expect(samples(a, type).find(sample => sample.id === 1)?.value).toBe(exactValue);
    const moving = a.getStat(DataMovingTime.type)?.getValue();
    const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

    for (const variant of [a, reopened]) {
      if (!(variant instanceof Activity)) throw new Error('Expected native activity');
      const counter = variant.getStream(type);

      if (!isNativeStream(counter)) throw new Error('Expected native counter');
      const rows = counter.getSamples();
      variant.editAndRecalculate(() => counter.replaceSamples?.(insertMissing ? [...rows.slice(0, -1), { time: 3500, value: null }, rows[rows.length - 1]] :
        rows.map(sample => sample.id === 3 ? { ...sample, time: 3250 } : sample)));
      expect(samples(variant, type).find(sample => sample.id === 1)?.value).toBe(exactValue);

      if (exactValue === 0.6000000000000001) expect(variant.getStat(DataMovingTime.type)?.getValue()).toBe(moving);
      const roundTrip = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(variant.toJSON())));

      expect(samples(roundTrip, type).find(sample => sample.id === 1)?.value).toBe(exactValue);
    }
  }
});

it('classifies all registered movement units and their summary types by the same base family', () => {
  for (const family of [DataDistance.type, DataGNSSDistance.type, DataSpeed.type]) {
    for (const unit of Object.keys(DynamicDataLoader.dataTypeUnitGroups[family] ?? {})) {
      expect(dependentMovementStream(family, unit)).toBe(true);

      if (family === DataSpeed.type) {
        expect(movementSummaryFields(family)).toContain(DynamicDataLoader.dataTypeAvgDataType[unit]);
        expect(movementSummaryFields(family)).toContain(DynamicDataLoader.dataTypeMinDataType[unit]);
        expect(movementSummaryFields(family)).toContain(DynamicDataLoader.dataTypeMaxDataType[unit]);
      } else expect(movementSummaryFields(family)).toContain(unit);
    }
  }
});

it.each([DataDistance.type, DataGNSSDistance.type])('replaces generated distance-family summaries on a registered unit transfer without creating canonical timing (%s)', type => {
  for (const unit of Object.keys(DynamicDataLoader.dataTypeUnitGroups[type])) for (const supplied of [false, true]) {
    const source = activity(4000), target = activity(4000);
    source.parseOptions!.generateUnitStreams = true;
    source.addStream(Stream.fromSamples(type, Array.from({ length: 5 }, (_, i) => ({ time: i * 1000, value: i }))));
    target.addStream(Stream.fromSamples(type, Array.from({ length: 5 }, (_, i) => ({ time: i * 1000, value: 2 * i }))));
    target.addStream(Stream.fromSamples(DataHeartRate.type, [{ time: 0, value: 125 }, { time: 4000, value: 125 }]));
    target.addLap(new Lap(new Date(0), target.endDate, 1, LapTypes.Manual));
    generate(source);
    generate(target);

    if (supplied) {
      target.addStat(type === DataDistance.type ? new DataDistance(8) : new DataGNSSDistance(8));

      if (type === DataDistance.type) target.getLaps()[0].addStat(new DataDistance(8));
    }

    const incoming = EventImporterJSON.getActivityFromJSON(source.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [unit] } }));
    const selected = EventImporterJSON.getActivityFromJSON(target.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } }));

    if (!(selected instanceof Activity)) throw new Error('Expected native activity');
    expect(selected.getStat(type)?.getValue()).toBe(8);
    const expected = samples(incoming, unit);

    selected.transferStreamsFrom(incoming, { alignment: 'relative' });
    let candidate: ActivityInterface = selected;

    for (let round = 0; round < 3; round++) {
      expect(samples(candidate, unit)).toEqual(expected);
      expect(candidate.getStat(type)?.getValue()).toBe(supplied ? 8 : undefined);

      if (type === DataDistance.type) expect(candidate.getLaps()[0].getStat(type)?.getValue()).toBe(supplied ? 8 : undefined);
      expect(candidate.hasStreamData(type)).toBe(false);
      candidate = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(candidate.toJSON())));
    }
  }
});

it.each([DataDistance.type, DataGNSSDistance.type])('rebases an edited first survivor exactly in its own counter frame (%s)', type => {
  for (const bulk of [false, true]) {
    const a = activity(4000);
    const values = [100, 102, 105, 107, 109], times = [0, 1000, 2440, 3000, 4000];

    a.addStream(Stream.fromSamples(type, values.map((value, id) => ({ id, time: times[id], value }))));
    generate(a);
    a.cropPrecise({ start: 0, end: 4000 });
    const stream = a.getStream(type);

    if (!isNativeStream(stream)) throw new Error('Expected native counter');
    a.editAndRecalculate(() => bulk ? stream.replaceSamples?.(stream.getSamples().map(sample => sample.id === 1 ? { ...sample, value: .6 } : sample)) : stream.updateSample?.(1, .6));
    a.editAndRecalculate(() => bulk ? stream.replaceSamples?.(stream.getSamples().filter(sample => sample.id !== 0)) : stream.removeSample?.(0));
    expect(samples(a, type)[0]).toMatchObject({ id: 1, value: 0 });
    const opened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

    for (const candidate of [a, opened]) {
      if (!(candidate instanceof Activity)) throw new Error('Expected native activity');
      const counter = candidate.getStream(type);

      if (!isNativeStream(counter)) throw new Error('Expected native counter');
      const adjusted = 0.6000000000000001;

      candidate.editAndRecalculate(() => bulk ? counter.replaceSamples?.(counter.getSamples().map(sample => sample.id === 2 ? { ...sample, value: adjusted } : sample)) : counter.updateSample?.(2, adjusted));
      expect(samples(candidate, type)[0].value).toBe(0);
      expect(samples(candidate, type)[1].value).toBe(adjusted);

      if (type === DataDistance.type) expect(candidate.getStat(DataMovingTime.type)?.getValue()).toBe(3);
      const roundTrip = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(candidate.toJSON())));

      expect(samples(roundTrip, type)[0].value).toBe(0);
      expect(samples(roundTrip, type)[1].value).toBe(adjusted);
    }
  }
});

it.each([false, true])('uses attached canonical geographic distance while protecting independent totals (supplied=%s)', supplied => {
  const a = activity(4000);
  const points = Array.from({ length: 5 }, (_, i) => ({ time: i * 1000, value: longitudeForMeters(3 * i) }));

  coordinates(a, points.map(point => ({ ...point, value: 0 })), points);
  generate(a);
  const selected = EventImporterJSON.getActivityFromJSON(a.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataDistance.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  const wholeTarget = activity(4000), partialTarget = activity(6000);

  if (supplied) {
    wholeTarget.addStat(new DataDistance(0));
    partialTarget.addStat(new DataDistance(0));
  }

  wholeTarget.transferStreamsFrom(selected, { alignment: 'relative' });
  partialTarget.transferStreamsFrom(selected, { alignment: { offsetMs: 1000 } });

  for (const target of [wholeTarget, partialTarget]) {
    expect(target.getStat(DataDistance.type)?.getValue()).toBe(supplied ? 0 : 12);
    expect(EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(target.toJSON()))).getStat(DataDistance.type)?.getValue()).toBe(supplied ? 0 : 12);
  }

  selected.cropPrecise({ start: 500, end: 3500 });
  expect(selected.getStat(DataDistance.type)?.getValue()).toBe(9);
  expect(EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(selected.toJSON()))).getStat(DataDistance.type)?.getValue()).toBe(9);
});

it.each([1, 4])('uses destination active support for transferred geographic distance at %s Hz', hz => {
  const source = activity(4000);
  const points = Array.from({ length: 4 * hz + 1 }, (_, i) => ({ time: i * 1000 / hz, value: longitudeForMeters(3 * i / hz) }));

  coordinates(source, points.map(point => ({ ...point, value: 0 })), points);
  generate(source);

  for (const includeDistance of [false, true]) {
    const selected = EventImporterJSON.getActivityFromJSON(source.toJSON(), new ActivityParsingOptions({ streams: {
      includeTypes: includeDistance ? [DataDistance.type, DataGNSSDistance.type] : [DataGNSSDistance.type]
    } }));

    for (const paused of [false, true]) for (const supplied of [false, true]) {
      const target = activity(8000), lap = new Lap(new Date(0), target.endDate, 1, LapTypes.Manual);

      target.addLap(lap);
      target.addStream(Stream.fromSamples(DataHeartRate.type, [{ time: 0, value: 125 }, { time: 8000, value: 125 }]));

      if (paused) target.setAllEvents([new DataStopEvent(3), new DataStartEvent(5)]);

      if (supplied) {
        target.addStat(new DataDistance(0));
        target.addStat(new DataGNSSDistance(0));
        lap.addStat(new DataDistance(0));
      }

      generate(target);
      expect(target.getStat(DataDistance.type)?.getValue()).toBe(supplied ? 0 : undefined);
      target.transferStreamsFrom(selected, { alignment: { offsetMs: 2000 } });
      const expected = supplied ? 0 : paused ? 6 : 12;

      for (const candidate of [target, EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(target.toJSON())))]) {
        generate(candidate);
        expect(candidate.getStat(DataDistance.type)?.getValue()).toBe(expected);
        expect(candidate.getStat(DataGNSSDistance.type)?.getValue()).toBe(expected);
        expect(candidate.getLaps()[0].getStat(DataDistance.type)?.getValue()).toBe(expected);
      }
    }
  }
});

it.each([0, 8])('preserves a detached independent counter total of %s when only geographic distance is transferred', meters => {
  const source = activity(4000), target = activity(8000);
  const points = Array.from({ length: 5 }, (_, i) => ({ time: i * 1000, value: longitudeForMeters(3 * i) }));

  coordinates(source, points.map(point => ({ ...point, value: 0 })), points);
  target.addStream(Stream.fromSamples(DataDistance.type, [{ time: 0, value: 0 }, { time: 8000, value: meters }]));
  target.addStream(Stream.fromSamples(DataHeartRate.type, [{ time: 0, value: 125 }, { time: 8000, value: 125 }]));
  generate(source);
  generate(target);
  const gnss = EventImporterJSON.getActivityFromJSON(source.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataGNSSDistance.type] } }));
  const heart = EventImporterJSON.getActivityFromJSON(target.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } }));

  if (!(heart instanceof Activity)) throw new Error('Expected native activity');
  heart.transferStreamsFrom(gnss, { alignment: { offsetMs: 2000 } });

  for (const candidate of [heart, EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(heart.toJSON())))]) {
    expect(candidate.getStat(DataDistance.type)?.getValue()).toBe(meters);
    expect(candidate.getStat(DataGNSSDistance.type)?.getValue()).toBe(12);
  }
});

it.each([1, 4])('replaces both generated geographic totals on repeated GNSS-only alignments at %s Hz', hz => {
  const source = activity(4000);
  const points = Array.from({ length: 4 * hz + 1 }, (_, i) => ({ time: i * 1000 / hz, value: longitudeForMeters(3 * i / hz) }));

  coordinates(source, points.map(point => ({ ...point, value: 0 })), points);
  generate(source);
  const selectGnss = (from = source) => EventImporterJSON.getActivityFromJSON(from.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataGNSSDistance.type] } }));
  const edited = source.clone(), longitude = edited.getStream(DataLongitudeDegrees.type);

  if (!isNativeStream(longitude)) throw new Error('Expected native coordinates');
  edited.editAndRecalculate(() => longitude.replaceSamples?.(longitude.getSamples().map(sample => ({ ...sample, value: sample.value! * 2 }))));

  for (const supplied of [false, true]) {
    const target = activity(8000), lap = new Lap(new Date(0), target.endDate, 1, LapTypes.Manual);

    target.addLap(lap);
    target.setAllEvents([new DataStopEvent(1), new DataStartEvent(3)]);

    if (supplied) {
      target.addStat(new DataDistance(17));
      lap.addStat(new DataDistance(17));
    }

    generate(target);
    target.transferStreamsFrom(selectGnss(), { alignment: { offsetMs: 4000 } });
    expect(target.getStat(DataDistance.type)?.getValue()).toBe(supplied ? 17 : 12);
    expect(target.getStat(DataGNSSDistance.type)?.getValue()).toBe(12);

    for (const candidate of [target, EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(target.toJSON())))]) {
      if (!(candidate instanceof Activity)) throw new Error('Expected native activity');
      candidate.transferStreamsFrom(selectGnss(), { alignment: 'relative' });

      const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(candidate.toJSON())));

      for (const current of [candidate, restored]) {
        generate(current);
        expect(current.getStat(DataDistance.type)?.getValue()).toBe(supplied ? 17 : 6);
        expect(current.getLaps()[0].getStat(DataDistance.type)?.getValue()).toBe(supplied ? 17 : 6);
        expect(current.getStat(DataGNSSDistance.type)?.getValue()).toBe(6);
      }

      candidate.transferStreamsFrom(selectGnss(), { alignment: { offsetMs: 4000 } });
      expect(candidate.getStat(DataDistance.type)?.getValue()).toBe(supplied ? 17 : 12);
      candidate.transferStreamsFrom(selectGnss(edited), { alignment: { offsetMs: 4000 } });
      expect(candidate.getStat(DataDistance.type)?.getValue()).toBe(supplied ? 17 : 24);
      expect(candidate.getLaps()[0].getStat(DataDistance.type)?.getValue()).toBe(supplied ? 17 : 24);
      expect(candidate.getStat(DataGNSSDistance.type)?.getValue()).toBe(24);
    }
  }
});

it.each([1, 4])('retains geographic ownership for generated lap distance with supplied activity distance at %s Hz', hz => {
  const source = activity(4000);
  const points = Array.from({ length: 4 * hz + 1 }, (_, i) => ({ time: i * 1000 / hz, value: longitudeForMeters(3 * i / hz) }));

  coordinates(source, points.map(point => ({ ...point, value: 0 })), points);
  generate(source);
  const selected = EventImporterJSON.getActivityFromJSON(source.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataGNSSDistance.type] } }));

  for (const supplied of [false, true]) for (const lapSupplied of [false, true]) {
    const target = activity(8000), lap = new Lap(new Date(0), target.endDate, 1, LapTypes.Manual);

    target.addLap(lap);
    target.setAllEvents([new DataStopEvent(0), new DataStartEvent(4)]);

    if (supplied) target.addStat(new DataDistance(17));

    if (lapSupplied) lap.addStat(new DataDistance(19));
    generate(target);
    target.transferStreamsFrom(selected, { alignment: { offsetMs: 4000 } });

    expect(target.getLaps()[0].getStat(DataDistance.type)?.getValue()).toBe(lapSupplied ? 19 : 12);

    for (const candidate of [target, EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(target.toJSON())))]) {
      if (!(candidate instanceof Activity)) throw new Error('Expected native activity');
      candidate.transferStreamsFrom(selected, { alignment: 'relative' });
      const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(candidate.toJSON())));

      for (const current of [candidate, restored]) {
        generate(current);
        expect(current.getStat(DataDistance.type)?.getValue()).toBe(supplied ? 17 : 0);
        expect(current.getStat(DataGNSSDistance.type)?.getValue()).toBe(0);
        expect(current.getLaps()[0].getStat(DataDistance.type)?.getValue()).toBe(lapSupplied ? 19 : undefined);
      }

      candidate.transferStreamsFrom(selected, { alignment: { offsetMs: 4000 } });
      expect(candidate.getLaps()[0].getStat(DataDistance.type)?.getValue()).toBe(lapSupplied ? 19 : 12);
    }
  }
});

it.each([DataDistance.type, DataGNSSDistance.type])('keeps the recovered source offset exact across successive counter edits (%s)', type => {
  for (const bulk of [false, true]) for (const insertMissing of [false, true]) {
    const a = activity(4000);
    const values = [100, 100.5, 101.2, 107, 109], times = [0, 1000, 2440, 3000, 4000];

    a.addStream(Stream.fromSamples(type, values.map((value, id) => ({ id, time: times[id], value }))));
    generate(a);
    a.cropPrecise({ start: 0, end: 4000 });
    const stream = a.getStream(type);

    if (!isNativeStream(stream)) throw new Error('Expected native counter');
    const edit = 0.5999999999999999;

    a.editAndRecalculate(() => bulk ? stream.replaceSamples?.(stream.getSamples().map(sample => sample.id === 1 ? { ...sample, value: edit } : sample)) : stream.updateSample?.(1, edit));
    a.editAndRecalculate(() => bulk ? stream.replaceSamples?.(stream.getSamples().filter(sample => sample.id !== 0)) : stream.removeSample?.(0));
    expect(samples(a, type)[0].value).toBe(0);
    expect(samples(a, type)[1].value).toBe(0.6000000000000001);
    const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

    for (const variant of [a, reopened]) {
      if (!(variant instanceof Activity)) throw new Error('Expected native activity');
      const counter = variant.getStream(type);

      if (!isNativeStream(counter)) throw new Error('Expected native counter');
      const rows = counter.getSamples();
      variant.editAndRecalculate(() => counter.replaceSamples?.(insertMissing ? [...rows.slice(0, -1), { time: 3500, value: null }, rows[rows.length - 1]] :
        rows.map(sample => sample.id === 3 ? { ...sample, time: 3250 } : sample)));
      expect(samples(variant, type)[0].value).toBe(0);
      expect(samples(variant, type)[1].value).toBe(0.6000000000000001);

      if (type === DataDistance.type) expect(variant.getStat(DataMovingTime.type)?.getValue()).toBe(3);
      const roundTrip = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(variant.toJSON())));

      expect(samples(roundTrip, type)[1].value).toBe(0.6000000000000001);

      if (!(roundTrip instanceof Activity)) throw new Error('Expected native activity');
      const restored = roundTrip.getStream(type);

      if (!isNativeStream(restored)) throw new Error('Expected native counter');

      for (const time of [3100, 3300, 3000]) {
        roundTrip.editAndRecalculate(() => restored.replaceSamples?.(restored.getSamples().map(sample => sample.id === 3 ? { ...sample, time } : sample)));
        expect(samples(roundTrip, type)[0].value).toBe(0);
        expect(samples(roundTrip, type)[1].value).toBe(0.6000000000000001);

        if (type === DataDistance.type) expect(roundTrip.getStat(DataMovingTime.type)?.getValue()).toBe(3);
      }
    }
  }
});

it.each([DataDistance.type, DataGNSSDistance.type])('preserves every relative reading when a recovered section keeps its anchor (%s)', type => {
  for (const bulk of [false, true]) for (const sourceValue of [101.4, 101.39999999999999, 101.40000000000002]) {
    const a = activity(5000), values = [100, 100.5, sourceValue, 101.9, 104, 106], times = [0, 1000, 2000, 3200, 4000, 5000];

    a.addStream(Stream.fromSamples(type, values.map((value, id) => ({ id, time: times[id], value }))));
    generate(a);
    a.cropPrecise({ start: 0, end: 5000 });
    const counter = a.getStream(type);

    if (!isNativeStream(counter)) throw new Error('Expected native counter');

    a.editAndRecalculate(() => bulk ? counter.replaceSamples?.(counter.getSamples().map(sample => sample.id === 1 ? { ...sample, value: 0.5999999999999999 } : sample)) :
      counter.updateSample?.(1, 0.5999999999999999));
    a.editAndRecalculate(() => bulk ? counter.replaceSamples?.(counter.getSamples().filter(sample => sample.id !== 0)) : counter.removeSample?.(0));
    const before = samples(a, type).map(sample => sample.value), moving = a.getStat(DataMovingTime.type)?.getValue();

    if (sourceValue === 101.4) {
      expect(before[2]).toBe(1.3);

      if (type === DataDistance.type) expect(moving).toBe(2.8);
    }

    for (const candidate of [a, EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())))]) {
      if (!(candidate instanceof Activity)) throw new Error('Expected native activity');
      const stream = candidate.getStream(type);

      if (!isNativeStream(stream)) throw new Error('Expected native counter');
      const rows = stream.getSamples();

      candidate.editAndRecalculate(() => bulk ? stream.replaceSamples?.([...rows.slice(0, -1), { time: 4500, value: null }, rows[rows.length - 1]]) :
        stream.insertSample?.({ time: 4500, value: null }));
      expect(samples(candidate, type).filter(sample => sample.value !== null).map(sample => sample.value)).toEqual(before);
      expect(candidate.getStat(DataMovingTime.type)?.getValue()).toBe(moving);

      candidate.editAndRecalculate(() => stream.replaceSamples?.(stream.getSamples().map(sample => sample.value === null ? { ...sample, time: 4250 } : sample)));
      const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(candidate.toJSON())));

      expect(samples(reopened, type).filter(sample => sample.value !== null).map(sample => sample.value)).toEqual(before);
      expect(reopened.getStat(DataMovingTime.type)?.getValue()).toBe(moving);
    }
  }
});

it.each([DataDistance.type, DataGNSSDistance.type])('compares edited and original adjacent readings in their shared counter frame (%s)', type => {
  for (const bulk of [false, true]) for (const delta of [-Number.EPSILON / 16, 0, Number.EPSILON / 16]) {
    const a = activity(4000), values = [100, 100.1, 102, 103, 105];

    a.addStream(Stream.fromSamples(type, values.map((value, id) => ({ id, time: id * 1000, value }))));
    generate(a);
    a.cropPrecise({ start: 0, end: 4000 });
    const counter = a.getStream(type);

    if (!isNativeStream(counter)) throw new Error('Expected native counter');
    const adjusted = counter.getSamples()[1].value! + delta;

    a.editAndRecalculate(() => bulk ? counter.replaceSamples?.(counter.getSamples().map(sample => sample.id === 2 ? { ...sample, value: adjusted } : sample)) :
      counter.updateSample?.(2, adjusted));
    const before = samples(a, type).map(sample => sample.value), distance = nativeCumulativeDistance(a, type);
    const speed = a.getStat(DataSpeedAvg.type)?.getValue();

    if (type === DataDistance.type && delta >= 0) expect(speed).toBe(1.25);

    for (const candidate of [a, EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())))]) {
      if (!(candidate instanceof Activity)) throw new Error('Expected native activity');
      const stream = candidate.getStream(type);

      if (!isNativeStream(stream)) throw new Error('Expected native counter');
      const rows = stream.getSamples();

      candidate.editAndRecalculate(() => bulk ? stream.replaceSamples?.([...rows.slice(0, -1), { time: 3500, value: null }, rows[rows.length - 1]]) : stream.insertSample?.({ time: 3500, value: null }));
      const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(candidate.toJSON())));

      for (const current of [candidate, reopened]) {
        expect(nativeCumulativeDistance(current, type)).toBeCloseTo(distance!, 12);
        expect(current.getStat(DataSpeedAvg.type)?.getValue()).toBe(speed);

        if (delta >= 0) {
          expect(samples(current, type).filter(sample => sample.value !== null).map(sample => sample.value)).toEqual(before);
          expect(samples(current, type).some(sample => sample.evidence?.counterResetBefore)).toBe(false);
        }
      }
    }
  }
});

it.each([DataDistance.type, DataGNSSDistance.type])('preserves established resets until an adjacent effective measurement changes (%s)', type => {
  for (const bulk of [false, true]) {
    const a = activity(4000), values = [100, 101, 102, 103, 105];

    a.addStream(Stream.fromSamples(type, values.map((value, id) => ({ id, time: id * 1000, value }))));
    generate(a);
    a.cropPrecise({ start: 0, end: 4000 });
    const counter = a.getStream(type);

    if (!isNativeStream(counter)) throw new Error('Expected native counter');

    a.editAndRecalculate(() => bulk ? counter.replaceSamples?.(counter.getSamples().map(sample => sample.id === 2 ? { ...sample, value: 0.9999999999999999 } : sample)) :
      counter.updateSample?.(2, 0.9999999999999999));
    const expected = a.getStat(DataSpeedAvg.type)?.getValue();

    if (type === DataDistance.type) expect(expected).toBeCloseTo(5 / 3, 12);

    for (const reopen of [false, true]) {
      let candidate = a.clone();

      for (const time of [3500, 3750, 3900]) {
        const stream = candidate.getStream(type);

        if (!isNativeStream(stream)) throw new Error('Expected native counter');
        const rows = stream.getSamples();

        candidate.editAndRecalculate(() => bulk ? stream.replaceSamples?.([...rows.slice(0, -1), { time, value: null }, rows[rows.length - 1]]) : stream.insertSample?.({ time, value: null }));
        expect(samples(candidate, type).find(sample => sample.id === 2)).toMatchObject({ value: 0, evidence: { counterResetBefore: true } });
        expect(candidate.getStat(DataSpeedAvg.type)?.getValue()).toBe(expected);

        if (reopen) {
          const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(candidate.toJSON())));

          if (!(restored instanceof Activity)) throw new Error('Expected native activity');
          candidate = restored;
        }
      }

      for (const remove of [false, true]) {
        const edited = candidate.clone(), stream = edited.getStream(type);

        if (!isNativeStream(stream)) throw new Error('Expected native counter');

        edited.editAndRecalculate(() => {
          if (bulk) stream.replaceSamples?.(remove ? stream.getSamples().filter(sample => sample.id !== 1) : stream.getSamples().map(sample => sample.id === 1 ? { ...sample, value: 0.5 } : sample));
          else if (remove) stream.removeSample?.(1);
          else stream.updateSample?.(1, 0.5);
        });
        expect(samples(edited, type).some(sample => sample.evidence?.counterResetBefore)).toBe(false);

        if (type === DataDistance.type) expect(edited.getStat(DataSpeedAvg.type)?.getValue()).toBeCloseTo(1.25, 12);
      }
    }
  }
});

it.each([DataDistance.type, DataGNSSDistance.type])('retains a cropped counter section whose original numeric offset is unavailable (%s)', type => {
  for (const bulk of [false, true]) {
    const a = activity(3000), values = [100, 101, 102, 103];

    a.addStream(Stream.fromSamples(type, values.map((value, id) => ({ id, time: id * 1000, value }))));
    generate(a);
    a.cropPrecise({ start: 0, end: 3000 });
    const counter = a.getStream(type);

    if (!isNativeStream(counter)) throw new Error('Expected native counter');

    a.editAndRecalculate(() => bulk ? counter.replaceSamples?.(counter.getSamples().map(sample => sample.id === 2 ? { ...sample, value: 0.5 } : sample)) :
      counter.updateSample?.(2, 0.5));
    a.cropPrecise({ start: 1000, end: 2500 });
    expect(nativeCumulativeDistance(a, type)).toBeCloseTo(1.25, 12);
    expect(samples(a, type).find(sample => sample.id === 2)).toMatchObject({ value: 0, evidence: { counterResetBefore: true } });

    for (const reopen of [false, true]) for (const inserted of [null, 0.625]) {
      const candidate = reopen ? EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON()))) : a.clone();

      if (!(candidate instanceof Activity)) throw new Error('Expected native activity');
      const stream = candidate.getStream(type);

      if (!isNativeStream(stream)) throw new Error('Expected native counter');
      const rows = stream.getSamples();

      candidate.editAndRecalculate(() => bulk ? stream.replaceSamples?.([...rows.slice(0, -1), { time: 1250, value: inserted }, rows[rows.length - 1]]) : stream.insertSample?.({ time: 1250, value: inserted }));
      const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(candidate.toJSON())));

      for (const current of [candidate, restored]) {
        expect(nativeCumulativeDistance(current, type)).toBeCloseTo(1.25, 12);
        expect(samples(current, type).find(sample => sample.id === 2)).toMatchObject({ value: 0, evidence: { counterResetBefore: true } });

        if (type === DataDistance.type) expect(current.getStat(DataSpeedAvg.type)?.getValue()).toBeCloseTo(2.5, 12);
      }
    }
  }
});

it.each([DataDistance.type, DataGNSSDistance.type])('keeps a cropped tail in its existing frame through a repaired invalid reading (%s)', type => {
  for (const bulk of [false, true]) for (const reopen of [false, true]) for (const tail of ['original', 'edited', 'inserted']) {
    const a = activity(4000);

    a.addStream(Stream.fromSamples(type, [100, 102, 104, 106, 108].map((value, id) => ({ id, time: id * 1000, value }))));
    generate(a);
    a.cropPrecise({ start: 0, end: 3500 });
    const counter = a.getStream(type);

    if (!isNativeStream(counter)) throw new Error('Expected native counter');
    const rows = counter.getSamples();
    const endpoint = rows[rows.length - 1];

    if (tail === 'edited') a.editAndRecalculate(() => bulk ? counter.replaceSamples?.(rows.map(row => row.id === endpoint.id ? { ...row, value: 7.25 } : row)) : counter.updateSample?.(endpoint.id, 7.25));
    else if (tail === 'inserted') a.editAndRecalculate(() => bulk ? counter.replaceSamples?.([...rows.slice(0, -1), { time: 3250, value: 6.5 }, endpoint]) : counter.insertSample?.({ time: 3250, value: 6.5 }));
    const expected = tail === 'edited' ? 7.25 : 7;

    for (const invalid of [NaN, null]) for (const repair of ['restore', 'remove', 'omit']) {
      let candidate: ActivityInterface = a.clone();

      if (!(candidate instanceof Activity)) throw new Error('Expected native activity');
      const damaged = candidate.getStream(type);

      if (!isNativeStream(damaged)) throw new Error('Expected native counter');
      candidate.editAndRecalculate(() => bulk ? damaged.replaceSamples?.(damaged.getSamples().map(row => row.id === 3 ? { ...row, value: invalid, validity: invalid === null ? 'missing' : 'invalid' } : row)) : damaged.updateSample?.(3, invalid));

      if (reopen) candidate = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(candidate.toJSON())));

      if (!(candidate instanceof Activity)) throw new Error('Expected native activity');
      const stream = candidate.getStream(type);

      if (!isNativeStream(stream)) throw new Error('Expected native counter');
      candidate.editAndRecalculate(() => {
        if (bulk) stream.replaceSamples?.(repair === 'remove' ? stream.getSamples().filter(row => row.id !== 3) : stream.getSamples().map(row => row.id === 3 ? { ...row, value: repair === 'restore' ? 6 : null, validity: repair === 'restore' ? 'valid' : 'missing' } : row));
        else if (repair === 'remove') stream.removeSample?.(3);
        else stream.updateSample?.(3, repair === 'restore' ? 6 : null);
      });

      for (const current of [candidate, EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(candidate.toJSON())))]) {
        expect(nativeCumulativeDistance(current, type)).toBe(expected);
        expect(samples(current, type).some(row => row.evidence?.counterResetBefore)).toBe(false);
        expect(samples(current, type).find(row => row.id === endpoint.id)?.value).toBe(expected);

        if (type === DataDistance.type) expect(current.getStat(DataSpeedAvg.type)?.getValue()).toBeCloseTo(expected / 3.5, 12);
      }
    }
  }
});

it.each([DataDistance.type, DataGNSSDistance.type])('keeps the active counter frame on adjacent validity edits after cropping (%s)', type => {
  for (const reset of [false, true]) for (const reopen of [false, true]) for (const invalid of [NaN, null]) for (const bulk of [false, true]) {
    const values = reset ? [100, 102, 104, 1, 3, 5, 7, 9, 11] : [100, 102, 104, 106, 108, 110, 112, 114, 116];
    const a = activity(8000);

    a.addStream(Stream.fromSamples(type, values.map((value, id) => ({ id, time: id * 1000, value }))));
    generate(a);
    a.cropPrecise({ start: 0, end: 7500 });
    const initial = samples(a, type), endpoint = initial[initial.length - 1];
    const affected = reset ? [7] : [6, 7];
    const retained = new Map(samples(a, type).map(sample => [sample.id, sample.value]));
    let candidate: ActivityInterface = a;

    for (const repair of [false, true]) {
      if (reopen) candidate = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(candidate.toJSON())));

      if (!(candidate instanceof Activity)) throw new Error('Expected native activity');
      const stream = candidate.getStream(type);

      if (!isNativeStream(stream)) throw new Error('Expected native counter');
      candidate.editAndRecalculate(() => {
        if (bulk) stream.replaceSamples?.(stream.getSamples().map(row => affected.includes(Number(row.id)) ? {
          ...row, value: repair ? retained.get(row.id)! : invalid, validity: repair ? 'valid' : invalid === null ? 'missing' : 'invalid'
        } : row));
        else for (const id of affected) stream.updateSample?.(id, repair ? retained.get(id)! : invalid);
      });
      const tail = samples(candidate, type).find(sample => sample.id === endpoint.id);

      expect(tail).toMatchObject({ id: endpoint.id, value: endpoint.value });
      expect(tail?.evidence?.counterResetBefore).toBeUndefined();
    }

    expect(nativeCumulativeDistance(candidate, type)).toBe(reset ? 13 : 15);
  }
});

it.each([DataDistance.type, DataGNSSDistance.type])('preserves fractional and stationary counter frames over repeated validity edits (%s)', type => {
  const cases = [
    { values: [100, 102, 104.1, 106, 108], end: 3500, affected: [1, 3], distance: 7 },
    { values: [100, 102, 104, 1, 1, 1], end: 4500, affected: [4], distance: 4 }
  ];

  for (const { values, end, affected, distance } of cases) for (const bulk of [false, true]) for (const reopen of [false, true]) for (const invalid of [NaN, null]) {
    const a = activity((values.length - 1) * 1000);

    a.addStream(Stream.fromSamples(type, values.map((value, id) => ({ id, time: id * 1000, value }))));
    generate(a);
    a.cropPrecise({ start: 0, end });
    const original = samples(a, type);
    const endpoint = original[original.length - 1];
    const expected = a.getStat(DataSpeedAvg.type)?.getValue();
    let candidate: ActivityInterface = a;

    for (const repair of [false, true]) {
      if (reopen) candidate = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(candidate.toJSON())));

      if (!(candidate instanceof Activity)) throw new Error('Expected native activity');
      const stream = candidate.getStream(type);

      if (!isNativeStream(stream)) throw new Error('Expected native counter');
      candidate.editAndRecalculate(() => {
        if (bulk) stream.replaceSamples?.(stream.getSamples().map(row => affected.includes(Number(row.id)) ? {
          ...row, value: repair ? original.find(sample => sample.id === row.id)!.value : invalid, validity: repair ? 'valid' : invalid === null ? 'missing' : 'invalid'
        } : row));
        else for (const id of affected) stream.updateSample?.(id, repair ? original.find(sample => sample.id === id)!.value : invalid);
      });
      expect(samples(candidate, type).find(row => row.id === endpoint.id)).toMatchObject({ value: endpoint.value });
    }

    expect(nativeCumulativeDistance(candidate, type)).toBe(distance);
    expect(samples(candidate, type).filter(row => row.evidence?.counterResetBefore).map(row => row.id)).toEqual(original.filter(row => row.evidence?.counterResetBefore).map(row => row.id));
    expect(candidate.getStat(DataSpeedAvg.type)?.getValue()).toBe(expected);
  }
});

it.each([DataDistance.type, DataGNSSDistance.type])('retains the independent numeric origin of an unavailable or edited counter anchor (%s)', type => {
  const cases = [
    { values: [100, 102, 1, 3], anchor: 2, reset: true },
    { values: [100, 100, NaN, 1, 3], anchor: 3, reset: true },
    { values: [100, 100, 100, 100, 102], anchor: 3, reset: false }
  ];

  for (const { values, anchor, reset } of cases) for (const bulk of [false, true]) for (const reopen of [false, true]) for (const fraction of [.125, .5, .75]) {
    const duration = (values.length - 1) * 1000, a = activity(duration);

    a.addStream(Stream.fromSamples(type, values.map((value, id) => ({ id, time: id * 1000, value }))));
    generate(a);
    a.cropPrecise({ start: 0, end: duration - 1000 + fraction * 1000 });

    const edit = (current: ActivityInterface, id: number, value: number | null): ActivityInterface => {
      if (!(current instanceof Activity)) throw new Error('Expected native activity');
      const stream = current.getStream(type);

      if (!isNativeStream(stream)) throw new Error('Expected native counter');
      current.editAndRecalculate(() => bulk ? stream.replaceSamples?.(stream.getSamples().map(row => row.id === id ? { id, time: row.time, value } : row)) : stream.updateSample?.(id, value));

      return reopen ? EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(current.toJSON()))) : current;
    };

    const control = anchor === 2 ? a.clone() : edit(a.clone(), 2, null);
    let candidate: ActivityInterface = a;

    if (anchor === 2) {
      candidate = edit(candidate, anchor, NaN);
      const tail = samples(candidate, type);

      expect(tail[tail.length - 1].value).toBe(2 * fraction);
      candidate = edit(candidate, anchor, 0);
    } else {
      candidate = edit(candidate, anchor, .25);
      candidate = edit(candidate, anchor, 0);

      if (!reset) candidate = edit(candidate, 2, NaN);
      candidate = edit(candidate, 2, null);
    }

    for (const current of [candidate, EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(candidate.toJSON())))]) {
      expect(nativeCumulativeDistance(current, type)).toBe((anchor === 2 ? 2 : 0) + 2 * fraction);
      expect(current.getStat(DataSpeedAvg.type)?.getValue()).toBe(control.getStat(DataSpeedAvg.type)?.getValue());
      expect(current.getStat(DataMovingTime.type)?.getValue()).toBe(control.getStat(DataMovingTime.type)?.getValue());
      expect(samples(current, type).map(row => [row.id, row.value, row.evidence?.counterResetBefore])).toEqual(samples(control, type).map(row => [row.id, row.value, row.evidence?.counterResetBefore]));
      expect(!!samples(current, type).find(row => row.id === anchor)?.evidence?.counterResetBefore).toBe(reset);
    }
  }
});

it.each([DataDistance.type, DataGNSSDistance.type])('recovers the numeric origin of unavailable declared and inferred section starts (%s)', type => {
  for (const section of ['reset', 'declared', 'gap', 'stationary']) for (const count of [1, 2, 4]) for (const unavailable of [NaN, null]) for (const bulk of [false, true]) for (const reopen of [false, true]) {
    const values = [100, section === 'stationary' ? 100 : 102, ...(section === 'gap' ? [NaN] : [])];
    const anchor = values.length, origin = section === 'stationary' ? 100 : section === 'declared' ? 120 : 1.25;

    for (let index = 0; index <= count; index++) values.push(origin + 2 * index);
    const duration = (values.length - 1) * 1000, a = activity(duration);

    a.addStream(Stream.fromSamples(type, values.map((value, id) => ({ id, time: id * 1000, value,
      evidence: id === anchor && section === 'declared' ? { discontinuityBefore: true } : undefined }))));
    generate(a);
    a.cropPrecise({ start: 0, end: duration - 500 });
    const expected = samples(a, type), average = a.getStat(DataSpeedAvg.type)?.getValue();
    let candidate: ActivityInterface = a;

    for (const value of [unavailable, 0]) {
      if (!(candidate instanceof Activity)) throw new Error('Expected native activity');
      const stream = candidate.getStream(type);

      if (!isNativeStream(stream)) throw new Error('Expected native counter');
      candidate.editAndRecalculate(() => bulk ? stream.replaceSamples?.(stream.getSamples().map(row => row.id === anchor ? { id: anchor, time: row.time, value } : row)) : stream.updateSample?.(anchor, value));

      if (reopen) candidate = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(candidate.toJSON())));
    }

    expect(samples(candidate, type).map(row => [row.id, row.value, row.evidence?.counterResetBefore, row.evidence?.discontinuityBefore])).toEqual(expected.map(row => [row.id, row.value, row.evidence?.counterResetBefore, row.evidence?.discontinuityBefore]));
    expect(nativeCumulativeDistance(candidate, type)).toBe((section === 'stationary' ? 0 : 2) + 2 * (count - .5));
    expect(candidate.getStat(DataSpeedAvg.type)?.getValue()).toBe(average);
  }
});

it.each([DataDistance.type, DataGNSSDistance.type])('reconsiders an omitted inferred origin using surviving raw counter measurements (%s)', type => {
  const a = activity(4000);

  a.addStream(Stream.fromSamples(type, [100, NaN, 105, 107, 109].map((value, id) => ({ id, time: id * 1000, value }))));
  generate(a);
  a.cropPrecise({ start: 0, end: 4000 });
  const stream = a.getStream(type);

  if (!isNativeStream(stream)) throw new Error('Expected native counter');
  a.editAndRecalculate(() => stream.updateSample?.(2, null));
  a.editAndRecalculate(() => stream.updateSample?.(1, null));
  expect(nativeCumulativeDistance(a, type)).toBe(9);
  expect(samples(a, type).some(row => row.evidence?.counterResetBefore)).toBe(false);
});

it.each([DataDistance.type, DataSpeed.type, DataGNSSDistance.type])('binds whole transferred generated moving time to its own %s recording source', source => {
  const make = (type: string, rate: number, movingSeconds = 4) => {
    const a = activity(4000);
    const points = Array.from({ length: 17 }, (_, i) => ({ time: i * 250, value: rate * Math.min(i / 4, movingSeconds) }));

    if (type === DataGNSSDistance.type) coordinates(a, points.map(row => ({ ...row, value: 0 })), points.map(row => ({ ...row, value: longitudeForMeters(row.value) })));
    else a.addStream(Stream.fromSamples(type, type === DataSpeed.type ? points.map(row => ({ ...row, value: row.time < movingSeconds * 1000 ? rate : 0 })) : points));
    a.addStream(Stream.fromSamples(DataHeartRate.type, points.map(row => ({ ...row, value: 125 }))));
    generate(a);

    return a;
  };

  const select = (a: Activity, types: string[]) => EventImporterJSON.getActivityFromJSON(a.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: types } }));

  for (const timing of ['generated', 'supplied', 'absent']) for (const previous of [undefined, DataDistance.type, DataSpeed.type, DataGNSSDistance.type]) {
    const donor = make(source, 2, 2), target = activity(4000);
    const lap = new Lap(new Date(0), target.endDate, 1, LapTypes.Manual);

    target.addLap(lap);
    target.addStat(new DataSpeedAvg(4));
    lap.addStat(new DataSpeedAvg(4));

    if (timing === 'supplied') donor.addStat(new DataMovingTime(0));
    else if (timing === 'absent') donor.removeStat(DataMovingTime.type);

    if (previous) target.transferStreamsFrom(select(make(previous, 3), [DataPace.type, DataHeartRate.type]));
    const selected = select(donor, [DataHeartRate.type]);
    target.transferStreamsFrom(selected);
    const wire = JSON.parse(JSON.stringify(target.toJSON()));
    const reopened = EventImporterJSON.getActivityFromJSON(wire);
    const reason = source === DataDistance.type ? 'distance' : source === DataSpeed.type ? 'speed' : 'coordinates';

    if (timing === 'generated' && source === DataGNSSDistance.type) {
      expect(wire.recording.calculationState.geographic.outputs).toContain(DataMovingTime.type);
      delete wire.recording.calculationState.geographic;
      expect(() => EventImporterJSON.getActivityFromJSON(wire)).toThrow('Invalid native moving-time source association');
    }

    for (const current of [target, reopened]) {
      if (!(current instanceof Activity)) throw new Error('Expected native activity');
      const expected = timing === 'generated' ? 2 : timing === 'supplied' ? 0 : undefined;
      expect(current.getStat(DataMovingTime.type)?.getValue()).toBe(expected);
      expect(current.getStat(DataSpeedAvg.type)?.getValue()).toBe(4);
      expect(current.getLaps()[0].getStat(DataSpeedAvg.type)?.getValue()).toBe(4);
      const pause = () => current.editAndRecalculate(() => current.setAllEvents([new DataStopEvent(1), new DataStartEvent(2)]));

      if (timing === 'generated') {
        const before = current.toJSON();

        expect(pause).toThrow('requires the original native ' + reason);
        expect(current.toJSON()).toEqual(before);
      } else {
        pause();
        expect(current.getStat(DataMovingTime.type)?.getValue()).toBe(expected);
      }

      expect(current.hasStaleCalculations()).toBe(false);
    }
  }
});

it('retains and validates the recording source of a transferred moving duration independently of its value', () => {
  const donor = activity(4000), target = activity(4000);
  const points = Array.from({ length: 5 }, (_, i) => ({ time: i * 1000, value: 2 * i }));

  donor.addStream(Stream.fromSamples(DataDistance.type, points));
  donor.addStream(Stream.fromSamples(DataHeartRate.type, points.map(row => ({ ...row, value: 125 }))));
  generate(donor);
  const select = (a: ActivityInterface) => EventImporterJSON.getActivityFromJSON(a.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } }));

  target.transferStreamsFrom(select(donor));
  const original = target.toJSON();
  const wire = JSON.parse(JSON.stringify(original));

  expect(wire.recording.calculationState.movingTimeSource).toBe(DataDistance.type);

  for (const invalid of ['unknown-source', DataGNSSDistance.type]) {
    wire.recording.calculationState.movingTimeSource = invalid;
    expect(() => EventImporterJSON.getActivityFromJSON(wire)).toThrow('Invalid native moving-time source association');
  }

  const onward = activity(4000);

  onward.transferStreamsFrom(select(target));
  const pause = () => onward.editAndRecalculate(() => onward.setAllEvents([new DataStopEvent(1), new DataStartEvent(2)]));
  expect(onward.toJSON().recording?.calculationState?.movingTimeSource).toBe(DataDistance.type);
  expect(pause).toThrow('requires the original native distance');
  onward.addStat(new DataMovingTime(4));
  expect(onward.toJSON().recording?.calculationState?.movingTimeSource).toBeUndefined();
  pause();
  expect(onward.getStat(DataMovingTime.type)?.getValue()).toBe(4);
  const supplied = JSON.parse(JSON.stringify(onward.toJSON()));

  supplied.recording.calculationState.movingTimeSource = DataDistance.type;
  expect(() => EventImporterJSON.getActivityFromJSON(supplied)).toThrow('Invalid native moving-time source association');
});

it.each([DataDistance.type, DataGNSSDistance.type])('recrops a counter with temporarily unavailable support without inventing a numeric origin (%s)', type => {
  for (const tail of ['original', 'calculated', 'edited']) for (const invalid of [NaN, null]) for (const bulk of [false, true]) for (const reopen of [false, true]) for (const start of [0, 250, 1000]) {
    const a = activity(4000), end = tail === 'calculated' ? 3500 : 4000;

    a.addStream(Stream.fromSamples(type, [100, 102, 104, 106, 108].map((value, id) => ({ id, time: id * 1000, value }))));
    generate(a);
    a.cropPrecise({ start: 0, end });

    const edit = (current: Activity, id: number, value: number | null) => {
      const stream = current.getStream(type);

      if (!isNativeStream(stream)) throw new Error('Expected native counter');
      current.editAndRecalculate(() => bulk ? stream.replaceSamples?.(stream.getSamples().map(row => row.id === id ? { id, time: row.time, value } : row)) : stream.updateSample?.(id, value));
    };

    if (tail === 'edited') edit(a, 4, 8.125);
    const control = a.clone();
    control.cropPrecise({ start, end });
    edit(a, 3, invalid);
    const candidate = reopen ? EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON()))) : a;

    if (!(candidate instanceof Activity)) throw new Error('Expected native activity');
    candidate.cropPrecise({ start, end });
    const expected = samples(control, type), retained = samples(candidate, type);
    expect(retained[retained.length - 1].value).toBe(expected[expected.length - 1].value);
    edit(candidate, 3, 6 - start / 500);

    for (const current of [candidate, EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(candidate.toJSON())))]) {
      expect(nativeCumulativeDistance(current, type)).toBe((tail === 'edited' ? 8.125 : end / 500) - start / 500);
      expect(current.getStat(DataSpeedAvg.type)?.getValue()).toBe(control.getStat(DataSpeedAvg.type)?.getValue());
      expect(current.getStat(DataMovingTime.type)?.getValue()).toBe(control.getStat(DataMovingTime.type)?.getValue());
      expect(samples(current, type).map(row => [row.time, row.value, row.evidence?.counterResetBefore])).toEqual(expected.map(row => [row.time, row.value, row.evidence?.counterResetBefore]));
    }
  }
});

it.each([DataDistance.type, DataSpeed.type, DataGNSSDistance.type])('retires the prior generated moving duration before a whole timing replacement (%s)', type => {
  const make = (source: string, paused: boolean) => {
    const a = activity(4000);
    const points = Array.from({ length: 17 }, (_, i) => ({ time: i * 250, value: i / 2 }));

    if (source === DataGNSSDistance.type) coordinates(a, points.map(row => ({ ...row, value: 0 })), points.map(row => ({ ...row, value: longitudeForMeters(row.value) })));
    else a.addStream(Stream.fromSamples(source, source === DataSpeed.type ? points.map(row => ({ ...row, value: 2 })) : points));
    a.addStream(Stream.fromSamples(DataHeartRate.type, points.map(row => ({ ...row, value: 125 }))));

    if (paused) a.setAllEvents([new DataStopEvent(1), new DataStartEvent(3)]);
    generate(a);

    return a;
  };

  const select = (a: Activity) => EventImporterJSON.getActivityFromJSON(a.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } }));

  for (const prior of [DataDistance.type, DataSpeed.type, DataGNSSDistance.type]) for (const paused of [false, true]) for (const timing of ['generated', 'supplied', 'absent']) {
    const target = activity(4000), source = make(type, paused);

    target.transferStreamsFrom(select(make(prior, !paused)));

    if (timing === 'supplied') source.addStat(new DataMovingTime(0));
    else if (timing === 'absent') source.removeStat(DataMovingTime.type);
    const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(target.toJSON())));

    for (const current of [target, reopened]) {
      if (!(current instanceof Activity)) throw new Error('Expected native activity');
      current.transferStreamsFrom(select(source));
      const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(current.toJSON())));
      const expected = timing === 'generated' ? paused ? 2 : 4 : timing === 'supplied' ? 0 : undefined;
      expect(current.getStat(DataMovingTime.type)?.getValue()).toBe(expected);
      expect(restored.getStat(DataMovingTime.type)?.getValue()).toBe(expected);
      expect(current.hasStaleCalculations()).toBe(false);
    }
  }

  // Other detached movement summaries still require their own original input.
  const retained = select(make(type, false));

  if (!(retained instanceof Activity)) throw new Error('Expected native activity');
  const before = retained.toJSON();
  expect(() => retained.transferStreamsFrom(select(make(DataSpeed.type, true)))).toThrow('requires the original native');
  expect(retained.toJSON()).toEqual(before);
});

it.each([true, false])('refreshes historical generated speed only on a complete deliberate calculation (generated mean %s)', generated => {
  const source = activity(3000), types = [DataSpeedAvg.type, DataSpeedMin.type, DataPaceAvg.type, DataPaceMax.type];

  source.addStat(new DataTimerTime(3));
  source.addStat(new DataDistance(0));
  source.addLap(new Lap(new Date(0), new Date(3000), 1, LapTypes.Manual));
  source.addStream(Stream.fromSamples(DataSpeed.type, [0, -1, 4].map((value, index) => ({
    time: index * 1000, value, evidence: { interval: { direction: 'starting', durationMs: 1000 } }
  }))));
  source.addStream(Stream.fromSamples(DataHeartRate.type, [110, 125, 140].map((value, index) => ({ time: index * 1000, value, id: index }))));
  source.recalculate();
  source.setCalculationEvidence();

  const wire = source.toJSON(), oldValues = [1, -1, 1000, -1000];

  for (const [stats, metadata] of [[wire.stats, wire.recording!], [wire.laps[0].stats, wire.laps[0]]] as const) {
    for (const [index, type] of types.entries()) stats[type] = oldValues[index];

    metadata.nonFiniteStats = metadata.nonFiniteStats?.filter(stat => stat.type !== DataPaceMax.type);

    if (!generated) metadata.generatedStatTypes = metadata.generatedStatTypes?.filter(type => type !== DataSpeedAvg.type);
  }

  const read = (selected?: boolean) => EventImporterJSON.getActivityFromJSON(wire,
    new ActivityParsingOptions({ generateUnitStreams: false, ...(selected && { streams: { includeTypes: [DataHeartRate.type] } }) }));

  const values = (a: ActivityInterface) => [a, ...a.getLaps()].map(row => types.map(type => row.getStat(type)?.getValue()));

  const edit = (a: ActivityInterface) => {
    const stream = a.getStream(DataHeartRate.type);

    if (!isNativeStream(stream) || !stream.updateSample) throw new Error('Expected editable native heart rate');
    stream.updateSample(stream.getSamples()[1].id, 135);
  };

  for (const stage of ['held', 'coordinated', 'detached']) {
    const a = read(stage === 'detached');

    expect(values(a)).toEqual([oldValues, oldValues]);

    if (stage === 'coordinated') a.editAndRecalculate!(() => edit(a));
    else {
      if (stage === 'held') edit(a);

      a.recalculate?.();
    }

    expect(values(a)).toEqual([oldValues, oldValues]);
    expect(values(EventImporterJSON.getActivityFromJSON(a.toJSON()))).toEqual(values(a));
  }

  const refreshed = read();

  refreshed.recalculate?.();
  const expected = [generated ? 2 : 1, 0, generated ? 500 : 1000, Infinity];

  expect(values(refreshed)).toEqual([expected, expected]);
  expect(isGeneratedStat(refreshed, DataSpeedAvg.type)).toBe(generated);
  expect(samples(refreshed, DataSpeed.type)).toEqual(samples(source, DataSpeed.type));
  expect(values(EventImporterJSON.getActivityFromJSON(refreshed.toJSON()))).toEqual([expected, expected]);
});
