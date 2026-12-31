import { FitBaseType as B, FitEncoder, type FitEncoderField } from 'fit-file-parser/encoder';
import { ActivityParsingOptions, ActivityTypes, ActivityUtilities, DataAltitude, DataGrade, DataGradeSmooth, DataGradeAdjustedPace,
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

function poolFile(): ArrayBuffer {
  const encoder = file();

  for (const index of [0, 1]) {
    encoder.writeMessage(101, [field(254, index, B.Uint16), time(253, (index + 1) * 10), time(2, index * 10),
      field(3, 10000, B.Uint32), field(4, 10000, B.Uint32), field(5, 10, B.Uint16), field(6, 2500, B.Uint16), field(12, 1, B.Enum)], 1);
  }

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
