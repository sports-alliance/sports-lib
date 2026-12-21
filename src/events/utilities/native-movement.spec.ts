import { Activity } from '../../activities/activity';
import { activeRecordingDurationMs } from '../../activities/active-recording-timeline';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { ActivityTypes } from '../../activities/activity.types';
import { Creator } from '../../creators/creator';
import { DataDistance } from '../../data/data.distance';
import { DataGNSSDistance } from '../../data/data.gnss-distance';
import { DataLatitudeDegrees } from '../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../data/data.longitude-degrees';
import { DataSpeed } from '../../data/data.speed';
import { DataSpeedAvg } from '../../data/data.speed-avg';
import { DataSpeedMax } from '../../data/data.speed-max';
import { DataStartPosition } from '../../data/data.start-position';
import { DataEndPosition } from '../../data/data.end-position';
import { DataStartEvent } from '../../data/data.start-event';
import { DataStopEvent } from '../../data/data.stop-event';
import { Stream } from '../../streams/stream';
import { isNativeStream } from '../../streams/stream-views';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { ActivityUtilities } from './activity.utilities';
import { nativeSpeedRecording, nativeSpeedSummary } from './native-speed';
import { nativeGeographicDistance } from './native-movement';
import type { ActivityInterface } from '../../activities/activity.interface';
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
