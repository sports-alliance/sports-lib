import { EventImporterSuuntoJSON } from './importer.suunto.json';
import { ActivityParsingOptions } from '../../../../activities/activity-parsing-options';
import type { ActivityInterface } from '../../../../activities/activity.interface';
import { DataLatitudeDegrees } from '../../../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../../../data/data.longitude-degrees';
import { DataHeartRate } from '../../../../data/data.heart-rate';
import { DataPower } from '../../../../data/data.power';
import { DataIBI } from '../../../../data/data.ibi';
import { DataStrokeRate } from '../../../../data/data.stroke-rate';
import { DataTemperature } from '../../../../data/data.temperature';
import { Stream } from '../../../../streams/stream';
import type { SuuntoJSONRecord } from './suunto-sample-mapper';
import { IBIStream } from '../../../../streams/ibi-stream';
import { ActivityUtilities } from '../../../utilities/activity.utilities';
import { hasNativeRecording, isInternalStream } from '../../../../streams/stream-views';

const origin = Date.parse('2026-01-01T10:00:00Z');
const time = (ms: number) => new Date(origin + ms).toISOString();
const record = (ms: number, fields: SuuntoJSONRecord = {}) => ({ TimeISO8601: time(ms), ...fields });
const activityStart = (ms: number, type = 3) => record(ms, { Events: [{ Activity: { ActivityType: type } }] });
const stop = (ms: number) => record(ms, { Events: [{ Lap: { Type: 'Stop' } }] });

const source = (samples: ReturnType<typeof record>[], duration = 10, rr?: SuuntoJSONRecord) => ({
  DeviceLog: {
    Device: { Name: 'Synthetic', Info: { HW: '1', SW: '1' } },
    Header: { DateTime: time(0), Duration: duration },
    Windows: [],
    Samples: samples,
    'R-R': rr
  }
});

const options = (includeTypes?: string[]) =>
  new ActivityParsingOptions({
    generateUnitStreams: false,
    streams: { includeTypes, smooth: { altitudeSmooth: false } }
  });

const parse = (data: ReturnType<typeof source>, includeTypes?: string[]) =>
  EventImporterSuuntoJSON.getFromJSONString(JSON.stringify(data), options(includeTypes));

function native(a: ActivityInterface, type: string) {
  const stream = a.getStream(type);

  if (!isInternalStream(stream) || !hasNativeRecording(stream)) throw new Error('Expected native Suunto recording');

  return stream;
}

it('retains fractional ordered complementary records, genuine zero, missing and explicit invalid evidence', async () => {
  const data = source(
    [
      activityStart(0),
      record(125, { TimeISO8601: '2026-01-01T10:00:00.125125Z', Power: 197 }),
      record(125, { TimeISO8601: '2026-01-01T10:00:00.125125Z', HR: 2 }),
      record(125, { TimeISO8601: '2026-01-01T10:00:00.125125Z', Power: 192 }),
      record(125, { TimeISO8601: '2026-01-01T10:00:00.125125Z', Power: null }),
      record(125, { TimeISO8601: '2026-01-01T10:00:00.125125Z', Power: 0 }),
      record(1000, { Power: 'bad' }),
      record(2000, { Power: 210 }),
      stop(2000)
    ],
    2
  );

  const full = (await parse(data)).getFirstActivity(),
    selected = (await parse(data, [DataPower.type])).getFirstActivity();

  const stream = native(full, DataPower.type);
  expect(stream.getSamples().map(({ time, value, validity }) => [time, value, validity])).toEqual([
    [125.125, 197, 'valid'],
    [125.125, 192, 'valid'],
    [125.125, null, 'missing'],
    [125.125, 0, 'valid'],
    [1000, null, 'invalid'],
    [2000, 210, 'valid']
  ]);
  expect(stream.getSamples().map(s => s.evidence)).toEqual(
    [1, 3, 4, 5, 6, 7].map(sourceRecordId => expect.objectContaining({ sourceRecordId }))
  );
  expect(stream.getData()).toEqual([0, null, 210]);
  expect(native(selected, DataPower.type).getSamples()).toEqual(stream.getSamples());
  expect(native(selected, DataPower.type).getNativeTimingEvidence()).toEqual(stream.getNativeTimingEvidence());
});

it('retains atomic positions, original radians conversion, zero and coordinate quality, including independently timed source clock', async () => {
  const data = source(
    [
      activityStart(0),
      record(100, { Latitude: 0, Longitude: 0, EHPE: 3, EVPE: 4, NumberOfSatellites: 7, UTC: time(80) }),
      record(500, { Latitude: 0, Longitude: 0 }),
      record(1000, { Latitude: 'bad', Longitude: 0.1 }),
      record(1500, { Latitude: 0.125, Longitude: 0.25 }),
      stop(2000)
    ],
    2
  );

  const full = (await parse(data)).getFirstActivity();

  for (const type of [DataLatitudeDegrees.type, DataLongitudeDegrees.type]) {
    const stream = native(full, type),
      selected = native((await parse(data, [type])).getFirstActivity(), type);

    expect(stream.getSamples()).toEqual(selected.getSamples());
    expect(stream.getSamples().map(s => s.validity)).toEqual(['valid', 'valid', 'invalid', 'valid']);
    expect(stream.getSamples()[0].evidence?.coordinateQuality).toMatchObject({
      horizontalAccuracy: 3,
      verticalAccuracy: 4,
      satellites: 7
    });
    expect(stream.getSamples()[0].evidence).toMatchObject({ sourceClockTimeMs: 80 });
    expect(
      stream
        .getSamples()
        .slice(0, 2)
        .map(s => s.value)
    ).toEqual([0, 0]);
  }

  expect(native(full, DataLatitudeDegrees.type).getSamples()[3].value).toBe(0.125 * (180 / Math.PI));
  expect(native(full, DataLongitudeDegrees.type).getSamples()[2].value).toBe(0.1 * (180 / Math.PI));
});

it('captures complete source snapshot identity independently of selected fields and source timestamps', async () => {
  const data = source(
    [
      activityStart(0),
      record(1000, { Power: 200, Speed: 3, Distance: 5, OtherSensor: { a: 1, b: 2 } }),
      record(2000, { OtherSensor: { b: 2, a: 1 }, Distance: 5, Speed: 3, Power: 200 }),
      record(3000, { Power: 200, Speed: 3, Distance: 5, OtherSensor: { a: 1, b: 3 } }),
      record(4000, { Power: 200, Speed: 3, OtherSensor: { a: 1, b: 2 } }),
      stop(5000)
    ],
    5
  );

  const full = (await parse(data)).getFirstActivity(),
    selected = (await parse(data, [DataPower.type])).getFirstActivity();

  const samples = native(full, DataPower.type).getSamples();
  expect(samples).toEqual(native(selected, DataPower.type).getSamples());
  expect(samples.map(s => s.evidence)).toEqual(
    [1, 1, 3, 4].map(sourceSnapshotId => expect.objectContaining({ sourceSnapshotId }))
  );
  expect(samples.map(s => s.value)).toEqual([200, 200, 200, 200]);
  expect(samples.map(s => s.evidence)).toEqual(
    [1, 2, 3, 4].map(sourceRecordId => expect.objectContaining({ sourceRecordId }))
  );
});

it('retains one leg owner at a shared boundary and locally clips genuine pause evidence', async () => {
  const data = source(
    [
      activityStart(0),
      record(1000, { HR: 2 }),
      record(2000, { Events: [{ Pause: { State: true } }], Power: 200 }),
      activityStart(3000, 2),
      record(3000, { HR: 2.1, Power: 201 }),
      record(4000, { Events: [{ Pause: { State: false } }], HR: 2.2 }),
      stop(5000)
    ],
    5
  );

  const full = (await parse(data)).getActivities(),
    selected = (await parse(data, [DataHeartRate.type])).getActivities();

  expect(full).toHaveLength(2);
  expect(
    native(full[0], DataHeartRate.type)
      .getSamples()
      .map(s => s.time)
  ).toEqual([1000]);
  expect(
    native(full[1], DataHeartRate.type)
      .getSamples()
      .map(s => s.time)
  ).toEqual([0, 1000]);
  expect(native(full[0], DataHeartRate.type).getNativeTimingEvidence()?.discontinuities).toEqual([
    { start: 2000, end: 3000 }
  ]);
  expect(native(full[1], DataHeartRate.type).getNativeTimingEvidence()?.discontinuities).toEqual([
    { start: 0, end: 1000 }
  ]);

  for (let i = 0; i < 2; i++) {
    expect(native(selected[i], DataHeartRate.type).getSamples()).toEqual(
      native(full[i], DataHeartRate.type).getSamples()
    );
    expect(native(selected[i], DataHeartRate.type).getNativeTimingEvidence()).toEqual(
      native(full[i], DataHeartRate.type).getNativeTimingEvidence()
    );
  }
});

it('retains original direct HR separately from qualifying filtered beat-derived HR in full and HR-only imports', async () => {
  const data = source(
    [activityStart(0), record(0, { HR: 1 }), record(4000, { HR: 1.5 }), record(10000, { HR: 1.7 }), stop(10000)],
    10,
    { Data: Array(20).fill(500) }
  );

  const full = (await parse(data)).getFirstActivity(),
    selected = (await parse(data, [DataHeartRate.type])).getFirstActivity();

  const stream = native(full, DataHeartRate.type),
    narrow = native(selected, DataHeartRate.type);

  expect(stream.getSamples()).toEqual(narrow.getSamples());
  expect(stream.getSamples().length).toBeGreaterThan(10);
  expect(stream.getSamples().every(s => s.origin === 'ibi-derived')).toBe(true);
  expect(stream.getSamples().some(s => s.time % 1000 !== 0)).toBe(true);
  const direct = ActivityUtilities.getImportedSourceEvidence(full, DataHeartRate.type)!;
  expect(direct.samples.map(s => [s.time, s.value, s.origin])).toEqual([
    [0, 60, 'recorded'],
    [4000, 90, 'recorded'],
    [10000, 102, 'recorded']
  ]);
  expect(ActivityUtilities.getImportedSourceEvidence(selected, DataHeartRate.type)).toEqual(direct);
  expect(stream.getData().filter(v => v !== null)).toEqual(Array(10).fill(120));
  expect(selected.hasStreamData(DataIBI.type)).toBe(false);
  expect(native(full, DataIBI.type).getSamples()[0].evidence?.interval).toEqual({
    direction: 'ending',
    durationMs: 500
  });
});

it('keeps direct native HR at or below the existing qualifying-beat threshold', async () => {
  const data = source([activityStart(0), record(0, { HR: 1 }), record(5000, { HR: 1.5 }), stop(5000)], 5, {
    Data: Array(10).fill(500)
  });

  const full = (await parse(data)).getFirstActivity();
  const samples = native(full, DataHeartRate.type).getSamples();
  expect(samples.map(s => [s.time, s.value, s.origin])).toEqual([
    [0, 60, 'recorded'],
    [5000, 90, 'recorded']
  ]);
  expect(ActivityUtilities.getImportedSourceEvidence(full, DataHeartRate.type)).toBeUndefined();
});

it('uses original independent sensor occupancy for full and selective legacy fill and does not invent native readings', async () => {
  const data = source(
    [
      activityStart(0),
      record(0, { HR: 2 }),
      record(1000, { Power: 200 }),
      record(2000, { Power: 210 }),
      record(4000, { HR: 2.1 }),
      record(5000, { Power: 0 }),
      stop(6000)
    ],
    6
  );

  const full = (await parse(data)).getFirstActivity(),
    selected = (await parse(data, [DataHeartRate.type])).getFirstActivity();

  for (let i = 0; i < 2; i++) {
    expect(full.getStreamData(DataHeartRate.type)).toEqual([120, 120, 120, null, 126, 126, null]);
    expect(selected.getStreamData(DataHeartRate.type)).toEqual(full.getStreamData(DataHeartRate.type));
    expect(
      native(selected, DataHeartRate.type)
        .getSamples()
        .map(s => [s.time, s.value])
    ).toEqual([
      [0, 120],
      [4000, 126]
    ]);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(selected);
  }
});

it('keeps swimming cadence as native stroke rate and preserves raw sensor clocks separately', async () => {
  const data = source(
    [
      activityStart(0, 6),
      record(0, { Cadence: 0, HR: 2 }),
      record(1000, { Cadence: 1.25 }),
      record(2000, { Power: 100 }),
      stop(3000)
    ],
    3
  );

  const full = (await parse(data)).getFirstActivity(),
    selected = (await parse(data, [DataStrokeRate.type])).getFirstActivity();

  expect(
    native(full, DataStrokeRate.type)
      .getSamples()
      .map(s => [s.time, s.value])
  ).toEqual([
    [0, 0],
    [1000, 75]
  ]);
  expect(native(selected, DataStrokeRate.type).getSamples()).toEqual(native(full, DataStrokeRate.type).getSamples());
  expect(
    native(full, DataHeartRate.type)
      .getSamples()
      .map(s => s.time)
  ).toEqual([0]);
  expect(
    native(full, DataPower.type)
      .getSamples()
      .map(s => s.time)
  ).toEqual([2000]);
});

it('retains independently timed GPS fields and quality when primary coordinates are absent', async () => {
  const data = source(
    [
      activityStart(0),
      record(1000, { GPSLatitude: 0.125, GPSLongitude: 0.25, UTC: time(900), EHPE: 2, HDOP: 1.5 }),
      record(2000, { EHPE: 3, GPSFix: '2D' }),
      stop(2000)
    ],
    2
  );

  const full = (await parse(data)).getFirstActivity();

  for (const [type, field, value] of [
    [DataLatitudeDegrees.type, 'GPSLatitude', 0.125],
    [DataLongitudeDegrees.type, 'GPSLongitude', 0.25]
  ] as const) {
    const selected = (await parse(data, [type])).getFirstActivity();
    expect(full.hasStreamData(type)).toBe(false);
    expect(selected.hasStreamData(type)).toBe(false);
    const raw = ActivityUtilities.getImportedSourceEvidence(full, `suunto:${field}`)!;
    const quality = ActivityUtilities.getImportedSourceEvidence(full, type)!;
    expect(raw.samples.map(s => [s.time, s.value, s.validity])).toEqual([[1000, value, 'valid']]);
    expect(raw.samples[0].evidence).toMatchObject({
      sourceClockTimeMs: 900,
      coordinateQuality: { horizontalAccuracy: 2, hdop: 1.5 }
    });
    expect(quality.samples.map(s => [s.time, s.validity])).toEqual([
      [1000, 'missing'],
      [2000, 'missing']
    ]);
    expect(quality.samples[1].evidence?.coordinateQuality).toMatchObject({ horizontalAccuracy: 3, fix: '2D' });
    expect(ActivityUtilities.getImportedSourceEvidence(selected, `suunto:${field}`)).toEqual(raw);
    expect(ActivityUtilities.getImportedSourceEvidence(selected, type)).toEqual(quality);
    expect(Object.isFrozen(raw.samples[0].evidence?.coordinateQuality)).toBe(true);
  }
});

it('distinguishes a zero-Kelvin placeholder from genuine zero Celsius and retains invalid raw beat positions', async () => {
  const data = source(
    [
      activityStart(0),
      record(0, { Temperature: 273.15 }),
      record(1000, { Temperature: 0 }),
      record(2000, { Temperature: 274.15 }),
      stop(2000)
    ],
    2,
    { Data: [500, null, 0, 'invalid', 500] }
  );

  const full = (await parse(data)).getFirstActivity();
  const temperatures = native(full, DataTemperature.type);
  expect(temperatures.getSamples().map(s => [s.value, s.validity])).toEqual([
    [0, 'valid'],
    [-273.15, 'invalid'],
    [1, 'valid']
  ]);
  expect(temperatures.getData()).toEqual([0, null, 1]);
  const beats = native(full, DataIBI.type);
  expect(beats.getSamples().map(s => [s.time, s.value, s.validity])).toEqual([
    [500, 500, 'valid'],
    [500, null, 'invalid'],
    [500, 0, 'invalid'],
    [500, null, 'invalid'],
    [1000, 500, 'valid']
  ]);
  expect(native((await parse(data, [DataIBI.type])).getFirstActivity(), DataIBI.type).getSamples()).toEqual(
    beats.getSamples()
  );
  expect(beats.clone().getSamples()).toEqual(beats.getSamples());
  expect(new IBIStream([500, null, 500]).getSamples()[1].validity).toBe('missing');
});

it('owns and protects original record and snapshot identities and the separate source clock', () => {
  const evidence = { sourceRecordId: 7, sourceSnapshotId: 3, sourceClockTimeMs: 125.125 };
  const stream = Stream.fromSamples(DataPower.type, [{ time: 100, value: 200, evidence }]);
  evidence.sourceRecordId = 999;
  expect(stream.getSamples()[0].evidence).toMatchObject({
    sourceRecordId: 7,
    sourceSnapshotId: 3,
    sourceClockTimeMs: 125.125
  });
  expect(Object.isFrozen(stream.getSamples()[0].evidence)).toBe(true);
  expect(stream.clone().getSamples()).toEqual(stream.getSamples());
});
