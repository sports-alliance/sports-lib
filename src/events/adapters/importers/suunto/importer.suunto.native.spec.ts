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
import { DataTemperatureAvg } from '../../../../data/data.temperature-avg';
import { DataTemperatureMax } from '../../../../data/data.temperature-max';
import { DataTemperatureMin } from '../../../../data/data.temperature-min';
import { isGeneratedStat } from '../../../../stats/generated-stat-ownership';
import { EventImporterJSON } from '../json/importer.json';
import { getStats } from './suunto-summary';
import { Stream } from '../../../../streams/stream';
import type { SuuntoJSONRecord } from './suunto-native-records';
import { IBIStream } from '../../../../streams/ibi-stream';
import { ActivityUtilities } from '../../../utilities/activity.utilities';
import { analyzeActivityRR } from '../../../utilities/activity-rr';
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
    { start: 2000, end: 3000, originalBounds: { start: 2000, end: null } }
  ]);
  expect(native(full[1], DataHeartRate.type).getNativeTimingEvidence()?.discontinuities).toEqual([
    { start: 0, end: 1000, originalBounds: { start: null, end: 1000 } }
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

it.each([[undefined], [[]], [[null]], [[{}]], [[{ Avg: 0, Min: null, Max: Infinity }]]])('omits unavailable Suunto temperature summaries (%j)', Temperature => {
  const stats = getStats({ Temperature });
  const types = [DataTemperatureAvg.type, DataTemperatureMin.type, DataTemperatureMax.type];

  expect(stats.filter(stat => types.includes(stat.getType()))).toEqual([]);
});


it('preserves independent Suunto temperature summaries and generates missing Kelvin fields from recorded observations', async () => {
  const data = source([
    activityStart(0), record(0, { Temperature: 293.4 }), record(1000, { Temperature: 0, Events: [{ Lap: { Type: 'Manual' } }] }),
    record(2000, { Temperature: 293.4 }), stop(2000)
  ], 2);

  const input = { DeviceLog: { ...data.DeviceLog, Header: { ...data.DeviceLog.Header, Temperature: [{ Avg: 273.15 }] },
    Windows: [
      { Window: { Type: 'Activity', ActivityId: 3, Duration: 2, Temperature: [{ Avg: 0, Min: 273.15, Max: 305.35 }] } },
      { Window: { Type: 'Lap', Duration: 1, Temperature: [{ Avg: 273.15, Min: 0 }] } },
      { Window: { Type: 'Lap', Duration: 1 } }
    ] } };

  const event = await EventImporterSuuntoJSON.getFromJSONString(JSON.stringify(input), options());
  const activity = event.getFirstActivity(), reopened = EventImporterJSON.getActivityFromJSON(activity.toJSON());

  expect(event.getStat(DataTemperatureAvg.type)?.getValue()).toBe(0);

  for (const candidate of [activity, reopened]) {
    expect(candidate.getStat(DataTemperatureAvg.type)?.getValue()).toBeCloseTo(20.25, 10);
    expect(isGeneratedStat(candidate, DataTemperatureAvg.type)).toBe(true);
    expect(candidate.getStat(DataTemperatureMin.type)?.getValue()).toBe(0);
    expect(isGeneratedStat(candidate, DataTemperatureMin.type)).toBe(false);
    expect(candidate.getStat(DataTemperatureMax.type)?.getValue()).toBeCloseTo(32.2, 10);
    expect(isGeneratedStat(candidate, DataTemperatureMax.type)).toBe(false);
    const lap = candidate.getLaps()[0];

    expect(lap.getStat(DataTemperatureAvg.type)?.getValue()).toBe(0);
    expect(isGeneratedStat(lap, DataTemperatureAvg.type)).toBe(false);
    expect(lap.getStat(DataTemperatureMin.type)?.getValue()).toBeCloseTo(20.25, 10);
    expect(isGeneratedStat(lap, DataTemperatureMin.type)).toBe(true);
    expect(native(candidate, DataTemperature.type).getSamples().map(sample => sample.validity)).toEqual(['valid', 'invalid', 'valid']);
  }
});


it('retains invalid-only Kelvin evidence without generating temperature summaries', async () => {
  const data = source([activityStart(0), record(0, { Temperature: 0 }), record(1000, { Temperature: 0 }), stop(1000)], 1);

  const input = { DeviceLog: { ...data.DeviceLog, Header: { ...data.DeviceLog.Header, Temperature: [] },
    Windows: [{ Window: { Type: 'Activity', ActivityId: 3, Duration: 1, Temperature: [{ Avg: 0, Min: 0, Max: 0 }] } }] } };

  const event = await EventImporterSuuntoJSON.getFromJSONString(JSON.stringify(input), options([DataTemperature.type]));
  const full = event.getFirstActivity();
  const typeNames = [DataTemperatureAvg.type, DataTemperatureMin.type, DataTemperatureMax.type];

  for (const activity of [full, EventImporterJSON.getActivityFromJSON(full.toJSON())]) {
    expect(typeNames.every(type => activity.getStat(type) === undefined)).toBe(true);
    expect(ActivityUtilities.getImportedSourceEvidence(activity, DataTemperature.type)?.samples.map(sample => [sample.value, sample.validity]))
      .toEqual([[-273.15, 'invalid'], [-273.15, 'invalid']]);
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

it.each([false, true])('uses fractional source anchors before the qualifying HR override (crosses=%s)', async (crosses) => {
  const data = source([activityStart(0), record(0, { HR: 2 }), record(8481, { HR: 2.1 }), stop(8481)], 8.481, { Data: Array(11).fill(771) });
  data.DeviceLog.Header.DateTime = crosses ? '2026-01-01T10:00:00.000750Z' : time(0);
  const full = (await parse(data)).getFirstActivity();
  const selected = (await parse(data, [DataHeartRate.type])).getFirstActivity();
  const hr = native(full, DataHeartRate.type);
  expect(hr.getSamples()).toEqual(native(selected, DataHeartRate.type).getSamples());
  expect(hr.getSamples().every(sample => sample.origin === (crosses ? 'recorded' : 'ibi-derived'))).toBe(true);
  expect(native(full, DataIBI.type).getSamples().slice(-1)[0].time).toBe(crosses ? 8481.75 : 8481);
});

it('protects raw beat sampling from explicit pauses without changing beat-ending positions', async () => {
  const data = source([activityStart(0), record(1000, { Events: [{ Pause: { State: true } }] }), record(2000, { Events: [{ Pause: { State: false } }] }), stop(3000)], 3, { Data: [500, 2000] });
  const full = native((await parse(data)).getFirstActivity(), DataIBI.type);
  const selected = native((await parse(data, [DataIBI.type])).getFirstActivity(), DataIBI.type);
  expect(full.getSamples().map(s => [s.time, s.value, s.evidence?.interval?.durationMs])).toEqual([[500, 500, 500], [2500, 2000, 2000]]);

  for (const stream of [full, selected, full.clone()]) {
    expect(stream.getSamples()).toEqual(full.getSamples());
    expect(stream.getNativeTimingEvidence()?.discontinuities).toEqual([{start:1000,end:2000}]);
    expect(Object.isFrozen(stream.getNativeTimingEvidence()?.discontinuities)).toBe(true);
    expect(stream.getSampledData({resolution:1000, fill:'previous'})).toEqual([500,null,2000]);
    expect(stream.getSampledData({resolution:1000, fill:'linear'})).toEqual([500,null,2000]);
  }
});

it('owns invalid timestamp-only beats once and retains genuinely overlapping intervals', async () => {
  const data = source([activityStart(0), activityStart(1000, 2), stop(3000)], 3, { Data: [1000, null, 1500, 1000] });
  const full = (await parse(data)).getActivities(), selected = (await parse(data, [DataIBI.type])).getActivities();
  expect(native(full[0],DataIBI.type).getSamples().map(s => [s.time,s.value,s.validity])).toEqual([[1000,1000,'valid']]);
  expect(native(full[1],DataIBI.type).getSamples().map(s => [s.time,s.value,s.validity])).toEqual([[0,null,'invalid'],[1500,1500,'valid'],[2500,1000,'valid']]);

  for (let i=0;i<2;i++) expect(native(selected[i],DataIBI.type).getSamples()).toEqual(native(full[i],DataIBI.type).getSamples());

  for (const legs of [full, selected]) expect(legs.map(leg => analyzeActivityRR(leg)?.summary.invalidIntervalCount)).toEqual([0,1]);
  const spanning = source([activityStart(0), activityStart(1000,2), stop(3000)], 3, { Data: [1500, 1000] });
  const legs = (await parse(spanning,[DataIBI.type])).getActivities();
  expect(native(legs[0],DataIBI.type).getSamples().map(s=>[s.time,s.value])).toEqual([[1500,1500]]);
  expect(native(legs[1],DataIBI.type).getSamples().map(s=>[s.time,s.value])).toEqual([[500,1500],[1500,1000]]);
});

it('retains the closing display slot independently of original recording, time and calculation support', async () => {
  const data = source([activityStart(0), record(0,{HR:2,Power:100}), record(1000,{Power:100}), activityStart(2000,2),
    record(2000,{Power:300,HR:3}), record(3000,{Power:310,HR:3}), stop(4000)],4);

  const full=(await parse(data)).getActivities(), selected=(await parse(data,[DataPower.type])).getActivities();

  for (const leg of [full[0], selected[0]]) {
    const stream=native(leg,DataPower.type);
    expect(stream.getSamples().map(s=>[s.time,s.value])).toEqual([[0,100],[1000,100]]);
    expect(stream.getUnfilteredData()).toEqual([100,100,null]);
    expect(stream.getData()).toEqual([100,100,300]);
    expect(stream.clone().getData()).toEqual([100,100,300]);
    expect(leg.generateTimeStream().getData()).toEqual([0,1,null]);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(leg);
    expect(stream.getData()).toEqual([100,100,300]);
    expect(leg.getSquashedStreamData(DataPower.type)).toEqual([100,100,300]);
    expect(leg.getStreamDataTypesBasedOnDataType(DataPower.type, []).map(row => row[DataPower.type])).toEqual([100,100,300]);
    expect(leg.getStreamDataTypesBasedOnTime([DataPower.type])[+leg.endDate]?.[DataPower.type]).toBe(300);
    expect(ActivityUtilities.getStreamDataTypesBasedOnDataType(stream, []).map(row => row[DataPower.type])).toEqual([100,100]);
    expect(leg.getSquashedStreamData(DataPower.type, leg.startDate, leg.endDate)).toEqual([100,100,300]);
    expect(ActivityUtilities.getDataTypeAvg(leg,DataPower.type)).toBe(100);
    expect(ActivityUtilities.getDataTypeAvg(leg,DataPower.type,leg.startDate,leg.endDate)).toBe(100);
  }

  expect(native(full[1],DataPower.type).getSamples().map(s=>[s.time,s.value])).toEqual([[0,300],[1000,310]]);
});

it('projects a fractional shared boundary to its original compatibility cell even for a boundary-only sensor', async () => {
  const data = source([activityStart(0), record(0,{HR:2}), activityStart(1200,2), record(1200,{Power:300}),
    record(2000,{Power:310}), stop(2200)],2.2);

  for (const include of [undefined, [DataPower.type]]) {
    const [left,right] = (await parse(data,include)).getActivities();
    const stream = native(left,DataPower.type);
    expect(stream.getSamples()).toEqual([]);
    expect(stream.getUnfilteredData()).toEqual([null,null,null]);
    expect(stream.getData()).toEqual([null,300,null]);
    expect(stream.getData(true)).toEqual([300]);
    expect(stream.getStreamDataByDuration(0,true)).toEqual([{time:1000,value:300}]);
    expect(left.generateTimeStream([DataPower.type]).getData()).toEqual([null,null,null]);
    expect(left.getSquashedStreamData(DataPower.type)).toEqual([300]);
    expect(ActivityUtilities.getDataTypeAvg(left,DataPower.type)).toBeNaN();
    expect(stream.getSampledData({resolution:1000,end:3000})).toEqual([null,null,null]);
    expect(native(right,DataPower.type).getSamples().map(s=>[s.time,s.value])).toEqual([[0,300],[800,310]]);
  }
});

it('keeps positional and squashed display reads consistent while measurement callers omit the adjacent point', async () => {
  const data = source([activityStart(0), record(0,{Latitude:0,Longitude:0,Power:100}), record(1000,{Latitude:0,Longitude:0.00001,Power:100}),
    activityStart(2000,2), record(2000,{Latitude:0,Longitude:0.001,Power:300}), record(3000,{Latitude:0,Longitude:0.002,Power:310}), stop(4000)],4);

  for (const include of [undefined, [DataLatitudeDegrees.type,DataLongitudeDegrees.type,DataPower.type]]) {
    const [leg] = (await parse(data,include)).getActivities();
    const stream = native(leg, DataPower.type);
    const positions = leg.getPositionData();
    expect(positions).toEqual(leg.getPositionData(leg.startDate,leg.endDate));
    expect(positions).toHaveLength(3);
    expect(positions[2]?.longitudeDegrees).toBe(0.001 * (180/Math.PI));
    expect(ActivityUtilities.calculateTotalDistanceForActivity(leg)).toBeLessThan(100);
    expect(ActivityUtilities.calculateTotalDistanceForActivity(leg,leg.startDate,leg.endDate)).toBeLessThan(100);
    expect(native(leg,DataLongitudeDegrees.type).getSamples()).toHaveLength(2);
    expect(Object.isFrozen(stream.getData())).toBe(true);
    stream.useFilter({ filterData: values => values.map(value => value === null ? null : value * 2) });
    expect(stream.getData()).toEqual([200,200,600]);
    expect(leg.getSquashedStreamData(DataPower.type)).toEqual([200,200,600]);
    expect(ActivityUtilities.getDataTypeAvg(leg,DataPower.type,leg.startDate,leg.endDate)).toBe(200);
    expect(stream.clone().getData()).toEqual([100,100,300]);
    stream.clearFilters();
    expect(stream.getData()).toEqual([100,100,300]);
  }
});


it('keeps the existing qualifying-beat override when a header-only activity starts at a fractional anchor', async () => {
  const start = '2026-01-01T10:00:00.000750Z', end = '2026-01-01T10:00:08.481750Z';
  const data = source([record(0,{TimeISO8601:start,HR:2}), record(8481,{TimeISO8601:end,HR:2.1})], 8.481, { Data: Array(11).fill(771) });
  data.DeviceLog.Header.DateTime = start;

  for (const include of [undefined, [DataHeartRate.type]]) {
    const activity = (await parse(data, include)).getFirstActivity();
    const stream = native(activity, DataHeartRate.type);
    expect(stream.getSamples()).toHaveLength(11);
    expect(stream.getSamples().every(sample=>sample.origin==='ibi-derived')).toBe(true);
    expect(stream.getSamples()[10].time).toBe(8481.75);
  }
});

it.each([false,true])('keeps boundary-only fields out of derived measurement dependencies (coordinates=%s)', async (coords) => {
  const fields = (second: number): SuuntoJSONRecord => coords ? { Distance: second * 2 } : { Latitude: 0, Longitude: second * 0.000001 };
  const boundary: SuuntoJSONRecord = coords ? { Latitude: 0, Longitude: 0.002 } : { Distance: 100 };

  const fixture = (includeBoundary: boolean) => source([activityStart(0), record(0,fields(0)),record(1000,fields(1)),record(2000,fields(2)),
    activityStart(3000,2), record(3000,includeBoundary?boundary:{}),record(4000,{Power:100}),stop(5000)],5);

  for(const include of [undefined,['Distance','Speed','Latitude','Longitude']]) {
    const [leg]=(await parse(fixture(true),include)).getActivities(), [twin]=(await parse(fixture(false),include)).getActivities();

    for (const type of ['Speed','GNSS Distance']) {
      expect(leg.hasStreamData(type)).toBe(twin.hasStreamData(type));

      if(twin.hasStreamData(type)) expect(leg.getStreamData(type)).toEqual(twin.getStreamData(type));
    }

    expect(leg.getStat('Distance')?.getValue()).toBe(twin.getStat('Distance')?.getValue());
    const type=coords?DataLongitudeDegrees.type:'Distance';
    expect(leg.getStreamData(type)[3]).toBe(coords?0.002*(180/Math.PI):100);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(leg);
    expect(leg.getStat('Distance')?.getValue()).toBe(twin.getStat('Distance')?.getValue());
  }
});

it('analyzes RR with the same precise fractional leg boundaries used for derived HR', async()=>{
  const start='2026-01-01T10:00:00.000750Z', end='2026-01-01T10:00:08.481750Z';
  const data=source([record(0,{TimeISO8601:start,Events:[{Activity:{ActivityType:3}}]}),record(8481,{TimeISO8601:end,Events:[{Lap:{Type:'Stop'}}]})],8.481,{Data:Array(11).fill(771)});
  data.DeviceLog.Header.DateTime=start;

  for(const include of [undefined,[DataIBI.type],[DataHeartRate.type,DataIBI.type]]){
    const activity=(await parse(data,include)).getFirstActivity();
    expect(analyzeActivityRR(activity)?.summary.intervalCount).toBe(11);
    expect(analyzeActivityRR(activity)?.summary.coveragePercentage).toBe(100);

    if(activity.hasStreamData(DataHeartRate.type))expect(native(activity,DataHeartRate.type).getSamples()).toHaveLength(11);
  }
});

it.each([false,true])('distinguishes fractional pause timestamps from genuine same-time conflicts (conflicting=%s)', async conflicting=>{
  const data=source([activityStart(0),record(1000,{TimeISO8601:'2026-01-01T10:00:01.000100Z',Events:[{Pause:{State:true}}]}),
    record(1000,{TimeISO8601:conflicting?'2026-01-01T10:00:01.000100Z':'2026-01-01T10:00:01.000600Z',Events:[{Pause:{State:false}}]}),
    record(2000,{Events:[{Pause:{State:true}}]}),record(3000,{Events:[{Pause:{State:false}}]}),stop(4000)],4,{Data:[500,3000]});

  for(const include of [undefined,[DataIBI.type]]){
    const ibi=native((await parse(data,include)).getFirstActivity(),DataIBI.type);
    expect(ibi.getNativeTimingEvidence()?.discontinuities).toEqual(conflicting?[{start:2000,end:3000}]:[{start:1000.1,end:1000.6},{start:2000,end:3000}]);

    if(!conflicting)for(const fill of ['previous','linear'] as const)expect(ibi.getSampledData({resolution:1000,fill})).toEqual([500,null,null,3000]);
  }
});

it('clears a closing display overlay on independent attachment but preserves standalone clones', async()=>{
  const data=source([activityStart(0),record(0,{HR:2}),record(1000,{HR:2.1}),activityStart(2000,2),record(2000,{HR:3}),stop(4000)],4);

  for(const include of [undefined,[DataHeartRate.type]]){
    const [leg]=(await parse(data,include)).getActivities(), hr=native(leg,DataHeartRate.type), clone=hr.clone();
    expect(hr.getData()).toEqual([120,126,180]);
    expect(clone.getData()).toEqual([120,126,180]);

    for(const sourceStream of [hr,clone]){
      const target=(await parse(source([activityStart(0),record(0,{Power:100}),stop(2000)],2))).getFirstActivity();
      target.addStream(sourceStream);
      expect(target.getStreamData(DataHeartRate.type)).toEqual([120,126,null]);
      expect(native(target,DataHeartRate.type).getSamples()).toEqual(hr.getSamples());
    }

    expect(hr.getData()).toEqual([120,126,180]);
  }
});

it.each([[false, false], [true, false], [false, true], [true, true]])('orders precise pause events identically in either file order (multisport=%s, corroborated pre-pause=%s)', async (multisport, corroborated)=>{
  const pause=record(1000,{TimeISO8601:'2026-01-01T10:00:01.000100Z',Events:[{Pause:{State:true}}]});
  const resume=record(1000,{TimeISO8601:'2026-01-01T10:00:01.000600Z',Events:[{Pause:{State:false}}]});

  const fixture=(reverse:boolean)=>source([activityStart(0),record(0,{Power:200}),...(corroborated?[250,500,750].map(ms=>record(ms,{Power:200})):[]),record(1000,{Power:200}),...(reverse?[resume,pause]:[pause,resume]),
    ...(multisport?[activityStart(2000,2)]:[]),record(2000,{Power:200}),record(3000,{Power:200}),record(4000,{Power:200}),stop(5000)],6);

  for(const include of [undefined,[DataPower.type]]){
    const ordered=(await parse(fixture(false),include)).getActivities(), reversed=(await parse(fixture(true),include)).getActivities();
    expect(ordered[0].getAllEvents().map(event=>event.timestamp)).toEqual([1.0001,1.0006]);
    expect(reversed[0].getAllEvents().map(event=>event.timestamp)).toEqual([1.0001,1.0006]);

    for(let i=0;i<ordered.length;i++){
      const a=ActivityUtilities.getPowerCoverage(ordered[i]),b=ActivityUtilities.getPowerCoverage(reversed[i]);
      expect(b).toEqual(a);
      // A lone pre-pause interval does not establish a native period. The
      // additional quarter-second observations independently corroborate it.
      const prePause = corroborated ? 1.0001 : 0;
      const supported = multisport ? i === 0 ? prePause : 3 : prePause + 3;
      const active = multisport ? i === 0 ? 1.9995 : 3 : 4.9995;
      expect(b.coveredDurationSeconds).toBeCloseTo(supported, 9);
      expect(b.durationSeconds).toBeCloseTo(active, 9);
      expect(b.coverageRatio).toBeCloseTo(supported / active, 9);
      expect(b.observedWorkKilojoules).toBeCloseTo(supported * 0.2, 9);
    }
  }
});

it('keeps transferred boundary-only positions dependency-ineligible until real replacement', async()=>{
  const fixture=source([activityStart(0),record(0,{Power:100}),activityStart(2000,2),record(2000,{Latitude:0,Longitude:0.00001}),stop(3000)],3);

  for(const include of [undefined,[DataLatitudeDegrees.type,DataLongitudeDegrees.type]]){
    const [leg]=(await parse(fixture,include)).getActivities();
    const targetData=source([activityStart(0),record(0,{Distance:0}),record(1000,{Distance:2}),record(2000,{Distance:4}),stop(2000)],2);
    const target=(await parse(targetData)).getFirstActivity(), twin=(await parse(targetData)).getFirstActivity();

    for(const type of [DataLatitudeDegrees.type,DataLongitudeDegrees.type]){
      const original=native(leg,type);
      expect(original.getSamples()).toEqual([]);
      target.addStream(original.clone());
      expect(target.getStreamData(type)).toEqual([null,null,null]);
    }

    ActivityUtilities.generateMissingStreamsAndStatsForActivity(target);
    expect(target.hasStreamData('Speed')).toBe(twin.hasStreamData('Speed'));

    if(twin.hasStreamData('Speed'))expect(target.getStreamData('Speed')).toEqual(twin.getStreamData('Speed'));

    for (const type of [DataLatitudeDegrees.type,DataLongitudeDegrees.type]) target.getStream(type).setData([null,null,null]);
    ActivityUtilities.generateMissingStreams(target);
    expect(target.hasStreamData('Speed')).toBe(twin.hasStreamData('Speed'));
    target.getStream(DataLatitudeDegrees.type).setData([0,0,0]);
    target.getStream(DataLongitudeDegrees.type).setData([0,0.00001,0.00002]);
    ActivityUtilities.generateMissingStreams(target);
    expect(target.hasStreamData('Speed')).toBe(true);
  }
});

it('does not derive standalone pace from a boundary-only speed display', async()=>{
  const fixture=source([activityStart(0),record(0,{Power:100}),activityStart(2000,2),record(2000,{Speed:3}),stop(3000)],3);

  for(const include of [undefined,['Speed','Pace']]){
    const [leg]=(await parse(fixture,include)).getActivities();
    expect(native(leg,'Speed').getSamples()).toEqual([]);
    expect(leg.getStreamData('Speed')).toEqual([null,null,3]);
    expect(ActivityUtilities.createUnitStreamsFromStreams(leg.getAllStreams(),leg.type).some(stream=>stream.type==='Pace')).toBe(false);
    ActivityUtilities.generateMissingStreams(leg);
    expect(leg.hasStreamData('Pace')).toBe(false);
  }
});


it('inherits a pause across a fractional shared leg boundary and owns resume in the incoming leg', async()=>{
  const data=source([activityStart(0),record(0,{Power:200}),record(1000,{Power:200}),
    record(2000,{TimeISO8601:'2026-01-01T10:00:02.000600Z',Events:[{Pause:{State:false}}]}),
    record(1000,{TimeISO8601:'2026-01-01T10:00:01.000100Z',Events:[{Pause:{State:true}}]}),
    record(2000,{TimeISO8601:'2026-01-01T10:00:02.000300Z',Events:[{Activity:{ActivityType:2}}],Power:200}),
    record(3000,{Power:200}),stop(4000)],5);

  for(const include of [undefined,[DataPower.type]]){
    const [left,right]=(await parse(data,include)).getActivities();
    expect(left.getAllEvents().map(event=>event.timestamp)).toEqual([1.0001]);
    expect(right.getAllEvents().map(event=>event.timestamp)).toEqual([0,0.0006]);
    expect(native(right,DataPower.type).getNativeTimingEvidence()?.discontinuities).toEqual([{ start: 0.3, end: 0.6, originalBounds: { start: null, end: 0.6 } }]);
  }
});


it.each([undefined, [DataHeartRate.type, DataIBI.type]])('reselects recorded heart rate after editing raw IBI below the eleven-beat threshold (%p)', async selection => {
  const data = source([activityStart(0), record(0, { HR: 2 }), record(8481, { HR: 2.1 }), stop(8481)], 8.481, { Data: Array(11).fill(771) });
  const [activity] = (await parse(data, selection)).getActivities();
  const beats = native(activity, DataIBI.type);
  const original = ActivityUtilities.getImportedSourceEvidence(activity, DataHeartRate.type);
  const last = beats.getSamples()[10];

  expect(native(activity, DataHeartRate.type).getSamples()).toHaveLength(11);
  expect(original?.samples.map(sample => sample.value)).toEqual([120, 126]);
  activity.editAndRecalculate?.(() => beats.removeSample(last.id));
  expect(native(activity, DataHeartRate.type).getSamples()).toEqual(original?.samples);
  expect(analyzeActivityRR(activity)?.summary.intervalCount).toBe(10);
  expect(activity.hasStaleCalculations?.()).toBe(false);
  activity.editAndRecalculate?.(() => beats.insertSample({ time: last.time, value: last.value }));
  expect(native(activity, DataHeartRate.type).getSamples()).toHaveLength(11);
  expect(ActivityUtilities.getImportedSourceEvidence(activity, DataHeartRate.type)?.samples).toEqual(original?.samples);
});


it.each([undefined, [DataHeartRate.type, DataIBI.type]])('retains requested HR authority even with no direct sensor and rejects regular chart IBI (%p)', async selection => {
  const data = (count: number) => source([activityStart(0), stop(15000)], 15, { Data: Array(count).fill(771) });
  const [unqualified] = (await parse(data(10), selection)).getActivities();
  expect(unqualified.hasStreamData(DataHeartRate.type)).toBe(false);
  unqualified.editAndRecalculate?.(() => native(unqualified, DataIBI.type).insertSample({ time: 8481, value: 771 }));
  expect(native(unqualified, DataHeartRate.type).getSamples()).toHaveLength(11);
  unqualified.replaceStreamData(DataIBI.type, Array(13).fill(771));
  unqualified.recalculate?.();
  expect(analyzeActivityRR(unqualified)).toBeNull();
  expect(unqualified.hasStreamData(DataHeartRate.type)).toBe(false);
});


it('keeps IBI-only selection independent of newly qualifying derived heart rate', async () => {
  const data = source([activityStart(0), stop(15000)], 15, { Data: Array(10).fill(771) });
  const [activity] = (await parse(data, [DataIBI.type])).getActivities();
  activity.editAndRecalculate?.(() => native(activity, DataIBI.type).insertSample({ time: 8481, value: 771 }));
  expect(analyzeActivityRR(activity)?.summary.intervalCount).toBe(11);
  expect(activity.hasStreamData(DataHeartRate.type)).toBe(false);
});


it('retains the independent sensor fill clock when derived HR falls below qualification', async () => {
  const data = source([activityStart(0), record(0, { HR: 2 }), record(1000, { Power: 200 }), record(5000, { HR: 2.1 }), stop(10000)], 10, { Data: Array(11).fill(771) });
  const [whole] = (await parse(data)).getActivities();
  const [selected] = (await parse(data, [DataHeartRate.type, DataIBI.type])).getActivities();

  for (const activity of [whole, selected]) {
    const beats = native(activity, DataIBI.type);
    activity.editAndRecalculate?.(() => beats.removeSample(beats.getSamples()[10].id));
    expect(native(activity, DataHeartRate.type).getData().slice(0, 6)).toEqual([120, 120, null, null, null, 126]);
    expect(native(activity, DataHeartRate.type).getSamples().map(sample => [sample.time, sample.value])).toEqual([[0, 120], [5000, 126]]);
    expect(activity.getStat('Average Heart Rate')?.getValue()).toBe(123);
  }

  expect(native(whole, DataHeartRate.type).getSamples()).toEqual(native(selected, DataHeartRate.type).getSamples());
});

it.each([true, false])('restores a shared closing HR display at threshold fallback with direct HR=%s', async direct => {
  const data = source([activityStart(0), ...(direct ? [record(0, { HR: 2 }), record(5000, { HR: 2.1 })] : []),
    record(12000, { HR: 2.2, Events: [{ Activity: { ActivityType: 6 } }] }), stop(15000)], 15, { Data: Array(11).fill(771) });

  for (const selection of [undefined, [DataHeartRate.type, DataIBI.type]]) {
    const [outgoing, incoming] = (await parse(data, selection)).getActivities();
    const beats = native(outgoing, DataIBI.type);
    outgoing.editAndRecalculate?.(() => beats.removeSample(beats.getSamples()[10].id));
    const hr = outgoing.getStream(DataHeartRate.type);

    if (!isInternalStream(hr)) throw new Error('Expected built-in HR stream');
    expect(hr.getData()[12]).toBe(132);
    expect(hr.getSamples().map(sample => sample.time)).toEqual(direct ? [0, 5000] : []);
    expect(native(incoming, DataHeartRate.type).getSamples()[0].value).toBe(132);
  }
});

it('requalifies recorded HR after precise cropping in full, HR-only and HR-plus-IBI imports', async () => {
  const data = source([activityStart(0), record(0, { HR: 2 }), record(1000, { Power: 200 }), record(5000, { HR: 2.1 }), stop(10000)], 10, { Data: Array(11).fill(771) });
  const results = [];

  for (const include of [undefined, [DataHeartRate.type], [DataHeartRate.type, DataIBI.type]]) {
    const child = (await parse(data, include)).getFirstActivity();
    const standalone = child.clone!();
    expect(native(child, DataHeartRate.type).getSamples()).toHaveLength(11);
    standalone.cropPrecise!({ start: 0, end: 8000 });
    expect(native(standalone, DataHeartRate.type).getSamples().map(sample => [sample.time, sample.value, sample.origin])).toEqual([[0, 120, 'recorded'], [5000, 126, 'recorded']]);
    expect(native(child, DataHeartRate.type).getSamples()).toHaveLength(11);
    results.push(native(standalone, DataHeartRate.type).getSamples());
  }

  expect(results[0]).toEqual(results[1]);
  expect(results[0]).toEqual(results[2]);
});

it.each([undefined, [DataHeartRate.type]])('projects the final HR cell owner after fractional crop (%p)', async selection => {
  const data = source([activityStart(0), record(400, { HR: 0 }), record(610, { HR: 2.4 }), stop(2000)], 2);
  const child = (await parse(data, selection)).getFirstActivity();
  child.cropPrecise!({ start: 300, end: 2000 });
  const heart = native(child, DataHeartRate.type);
  expect(heart.getSamples().map(sample => [sample.value, sample.validity])).toEqual([[0, 'invalid'], [144, 'valid']]);
  expect(heart.getData()[0]).toBe(144);
  expect(child.getStat('Average Heart Rate')?.getValue()).toBe(144);
});

it('retains the same transformed RR-derived HR timing across full and selective transfer', async () => {
  const data = source([activityStart(0), record(0, { HR: 2 }), stop(10000)], 10, { Data: Array(11).fill(771) });
  const shifted = [];

  for (const selection of [undefined, [DataHeartRate.type], [DataHeartRate.type, DataIBI.type]]) {
    const child = (await parse(data, selection)).getFirstActivity();
    const target = (await parse(source([activityStart(0), stop(15000)], 15))).getFirstActivity();
    target.transferStreamsFrom!(child, { alignment: { offsetMs: 1250.125 } });
    shifted.push(native(target, DataHeartRate.type).getNativeTimingEvidence());
  }

  expect(shifted[0]?.activityBounds).toEqual({ start: 1250.125, end: 11250.125 });
  expect(shifted[0]).toEqual(shifted[1]);
  expect(shifted[0]).toEqual(shifted[2]);
});

it.each([-1, 0, 1])('uses the exact guarded HR averaging cutoff for fractional Suunto time (delta=%s µs)', async delta => {
  const readings = ['00.000000', '01.000200', '02.000400', '03.000600', '04.000800', `05.${String(501100 + delta).padStart(6, '0')}`];
  const timestamps = readings.map(second => `2026-01-01T10:00:${second}Z`);

  const data = source([activityStart(0), ...timestamps.map((TimeISO8601, index) => record(index * 1000, { TimeISO8601, HR: index < 5 ? 2 : 200 / 60 })),
    record(5501, { TimeISO8601: timestamps[5], Events: [{ Lap: { Type: 'Stop' } }] })], 5.5011 + delta / 1000000);

  const a = (await parse(data, [DataHeartRate.type])).getFirstActivity();

  expect(a.getStat('Average Heart Rate')?.getValue()).toBe(delta < 0 ? 131 : 128);
});
