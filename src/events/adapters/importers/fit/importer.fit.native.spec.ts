import { Activity } from '../../../../activities/activity';
import { Creator } from '../../../../creators/creator';
import { EventImporterJSON } from '../json/importer.json';
import { DataDistance } from '../../../../data/data.distance';
import { FitBaseType as B, FitEncoder } from 'fit-file-parser/encoder';
import { EventImporterFIT } from './fit-importer';
import { ActivityParsingOptions } from '../../../../activities/activity-parsing-options';
import { DataPower } from '../../../../data/data.power';
import { DataCadence } from '../../../../data/data.cadence';
import { DataGroundTime } from '../../../../data/data.ground-time';
import { DataLongitudeDegrees } from '../../../../data/data.longitude-degrees';
import { DataStrokeRate } from '../../../../data/data.stroke-rate';
import { DataSpeed } from '../../../../data/data.speed';
import { DataLatitudeDegrees } from '../../../../data/data.latitude-degrees';
import { DataAccumulatedPower } from '../../../../data/data.accumulated-power';
import { DataHeartRate } from '../../../../data/data.heart-rate';
import { hasNativeRecording, isNativeStream } from '../../../../streams/stream-views';
import { ActivityUtilities } from '../../../utilities/activity.utilities';
import { heartRateScoringSamples, heartRateRecording } from '../../../utilities/native-heart-rate';
import { ActivityInterface } from '../../../../activities/activity.interface';

function native(activity: ActivityInterface, type: string) {
  const stream = activity.getStream(type);

  if (!isNativeStream(stream) || !hasNativeRecording(stream)) throw new Error('Expected native stream');

  return stream;
}

const field = (number: number, value: number, baseType = B.Uint8) => ({
  number, value, baseType, size: baseType === B.Uint32 || baseType === B.Sint32 ? 4 : baseType === B.Uint16 ? 2 : 1
});

async function activity(includeTypes?: string[], sharedOptions?: ActivityParsingOptions) {
  const encoder = new FitEncoder();
  const start = FitEncoder.toFitTimestamp(new Date('2026-01-01T10:00:00Z'));
  encoder.writeMessage(0, [field(0, 4, B.Enum), field(1, 1, B.Uint16), field(4, start, B.Uint32)]);

  for (const [second, power, hr] of [
    [0, 245, undefined], [1, 200, undefined], [0, undefined, 120], [0, 0, undefined],
    [1, 65535, undefined], [2, undefined, 130], [3, 300, undefined]
  ]) {
    encoder.writeMessage(20, [field(253, start + second!, B.Uint32),
      ...(power === undefined ? [] : [field(7, power, B.Uint16)]),
      ...(hr === undefined ? [] : [field(3, hr)]),
      ...(power === 245 ? [field(48, 64), field(29, 100, B.Uint32), field(0, 100000000, B.Sint32), field(1, 200000000, B.Sint32), field(31, 5)] : [])], 1);
  }

  // Same-second complementary quality/counter observations and an incompatible
  // power definition. The latter is not a valid or invalid power observation.
  encoder.writeMessage(20, [field(253, start, B.Uint32), field(31, 7), field(29, 101, B.Uint32), field(28, 4242, B.Uint16)], 1);
  encoder.writeMessage(20, [field(253, start + 3, B.Uint32), field(7, 255, B.Uint8)], 1);
  encoder.writeMessage(20, [field(253, start + 3, B.Uint32), field(4, 80)], 1);
  encoder.writeMessage(20, [field(253, start + 3, B.Uint32), field(53, 64)], 1);
  encoder.writeMessage(18, [field(254, 0, B.Uint16), field(253, start + 5, B.Uint32),
    field(2, start, B.Uint32), field(5, 2, B.Enum), field(7, 5000, B.Uint32), field(8, 4000, B.Uint32)], 2);

  for (const [second, type] of [[0, 0], [1, 1], [2, 0]]) {
    encoder.writeMessage(21, [field(253, start + second, B.Uint32), field(0, 0, B.Enum), field(1, type, B.Enum)], 3);
  }

  return (await EventImporterFIT.getFromArrayBuffer(new Uint8Array(encoder.close()).buffer,
    sharedOptions ?? new ActivityParsingOptions({ generateUnitStreams: false, streams: { includeTypes } }))).getFirstActivity();
}

describe('FIT native observations', () => {
  it('retains individually supplied observations, ties, zeros and invalid field presence', async () => {
    const full = await activity();
    const power = native(full, DataPower.type);
    const hr = native(full, DataHeartRate.type);
    expect(power.getSamples().map(({ time, value, validity, origin }) => ({ time, value, validity, origin }))).toEqual([
      { time: 0, value: 245, validity: 'valid', origin: 'recorded' },
      { time: 0, value: 0, validity: 'valid', origin: 'recorded' },
      { time: 1000, value: 200, validity: 'valid', origin: 'recorded' },
      { time: 1000, value: null, validity: 'invalid', origin: 'recorded' },
      { time: 3000, value: 300, validity: 'valid', origin: 'recorded' }
    ]);
    expect(power.getSamples().map(sample => sample.id)).toEqual([0, 2, 1, 3, 4]);
    expect(power.clone().getSamples()).toEqual(power.getSamples());
    expect(power.getNativeTimingEvidence()).toMatchObject({ timestampPrecisionMs: 1000, discontinuities: [{ start: 1000, end: 2000 }] });
    expect(power.getSamples()[0].evidence).toMatchObject({ sourceTime128: 64, sourceCounter: 100 });
    expect(native(full, DataAccumulatedPower.type).getSamples()[0].value).toBe(100);
    const latitude = native(full, DataLatitudeDegrees.type);
    expect(latitude.getSamples()[0].evidence).toMatchObject({ coordinateQuality: { horizontalAccuracy: 5 } });
    expect(latitude.getSamples()[0].value).toBe(100000000 * (180 / 2147483648));
    expect(latitude.getData()[0]).toBe(8.3819032);
    expect(latitude.getNativeTimingEvidence()?.coordinateAccuracy).toEqual([{ time: 0, value: 7 }]);
    expect(power.getNativeTimingEvidence()?.counterObservations).toEqual([{ time: 0, value: 101 }]);
    expect(power.getNativeTimingEvidence()?.compressedPowerCounters).toEqual([{ time: 0, value: 4242 }]);
    const cadence = native(full, DataCadence.type);
    expect(cadence.getSamples().map(({ time, value }) => [time, value])).toEqual([[3000, 80.5]]);
    expect(cadence.getData()[3]).toBe(80.5);
    expect(cadence.getNativeTimingEvidence()?.fractionalCadence).toEqual([{ time: 3000, value: 0.5 }]);
    const powerOnly = native(await activity([DataPower.type]), DataPower.type);
    expect(powerOnly.getSamples()).toEqual(power.getSamples());
    expect(powerOnly.getNativeTimingEvidence()).toEqual(power.getNativeTimingEvidence());
    expect(hr.getSamples().map(sample => [sample.time, sample.value])).toEqual([[0, 120], [2000, 130]]);
    expect(power.getData()).toEqual([0, null, null, 300, null, null]);
    expect(full.generateTimeStream().getData()).toEqual([0, null, 2, 3, null, null]);
    expect(Object.isFrozen(power.getData())).toBe(true);
    const hrOnly = await activity([DataHeartRate.type]);
    expect(native(hrOnly, DataHeartRate.type).getSamples()).toEqual(hr.getSamples());
    expect(hrOnly.getStreamData(DataHeartRate.type)).toEqual(hr.getData());
    const selected = await activity([DataPower.type, DataHeartRate.type]);

    for (const stream of [power, hr]) {
      const corresponding = native(selected, stream.type);
      expect(corresponding.getSamples()).toEqual(stream.getSamples());
      expect(corresponding.getNativeTimingEvidence()).toEqual(stream.getNativeTimingEvidence());
      expect(corresponding.getData()).toEqual(stream.getData());
    }
  });
});

function developerRecords(): ArrayBuffer {
  const start = FitEncoder.toFitTimestamp(new Date('2026-01-01T10:00:00Z'));
  const header = new FitEncoder();
  header.writeMessage(0, [field(0, 4, B.Enum), field(1, 1, B.Uint16), field(4, start, B.Uint32)]);
  const name = FitEncoder.string('Power');

  for (const index of [0, 1]) {
    header.writeMessage(206, [field(0, index), field(1, 5), field(2, B.Uint16),
      { number: 3, baseType: B.String, size: name.length, value: name }], 3);
  }

  const groundName = FitEncoder.string('Ground Time');

  for (const index of [2, 3]) {
    header.writeMessage(206, [field(0, index), field(1, 6), field(2, B.Uint16),
      { number: 3, baseType: B.String, size: groundName.length, value: groundName }], 3);
  }

  const descriptorRedefinition = new FitEncoder();
  descriptorRedefinition.writeMessage(206, [field(0, 0), field(1, 5), field(2, B.Uint16)], 3);
  const summary = new FitEncoder();
  summary.writeMessage(18, [field(254, 0, B.Uint16), field(253, start + 3, B.Uint32), field(2, start, B.Uint32),
    field(5, 2, B.Enum), field(7, 3000, B.Uint32), field(8, 3000, B.Uint32)], 2);

  const data = (encoder: FitEncoder) => {
    const bytes = encoder.close();

    return [...bytes.subarray(bytes[0], -2)];
  };

  const record = (index: number, second: number, power: number) => [
    0x61, 0, 0, 20, 0, 1, 253, 4, B.Uint32, 1, 5, 2, index,
    1, ...[0, 8, 16, 24].map(shift => ((start + second) >>> shift) & 255), power & 255, power >>> 8
  ];

  const pair = (second: number, number: number, firstIndex: number, secondIndex: number, first: number, secondValue: number, third?: number) => [
    0x61, 0, 0, 20, 0, 1, 253, 4, B.Uint32, 2, number, 2, firstIndex, number, third === undefined ? 2 : 4, secondIndex,
    1, ...[0, 8, 16, 24].map(shift => ((start + second) >>> shift) & 255), first & 255, first >>> 8,
    secondValue & 255, secondValue >>> 8, ...(third === undefined ? [] : [third & 255, third >>> 8])
  ];

  const messages = [...data(header), ...pair(0, 5, 0, 1, 240, 230), ...record(0, 0, 250), ...record(1, 0, 200),
    ...data(descriptorRedefinition), ...record(0, 0, 65535), ...record(1, 1, 65535), ...record(1, 2, 220), ...pair(2, 6, 2, 3, 250, 300, 310), ...data(summary)];

  const bytes = new Uint8Array(12 + messages.length + 2);
  const view = new DataView(bytes.buffer);
  bytes.set([12, 0x20, 1, 0]);
  view.setUint32(4, messages.length, true);
  bytes.set([0x2e, 0x46, 0x49, 0x54], 8);
  bytes.set(messages, 12);
  view.setUint16(bytes.length - 2, FitEncoder.calculateCRC(bytes.subarray(0, -2)), true);

  return bytes.buffer;
}

it('retains the active developer field identity and ignores unnamed redefinitions', async () => {
  const activity = (await EventImporterFIT.getFromArrayBuffer(developerRecords(),
    new ActivityParsingOptions({ generateUnitStreams: false }))).getFirstActivity();

  const power = native(activity, DataPower.type);
  expect(power.getSamples().map(({ time, value, validity, evidence }) => [
    time, value, validity, evidence?.sourceId ?? power.getNativeTimingEvidence()?.sourceId
  ])).toEqual([
    [0, 240, 'valid', 'fit:developer:0:5:Power'],
    [0, 230, 'valid', 'fit:developer:1:5:Power'],
    [0, 250, 'valid', 'fit:developer:0:5:Power'],
    [0, 200, 'valid', 'fit:developer:1:5:Power'],
    [1000, null, 'invalid', 'fit:developer:1:5:Power'],
    [2000, 220, 'valid', 'fit:developer:1:5:Power']
  ]);
  expect(power.getData()).toEqual([200, null, 220, null]);
  const ground = native(activity, DataGroundTime.type);
  expect(ground.getSamples().map(({ time, value }) => [time, value])).toEqual([[2000, 250]]);
});

function framed(messages: number[]): ArrayBuffer {
  const bytes = new Uint8Array(12 + messages.length + 2);
  const view = new DataView(bytes.buffer);
  bytes.set([12, 0x20, 1, 0]);
  view.setUint32(4, messages.length, true);
  bytes.set([0x2e, 0x46, 0x49, 0x54], 8);
  bytes.set(messages, 12);
  view.setUint16(bytes.length - 2, FitEncoder.calculateCRC(bytes.subarray(0, -2)), true);

  return bytes.buffer;
}

function payload(encoder: FitEncoder): number[] {
  const bytes = encoder.close();

  return [...bytes.subarray(bytes[0], -2)];
}

const start = FitEncoder.toFitTimestamp(new Date('2026-01-01T10:00:00Z'));

const summary = (encoder: FitEncoder, seconds = 3) => encoder.writeMessage(18, [field(254, 0, B.Uint16),
  field(253, start + seconds, B.Uint32), field(2, start, B.Uint32), field(5, 2, B.Enum),
  field(7, seconds * 1000, B.Uint32), field(8, seconds * 1000, B.Uint32)], 2);

async function importActivity(bytes: ArrayBuffer, includeTypes?: string[]) {
  return (await EventImporterFIT.getFromArrayBuffer(bytes,
    new ActivityParsingOptions({ generateUnitStreams: false, streams: { includeTypes } }))).getFirstActivity();
}

function aliasRecord(names: string[], developerValues: number[][], watts?: number, following: number[] = []): ArrayBuffer {
  const header = new FitEncoder();
  header.writeMessage(0, [field(0, 4, B.Enum), field(1, 1, B.Uint16), field(4, start, B.Uint32)]);
  names.forEach((name, index) => {
    const encoded = FitEncoder.string(name);
    header.writeMessage(206, [field(0, index), field(1, 5), field(2, B.Uint16),
      { number: 3, baseType: B.String, size: encoded.length, value: encoded }], 3);
  });
  const tail = new FitEncoder();
  summary(tail);
  const uint16 = (value: number) => [value & 255, value >>> 8];

  const record = [0x61, 0, 0, 20, 0, watts === undefined ? 1 : 2, 253, 4, B.Uint32,
    ...(watts === undefined ? [] : [7, 2, B.Uint16]), developerValues.length,
    ...developerValues.flatMap((values, index) => [5, values.length * 2, index]),
    1, ...[0, 8, 16, 24].map(shift => (start >>> shift) & 255),
    ...(watts === undefined ? [] : uint16(watts)), ...developerValues.flatMap(values => values.flatMap(uint16))];

  return framed([...payload(header), ...record, ...following, ...payload(tail)]);
}

it.each([
  { names: ['Power', 'Power'], values: [[210], [220, 230]], expected: [210] },
  { names: ['Power', 'Power'], values: [[220, 230], [210]], expected: [210] },
  { names: ['Power', 'Power', 'RP_Power'], values: [[65535], [65535], [240]], expected: [240] },
  { names: ['power'], values: [[210]], watts: 200, expected: [200, 210] },
  { names: ['time128'], values: [[1]], watts: 200, expected: [200] },
  { names: ['time128'], values: [[400]], watts: 200, expected: [200] }
])('preserves recovered power values and genuine timing ($names, $values)', async ({ names, values, watts, expected }) => {
  for (const selection of [undefined, [DataPower.type]]) {
    const result = await importActivity(aliasRecord(names, values, watts), selection);
    const stream = native(result, DataPower.type);
    expect(stream.getSamples().map(sample => sample.value)).toEqual(expected);
    expect(stream.getSamples().every(sample => sample.evidence?.sourceTime128 === undefined)).toBe(true);

    if (names.includes('RP_Power')) {
      const evidence = ActivityUtilities.getImportedSourceEvidence(result, DataPower.type)!;
      expect(evidence.samples.map(sample => [sample.value, sample.validity])).toEqual([[null, 'invalid'], [null, 'invalid']]);
    }

    if (names.includes('power')) expect(stream.getSamples().map(sample => sample.evidence?.sourceId ?? stream.getNativeTimingEvidence()?.sourceId))
      .toEqual(['fit:record:power', 'fit:developer:0:5:power']);
  }
});

it('does not associate complementary cadence across explicit devices', async () => {
  const encoder = new FitEncoder();
  encoder.writeMessage(20, [field(253, start, B.Uint32), field(4, 80), field(62, 1)], 1);
  encoder.writeMessage(20, [field(253, start, B.Uint32), field(53, 64), field(62, 2)], 1);
  summary(encoder);

  for (const selection of [undefined, [DataCadence.type]]) {
    const result = await importActivity(new Uint8Array(encoder.close()).buffer, selection);
    const cadence = native(result, DataCadence.type);
    expect(cadence.getSamples().map(sample => sample.value)).toEqual([80]);
    expect(cadence.getData()[0]).toBe(80);
    expect(cadence.getNativeTimingEvidence()?.fractionalCadence).toEqual([{ time: 0, value: 0.5, sensorId: '2' }]);
  }
});

it.each([[0x41], [0x41, 0, 3, 20, 0, 0], [1, 0]])('retains accepted prefix evidence with a malformed tail %j', async (...tail) => {
  const encoder = new FitEncoder();
  encoder.writeMessage(20, [field(253, start, B.Uint32), field(7, 200, B.Uint16)], 1);
  encoder.writeMessage(20, [field(253, start + 1, B.Uint32), field(7, 65535, B.Uint16)], 1);
  summary(encoder);
  const result = await importActivity(framed([...payload(encoder), ...tail.flat()]), [DataPower.type]);
  expect(native(result, DataPower.type).getSamples().map(sample => sample.validity)).toEqual(['valid', 'invalid']);
});

it('retains independent counters and invalid-only source fields without manufacturing streams', async () => {
  const encoder = new FitEncoder();
  encoder.writeMessage(20, [field(253, start, B.Uint32), field(3, 120), field(28, 4242, B.Uint16), field(7, 65535, B.Uint16)], 1);
  encoder.writeMessage(20, [field(253, start + 1, B.Uint32), field(3, 130)], 1);
  summary(encoder);

  for (const selection of [undefined, [DataHeartRate.type], [DataPower.type]]) {
    const result = await importActivity(new Uint8Array(encoder.close()).buffer, selection);
    expect(result.hasStreamData(DataPower.type)).toBe(false);
    expect(result.hasStreamData(DataAccumulatedPower.type)).toBe(false);
    const counter = ActivityUtilities.getImportedSourceEvidence(result, DataAccumulatedPower.type)!;
    expect(counter.timing?.compressedPowerCounters).toEqual([{ time: 0, value: 4242 }]);
    expect(Object.isFrozen(counter)).toBe(true);
    expect(Object.isFrozen(counter.timing?.compressedPowerCounters)).toBe(true);

    if (!selection || selection.includes(DataPower.type)) {
      const power = ActivityUtilities.getImportedSourceEvidence(result, DataPower.type)!;
      expect(power.samples).toMatchObject([{ time: 0, value: null, validity: 'invalid' }]);
      expect(Object.isFrozen(power.samples)).toBe(true);
    }
  }
});

it.each([[255], [160, 255], [255, 160], [0], [160, 0]])('keeps classified HR boundaries independent of display occupancy %j', async (...readings) => {
  for (const withPower of [false, true]) {
    const encoder = new FitEncoder();
    encoder.writeMessage(20, [field(253, start, B.Uint32), field(3, 160), ...(withPower ? [field(7, 200, B.Uint16)] : [])], 1);

    for (const reading of readings.flat()) encoder.writeMessage(20, [field(253, start + 120, B.Uint32), field(3, reading)], 1);
    encoder.writeMessage(20, [field(253, start + 240, B.Uint32), field(3, 160)], 1);
    summary(encoder, 240);

    for (const selection of [undefined, [DataHeartRate.type]]) {
      const result = await importActivity(new Uint8Array(encoder.close()).buffer, selection);

      for (let repeat = 0; repeat < 2; repeat++) {
        expect(heartRateScoringSamples(heartRateRecording(result)!).find(sample => sample.duration === 120)?.hr).toBeNaN();
        ActivityUtilities.addMissingDataToStreams(result);
      }
    }
  }
});

it('retains all independently supplied invalid aliases even when no power recording exists', async () => {
  for (const selection of [undefined, [DataPower.type], [DataPower.type, DataHeartRate.type]]) {
    const result = await importActivity(aliasRecord(['power', 'Power', 'RP_Power'], [[65535], [65535], [65535]]), selection);

    expect(result.hasStreamData(DataPower.type)).toBe(false);
    const source = ActivityUtilities.getImportedSourceEvidence(result, DataPower.type)!;
    expect(source.samples.map(sample => [sample.value, sample.validity, sample.evidence?.sourceId ?? source.timing?.sourceId])).toEqual([
      [null, 'invalid', 'fit:developer:0:5:power'], [null, 'invalid', 'fit:developer:1:5:Power'], [null, 'invalid', 'fit:developer:2:5:RP_Power']
    ]);
  }
});

it('associates a standalone fraction with the unique compatible sensor among same-time cadence values', async () => {
  const encoder = new FitEncoder();
  encoder.writeMessage(20, [field(253, start, B.Uint32), field(4, 80), field(62, 1)], 1);
  encoder.writeMessage(20, [field(253, start, B.Uint32), field(4, 90), field(62, 2)], 1);
  encoder.writeMessage(20, [field(253, start, B.Uint32), field(53, 64), field(62, 2)], 1);
  summary(encoder);

  const result = await importActivity(new Uint8Array(encoder.close()).buffer, [DataCadence.type]);
  expect(native(result, DataCadence.type).getSamples().map(sample => [sample.value, sample.evidence?.sensorId])).toEqual([[80, '1'], [90.5, '2']]);
});

function writeDescriptor(encoder: FitEncoder, name: string, type = B.Uint16, index = 0) {
  const encoded = FitEncoder.string(name);
  encoder.writeMessage(206, [field(0, index), field(1, 5), field(2, type),
    { number: 3, baseType: B.String, size: encoded.length, value: encoded }], 3);
}

const encodedTime = (second: number) => [0, 8, 16, 24].map(shift => ((start + second) >>> shift) & 255);

it.each([false, true])('preserves sources across alternating native and developer records (developer first %s)', async developerFirst => {
  const header = new FitEncoder();
  writeDescriptor(header, 'power');
  const tail = new FitEncoder();
  summary(tail);

  const nativeRecord = (second: number) => {
    const encoder = new FitEncoder();
    encoder.writeMessage(20, [field(253, start + second, B.Uint32), field(7, 200, B.Uint16)], 1);

    return payload(encoder);
  };

  const developerRecord = (second: number) => [0x61, 0, 0, 20, 0, 1, 253, 4, B.Uint32, 1, 5, 2, 0, 1, ...encodedTime(second), 210, 0];

  const messages = developerFirst ? [...developerRecord(0), ...nativeRecord(1), ...developerRecord(2)] :
    [...nativeRecord(0), ...developerRecord(1), ...nativeRecord(2)];

  const bytes = framed([...payload(header), ...messages, ...payload(tail)]);

  const expectedSources = developerFirst ? ['fit:developer:0:5:power', 'fit:record:power', 'fit:developer:0:5:power'] :
    ['fit:record:power', 'fit:developer:0:5:power', 'fit:record:power'];

  let original: ReturnType<typeof native> | undefined;

  for (const selection of [undefined, [DataPower.type], [DataPower.type, DataHeartRate.type]]) {
    const stream = native(await importActivity(bytes, selection), DataPower.type);
    expect(stream.getSamples().map(sample => sample.evidence?.sourceId ?? stream.getNativeTimingEvidence()?.sourceId)).toEqual(expectedSources);

    if (original) {
      expect(stream.getSamples()).toEqual(original.getSamples());
      expect(stream.getNativeTimingEvidence()).toEqual(original.getNativeTimingEvidence());
      expect(stream.getData()).toEqual(original.getData());
    } else original = stream;
  }
});

function poolTail(laps: number, lapAverage = false, lengthCadence?: number) {
  const tail = new FitEncoder();

  for (let lap = 0; lap < laps; lap++) {
    const from = start + lap * 60;
    tail.writeMessage(101, [field(254, lap, B.Uint16), field(253, from + 40, B.Uint32), field(2, from, B.Uint32),
      field(3, 40000, B.Uint32), field(4, 40000, B.Uint32), field(6, 1000, B.Uint16), ...(lengthCadence === undefined ? [] : [field(9, lengthCadence)]), field(12, 1, B.Enum)], 4);
    tail.writeMessage(19, [field(254, lap, B.Uint16), field(253, from + 60, B.Uint32), field(2, from, B.Uint32),
      field(7, 60000, B.Uint32), field(8, 60000, B.Uint32), field(9, 2500, B.Uint32), field(32, 1, B.Uint16),
      field(35, lap, B.Uint16), ...(lapAverage ? [field(15, 100)] : [])], 3);
  }

  tail.writeMessage(18, [field(254, 0, B.Uint16), field(253, start + laps * 60, B.Uint32), field(2, start, B.Uint32),
    field(5, 5, B.Enum), field(6, 17, B.Enum), field(7, laps * 60000, B.Uint32), field(8, laps * 60000, B.Uint32), field(26, laps, B.Uint16)], 2);

  return tail;
}

it.each([false, true])('keeps recovered scalar HR ahead of pool estimates (lap average %s)', async lapAverage => {
  const header = new FitEncoder();
  writeDescriptor(header, 'heart_rate', B.Uint8);
  const tail = poolTail(2, lapAverage);

  const mixedRecord = [0x61, 0, 0, 20, 0, 2, 253, 4, B.Uint32, 3, 1, B.Uint8, 1, 5, 2, 0,
    1, ...encodedTime(5), 130, 140, 150];

  const bytes = framed([...payload(header), ...mixedRecord, ...payload(tail)]);

  for (const selection of [undefined, [DataHeartRate.type], [DataHeartRate.type, 'Speed']]) {
    const stream = native(await importActivity(bytes, selection), DataHeartRate.type);
    expect(stream.getSamples().map(sample => [sample.time, sample.value, sample.origin])).toEqual([[5000, 130, 'recorded']]);
    expect(stream.getData(true, true)).toEqual([130]);
  }
});

function rawDeveloperRecord(second: number, nativeFields: ReturnType<typeof field>[], developerFields: { index: number; bytes: number[] }[]): number[] {
  const encoded = (entry: ReturnType<typeof field>) => Array.from({ length: entry.size }, (_, offset) => (entry.value >>> (8 * offset)) & 255);

  return [0x61, 0, 0, 20, 0, nativeFields.length + 1, 253, 4, B.Uint32,
    ...nativeFields.flatMap(entry => [entry.number, entry.size, entry.baseType]), developerFields.length,
    ...developerFields.flatMap(entry => [5, entry.bytes.length, entry.index]), 1, ...encodedTime(second),
    ...nativeFields.flatMap(encoded), ...developerFields.flatMap(entry => entry.bytes)];
}

it.each([
  { name: 'cadence', number: 4, type: B.Uint8, recorded: 80, raw: 80, sentinel: 255, array: [90, 100], output: DataStrokeRate.type },
  { name: 'speed', number: 6, type: B.Uint16, recorded: 2, raw: 2000, sentinel: 65535, array: [184, 11, 160, 15], output: DataSpeed.type }
])('preserves single-lap $name precedence through wire omissions, sentinels and unsupported arrays', async sensor => {
  const header = new FitEncoder();
  writeDescriptor(header, sensor.name, sensor.type);
  const tail = payload(poolTail(1, false, 45));

  const bytesFor = (nativeValue?: number, withArray = false) => framed([...payload(header),
    ...rawDeveloperRecord(5, nativeValue === undefined ? [] : [field(sensor.number, nativeValue, sensor.type)],
      withArray ? [{ index: 0, bytes: sensor.array }] : []), ...tail]);

  for (const selection of [undefined, [sensor.output], [sensor.output, DataHeartRate.type]]) {
    const scalar = await importActivity(bytesFor(sensor.raw), selection);
    const generated = await importActivity(bytesFor(), selection);
    const collision = await importActivity(bytesFor(sensor.raw, true), selection);
    const sentinel = await importActivity(bytesFor(sensor.sentinel, true), selection);
    const unsupported = await importActivity(bytesFor(undefined, true), selection);
    const stream = native(collision, sensor.output);

    expect(stream.getSamples().map(sample => [sample.value, sample.origin])).toEqual([[sensor.recorded, 'recorded']]);
    expect(stream.getData()[5]).toBe(sensor.recorded);
    expect(stream.getSamples()).toEqual(native(scalar, sensor.output).getSamples());
    expect(collision.getAllStreams().map(item => item.type)).toEqual(scalar.getAllStreams().map(item => item.type));
    expect(native(sentinel, sensor.output).getSamples().filter(sample => sample.origin === 'recorded')).toMatchObject([{ value: null, validity: 'invalid' }]);
    expect(native(unsupported, sensor.output).getSamples().every(sample => sample.origin === 'calculated')).toBe(true);
    expect(sentinel.getStreamData(sensor.output)).toEqual(generated.getStreamData(sensor.output));
    expect(unsupported.getStreamData(sensor.output)).toEqual(generated.getStreamData(sensor.output));
  }
});

it.each(['omitted', 'sentinel', 'array'])('retains independently supplied counterpart evidence with primary %s', async mode => {
  const header = new FitEncoder();
  writeDescriptor(header, 'power', B.Uint16, 0);
  writeDescriptor(header, 'position_lat', B.Sint32, 1);
  writeDescriptor(header, 'position_long', B.Sint32, 2);
  const nativeFields = [field(3, 120), field(29, 100, B.Uint32), field(28, 4242, B.Uint16), field(31, 7)];

  if (mode === 'sentinel') nativeFields.push(field(7, 65535, B.Uint16), field(0, 2147483647, B.Sint32), field(1, 2147483647, B.Sint32));
  const arrayFields = mode === 'array' ? [{ index: 0, bytes: [1, 0, 2, 0] }, { index: 1, bytes: Array(8).fill(1) }, { index: 2, bytes: Array(8).fill(2) }] : [];
  const tail = new FitEncoder();
  summary(tail);
  const bytes = framed([...payload(header), ...rawDeveloperRecord(0, nativeFields, arrayFields), ...payload(tail)]);
  const full = await importActivity(bytes);

  for (const type of [DataPower.type, DataLatitudeDegrees.type, DataLongitudeDegrees.type]) {
    expect(full.hasStreamData(type)).toBe(false);
    const reference = ActivityUtilities.getImportedSourceEvidence(full, type)!;
    expect(reference).toBeDefined();

    if (mode === 'sentinel') {
      expect(reference.samples).toMatchObject([{ value: null, validity: 'invalid', evidence: type === DataPower.type ? { sourceCounter: 100 } : { coordinateQuality: { horizontalAccuracy: 7 } } }]);
    } else {
      expect(reference.samples).toEqual([]);
      expect(type === DataPower.type ? reference.timing?.counterObservations : reference.timing?.coordinateAccuracy).toEqual([{ time: 0, value: type === DataPower.type ? 100 : 7 }]);
    }

    for (const selection of [[type], [DataHeartRate.type, type]]) {
      const chosen = await importActivity(bytes, selection);
      expect(chosen.hasStreamData(type)).toBe(false);
      expect(ActivityUtilities.getImportedSourceEvidence(chosen, type)).toEqual(reference);
      expect(ActivityUtilities.getImportedSourceEvidence(chosen, DataAccumulatedPower.type)?.timing?.compressedPowerCounters).toEqual([{ time: 0, value: 4242 }]);
    }
  }
});

it.each([['power', 'Power', 'RP_Power'], ['RP_Power', 'Power', 'power']])('orders invalid aliases by original tied record and field positions (%s, %s, %s)', async (...names) => {
  const second = new FitEncoder();
  second.writeMessage(20, [field(253, start, B.Uint32), field(7, 65535, B.Uint16)], 1);
  const bytes = aliasRecord(names, [[65535], [65535], [65535]], undefined, payload(second));

  for (const selection of [undefined, [DataPower.type], [DataPower.type, DataHeartRate.type]]) {
    const result = await importActivity(bytes, selection);
    const source = ActivityUtilities.getImportedSourceEvidence(result, DataPower.type)!;
    expect(result.hasStreamData(DataPower.type)).toBe(false);
    expect(source.samples.map(sample => [sample.id, sample.time, sample.evidence?.sourceId ?? source.timing?.sourceId])).toEqual([
      ...names.map((name, index) => [index, 0, `fit:developer:${index}:5:${name}`]), [3, 0, 'fit:record:power']
    ]);
  }
});

it.each([false, true])('associates a recovered cadence owner with its separate fraction (pool=%s)', async pool => {
  const header = new FitEncoder();
  writeDescriptor(header, 'cadence', B.Uint8);
  const fraction = new FitEncoder();
  fraction.writeMessage(20, [field(253, start + 5, B.Uint32), field(53, 64)], 1);
  const tail = pool ? poolTail(1, false, 45) : new FitEncoder();

  if (!pool) summary(tail, 10);
  const bytes = framed([...payload(header), ...rawDeveloperRecord(5, [field(4, 80)], [{ index: 0, bytes: [90, 100] }]), ...payload(fraction), ...payload(tail)]);
  const type = pool ? DataStrokeRate.type : DataCadence.type;

  for (const selection of [undefined, [type]]) {
    const stream = native(await importActivity(bytes, selection), type);
    expect(stream.getSamples().map(sample => [sample.value, sample.origin])).toEqual([[80.5, 'recorded']]);
    expect(stream.getData()[5]).toBe(80.5);
    expect(stream.getNativeTimingEvidence()?.fractionalCadence).toEqual([{ time: 5000, value: 0.5 }]);
  }
});

it('retains the wire order of suppressed aliases with an authoritative power stream', async () => {
  const bytes = aliasRecord(['RP_Power', 'Power'], [[250], [210]], 200);

  for (const selection of [undefined, [DataPower.type]]) {
    const result = await importActivity(bytes, selection);
    const power = native(result, DataPower.type);
    const detached = ActivityUtilities.getImportedSourceEvidence(result, DataPower.type)!;

    expect(power.getSamples().map(sample => sample.value)).toEqual([200]);
    expect(detached.samples.map(sample => [sample.id, sample.value, sample.evidence?.sourceId ?? detached.timing?.sourceId])).toEqual([
      [0, 250, 'fit:developer:0:5:RP_Power'], [1, 210, 'fit:developer:1:5:Power']
    ]);
  }
});


it('captures FIT selection before the asynchronous parser boundary', async () => {
  const options = new ActivityParsingOptions({ generateUnitStreams: false, streams: { includeTypes: [DataPower.type] } });
  const power = activity(undefined, options);
  options.streams.includeTypes = [DataHeartRate.type];
  const heart = activity(undefined, options);
  options.streams.includeTypes = ['not-a-stream'];
  const invalid = expect(activity(undefined, options)).rejects.toThrow('Unknown stream includeTypes');
  options.streams.includeTypes = [DataPower.type];

  const [powerOnly, heartOnly] = await Promise.all([power, heart]);
  await invalid;
  expect(powerOnly.getAllStreams().map(stream => stream.type)).toEqual([DataPower.type]);
  expect(heartOnly.getAllStreams().map(stream => stream.type)).toEqual([DataHeartRate.type]);
});


it.each([undefined, [DataDistance.type]])('preserves actual FIT calculated pool distance projection through native JSON and aligned transfer (%p)', async selection => {
  const header = new FitEncoder();
  header.writeMessage(0, [field(0, 4, B.Enum), field(1, 1, B.Uint16), field(4, start, B.Uint32)]);
  const source = await importActivity(framed([...payload(header), ...payload(poolTail(2))]), selection);
  const stream = native(source, DataDistance.type);
  const values = stream.getUnfilteredData();
  expect(values.filter(Number.isFinite)).toHaveLength(82);
  expect(values.slice(0, 5)).toEqual([0, 0.625, 1.25, 1.875, 2.5]);
  const restored = EventImporterJSON.getStreamFromJSON(JSON.parse(JSON.stringify(stream.toJSON({ format: 'native' }))));
  expect(restored.getData()).toEqual(stream.getData());
  const target = new Activity(new Date(+source.startDate), new Date(+source.endDate + 1000), source.type, new Creator('Synthetic'));
  target.transferStreamsFrom(source, { alignment: { offsetMs: 1000 } });
  const shifted = native(target, DataDistance.type);
  expect(shifted.getUnfilteredData().slice(1)).toEqual(values);
});

it.each([undefined, [DataDistance.type]])('retains the partial pool display projection through native reopen and aligned transfer (%p)', async selection => {
  const header = new FitEncoder();
  header.writeMessage(0, [field(0, 4, B.Enum), field(1, 1, B.Uint16), field(4, start, B.Uint32)]);
  const source = await importActivity(framed([...payload(header), ...payload(poolTail(1))]), selection);
  const origin = +source.startDate;
  ActivityUtilities.cropTime(source, new Date(origin + 10000), new Date(origin + 30000));
  const display = source.getStreamData(DataDistance.type);
  expect(display).toHaveLength(21);
  expect(display.every(Number.isFinite)).toBe(true);
  expect(native(source, DataDistance.type).getSamples()).toEqual([]);
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(source.toJSON())));
  expect(reopened.getStreamData(DataDistance.type)).toEqual(display);
  expect(native(reopened, DataDistance.type).getSamples()).toEqual([]);

  const noOp = reopened.clone!();
  noOp.transferStreamsFrom!(reopened);
  expect(noOp.getStreamData(DataDistance.type)).toEqual(display);
  const target = new Activity(new Date(+reopened.startDate), new Date(+reopened.endDate + 1000), source.type, new Creator('Synthetic'));
  target.transferStreamsFrom(reopened, { alignment: { offsetMs: 1000 } });
  expect(target.getStreamData(DataDistance.type).slice(1)).toEqual(display);
  expect(native(target, DataDistance.type).getSamples()).toEqual([]);
});
