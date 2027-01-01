import FitFileParser from 'fit-file-parser';
import { FitBaseType as B, FitEncoder, type FitEncoderField } from 'fit-file-parser/encoder';
import { ActivityParsingOptions, ActivityTypes, ActivityUtilities, DataAltitude, DataGNSSDistance, DataGNSSDistanceMiles, DataGrade, DataGradeSmooth, DataGradeAdjustedPace,
  DataGradeAdjustedSpeed, DataHeartRate, DataIBI, DataLatitudeDegrees, DataLongitudeDegrees, DataPower, DataSpeed, DataDistance, DataSpeedKilometersPerHour, SportsLib,
  Stream, type ActivityInterface, type FITChartLeg } from '../../../../index';
import { Activity } from '../../../../activities/activity';
import { Creator } from '../../../../creators/creator';
import { activityEventToNativeJSON } from '../../../../activities/activity-metadata';
import { activeRecordingSegments } from '../../../../activities/active-recording-timeline';
import { recordingRowBounds, setRecordingTimeline } from '../../../../activities/activity-recording-timeline';
import { serializeDiveSourceRecords } from '../../../../activities/dive-source-records';
import { isInternalStream, isNativeStream, isRawIBI, recordedGrid } from '../../../../streams/stream-views';
import type { NativeTimingEvidence } from '../../../../streams/native-stream';
import { IBIStream } from '../../../../streams/ibi-stream';
import { createFITChartRecording } from './fit-chart-recording';
import { prepareImportedChartStreams } from '../../../utilities/activity.utilities';
import { EventUtilities } from '../../../utilities/event.utilities';
import * as movement from '../../../utilities/native-movement';
import { getStreamSelectionFromOptions, pruneActivityStreamsBySelection } from '../../../../streams/stream.selection';

const startDate = new Date(Date.UTC(2026, 0, 1));
const start = FitEncoder.toFitTimestamp(startDate);

const field = (number: number, value: number, baseType = B.Uint8): FitEncoderField => ({
  number, value, baseType, size: [B.Uint32, B.Uint32z, B.Sint32].includes(baseType) ? 4 : baseType === B.Uint16 ? 2 : 1
});

const time = (number: number, second: number) => field(number, start + second, B.Uint32);
const encoded = (encoder: FitEncoder) => new Uint8Array(encoder.close()).buffer;
const file = (type = 4) => new FitEncoder().writeMessage(0, [field(0, type, B.Enum), field(1, 1, B.Uint16), time(4, 0)]);

const session = (encoder: FitEncoder, index: number, begin: number, end: number, sport = 1, subSport = 0, extra: FitEncoderField[] = []) =>
  encoder.writeMessage(18, [field(254, index, B.Uint16), time(253, end), time(2, begin), field(5, sport, B.Enum), field(6, subSport, B.Enum),
    field(7, (end - begin) * 1000, B.Uint32), field(8, (end - begin) * 1000, B.Uint32), ...extra], 2);

const lap = (encoder: FitEncoder, index: number, begin: number, end: number, extra: FitEncoderField[] = []) =>
  encoder.writeMessage(19, [field(254, index, B.Uint16), time(253, end), time(2, begin), field(7, (end - begin) * 1000, B.Uint32),
    field(8, (end - begin) * 1000, B.Uint32), ...extra], 3);

const timer = (encoder: FitEncoder, second: number, type: number) =>
  encoder.writeMessage(21, [time(253, second), field(0, 0, B.Enum), field(1, type, B.Enum)], 4);

const options = (types?: string[], unitStreams = false, deviceInfoMode: 'raw' | 'changes' = 'changes') =>
  new ActivityParsingOptions({ streams: { includeTypes: types }, generateUnitStreams: unitStreams, deviceInfoMode });

function sensorFile(multisport = false, missingLongitude = false): ArrayBuffer {
  const encoder = file();
  const seconds = [0, 1, 3, 4, 8, 9, 12];

  for (const second of seconds) {
    const fields = [time(253, second), field(7, second === 0 ? 0 : second === 4 ? 65535 : 180, B.Uint16)];

    if ([0, 4, 8, 12].includes(second)) fields.push(field(3, 120 + second), field(2, 3000 + second * 5, B.Uint16));

    if ([0, 3, 8, 12].includes(second)) {
      fields.push(field(0, 100000000 + second * 1000, B.Sint32));

      if (!missingLongitude && second !== 3) fields.push(field(1, 200000000 + second * 1000, B.Sint32));
    }

    encoder.writeMessage(20, fields, 1);
  }

  encoder.writeMessage(20, [time(253, 0), field(3, 123)], 1);
  timer(encoder, 0, 0);
  timer(encoder, 5, 1);
  timer(encoder, 8, 0);
  timer(encoder, 12, 1);

  for (const second of [0, 1, 2]) encoder.writeMessage(23, [time(253, second), field(0, 0), field(2, 1, B.Uint16), field(4, 1836, B.Uint16), field(25, 5, B.Enum)], 5);
  encoder.writeMessage(78, [{ number: 0, size: 6, baseType: B.Uint16, value: new Uint8Array([0x20, 0x03, 0x84, 0x03, 0xe8, 0x03]) }], 6);
  lap(encoder, 0, 0, 4);
  lap(encoder, 1, 4, 12);
  session(encoder, 0, 0, 12, 1, 0, [field(25, 0, B.Uint16), field(26, 2, B.Uint16)]);

  if (multisport) {
    for (const second of [12, 13, 16, 20]) encoder.writeMessage(20, [time(253, second), field(3, 155), field(7, 210, B.Uint16)], 1);
    lap(encoder, 2, 12, 20);
    session(encoder, 1, 12, 20, 2, 0, [field(25, 2, B.Uint16), field(26, 1, B.Uint16)]);
  }

  return encoded(encoder);
}

function terrainFile(): ArrayBuffer {
  const encoder = file();

  for (const second of [0, 1, 2, 3, 4, 6, 7, 9, 12, 16, 20]) {
    encoder.writeMessage(20, [time(253, second), field(5, second * 1000, B.Uint32), field(2, 3000 + second * 5, B.Uint16),
      field(6, second === 7 ? 0 : 3000, B.Uint16)], 1);
  }

  session(encoder, 0, 0, 20);

  return encoded(encoder);
}

type MovementCase = 'counter' | 'paused' | 'GPS gap' | 'no speed' | 'no distance' | 'single distance' | 'defective';

function movementFile(...legs: MovementCase[]): ArrayBuffer {
  const encoder = file();

  legs.forEach((kind, index) => {
    const begin = index * 31, end = begin + 30;

    for (let second = 0; second <= 30; second++) {
      const fields = [time(253, begin + second), field(2, 3400 + second, B.Uint16)];

      // Three metres per second east along the equator. The defective counter
      // jumps to the final distance at the first step, then stays there.
      if (kind !== 'GPS gap' || second < 11 || second > 13) {
        const longitude = Math.round(second * 3 * 2147483648 / (6378137 * Math.PI));
        fields.push(field(0, 0, B.Sint32), field(1, longitude, B.Sint32));
      }

      if (kind !== 'no distance' && (kind !== 'single distance' || second === 0))
        fields.push(field(5, kind === 'defective' && second > 0 ? 9000 : second * 300, B.Uint32));

      if (kind !== 'no speed') fields.push(field(6, 3000, B.Uint16));
      encoder.writeMessage(20, fields, 1);
    }

    timer(encoder, begin, 0);

    if (kind === 'paused') {
      timer(encoder, begin + 10, 1);
      timer(encoder, begin + 15, 0);
    }

    timer(encoder, end, 1);
    lap(encoder, index, begin, end);
    session(encoder, index, begin, end, index ? 2 : 1, 0, [field(25, index, B.Uint16), field(26, 1, B.Uint16)]);
  });

  return encoded(encoder);
}

function writePoolLengths(encoder: FitEncoder, includeSpeed = true) {
  for (const index of [0, 1]) {
    const speed = includeSpeed ? [field(6, 2500, B.Uint16)] : [];
    encoder.writeMessage(101, [field(254, index, B.Uint16), time(253, (index + 1) * 10), time(2, index * 10),
      field(3, 10000, B.Uint32), field(4, 10000, B.Uint32), field(5, 10, B.Uint16), ...speed, field(12, 1, B.Enum)], 1);
  }
}

function poolFile(): ArrayBuffer {
  const encoder = file();
  writePoolLengths(encoder);
  lap(encoder, 0, 0, 20, [field(9, 5000, B.Uint32), field(32, 2, B.Uint16), field(35, 0, B.Uint16)]);
  session(encoder, 0, 0, 20, 5, 17, [field(9, 5000, B.Uint32), field(25, 0, B.Uint16), field(26, 1, B.Uint16), field(44, 2500, B.Uint16)]);

  return encoded(encoder);
}

function diveFile(): ArrayBuffer {
  const encoder = file();
  encoder.writeMessage(20, [time(253, 1), field(92, 12345, B.Uint32)], 1);
  session(encoder, 0, 0, 10, 53, 54);
  encoder.writeMessage(259, [field(0, 0), field(1, 21), field(2, 1, B.Enum), field(3, 0, B.Enum), field(254, 0, B.Uint16)], 5);
  encoder.writeMessage(319, [field(0, 10001, B.Uint32z), field(1, 19900, B.Uint16), time(253, 1)], 6);

  return encoded(encoder);
}

function expectLegParity(leg: FITChartLeg, activity: ActivityInterface): void {
  const streams = activity.getAllStreams();
  expect(leg.streams.map(stream => stream.type)).toEqual(streams.map(stream => stream.type));

  for (const [index, stream] of streams.entries()) {
    const actual = leg.streams[index];
    expect(actual.data).toStrictEqual(stream.getData());
    expect(actual.intervalSupport).toEqual(stream.getIntervalSupport?.());

    if (isNativeStream(stream)) {
      const timing = stream.getNativeTimingEvidence();
      expect(actual.timing?.sourceId).toBe(timing?.sourceId);
      expect(actual.timing?.timestampPrecisionMs).toBe(timing?.timestampPrecisionMs);
      expect(actual.timing?.discontinuities).toEqual(timing?.discontinuities);
      expect(actual.timing?.recordingSegments).toEqual(timing?.recordingSegments);
    }

    if (isRawIBI(stream)) expect(actual.beatTimesMs).toEqual(stream.getSampleTimes());

    if (isInternalStream(stream) && stream.getClosingDisplayPoints()?.length) {
      expect(actual.sparsePoints).toEqual(stream.getClosingDisplayPoints()!.map(point => ({ timeMs: point.time, value: point.value })));
    }
  }

  expect(leg.time).toStrictEqual(activity.generateTimeStream().getData());
  expect(leg.duration).toStrictEqual(activity.generateDurationStream().getData());
  expect([leg.startDate, leg.endDate, leg.type]).toEqual([+activity.startDate, +activity.endDate, activity.type]);
  expect(leg.timeline).toEqual(activity.getRecordingTimeline?.());
  expect(leg.creator).toEqual(activity.creator.toJSON());
  expect(leg.events).toEqual(activity.getAllEvents().map(activityEventToNativeJSON));
  expect(leg.activeSegments).toEqual(activeRecordingSegments(activity));
  expect(leg.intensityZones).toEqual(activity.intensityZones.map(zone => zone.toJSON()));
  expect(leg.diveSourceRecords).toEqual(serializeDiveSourceRecords(activity.getDiveSourceRecords()));
  expect(leg.swimLengths).toEqual(activity.getSwimLengths().map(length => ({ ...length.toJSON(), recordingBounds: recordingRowBounds(activity, length) })));
  expect(leg.laps).toEqual(activity.getLaps().map(item => ({ lapId: item.lapId, type: item.type, startDate: +item.startDate, endDate: +item.endDate,
    startIndex: item.getStartIndex(activity), endIndex: item.getEndIndex(activity), recordingBounds: recordingRowBounds(activity, item), timingValidity: item.timingValidity })));

  if (activity.hasPositionData()) {
    expect(leg.map?.time).toStrictEqual(activity.generateTimeStream([DataLatitudeDegrees.type, DataLongitudeDegrees.type]).getData());
    expect(leg.map?.getPositions()).toStrictEqual(activity.getPositionData());
    expect(leg.map?.getValidPositions()).toStrictEqual(activity.getSquashedPositionData());

    for (const item of activity.getLaps()) {
      expect(leg.map?.getPositions(+item.startDate, +item.endDate)).toStrictEqual(activity.getPositionData(item.startDate, item.endDate));
      expect(leg.map?.getPositions(+item.startDate)).toStrictEqual(activity.getPositionData(item.startDate));
      expect(leg.map?.getPositions(undefined, +item.endDate)).toStrictEqual(activity.getPositionData(undefined, item.endDate));
    }
  } else expect(leg.map).toBeUndefined();
}

async function compare(buffer: ArrayBuffer, parseOptions: ActivityParsingOptions) {
  const ordinary = await SportsLib.importFromFit(buffer, parseOptions);
  const recording = await SportsLib.readFitChartData(buffer, parseOptions);
  expect(recording.legs).toHaveLength(ordinary.getActivities().length);
  recording.legs.forEach((leg, index) => expectLegParity(leg, ordinary.getActivities()[index]));

  return { ordinary, recording };
}

const chart = (leg: FITChartLeg, type: string) => {
  const result = leg.streams.find(stream => stream.type === type);

  if (!result) throw new Error(`Missing expected chart ${type}`);

  return result;
};

it.each([undefined, []])('keeps the ordinary all-stream output for selection %p', async selection => {
  const { recording } = await compare(sensorFile(), options(selection, true));
  const leg = recording.legs[0];
  expect(chart(leg, DataPower.type).data[0]).toBe(0);
  expect(chart(leg, DataPower.type).data[4]).toBeNull();
  expect(chart(leg, DataIBI.type).beatTimesMs).toEqual([800, 1700, 2700]);
  expect(leg.map?.getPositions()[3]).toBeNull();
  expect(leg.activeSegments).toEqual([{ start: 0, end: 5000 }, { start: 8000, end: 12000 }]);
});

it('addresses populated HR and altitude fill cells without extending their recorded axes', async () => {
  const selected = options([DataAltitude.type, DataHeartRate.type]);
  const { recording } = await compare(sensorFile(), selected);
  const leg = recording.legs[0];
  expect(leg.time[1]).toBeNull();
  expect(leg.duration[1]).toBeNull();

  for (const type of [DataAltitude.type, DataHeartRate.type]) {
    const stream = chart(leg, type);
    expect(stream.data[1]).not.toBeNull();
    expect(stream.displayOnlyPositions).toContainEqual({ kind: 'fill', index: 1, timeMs: 1000 });
    expect(stream.data[6]).toBeNull();
    expect(stream.displayOnlyPositions.some(position => position.index === 6)).toBe(false);
  }

  expect(leg.map).toBeUndefined();
});

it('keeps map-only requests and GPS occupancy independent of other metrics', async () => {
  const { recording } = await compare(sensorFile(), options([DataLongitudeDegrees.type, DataLatitudeDegrees.type]));
  const leg = recording.legs[0];
  expect(leg.map?.getValidPositions()).toHaveLength(3);
  expect(leg.map?.getPositions()[3]).toBeNull();
  expect(leg.map?.time[3]).toBe(3);
  const missing = await compare(sensorFile(false, true), options([DataLatitudeDegrees.type, DataLongitudeDegrees.type]));
  expect(missing.recording.legs[0].map).toBeUndefined();
});

it('supports the documented explicit chart and map allowlist', async () => {
  const { recording } = await compare(sensorFile(), options(['Heart Rate', 'Altitude', 'Latitude', 'Longitude']));
  expect(recording.legs[0].streams.map(stream => stream.type).sort()).toEqual(['Altitude', 'Heart Rate', 'Latitude', 'Longitude']);
  expect(recording.legs[0].map?.getValidPositions()).toHaveLength(3);
});

it('prepares corrected speed, unit parents and configured smoothing like the ordinary importer', async () => {
  const encoder = file();

  for (const [second, speed] of [2, 35, 3, 40, 4, 0].entries()) {
    encoder.writeMessage(20, [time(253, second), field(6, speed * 1000, B.Uint16), field(5, second * 1000, B.Uint32),
      field(2, 3000 + second * 5, B.Uint16), field(0, 100000000 + second * 1000, B.Sint32), field(1, 200000000 + second * 1000, B.Sint32)], 1);
  }

  session(encoder, 0, 0, 5);
  const bytes = encoded(encoder);
  const includeTypes = [DataSpeed.type, DataSpeedKilometersPerHour.type, DataLatitudeDegrees.type, DataLongitudeDegrees.type];

  const correctedOptions = new ActivityParsingOptions({ streams: { includeTypes, fixAbnormal: { speed: true },
    smooth: { altitudeSmooth: false, grade: false, gradeSmooth: false } }, generateUnitStreams: true });

  const { recording } = await compare(bytes, correctedOptions);
  const raw = await SportsLib.readFitChartData(bytes, options(includeTypes, true));
  expect(chart(recording.legs[0], DataSpeed.type).data).not.toEqual(chart(raw.legs[0], DataSpeed.type).data);
  expect(chart(recording.legs[0], DataSpeedKilometersPerHour.type).data).toHaveLength(6);
});

describe('FIT chart movement preparation', () => {
  const selected = [DataSpeed.type, DataDistance.type, DataGrade.type, DataGradeSmooth.type, DataGradeAdjustedSpeed.type,
    DataAltitude.type, DataLatitudeDegrees.type, DataLongitudeDegrees.type];

  afterEach(() => { jest.restoreAllMocks(); });

  it.each([
    ['counter', 'counter', false],
    ['paused', 'counter', false],
    ['GPS gap', 'counter', false],
    ['no speed', 'counter', true],
    ['no distance', 'coordinates', true],
    ['single distance', 'counter', true],
    ['defective', 'coordinates', true]
  ] satisfies [MovementCase, string, boolean][])('preserves the original displacement and map for %s', async (kind, path, needsGnss) => {
    const bytes = movementFile(kind), request = options(selected);
    const generate = jest.spyOn(movement, 'generateNativeMovement');
    const construct = jest.spyOn(Stream, 'fromImportedSamples');
    const gnssCalls = () => construct.mock.calls.filter(([type]) => type === DataGNSSDistance.type);
    const ordinary = await SportsLib.importFromFit(bytes, request);
    expect(gnssCalls().length).toBeGreaterThan(0);
    construct.mockClear();

    const { legs: [leg] } = await SportsLib.readFitChartData(bytes, request);
    expect(gnssCalls().length > 0).toBe(needsGnss);
    expect(generate).toHaveBeenCalledTimes(2);
    const [full, chartOnly] = generate.mock.results;
    expect(chartOnly.value.distance.pathSource).toBe(path);
    expect(chartOnly.value.distance).toStrictEqual(full.value.distance);
    expectLegParity(leg, ordinary.getActivities()[0]);
    expect(leg.map?.getValidPositions().length).toBe(kind === 'GPS gap' ? 28 : 31);

    if (kind === 'paused') expect(leg.activeSegments).toEqual([{ start: 0, end: 10000 }, { start: 15000, end: 30000 }]);

    if (kind === 'single distance') expect(chartOnly.value.distance.steps).toEqual([]);
  });

  it.each([
    { types: undefined, output: DataGNSSDistance.type },
    { types: [], output: DataGNSSDistance.type },
    { types: [...selected, DataGNSSDistance.type], output: DataGNSSDistance.type },
    { types: [...selected, DataGNSSDistanceMiles.type], output: DataGNSSDistanceMiles.type }
  ])('retains explicit and transitive GNSS dependencies for $types', async ({ types, output }) => {
    const construct = jest.spyOn(Stream, 'fromImportedSamples');
    const { recording } = await compare(movementFile('counter'), options(types, true));
    expect(construct.mock.calls.filter(([type]) => type === DataGNSSDistance.type)).toHaveLength(2);
    expect(chart(recording.legs[0], output).data[30]).toBeGreaterThan(0);
  });

  function poolMovementRecords(recordedSpeed: boolean) {
    const encoder = file();

    for (let second = 0; second <= 20; second++) {
      const longitude = Math.round(second * 2.5 * 2147483648 / (6378137 * Math.PI));

      const fields = [time(253, second), field(0, 0, B.Sint32), field(1, longitude, B.Sint32),
        field(2, 3400 + second, B.Uint16), field(5, second * 250, B.Uint32)];

      if (recordedSpeed) fields.push(field(6, 2500, B.Uint16));
      encoder.writeMessage(20, fields, 4);
    }

    return encoder;
  }

  it.each([false, true])('requires recorded speed alongside a pool distance counter (recorded speed=%s)', async recordedSpeed => {
    const encoder = poolMovementRecords(recordedSpeed);
    writePoolLengths(encoder);
    lap(encoder, 0, 0, 20, [field(32, 2, B.Uint16), field(35, 0, B.Uint16)]);
    session(encoder, 0, 0, 20, 5, 17, [field(25, 0, B.Uint16), field(26, 1, B.Uint16), field(44, 2500, B.Uint16)]);
    const bytes = encoded(encoder);
    const generate = jest.spyOn(movement, 'generateNativeMovement');
    const construct = jest.spyOn(Stream, 'fromImportedSamples');
    const { legs: [leg] } = await SportsLib.readFitChartData(bytes, options(selected));
    expect(chart(leg, DataSpeed.type).timing?.sourceId).toBe(recordedSpeed ? 'fit:record:speed' : 'fit:length');
    expect(chart(leg, DataDistance.type).timing?.sourceId).toBe('fit:record:distance');
    expect(generate.mock.results[0].value.distance.steps).toHaveLength(20);
    expect(construct.mock.calls.filter(([type]) => type === DataGNSSDistance.type)).toHaveLength(recordedSpeed ? 0 : 1);
    const ordinary = await SportsLib.importFromFit(bytes, options(selected));
    expectLegParity(leg, ordinary.getActivities()[0]);
  });

  it.each(['generic', 'missing'])('keeps GNSS for length speed with a %s sport', async sport => {
    const encoder = poolMovementRecords(false);
    writePoolLengths(encoder);
    lap(encoder, 0, 0, 20, [field(32, 2, B.Uint16), field(35, 0, B.Uint16)]);
    const sportFields = sport === 'generic' ? [field(5, 0, B.Enum), field(6, 0, B.Enum)] : [];
    encoder.writeMessage(18, [field(254, 0, B.Uint16), time(253, 20), time(2, 0), ...sportFields,
      field(7, 20000, B.Uint32), field(8, 20000, B.Uint32), field(25, 0, B.Uint16), field(26, 1, B.Uint16), field(44, 2500, B.Uint16)], 2);
    const bytes = encoded(encoder);
    const construct = jest.spyOn(Stream, 'fromImportedSamples');
    const { legs: [leg] } = await SportsLib.readFitChartData(bytes, options(selected));
    expect(leg.swimLengths).toHaveLength(2);
    expect(chart(leg, DataSpeed.type).timing?.sourceId).toBe('fit:length');
    expect(chart(leg, DataDistance.type).timing?.sourceId).toBe('fit:record:distance');
    expect(construct.mock.calls.filter(([type]) => type === DataGNSSDistance.type)).toHaveLength(1);
    const ordinary = await SportsLib.importFromFit(bytes, options(selected));
    expectLegParity(leg, ordinary.getActivities()[0]);
  });

  it.each([
    { mixedSpeed: false, mixedDistance: true },
    { mixedSpeed: true, mixedDistance: false },
    { mixedSpeed: true, mixedDistance: true },
    { mixedSpeed: false, mixedDistance: false }
  ])('checks both generic leg sources (mixed speed=$mixedSpeed, mixed distance=$mixedDistance)', async ({ mixedSpeed, mixedDistance }) => {
    const encoder = poolMovementRecords(true);
    writePoolLengths(encoder, mixedSpeed);
    // A single cumulative final lap total corroborates the recorded distance.
    // Separate lap totals retain calculated length endpoints alongside it.
    const firstDistance = mixedDistance ? [field(9, 2500, B.Uint32)] : [];
    lap(encoder, 0, 0, 10, [...firstDistance, field(32, 1, B.Uint16), field(35, 0, B.Uint16)]);
    lap(encoder, 1, 10, 20, [field(9, mixedDistance ? 2500 : 5000, B.Uint32), field(32, 1, B.Uint16), field(35, 1, B.Uint16)]);

    session(encoder, 0, 0, 20, 0, 0, [field(25, 0, B.Uint16), field(26, 2, B.Uint16), field(44, 2500, B.Uint16)]);
    const bytes = encoded(encoder);
    const generate = jest.spyOn(movement, 'generateNativeMovement');
    const construct = jest.spyOn(Stream, 'fromImportedSamples');
    const { legs: [leg] } = await SportsLib.readFitChartData(bytes, options(selected));
    const { speed, distance } = generate.mock.calls[0][4]!.inputs;
    expect(leg.swimLengths).toHaveLength(2);
    expect(chart(leg, DataDistance.type).timing?.sourceId).toBe('fit:record:distance');
    expect(chart(leg, DataSpeed.type).timing?.sourceId).toBe('fit:record:speed');

    for (const stream of [distance, speed]) {
      const samples = stream!.getSamples();
      expect(samples.some(sample => sample.origin === 'recorded')).toBe(true);
      expect(samples.some(sample => sample.origin === 'calculated' && sample.evidence?.sourceId === 'fit:length')).toBe(stream === distance ? mixedDistance : mixedSpeed);
    }

    expect(construct.mock.calls.filter(([type]) => type === DataGNSSDistance.type)).toHaveLength(mixedDistance || mixedSpeed ? 1 : 0);
    const ordinary = await SportsLib.importFromFit(bytes, options(selected));
    expectLegParity(leg, ordinary.getActivities()[0]);
  });

  it('assesses each leg independently when only the second counter is defective', async () => {
    const bytes = movementFile('counter', 'defective');
    const generate = jest.spyOn(movement, 'generateNativeMovement');
    const construct = jest.spyOn(Stream, 'fromImportedSamples');
    const { legs } = await SportsLib.readFitChartData(bytes, options(selected));
    expect(legs).toHaveLength(2);
    expect(generate.mock.results.map(result => result.value.distance.pathSource)).toEqual(['counter', 'coordinates']);
    expect(construct.mock.calls.filter(([type]) => type === DataGNSSDistance.type)).toHaveLength(1);
    const ordinary = await SportsLib.importFromFit(bytes, options(selected));
    legs.forEach((leg, index) => expectLegParity(leg, ordinary.getActivities()[index]));
  });
});

describe('FIT decoder completion', () => {
  afterEach(() => { jest.restoreAllMocks(); });

  it('finishes chart work after decoding in the same turn and keeps ordinary summaries in the callback', async () => {
    const order: string[] = [];
    const parse = FitFileParser.prototype.parse;
    jest.spyOn(FitFileParser.prototype, 'parse').mockImplementation(function (this: FitFileParser, bytes, callback) {
      order.push('decode');
      queueMicrotask(() => order.push('microtask'));
      parse.call(this, bytes, callback);
      order.push('return');
    });
    const prepareStreams = prepareImportedChartStreams, projectChart = createFITChartRecording;
    const prepare = jest.spyOn(await import('../../../utilities/activity.utilities'), 'prepareImportedChartStreams');
    prepare.mockImplementation((...args) => {
      order.push('prepare');
      prepareStreams(...args);
    });
    const project = jest.spyOn(await import('./fit-chart-recording'), 'createFITChartRecording');
    project.mockImplementation(activities => {
      order.push('project');

      return projectChart(activities);
    });
    const summarize = EventUtilities.generateStatsForAll;
    jest.spyOn(EventUtilities, 'generateStatsForAll').mockImplementation(event => {
      order.push('summarize');
      summarize.call(EventUtilities, event);
    });

    await compare(terrainFile(), options());
    expect(order).toEqual(['decode', 'summarize', 'return', 'microtask', 'decode', 'return', 'prepare', 'project', 'microtask']);
  });

  it('rejects decoder, callback, preparation and projection failures and recovers on the next read', async () => {
    const bytes = terrainFile();
    const decoderError = new Error('decoder failure'), preparationError = new Error('preparation failure'), projectionError = new Error('projection failure');
    const parser = jest.spyOn(FitFileParser.prototype, 'parse');
    const prepare = jest.spyOn(await import('../../../utilities/activity.utilities'), 'prepareImportedChartStreams');
    const projection = jest.spyOn(await import('./fit-chart-recording'), 'createFITChartRecording');

    parser.mockImplementationOnce(() => { throw decoderError; });
    await expect(SportsLib.readFitChartData(bytes)).rejects.toBe(decoderError);
    parser.mockImplementationOnce((_input, callback) => callback('invalid', undefined));
    await expect(SportsLib.readFitChartData(bytes)).rejects.toMatchObject({ code: 'EVENT_EMPTY_ERROR' });
    expect(prepare).not.toHaveBeenCalled();
    prepare.mockImplementationOnce(() => { throw preparationError; });
    await expect(SportsLib.readFitChartData(bytes)).rejects.toBe(preparationError);
    expect(projection).not.toHaveBeenCalled();
    projection.mockImplementationOnce(() => { throw projectionError; });
    await expect(SportsLib.readFitChartData(bytes)).rejects.toBe(projectionError);
    await expect(SportsLib.readFitChartData(bytes)).resolves.toHaveProperty('legs.length', 1);
    expect(projection).toHaveBeenCalledTimes(2);
  });

  it('honors the first callback even if the decoder calls again or throws afterwards', async () => {
    const parse = FitFileParser.prototype.parse;
    const parser = jest.spyOn(FitFileParser.prototype, 'parse');
    const projection = jest.spyOn(await import('./fit-chart-recording'), 'createFITChartRecording');
    parser.mockImplementationOnce(function (this: FitFileParser, bytes, callback) {
      parse.call(this, bytes, callback);
      callback('late failure', undefined);
      throw new Error('after completion');
    });
    await expect(SportsLib.readFitChartData(terrainFile())).resolves.toHaveProperty('legs.length', 1);
    parser.mockImplementationOnce(function (this: FitFileParser, bytes, callback) {
      callback('first failure', undefined);
      parse.call(this, bytes, callback);
    });
    await expect(SportsLib.readFitChartData(terrainFile())).rejects.toMatchObject({ code: 'EVENT_EMPTY_ERROR' });
    expect(projection).toHaveBeenCalledTimes(1);
  });
});

it('keeps selected terrain and unit streams on the ordinary FIT path', async () => {
  await compare(terrainFile(), options([DataGradeAdjustedSpeed.type, DataGradeAdjustedPace.type]));
});

it('shares only frozen grade durations in a FIT chart and keeps the ordinary importer independent', async () => {
  const { recording, ordinary } = await compare(terrainFile(), options([DataGrade.type, DataGradeSmooth.type, DataGradeAdjustedSpeed.type]));
  const leg = recording.legs[0];
  const raw = chart(leg, DataGrade.type), smooth = chart(leg, DataGradeSmooth.type);
  const weights = raw.intervalSupport?.durations;
  expect(weights).toContain(2);
  expect(weights).toContain(null);
  expect(smooth.intervalSupport?.durations).toBe(weights);
  expect(smooth.intervalSupport).not.toBe(raw.intervalSupport);
  expect(smooth.data).not.toBe(raw.data);
  expect(smooth.timing).not.toBe(raw.timing);
  expect(Object.isFrozen(smooth.intervalSupport)).toBe(true);
  expect(Object.isFrozen(weights)).toBe(true);
  expect(Reflect.set(weights!, 0, 100)).toBe(false);

  const activity = ordinary.getActivities()[0];
  const first = activity.getStream(raw.type), second = activity.getStream(smooth.type);
  expect(first.getIntervalSupport?.()?.durations).not.toBe(second.getIntervalSupport?.()?.durations);
  expect(chart(leg, DataGradeAdjustedSpeed.type).data[7]).toBe(0);
});

function preparedGrades() {
  const activity = new Activity(new Date(0), new Date(4000), ActivityTypes.Running, new Creator('Synthetic'), options());
  const distance = [0, 1, 2, 3, 4].map(second => ({ time: second * 1000, value: second * 10 }));
  activity.addStreams([Stream.fromSamples(DataDistance.type, distance),
    Stream.fromSamples(DataAltitude.type, distance.map(({ time }, i) => ({ time, value: 100 + i * i })))]);
  prepareImportedChartStreams(activity);
  const raw = activity.getStream(DataGrade.type), smooth = activity.getStream(DataGradeSmooth.type);

  if (!isInternalStream(raw) || !isInternalStream(smooth)) throw new Error('Expected native grades');
  expect(raw.getNativeSampling()).toBe(smooth.getNativeSampling());
  expect(raw.getIntervalSupport()?.durations).toStrictEqual([1, 1, 1, 1, null]);
  expect(smooth.getIntervalSupport()).toStrictEqual(raw.getIntervalSupport());

  return { activity, raw, smooth };
}

function expectSeparateWeights(activity: Activity) {
  const leg = createFITChartRecording([activity]).legs[0];
  const first = chart(leg, DataGrade.type).intervalSupport, second = chart(leg, DataGradeSmooth.type).intervalSupport;
  expect(first).toStrictEqual(activity.getStream(DataGrade.type).getIntervalSupport?.());
  expect(second).toStrictEqual(activity.getStream(DataGradeSmooth.type).getIntervalSupport?.());
  expect(first?.durations).not.toBe(second?.durations);
}

it('keeps weights local to one generated pair and preserves an existing chart across subsequent edits', () => {
  const { activity, raw, smooth } = preparedGrades();
  const [first, second] = createFITChartRecording([activity, preparedGrades().activity]).legs;
  const weights = chart(first, raw.type).intervalSupport!.durations;
  expect(chart(first, smooth.type).intervalSupport?.durations).toBe(weights);
  expect(chart(second, raw.type).intervalSupport?.durations).not.toBe(weights);
  expect(raw.getIntervalSupport()?.durations).not.toBe(smooth.getIntervalSupport()?.durations);

  const supplied = new Activity(new Date(0), new Date(4000), ActivityTypes.Running, new Creator('Synthetic'), options());
  supplied.addStreams([raw.clone(), smooth.clone()]);
  expectSeparateWeights(supplied);
  const snapshot = structuredClone(first.streams);
  raw.updateSample(raw.getSamples()[0].id, 42);
  expect(first.streams).toStrictEqual(snapshot);
});

it.each([
  { sensorId: 'other' }, { nominalFrequencyHz: 1 }, { omittedMeasurements: [] }, { inheritedTimerStopsMs: [1000] },
  { activityBounds: { start: 0, end: 3999.875 } }, { discontinuities: [{ start: 2000, end: 2000 }] }
] satisfies NativeTimingEvidence[])('keeps grade weights separate with competing clock evidence %p', evidence => {
  const { activity, smooth } = preparedGrades();
  jest.spyOn(smooth, 'getNativeTimingEvidence').mockReturnValue({ ...smooth.getNativeTimingEvidence(), ...evidence });
  expectSeparateWeights(activity);
});

it.each(['revision', 'sampling identity', 'direction', 'duration', 'length', 'hole', 'signed zero', 'mutable'])(
  'keeps grade weights separate for a difference in %s', reason => {
    const { activity, raw, smooth } = preparedGrades();
    const first = raw.getIntervalSupport()!, second = smooth.getIntervalSupport()!;
    const left = first.durations.slice(), right = second.durations.slice();

    if (reason === 'revision') jest.spyOn(smooth, 'getRecordingRevision').mockReturnValue(1);

    if (reason === 'sampling identity') jest.spyOn(smooth, 'getNativeSampling').mockReturnValue({ ...raw.getNativeSampling() });

    if (reason === 'duration') right[0] = 1.125;

    if (reason === 'length') right.pop();

    if (reason === 'hole') {
      delete left[0];
      Reflect.set(right, 0, undefined);
    }

    if (reason === 'signed zero') {
      left[0] = -0;
      right[0] = 0;
    }

    Object.freeze(left);

    if (reason !== 'mutable') Object.freeze(right);
    jest.spyOn(raw, 'getIntervalSupport').mockReturnValue({ ...first, durations: left });
    jest.spyOn(smooth, 'getIntervalSupport').mockReturnValue({ direction: reason === 'direction' ? 'ending' : 'starting', durations: right });
    expectSeparateWeights(activity);
  }
);

it('prepares sparse adjusted-speed displays, including zero and derived Infinity pace, without original occupancy', () => {
  const selected = options([DataGradeAdjustedSpeed.type, DataGradeAdjustedPace.type]);

  const makeActivity = () => {
    const activity = new Activity(new Date(0), new Date(20000), ActivityTypes.Running, new Creator('Synthetic'), selected);
    const terrain = Array.from({ length: 21 }, (_, second) => ({ time: second * 1000, value: second * 10 }));

    const speed = Stream.fromSamples(DataSpeed.type, [
      ...[0, 1, 2, 3, 4].map(second => ({ time: second * 1000, value: 3 })),
      { time: 6000, value: 6, evidence: { discontinuityBefore: true } }, { time: 7000, value: 0 },
      { time: 9000, value: 8 }, { time: 12000, value: 5 }, { time: 16000, value: 3 }
    ]);

    activity.addStreams([speed, Stream.fromSamples(DataDistance.type, terrain),
      Stream.fromSamples(DataAltitude.type, terrain.map(({ time }, second) => ({ time, value: 100 + second })))]);

    return activity;
  };

  const ordinary = makeActivity(), prepared = makeActivity(), selection = getStreamSelectionFromOptions(selected);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(ordinary);
  prepareImportedChartStreams(prepared);
  pruneActivityStreamsBySelection(ordinary, selection);
  pruneActivityStreamsBySelection(prepared, selection);
  const leg = createFITChartRecording([prepared]).legs[0];
  expectLegParity(leg, ordinary);
  const reference = ordinary.getStream(DataGradeAdjustedSpeed.type);
  expect(isInternalStream(reference) && reference.getClosingDisplayPoints()?.length).toBeGreaterThan(0);
  const adjusted = chart(leg, DataGradeAdjustedSpeed.type);
  expect(adjusted.sparsePoints?.some(point => point.value === 0)).toBe(true);
  expect(adjusted.displayOnlyPositions).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'sparse' })]));
  const zeroIndex = adjusted.sparsePoints!.find(point => point.value === 0)!.timeMs / 1000;
  expect(recordedGrid(reference)[zeroIndex]).toBeNull();
  expect(chart(leg, DataGradeAdjustedPace.type).data[zeroIndex]).toBe(Infinity);
  expect(leg.time[zeroIndex]).toBeNull();
});

it('uses a distinct beat clock on a narrow IBI selection', async () => {
  const { recording } = await compare(sensorFile(), options([DataIBI.type]));
  const leg = recording.legs[0];
  expect(leg.streams.map(stream => stream.type)).toEqual([DataIBI.type]);
  expect(leg.streams[0].beatTimesMs).toEqual([800, 1700, 2700]);
  expect(leg.time.every(value => value === null)).toBe(true);
  expect(leg.map).toBeUndefined();
});

it('keeps legacy cumulative beat times aligned with holes and invalid intervals', () => {
  const activity = new Activity(new Date(0), new Date(5000), ActivityTypes.Running, new Creator('Synthetic'), options());
  const intervals = new Array<number | null>(8);
  intervals[0] = 800.125;
  intervals[2] = null;
  intervals[3] = 0;
  intervals[4] = -4;
  intervals[5] = Infinity;
  intervals[6] = NaN;
  intervals[7] = 900.25;

  const ibi = new IBIStream(intervals);
  activity.addStream(ibi);
  const result = chart(createFITChartRecording([activity]).legs[0], DataIBI.type);
  const expected = new Array<number>(8);
  expected[0] = 800.125;
  expected.fill(800.125, 2, 7);
  expected[7] = 1700.375;

  expect(result.data).toStrictEqual(intervals);
  expect(result.beatTimesMs).toStrictEqual(expected);
  expect(result.beatTimesMs).toHaveLength(intervals.length);
  expect(result.beatTimesMs?.filter(() => true)).toEqual(ibi.getStreamDataByDuration(0).map(beat => beat.time));
  expect(1 in result.beatTimesMs!).toBe(false);
  expect(Object.isFrozen(result.beatTimesMs)).toBe(true);
});

it('retains the independent multisport leg clocks and device metadata modes', async () => {
  const full = await compare(sensorFile(true), options(undefined, false, 'raw'));
  const compact = await compare(sensorFile(true), options(undefined));
  expect(full.recording.legs).toHaveLength(2);
  expect(full.recording.legs.map(leg => leg.type)).toEqual([ActivityTypes.Running, ActivityTypes.Cycling]);
  expect(full.recording.legs[0].endDate).toBe(full.recording.legs[1].startDate);
  expect(full.recording.legs[1].time[0]).toBe(0);
  expect(full.recording.legs[0].creator.devices.length).toBeGreaterThan(compact.recording.legs[0].creator.devices.length);
});

it('preserves recovered session bounds and declines overlapping-record ownership', async () => {
  const encoder = file();

  for (let second = 0; second <= 6; second++) encoder.writeMessage(20, [time(253, second), field(3, 120 + second)], 1);
  timer(encoder, 0, 0);
  timer(encoder, 6, 1);
  const selected = options([DataHeartRate.type]);
  const recovered = await compare(encoded(encoder), selected);
  expect(recovered.recording.legs).toHaveLength(1);
  expect(recovered.recording.legs[0].startDate).toBe(+startDate);
  expect(recovered.recording.legs[0].endDate).toBe(+startDate + 6000);
  session(encoder, 0, 0, 4);
  session(encoder, 1, 2, 6, 2);
  const overlap = await compare(encoded(encoder), selected);
  expect(overlap.recording.legs).toHaveLength(2);
  expect(chart(overlap.recording.legs[0], DataHeartRate.type).data[3]).toBeNull();
  expect(chart(overlap.recording.legs[1], DataHeartRate.type).data[1]).toBeNull();
});

it('retains pool length markers and the sport-aware stream order', async () => {
  const { recording } = await compare(poolFile(), options());
  expect(recording.legs[0].swimLengths).toHaveLength(2);
});

it('retains dive gas and tank markers as deeply immutable plain values', async () => {
  const { recording } = await compare(diveFile(), options());
  const dive = recording.legs[0].diveSourceRecords;
  expect(dive.gases).toHaveLength(1);
  expect(dive.gases[0].oxygenContent).toBe(21);
  expect(dive.tankUpdates[0].timestamp).toBe(+startDate + 1000);
  expect(Object.isFrozen(dive.gases[0].messageIndex)).toBe(true);
  expect(Object.isFrozen(dive.tankUpdates[0])).toBe(true);
});

it('holds detached chart arrays and metadata on repeated reads without altering a separate saved event', async () => {
  const bytes = sensorFile();
  const parseOptions = options();
  const saved = await SportsLib.importFromFit(bytes, parseOptions);
  const before = saved.toJSON();
  const recording = await SportsLib.readFitChartData(bytes, parseOptions);
  const leg = recording.legs[0];
  const power = chart(leg, DataPower.type);
  expect(Object.isFrozen(recording)).toBe(true);
  expect(Object.isFrozen(recording.legs)).toBe(true);
  expect(Object.isFrozen(leg)).toBe(true);
  expect(Object.isFrozen(leg.timeline)).toBe(true);
  expect(Object.isFrozen(leg.streams)).toBe(true);
  expect(Object.isFrozen(power)).toBe(true);
  expect(Object.isFrozen(power.data)).toBe(true);
  expect(Object.isFrozen(leg.creator.devices[0])).toBe(true);
  expect(Object.isFrozen(leg.laps[0].recordingBounds)).toBe(true);
  expect(Object.isFrozen(leg.events[0])).toBe(true);
  expect(Object.isFrozen(leg.map?.getPositions())).toBe(true);
  expect(Object.isFrozen(leg.map?.getPositions()[0])).toBe(true);
  expect(Reflect.set(power.data, 0, 999)).toBe(false);
  expect(Reflect.set(leg.creator.devices[0], 'name', 'altered')).toBe(false);
  expect(power.data[0]).toBe(0);
  expect(saved.toJSON()).toEqual(before);
  expect(saved.hasStaleCalculations?.()).toBe(false);
  expect(leg.map?.getPositions()).toEqual(leg.map?.getPositions());
  expect('prepareImportedChartStreams' in ActivityUtilities).toBe(false);
});

it('keeps precise fractional sparse points and leg bounds in the chart snapshot', () => {
  const activity = new Activity(new Date(0), new Date(2000), ActivityTypes.Running, new Creator('Synthetic'), options());
  setRecordingTimeline(activity, { originFractionMs: 0.125, start: 0, end: 2000.375 });
  const stream = Stream.fromImportedSamples(DataSpeed.type, [], {}, 3);
  stream.setClosingDisplayPoints([{ time: 1100.125, value: 0 }]);
  activity.addStream(stream);
  const leg = createFITChartRecording([activity]).legs[0];
  expect(leg.timeline).toEqual({ originFractionMs: 0.125, start: 0, end: 2000.375 });
  expect(leg.streams[0].data[1]).toBe(0);
  expect(leg.streams[0].sparsePoints).toEqual([{ timeMs: 1100.125, value: 0 }]);
  expect(leg.streams[0].displayOnlyPositions).toEqual([{ index: 1, timeMs: 1100.125, kind: 'sparse' }]);
  expect(leg.time[1]).toBeNull();
});

it('keeps array holes, signed zero, null and nonfinite values in detached compatibility data', () => {
  const activity = new Activity(new Date(0), new Date(5000), ActivityTypes.Running, new Creator('Synthetic'), options());
  const values = new Array<number | null>(6);
  values[0] = -0;
  values[2] = null;
  values[3] = Infinity;
  values[4] = NaN;
  activity.addStream(new Stream(DataPower.type, values));
  const data = createFITChartRecording([activity]).legs[0].streams[0].data;
  expect(data).toStrictEqual(values);
  expect(Object.is(data[0], -0)).toBe(true);
  expect(1 in data).toBe(false);
  expect(Object.isFrozen(data)).toBe(true);
});

it('accepts a source summary without records and rejects malformed or explicitly unsupported inputs', async () => {
  const summary = file(20);
  session(summary, 0, 0, 10);
  const { recording } = await compare(encoded(summary), options());
  expect(recording.legs[0].streams).toEqual([]);
  await expect(SportsLib.readFitChartData(encoded(file(6)))).rejects.toMatchObject({ code: 'PARSING_LIB_ERROR' });
  await expect(SportsLib.readFitChartData(new ArrayBuffer(0))).rejects.toMatchObject({ code: 'EVENT_EMPTY_ERROR' });
  await expect(SportsLib.readFitChartData(sensorFile(), options(['Not a metric']))).rejects.toMatchObject({ code: 'PARSING_LIB_ERROR' });
});

it('uses ordered omission scanning only for chart reads and preserves equal-time presence, invalid observations and pause gaps', async () => {
  const omissions = await import('../omitted-measurement-times');
  const scan = jest.spyOn(omissions, 'omittedFitChartMeasurements');
  const general = jest.spyOn(omissions, 'omittedMeasurements');
  const encoder = file();
  encoder.writeMessage(20, [time(253, 0), field(3, 120), field(6, 3000, B.Uint16)], 1);
  encoder.writeMessage(20, [time(253, 1), field(7, 180, B.Uint16)], 1);
  encoder.writeMessage(20, [time(253, 1), field(3, 125)], 1);
  encoder.writeMessage(20, [time(253, 2), field(3, 255), field(7, 65535, B.Uint16)], 1);
  encoder.writeMessage(20, [time(253, 4), field(6, 0, B.Uint16)], 1);
  encoder.writeMessage(20, [time(253, 5), field(3, 135), field(7, 190, B.Uint16)], 1);
  timer(encoder, 2, 1);
  timer(encoder, 4, 0);
  session(encoder, 0, 0, 5);
  const buffer = encoded(encoder), selected = options([DataHeartRate.type, DataPower.type, DataSpeed.type]);

  try {
    const ordinary = await SportsLib.importFromFit(buffer, selected);
    expect(scan).not.toHaveBeenCalled();
    expect(general).toHaveBeenCalled();
    const recording = await SportsLib.readFitChartData(buffer, selected);
    expect(scan).toHaveBeenCalled();

    for (const [index, [rows, observations]] of scan.mock.calls.entries()) {
      expect(scan.mock.results[index].value).toStrictEqual(omissions.omittedMeasurements(rows, observations));
    }

    expectLegParity(recording.legs[0], ordinary.getActivities()[0]);
  } finally {
    scan.mockRestore();
    general.mockRestore();
  }
});
