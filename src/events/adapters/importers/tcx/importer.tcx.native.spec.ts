import { recordingRowBounds } from '../../../../activities/activity-recording-timeline';
import { DataEnergy } from '../../../../data/data.energy';
import { DataTimerTime } from '../../../../data/data.timer-time';
import { DOMParser } from '@xmldom/xmldom';
import { ActivityParsingOptions } from '../../../../activities/activity-parsing-options';
import type { ActivityInterface } from '../../../../activities/activity.interface';
import { DataAltitude } from '../../../../data/data.altitude';
import { DataCadence } from '../../../../data/data.cadence';
import { DataDistance } from '../../../../data/data.distance';
import { DataHeartRate } from '../../../../data/data.heart-rate';
import { DataLatitudeDegrees } from '../../../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../../../data/data.longitude-degrees';
import { DataPower } from '../../../../data/data.power';
import { DataSpeedMax } from '../../../../data/data.speed-max';
import { DataSpeed } from '../../../../data/data.speed';
import { DataStrokeRate } from '../../../../data/data.stroke-rate';
import { hasNativeRecording, isInternalStream } from '../../../../streams/stream-views';
import { ActivityUtilities } from '../../../utilities/activity.utilities';
import { shiftRecordingTime } from '../../../../streams/recording-clock';
import { powerIntervals } from '../../../utilities/power-intervals';
import { EventImporterJSON } from '../json/importer.json';
import { EventImporterGPX } from '../gpx/importer.gpx';
import { fileHeartRateCalibration } from '../../../utilities/tss/tss-evaluation';
import { heartRateScoringSamples, heartRateRecording } from '../../../utilities/native-heart-rate';
import { EventImporterTCX } from './importer.tcx';

const time = (second: string) => `2026-01-01T10:00:${second}Z`;
const point = (second: string, fields: string) => `<Trackpoint><Time>${time(second)}</Time>${fields}</Trackpoint>`;
const track = (...points: string[]) => `<Track>${points.join('')}</Track>`;
const lap = (start: string, ...tracks: string[]) => `<Lap StartTime="${time(start)}">${tracks.join('')}</Lap>`;
const hr = (value: string | number) => `<HeartRateBpm><Value>${value}</Value></HeartRateBpm>`;
const wrapped = (fields: string) => `<Extensions><ae:TPX>${fields}</ae:TPX></Extensions>`;
const power = (value: string | number) => wrapped(`<ae:Watts>${value}</ae:Watts>`);
const coordinates = (lat: string | number, lon: string | number, quality = '') => `<Position><LatitudeDegrees>${lat}</LatitudeDegrees><LongitudeDegrees>${lon}</LongitudeDegrees>${quality}</Position>`;
const distance = (value: number) => `<DistanceMeters>${value}</DistanceMeters>`;

async function activity(laps: string[], includeTypes?: string[], sport = 'Biking', creator = '') {
  const xml = `<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2" xmlns:ae="http://www.garmin.com/xmlschemas/ActivityExtension/v2" xmlns:foreign="urn:foreign"><Activities><Activity Sport="${sport}">${creator}${laps.join('')}</Activity></Activities></TrainingCenterDatabase>`;

  const result = await EventImporterTCX.getFromXML(new DOMParser().parseFromString(xml, 'application/xml'),
    new ActivityParsingOptions({ generateUnitStreams: false, streams: { includeTypes, smooth: { altitudeSmooth: false } } }));

  return result.getFirstActivity();
}

function native(a: ActivityInterface, type: string) {
  const stream = a.getStream(type);

  if (!isInternalStream(stream) || !hasNativeRecording(stream)) throw new Error('Expected native TCX recording');

  return stream;
}

it('retains ordered complementary fields with fractional timestamps, explicit invalidity and real zero', async () => {
  const laps = [lap('00', track(point('00.125125', power(197)), point('00.125125', hr(121)), point('00.125125', power(192)),
    point('00.125125', hr(122)), point('00.125125', power(0)), point('00.125125', power('bad')), point('02.500', power(210))))];

  const full = await activity(laps);
  const expectedPower = [[0, 125.125, 197, 'valid'], [1, 125.125, 192, 'valid'], [2, 125.125, 0, 'valid'], [3, 125.125, null, 'invalid'], [4, 2500, 210, 'valid']];

  for (const type of [DataPower.type, DataHeartRate.type]) {
    const selected = await activity(laps, [type]);
    const stream = native(full, type), narrow = native(selected, type);
    expect(narrow.getSamples()).toEqual(stream.getSamples());
    expect(narrow.getNativeTimingEvidence()).toEqual(stream.getNativeTimingEvidence());
    expect(narrow.getData()).toEqual(stream.getData());
    expect(selected.getAllStreams().map(s => s.type)).toEqual([type]);
  }

  expect(native(full, DataPower.type).getSamples().map(({ id, time, value, validity }) => [id, time, value, validity])).toEqual(expectedPower);
  expect(native(full, DataHeartRate.type).getSamples().map(sample => [sample.time, sample.value])).toEqual([[125.125, 121], [125.125, 122]]);
  expect(native(full, DataPower.type).getSamples()[0].evidence?.precisionMs).toBe(0.001);
  expect(full.getStreamData(DataPower.type)).toEqual([null, null, null, 210]);
});

it('preserves coordinate pairs and stationary zeroes, including invalid pair evidence and available positioning quality', async () => {
  const laps = [lap('00', track(point('00', coordinates(0, 0, '<HDOP>0.8</HDOP><HorizontalAccuracy unit="m">3</HorizontalAccuracy><VerticalAccuracy unit="ft">9</VerticalAccuracy>')),
    point('01', coordinates(0, 0)), point('02', coordinates('bad', 4)), point('03', coordinates(1, 2))))];

  const full = await activity(laps);

  for (const type of [DataLatitudeDegrees.type, DataLongitudeDegrees.type]) {
    const stream = native(full, type), selected = native(await activity(laps, [type]), type);
    expect(stream.getSamples()).toEqual(selected.getSamples());
    expect(stream.getSamples().map(s => [s.time, s.validity])).toEqual([[0, 'valid'], [1000, 'valid'], [2000, 'invalid'], [3000, 'valid']]);
    expect(stream.getSamples()[0].evidence?.coordinateQuality).toMatchObject({ hdop: 0.8, horizontalAccuracy: 3 });
    expect(stream.getSamples()[0].evidence?.coordinateQuality?.verticalAccuracy).toBeUndefined();
    expect(stream.getData().slice(0, 3)).toEqual([0, 0, null]);
  }

  expect(native(full, DataLongitudeDegrees.type).getSamples()[2].value).toBe(4);
});

it('retains independently supplied cadence and source speed alternatives while preserving established precedence', async () => {
  const laps = [lap('00', track(point('00', '<Cadence>80</Cadence>' + wrapped('<ae:RunCadence>82</ae:RunCadence>')),
    point('01', '<Cadence>bad</Cadence>' + wrapped('<ae:RunCadence>84</ae:RunCadence>')),
    point('02', '<Extensions><Speed>72</Speed><ae:TPX><ae:Speed>3</ae:Speed></ae:TPX></Extensions>'),
    point('03', '<Extensions><Speed>7.2</Speed></Extensions>'), point('04', '<foreign:Cadence>99</foreign:Cadence>')))];

  const creator = '<Creator><Name>COROS Wearables</Name></Creator>';
  const full = await activity(laps, undefined, 'Biking', creator);

  for (const type of [DataCadence.type, DataSpeed.type]) {
    const selected = await activity(laps, [type], 'Biking', creator);
    expect(native(selected, type).getSamples()).toEqual(native(full, type).getSamples());
    expect(ActivityUtilities.getImportedSourceEvidence(selected, type)).toEqual(ActivityUtilities.getImportedSourceEvidence(full, type));
  }

  expect(native(full, DataCadence.type).getSamples().map(s => s.value)).toEqual([80, 84]);
  expect(ActivityUtilities.getImportedSourceEvidence(full, DataCadence.type)?.samples.map(s => [s.value, s.validity])).toEqual([[82, 'valid'], [null, 'invalid']]);
  expect(native(full, DataSpeed.type).getSamples().map(s => s.value)).toEqual([3, 2]);
  expect(ActivityUtilities.getImportedSourceEvidence(full, DataSpeed.type)?.samples.map(s => s.value)).toEqual([20]);
});

it('keeps actual Track breaks independent of lap boundaries in custom sampling, speed and compatibility filling', async () => {
  const p = (second: string, meters: number, sensor = '') => point(second, coordinates(1, 2) + distance(meters) + sensor);

  const laps = [lap('00', track(p('00', 0, hr(120)), p('02', 4, hr(122))), track(p('04', 40), p('05', 42, hr(130)))),
    lap('06', track(p('06', 44), p('08', 48, hr(133))))];

  const full = await activity(laps);
  const samples = native(full, DataDistance.type).getSamples();
  expect(samples.map(s => s.evidence?.segmentId)).toEqual([0, 0, 1, 1, 1, 1]);
  expect(samples.map(s => s.evidence?.sourceTrackId)).toEqual([0, 0, 1, 1, 2, 2]);
  expect(samples.map(s => s.evidence?.sourceLapId)).toEqual([0, 0, 0, 0, 1, 1]);
  expect(native(full, DataDistance.type).getNativeTimingEvidence()?.recordingSegments).toEqual([{id: 0, start: 0, end: 2000}, {id: 1, start: 4000, end: 8000}]);
  expect(native(full, DataHeartRate.type).getSampledData({resolution: 1000, fill: 'linear'})).toEqual([120, 121, 122, null, null, 130, 131, 132, 133]);
  expect(full.getStreamData(DataSpeed.type)).toEqual([null, null, 2, null, null, 2, 2, null, 2]);
  expect(full.getStreamData(DataHeartRate.type)[4]).toBe(130);
  const selectedSpeed = await activity(laps, [DataSpeed.type]);
  expect(selectedSpeed.getAllStreams().map(s => s.type)).toEqual([DataSpeed.type]);
  expect(selectedSpeed.getStreamData(DataSpeed.type)).toEqual(full.getStreamData(DataSpeed.type));
  const selectedHR = await activity(laps, [DataHeartRate.type]);
  expect(native(selectedHR, DataHeartRate.type).getSamples()).toEqual(native(full, DataHeartRate.type).getSamples());
  expect(selectedHR.getStreamData(DataHeartRate.type)).toEqual(full.getStreamData(DataHeartRate.type));
});

it('does not fill an entire track from readings belonging only to a different track', async () => {
  const laps = [lap('00', track(point('00', hr(120)), point('02', hr(122))), track(point('04', power(100)), point('05', power(101))))];

  for (const selection of [undefined, [DataHeartRate.type]]) {
    const recorded = await activity(laps, selection);
    expect(recorded.getStreamData(DataHeartRate.type)).toEqual([120, null, 122, null, null, null]);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(recorded);
    expect(recorded.getStreamData(DataHeartRate.type)).toEqual([120, null, 122, null, null, null]);
  }
});

it('normalizes native swimming cadence without losing source-specific detached evidence', async () => {
  const laps = [lap('00', track(point('00', '<Cadence>0</Cadence>' + wrapped('<ae:RunCadence>50</ae:RunCadence>')),
    point('01', wrapped('<ae:RunCadence>55</ae:RunCadence>'))))];

  const full = await activity(laps, undefined, 'Swimming');
  const selected = await activity(laps, [DataStrokeRate.type], 'Swimming');
  expect(native(selected, DataStrokeRate.type).getSamples()).toEqual(native(full, DataStrokeRate.type).getSamples());
  expect(native(full, DataStrokeRate.type).getSamples().map(s => s.value)).toEqual([0, 55]);
  expect(ActivityUtilities.getImportedSourceEvidence(full, DataStrokeRate.type)?.samples.map(s => s.value)).toEqual([50]);
  expect(ActivityUtilities.getImportedSourceEvidence(selected, DataStrokeRate.type)).toEqual(ActivityUtilities.getImportedSourceEvidence(full, DataStrokeRate.type));
});

it.each([false, true])('breaks derived distance speed on supplied invalid data but retains omitted smart-recorded endpoints (%s)', async invalid => {
  const p = (second: string, fields: string) => point(second, coordinates(1, 2) + fields);
  const laps = [lap('00', track(p('00', distance(0)), p('02', distance(4)), p('03', invalid ? '<DistanceMeters>bad</DistanceMeters>' : ''), p('04', distance(10)), p('05', distance(10))))];
  const full = await activity(laps), selected = await activity(laps, [DataSpeed.type]);
  const expected = [null, null, 2, null, invalid ? null : 3, 0];
  expect(full.getStreamData(DataSpeed.type)).toEqual(expected);
  expect(selected.getStreamData(DataSpeed.type)).toEqual(expected);
  expect(selected.getAllStreams().map(s => s.type)).toEqual([DataSpeed.type]);
});

it('prevents GPS-derived speed across an explicit Track transition', async () => {
  const laps = [lap('00', track(point('00', coordinates(1, 2)), point('02', coordinates(1, 2))),
    track(point('04', coordinates(3, 4)), point('05', coordinates(3, 4))))];

  const full = await activity(laps), selected = await activity(laps, [DataSpeed.type]);
  expect(full.getStreamData(DataSpeed.type)).toEqual([null, null, 0, null, null, 0]);
  expect(selected.getStreamData(DataSpeed.type)).toEqual(full.getStreamData(DataSpeed.type));
});

it('retains explicit invalid-only and quality-only evidence without inventing a usable stream', async () => {
  const laps = [lap('00', track(point('00', '<Position><HDOP>2</HDOP></Position>' + power('bad') + hr(120)),
    point('01', '<AltitudeMeters/><Position><AltitudeMeters>123</AltitudeMeters></Position>' + hr(121))))];

  const full = await activity(laps);

  for (const type of [DataPower.type, DataLatitudeDegrees.type, DataLongitudeDegrees.type, DataAltitude.type]) {
    const selected = await activity(laps, [type]);
    const source = ActivityUtilities.getImportedSourceEvidence(full, type)!;
    expect(source).toBeDefined();
    expect(Object.isFrozen(source.samples)).toBe(true);
    expect(selected.hasStreamData(type)).toBe(false);
    expect(full.hasStreamData(type)).toBe(false);
    expect(ActivityUtilities.getImportedSourceEvidence(selected, type)).toEqual(source);
  }

  expect(ActivityUtilities.getImportedSourceEvidence(full, DataPower.type)?.samples.map(s => [s.value, s.validity])).toEqual([[null, 'invalid']]);
  expect(ActivityUtilities.getImportedSourceEvidence(full, DataLatitudeDegrees.type)?.samples[0].evidence?.coordinateQuality).toMatchObject({ hdop: 2 });
  expect(ActivityUtilities.getImportedSourceEvidence(full, DataAltitude.type)?.samples.map(s => [s.value, s.validity])).toEqual([[null, 'invalid'], [123, 'valid']]);
});

it('uses the last explicitly supplied HR at a tie, retains genuine zero and preserves native classified boundaries', async () => {
  const laps = [lap('00', track(point('00', hr(120)), point('01', hr(121)), point('01', power(100)),
    point('02', hr(0)), point('02', hr('bad')), point('03', hr(130)), point('03', hr(0)), point('04', hr(140))))];

  const full = await activity(laps), selected = await activity(laps, [DataHeartRate.type]);
  const stream = native(full, DataHeartRate.type);
  expect(stream.getSamples().map(s => [s.time, s.value, s.validity])).toEqual([[0, 120, 'valid'], [1000, 121, 'valid'], [2000, 0, 'invalid'], [2000, null, 'invalid'], [3000, 130, 'valid'], [3000, 0, 'invalid'], [4000, 140, 'valid']]);
  expect(stream.getData()).toEqual(native(selected, DataHeartRate.type).getData());
  expect(stream.getData()[3]).toBe(0);
  expect(stream.getSamples()).toEqual(native(selected, DataHeartRate.type).getSamples());
});

it('does not bridge a shared track endpoint when the next valid sensor reading is outside the sampling request', async () => {
  const laps = [lap('00', track(point('00', hr(120)), point('04', hr(124))), track(point('04', power(100)), point('12', hr(132))))];
  const selected = native(await activity(laps, [DataHeartRate.type]), DataHeartRate.type);
  expect(selected.getSampledData({resolution: 1000, fill: 'previous', end: 11000}).slice(5)).toEqual(Array(6).fill(null));
  expect(selected.getSampledData({resolution: 1000, fill: 'linear'}).slice(0, 5)).toEqual([120, 121, 122, 123, 124]);
});


it('keeps foreign or ambiguous wrapped speed out of both native observations and lap speed precedence', async () => {
  const fake = '<Extensions><foreign:TPX><foreign:Speed>99</foreign:Speed></foreign:TPX></Extensions>';
  const laps = [lap('00', track(point('00', distance(0)), point('01', distance(4) + fake)))];
  const full = await activity(laps), selected = await activity(laps, [DataSpeed.type]);
  const speed = native(full, DataSpeed.type);

  // Independent cumulative endpoints establish a calculated rate; foreign speed cannot own it.
  expect(speed.getSamples()).toMatchObject([{ time: 1000, value: 4, origin: 'calculated', evidence: { interval: { direction: 'ending', durationMs: 1000 } } }]);
  expect(native(selected, DataSpeed.type).getSamples()).toEqual(speed.getSamples());
  expect(full.getLaps()[0].getStat(DataSpeedMax.type)?.getValue()).toBe(4);
  expect(ActivityUtilities.getImportedSourceEvidence(full, DataSpeed.type)).toBeUndefined();
});

it.each([false, true])('assigns continuity by chronological Track bounds while preserving wire Track IDs (reversed=%s)', async reversed => {
  const p = (second: string, meters: number, sensor = '') => point(second, coordinates(1, 2) + distance(meters) + sensor);
  const early = track(p('00', 0, hr(100)), p('01', 2, hr(101)));
  const late = track(p('03', 30), p('04', 32));
  const laps = [lap('00', ...(reversed ? [late, early] : [early, late])), lap('05', track(p('05', 34, hr(120)), p('06', 36, hr(121))))];
  const full = await activity(laps), selected = await activity(laps, [DataSpeed.type, DataHeartRate.type, DataDistance.type]);
  const stream = native(full, DataDistance.type);
  expect(stream.getSamples().map(s => s.evidence?.segmentId)).toEqual([0, 0, 1, 1, 1, 1]);
  expect(stream.getSamples().map(s => s.evidence?.sourceTrackId)).toEqual(reversed ? [1, 1, 0, 0, 2, 2] : [0, 0, 1, 1, 2, 2]);
  expect(stream.getSamples().map(s => s.id)).toEqual(reversed ? [2, 3, 0, 1, 4, 5] : [0, 1, 2, 3, 4, 5]);
  expect(full.getStreamData(DataSpeed.type)).toEqual([null, 2, null, null, 2, 2, 2]);
  expect(selected.getStreamData(DataSpeed.type)).toEqual(full.getStreamData(DataSpeed.type));
  const heart = native(full, DataHeartRate.type);
  expect(heart.getSampledData({resolution: 1000, fill: 'linear'})).toEqual([100, 101, null, null, null, 120, 121]);
  expect(heart.getSampledData({resolution: 1000, fill: 'previous', end: 5000})).toEqual([100, 101, null, null, null]);
  expect(native(selected, DataHeartRate.type).getSamples()).toEqual(heart.getSamples());
});

it('keeps three reversed and sparse Tracks in their own continuity groups within the lap', async () => {
  const p = (second: string, meter: number, sensor = '') => point(second, coordinates(1, 2) + distance(meter) + sensor);

  const laps = [lap('00', track(p('06', 60, hr(130)), p('07', 62)), track(p('00', 0, hr(110)), p('01', 2, hr(112))), track(p('03', 30), p('04', 32))),
    lap('08', track(p('08', 64), p('09', 66, hr(133))))];

  const full = await activity(laps), selected = await activity(laps, [DataDistance.type, DataHeartRate.type, DataSpeed.type]);
  const d = native(full, DataDistance.type);
  expect(d.getSamples().map(s => s.evidence?.segmentId)).toEqual([0, 0, 1, 1, 2, 2, 2, 2]);
  expect(d.getSamples().map(s => s.evidence?.sourceTrackId)).toEqual([1, 1, 2, 2, 0, 0, 3, 3]);
  expect(d.getSamples()).toEqual(native(selected, DataDistance.type).getSamples());
  expect(full.getStreamData(DataSpeed.type)).toEqual([null, 2, null, null, 2, null, null, 2, 2, 2]);
  expect(selected.getStreamData(DataSpeed.type)).toEqual(full.getStreamData(DataSpeed.type));
  expect(native(full, DataHeartRate.type).getSampledData({resolution:1000, fill:'linear'}).slice(2, 6)).toEqual([null, null, null, null]);
});

it.each([false, true])('does not erase an invalid cumulative endpoint before a later valid point in the same projected slot (exactTie=%s)', async exactTie => {
  const p = (second: string, meters: number) => point(second, coordinates(1, 2) + distance(meters));
  const laps = [lap('00', track(p('00', 0), p('01', 2), p(exactTie ? '02.400' : '02.100', -1), p('02.400', 4), p('03', 6)))];
  const full = await activity(laps), selected = await activity(laps, [DataSpeed.type, DataDistance.type]);
  const expected = [null, 2, exactTie ? 1.429 : null, 3.333];
  expect(full.getStreamData(DataDistance.type)).toEqual([0, 2, 4, 6]);
  expect(full.getStreamData(DataSpeed.type)).toEqual(expected);
  expect(selected.getStreamData(DataSpeed.type)).toEqual(expected);
  expect(native(selected, DataDistance.type).getSamples()).toEqual(native(full, DataDistance.type).getSamples());
  expect(native(full, DataDistance.type).getSamples().map(s => [s.value,s.validity])).toEqual([[0,'valid'],[2,'valid'],[-1,'invalid'],[4,'valid'],[6,'valid']]);
  const rates = native(full, DataSpeed.type).getSamples();

  expect(rates.map(sample => [sample.time, sample.evidence?.interval?.durationMs])).toEqual(exactTie ? [[1000, 1000], [2400, 1400], [3000, 600]] : [[1000, 1000], [3000, 600]]);
  expect(rates[rates.length - 1].value).toBeCloseTo(10 / 3, 10);
  expect(full.getLaps()[0].getStat(DataSpeedMax.type)?.getValue()).toBeCloseTo(10 / 3, 8);
});

it('seeds each segmented display from the winning projected cadence including a last tied zero', async () => {
  const first = track(point('00', distance(0)), point('01', '<Cadence>90</Cadence>'), point('01', '<Cadence>0</Cadence>'));
  const second = track(point('03', distance(30)), point('04', distance(32)));

  for (const selection of [undefined, [DataCadence.type]]) {
    const single = await activity([lap('00', first)], selection), segmented = await activity([lap('00', first, second)], selection);
    expect(single.getStreamData(DataCadence.type)).toEqual([0,0]);
    expect(segmented.getStreamData(DataCadence.type)).toEqual([0,0,null,null,null]);
    expect(native(segmented, DataCadence.type).getSamples().map(s => s.value)).toEqual([90,0]);
  }
});

it.each([false, true])('retains the last supplied cadence through a tied blank field (wrapped=%s)', async isWrapped => {
  const blank = isWrapped ? wrapped('<ae:RunCadence> </ae:RunCadence>') : '<Cadence/>';
  const laps = [lap('00', track(point('00','<Cadence>90</Cadence>'),point('00', blank),point('01','<Cadence>88</Cadence>')))];

  for (const selection of [undefined, [DataCadence.type]]) {
    const result = await activity(laps, selection);
    expect(result.getStreamData(DataCadence.type)).toEqual([90,88]);
    expect(native(result, DataCadence.type).getSamples().map(s => [s.value,s.validity])).toEqual([[90,'valid'],[null,'missing'],[88,'valid']]);
  }
});

it('retains originally timed pre-start points independently of rounded compatibility eligibility', async () => {
  const p = (second: string, meter: number, rate: number) => point(second, coordinates(1,2) + distance(meter) + hr(rate));
  const laps = [lap('01', track(p('00.490',0,100),p('00.510',1,101),p('01.900',4,120),p('03',6,121)))];
  const full = await activity(laps), selected = await activity(laps,[DataDistance.type,DataHeartRate.type,DataSpeed.type]);
  expect(native(full, DataDistance.type).getSamples().map(s => [s.time,s.value])).toEqual([[-510,0],[-490,1],[900,4],[2000,6]]);
  expect(native(selected, DataDistance.type).getSamples()).toEqual(native(full, DataDistance.type).getSamples());
  expect(full.getStreamData(DataDistance.type)).toEqual([null,4,6]);
  expect(full.getStreamData(DataHeartRate.type)).toEqual([null,120,121]);
  expect(full.getStreamData(DataSpeed.type)).toEqual([null,null,1.818]);
  expect(native(full, DataSpeed.type).getSamples()).toMatchObject([{ time: 2000, origin: 'calculated', evidence: { interval: { direction: 'ending', durationMs: 1100 } } }]);
  expect(selected.getStreamData(DataSpeed.type)).toEqual(full.getStreamData(DataSpeed.type));
  expect(full.generateTimeStream().getData()).toEqual([null,1,2]);
  expect(full.getLaps()[0].getStat(DataSpeedMax.type)?.getValue()).toBeCloseTo(2 / 1.1, 8);
});

it('retains a timed point beyond the last lap bounds without extending compatibility occupancy', async () => {
  const laps = [lap('00', track(point('00',power(200)),point('10',power(250)))),
    lap('01',track(point('01',power(201)),point('03.000125',power(203))))];

  const full = await activity(laps), selected = await activity(laps,[DataPower.type]);
  const stream = native(full,DataPower.type);
  expect(stream.getSamples().map(s => [s.time,s.value])).toEqual([[0,200],[1000,201],[3000.125,203],[10000,250]]);
  expect(stream.getData()).toEqual([200,201,null,203]);
  expect(selected.getStreamData(DataPower.type)).toEqual(stream.getData());
  expect(full.generateTimeStream().getData()).toEqual([0,1,null,3]);
});


it('pre-start HR evidence cannot extend native calculated coverage into a display-filled slot', async () => {
  const laps = [lap('01', track(point('00.510',hr(100)),point('01',power(200)),point('02',hr(120)),point('03',hr(121))))];

  for (const selection of [undefined, [DataHeartRate.type]]) {
    const result = await activity(laps,selection);
    expect(native(result, DataHeartRate.type).getSamples().map(s => [s.time,s.value])).toEqual([[-490,100],[1000,120],[2000,121]]);
    expect(result.getStreamData(DataHeartRate.type)).toEqual([120,120,121]);
    expect(heartRateScoringSamples(heartRateRecording(result)!)).toEqual([{duration:1,hr:120},{duration:2,hr:121}]);
  }
});


it('orders Tracks that begin together by their bounds while keeping tied field source order', async () => {
  const p = (second: string, meter: number) => point(second, coordinates(1,2) + distance(meter));
  const laps = [lap('00', track(p('00',0),p('04',8)), track(p('00',0),p('02',4))), lap('05',track(p('05',10),p('06',12)))];
  const full = await activity(laps), selected = await activity(laps,[DataSpeed.type,DataDistance.type]);
  const stream = native(full,DataDistance.type);
  expect(stream.getSamples().map(s => s.evidence?.sourceTrackId)).toEqual([0,1,1,0,2,2]);
  expect(stream.getSamples().map(s => s.evidence?.segmentId)).toEqual([1,0,0,1,1,1]);
  expect(full.getStreamData(DataSpeed.type)).toEqual([null,null,2,null,null,2,2]);
  expect(selected.getStreamData(DataSpeed.type)).toEqual(full.getStreamData(DataSpeed.type));
});

it.each([[false,false],[false,true],[true,false],[true,true]])('continues the preceding lap from its chronological terminal Track (reversed=%s, absentEndpoint=%s)', async (reversed, absentEndpoint) => {
  const p = (second: string, meter: number, rate: number) => point(second, coordinates(1,2) + distance(meter) + hr(rate));
  const long = track(p('00',0,100),p('01',2,102),absentEndpoint ? point('06',coordinates(1,2)) : p('06',12,112));
  const nested = track(p('02',4,104),p('03',6,106));
  const laps = [lap('00', ...(reversed ? [nested,long] : [long,nested])),lap('07',track(p('07',14,114),p('08',16,116)))];
  const full = await activity(laps), selected = await activity(laps,[DataSpeed.type,DataHeartRate.type,DataDistance.type]);
  const d = native(full,DataDistance.type), heart = native(full,DataHeartRate.type);
  expect(d.getSamples().map(s => s.evidence?.segmentId)).toEqual(absentEndpoint ? [0,0,1,1,0,0] : [0,0,1,1,0,0,0]);
  const longId = reversed ? 1 : 0, nestedId = reversed ? 0 : 1;
  const trackIds = [longId, longId, nestedId, nestedId, ...(absentEndpoint ? [] : [longId]), 2, 2];
  expect(d.getSamples().map(s => s.evidence?.sourceTrackId)).toEqual(trackIds);
  expect(d.getNativeTimingEvidence()?.recordingSegments).toEqual([{id:0,start:0,end:8000},{id:1,start:2000,end:3000}]);
  expect(full.getStreamData(DataSpeed.type)).toEqual([null,2,null,2,null,null,null,absentEndpoint?null:2,2]);
  expect(selected.getStreamData(DataSpeed.type)).toEqual(full.getStreamData(DataSpeed.type));
  expect(native(selected,DataDistance.type).getSamples()).toEqual(d.getSamples());
  expect(native(selected,DataHeartRate.type).getSamples()).toEqual(heart.getSamples());
  expect(heart.getSampledData({resolution:1000,fill:'linear'})).toEqual([100,102,104,106,null,null,absentEndpoint?null:112,114,116]);
});

it.each([[false,false],[false,true],[true,false],[true,true]])('continues a tied chronological endpoint from each winning field (reversed=%s, complementary=%s)', async (reversed, complementary) => {
  const p = (second: string, meter: number, rate: number) => point(second, coordinates(1,2) + distance(meter) + hr(rate));
  const long = track(p('00',0,100),p('01',2,102),point('06',coordinates(1,2) + hr(112) + (complementary ? '' : distance(12))));
  const nested = track(p('02',4,104),p('03',6,106),point('06',coordinates(1,2) + distance(12) + (complementary ? '' : hr(113))));
  const laps = [lap('00', ...(reversed ? [nested,long] : [long,nested])),lap('07',track(p('07',14,114),p('08',16,116)))];
  const full = await activity(laps), selected = await activity(laps,[DataSpeed.type,DataHeartRate.type,DataDistance.type]);

  for (const type of [DataDistance.type,DataHeartRate.type]) {
    const stream = native(full,type), narrow = native(selected,type);
    expect(narrow.getSamples()).toEqual(stream.getSamples());
    expect(narrow.getNativeTimingEvidence()).toEqual(stream.getNativeTimingEvidence());
    const samples = stream.getSamples();
    const endpoint = samples.filter(sample => sample.time === 6000).slice(-1)[0]!;
    const continued = samples.find(sample => sample.time === 7000)!;
    expect(continued.evidence?.segmentId).toBe(endpoint.evidence?.segmentId);
    expect(continued.evidence?.sourceTrackId).toBe(2);
    expect(endpoint.evidence?.sourceTrackId).toBe(complementary ? (type === DataDistance.type ? (reversed ? 0 : 1) : (reversed ? 1 : 0)) : 1);
  }

  expect(full.getStreamData(DataSpeed.type)[7]).toBe(2);
  expect(selected.getStreamData(DataSpeed.type)).toEqual(full.getStreamData(DataSpeed.type));
});

it.each([[false, false], [true, false], [false, true], [true, true]])('samples a shared terminal cadence endpoint by explicit field ownership (reversed=%s, invalid=%s)', async (reversed, invalid) => {
  const cadence = (value: string | number) => `<Cadence>${value}</Cadence>`;
  const long = track(point('00', cadence(80)), point('06', cadence(86)));
  const nested = track(point('02', coordinates(1, 2)), point('06', cadence(invalid ? 'bad' : ' ')));
  const laps = [lap('00', ...(reversed ? [nested, long] : [long, nested])), lap('07', track(point('07', coordinates(1, 2)), point('09', cadence(89))))];
  const full = native(await activity(laps), DataCadence.type);
  const selected = native(await activity(laps, [DataCadence.type]), DataCadence.type);
  const tied = full.getSamples().filter(s => s.time === 6000);
  expect(tied.map(s => s.validity)).toEqual(reversed ? [invalid ? 'invalid' : 'missing', 'valid'] : ['valid', invalid ? 'invalid' : 'missing']);
  expect(tied.map(s => s.evidence?.sourceTrackId)).toEqual([0, 1]);
  const nonValid = tied.find(s => s.validity !== 'valid');
  expect(nonValid?.evidence?.segmentId === undefined).toBe(!invalid);
  expect(selected.getSamples()).toEqual(full.getSamples());
  expect(selected.getNativeTimingEvidence()).toEqual(full.getNativeTimingEvidence());
  const shouldFill = !invalid || reversed;

  for (const stream of [full, selected]) {
    expect(stream.getSampledData({resolution: 1000, start: 6000, end: 10000, fill: 'previous'})).toEqual([86, shouldFill ? 86 : null, shouldFill ? 86 : null, 89]);
    expect(stream.getSampledData({resolution: 1000, start: 6000, end: 10000, fill: 'linear'})).toEqual([86, shouldFill ? 87 : null, shouldFill ? 88 : null, 89]);
  }
});

it.each([undefined, [DataHeartRate.type]])('keeps the explicit fractional TCX start and terminal observation through precise crop (%p)', async selection => {
  const laps = (end: string) => [lap('00.000125', track(point('00.000125', hr(120)), point(end, hr(140))))];
  const full = await activity(laps('02.000750'), selection), other = await activity(laps('02.000500'), selection);
  expect(full.getRecordingTimeline!()).toEqual({ originFractionMs: 0, start: 0.125, end: 2000.75 });
  expect(() => other.transferStreamsFrom!(full)).toThrow('alignment');
  const unchanged = full.clone!();
  ActivityUtilities.cropTime(unchanged, unchanged.startDate, unchanged.endDate);
  expect(native(unchanged, DataHeartRate.type).getSamples()).toEqual(native(full, DataHeartRate.type).getSamples());
  const oneSided = full.clone!();
  ActivityUtilities.cropTime(oneSided, new Date(+oneSided.startDate + 1000));
  expect(native(oneSided, DataHeartRate.type).getSamples().map(sample => [sample.time, sample.value])).toEqual([[1000.75, 140]]);
  expect(oneSided.getRecordingTimeline!().end).toBe(1000.75);

  full.cropPrecise!({ start: 0, end: 2000.625 });
  expect(native(full, DataHeartRate.type).getSamples().map(sample => [sample.time, sample.value])).toEqual([[0, 120], [2000.625, 140]]);
});


it.each([undefined, [DataHeartRate.type]])('keeps authoritative TCX lap statistics on the unchanged exact window (%p)', async selection => {
  const tracks = track(point('00.000250', hr(120) + distance(0)), point('02.000750', hr(140) + distance(17)));
  const child = await activity([lap('00.000250', '<TotalTimeSeconds>2</TotalTimeSeconds><DistanceMeters>17</DistanceMeters><Calories>31</Calories>', tracks)], selection);
  const original = child.getLaps()[0];
  const values = [DataEnergy.type, DataTimerTime.type, DataDistance.type].map(type => original.getStat(type)?.getValue());
  expect(values).toEqual([31, 2, 17]);
  child.cropPrecise!({ start: 0, end: 2000.5 });
  expect(child.getLaps()).toHaveLength(1);
  expect([DataEnergy.type, DataTimerTime.type, DataDistance.type].map(type => child.getLaps()[0].getStat(type)?.getValue())).toEqual(values);
  expect(child.getLaps()[0].sourceLap).toBeUndefined();
});


it.each([undefined, [DataHeartRate.type]])('preserves both authoritative elapsed TCX endpoints and actual trackpoint bounds (%p)', async selection => {
  const cases = [
    { start: '00', timer: 5, endPoint: '02', startMs: 0, endMs: 5000 },
    { start: '00.000250', timer: 5, endPoint: '02.000750', startMs: 0.25, endMs: 5000.25 },
    { start: '00.000250', timer: 5.0005, endPoint: undefined, startMs: 0.25, endMs: 5000.75 },
    { start: '00.000250', timer: 1, endPoint: '02.000750', startMs: 0.25, endMs: 2000.75 },
    { start: '00.000250', timer: undefined, endPoint: '02.000750', startMs: 0.25, endMs: 2000.75 }
  ];

  for (const { start, timer, endPoint, startMs, endMs } of cases) {
    const summary = `${timer === undefined ? '' : `<TotalTimeSeconds>${timer}</TotalTimeSeconds>`}<DistanceMeters>17</DistanceMeters><Calories>31</Calories>`;
    const tracks = endPoint === undefined ? '' : track(point(start, hr(120) + distance(0)), point(endPoint, hr(140) + distance(17)));
    const child = await activity([lap(start, summary, tracks)], selection);
    expect(child.getRecordingTimeline!()).toEqual({ originFractionMs: 0, start: startMs, end: endMs });
    expect(recordingRowBounds(child, child.getLaps()[0])).toEqual({ start: startMs, end: endMs });
    const original = child.getLaps()[0].toJSON();
    const originalNative = child.toJSON().laps[0];
    const whole = child.clone!();
    whole.cropPrecise!({ start: 0, end: endMs - startMs });
    expect(whole.getLaps()[0].sourceLap).toBeUndefined();
    expect(whole.getLaps()[0].toJSON().stats).toEqual(original.stats);

    if (endMs > 4000) {
      for (const window of [{ start: 0, end: 2000 }, { start: 3000, end: 4000 }]) {
        const partial = child.clone!();
        partial.cropPrecise!(window);
        expect(partial.getLaps()).toHaveLength(1);
        const retained = partial.getLaps()[0];
        const offsets = startMs % 1 || endMs % 1 ? { start: startMs % 1, end: endMs % 1 } : undefined;
        const source = { ...original };

        if (offsets) source.sourceDateOffsets = offsets;

        if (originalNative.generatedStatTypes) source.generatedStatTypes = originalNative.generatedStatTypes;

        if (originalNative.nonFiniteStats) source.nonFiniteStats = originalNative.nonFiniteStats;
        expect(retained.sourceLap).toEqual(source);
        expect(retained.getStat(DataEnergy.type)).toBeUndefined();
        expect(retained.getStat(DataTimerTime.type)?.getValue()).not.toBe(timer);
        expect(recordingRowBounds(partial, retained)).toEqual({ start: 0, end: window.end - window.start });

        if (window.start === 3000 && endPoint !== undefined) {
          expect(native(partial, DataHeartRate.type).getSamples()).toEqual([]);
          expect(partial.getStreamData(DataHeartRate.type).every(value => value === null)).toBe(true);
        }
      }
    }
  }
});

it('retains the synthetic independent sparse TCX peak across exact one-, two- and three-second windows', async () => {
  const seconds = (value: number) => value.toFixed(3).padStart(6, '0');

  const rows = [...Array.from({ length: 10 }, (_, index) => [index * 1.5, 100]), [15, 748], [16.5, 692], [17.5, 494], [19, 90],
    ...Array.from({ length: 10 }, (_, index) => [22 + index * 1.5, 100])];

  const laps = [lap('00', track(...rows.map(([time, watts]) => point(seconds(time), power(watts)))))];

  for (const include of [undefined, [DataPower.type]]) {
    const recorded = await activity(laps, include);
    const curve = ActivityUtilities.calculateMeanMaxPower(recorded, [1, 2, 3]).toJSON().PowerCurve;

    expect(curve.map(item => item.power)).toEqual([748, 734, 687]);
  }
});

it.each([0, 1, 1000, 3000, 5000])('keeps power support invariant under a %s ns timestamp phase shift', async nanos => {
  const epoch = Date.UTC(2026, 0, 1, 10, 0, 0);

  for (const offset of [0, 91000]) {
    let milliseconds = offset;

    const points = Array.from({ length: 42 }, (_, index) => {
      if (index) milliseconds += index === 15 || index === 16 ? 3000 : 2000;
      const timestamp = new Date(epoch + milliseconds).toISOString().replace('Z', String(nanos).padStart(6, '0') + 'Z');

      return `<Trackpoint><Time>${timestamp}</Time>${power(index === 15 ? 748 : index >= 26 && index <= 29 ? 687 : 100)}</Trackpoint>`;
    });

    for (const selection of [undefined, [DataPower.type]]) {
      const recorded = await activity([lap('00', track(...points))], selection);
      const samples = native(recorded, DataPower.type).getSamples();

      for (const candidate of [recorded, EventImporterJSON.getActivityFromJSON(recorded.toJSON())]) {
        expect(native(candidate, DataPower.type).getSamples()).toEqual(samples);
        const timing = powerIntervals(candidate).timing;
        const peak = timing.intervals.filter(interval => interval.sample.value === 748);

        expect(peak).toHaveLength(1);
        expect(shiftRecordingTime(peak[0].end, -peak[0].start)).toBe(2000);
        expect(ActivityUtilities.calculateMeanMaxPower(candidate, [1, 2, 3]).toJSON().PowerCurve.map(item => item.power)).toEqual([748, 748, 687]);
      }
    }
  }
});

it.each([-1, 0, 1])('retains the exact delivery phase for a TCX power recording (%s ns)', async delta => {
  const epoch = Date.UTC(2026, 0, 1, 10, 0, 0), period = 1800016000;

  const rows = Array.from({ length: 42 }, (_, index) => ({
    ticks: index * period + (index < 15 ? 0 : period / 2 + (index === 15 ? 0 : index < 18 ? -1000 : delta)),
    watts: index === 14 ? 748 : index >= 26 && index <= 29 ? 687 : 100
  }));

  const points = rows.map(({ ticks, watts }) => {
    const timestamp = new Date(epoch + Math.floor(ticks / 1000000)).toISOString().replace('Z', String(ticks % 1000000).padStart(6, '0') + 'Z');

    return `<Trackpoint><Time>${timestamp}</Time>${power(watts)}</Trackpoint>`;
  });

  for (const selection of [undefined, [DataPower.type]]) {
    const recorded = await activity([lap('00', track(...points))], selection);

    for (const candidate of [recorded, EventImporterJSON.getActivityFromJSON(recorded.toJSON())]) {
      expect(native(candidate, DataPower.type).getSamples().map(({ time, value }) => [Math.round(time * 1000000), value])).toEqual(rows.map(row => [row.ticks, row.watts]));
      const timing = powerIntervals(candidate).timing;
      const peak = timing.intervals.find(interval => interval.sample.value === 748);

      expect(timing.issues.some(issue => issue.kind === 'recovered-delivery')).toBe(delta < 0);
      expect(peak?.start).toBe(rows[14].ticks / 1000000);

      if (delta < 0) expect(peak!.end - peak!.start).toBeGreaterThanOrEqual(2000);
      else expect(peak?.end).toBe(15 * period / 1000000);
      expect(ActivityUtilities.calculateMeanMaxPower(candidate, [1, 2, 3]).toJSON().PowerCurve.map(item => item.power)).toEqual([748, delta < 0 ? 748 : 687, 687]);
    }
  }
});

it.each(['TCX', 'GPX'])('keeps an exact long step from extending power support at a distant %s timestamp', async format => {
  const epoch = Date.UTC(2026, 0, 1, 10, 0, 0), unit = BigInt(1000000000);
  const period = BigInt('1800000000002'), origin = BigInt(4400000) * unit;
  const stamp = (ticks: bigint) => new Date(epoch + Number(ticks / unit)).toISOString().replace('Z', String(ticks % unit).padStart(9, '0') + 'Z');

  const rows = Array.from({ length: 42 }, (_, index) => ({
    ticks: origin + BigInt(index) * period + (index >= 15 ? period / BigInt(2) : BigInt(0)),
    watts: index === 14 ? 748 : index >= 26 && index <= 29 ? 687 : 100
  }));

  for (const includeTypes of [undefined, [DataPower.type]]) {
    let recorded: ActivityInterface;

    if (format === 'TCX') {
      const points = rows.map(row => `<Trackpoint><Time>${stamp(row.ticks)}</Time>${power(row.watts)}</Trackpoint>`);
      recorded = await activity([lap('00', track(...points))], includeTypes);
    } else {
      const point = (ticks: bigint, watts: number) => `<trkpt lat="1" lon="2"><time>${stamp(ticks)}</time><extensions><power>${watts}</power></extensions></trkpt>`;

      const xml = `<gpx version="1.1" creator="Synthetic" xmlns="http://www.topografix.com/GPX/1/1"><trk><type>Cycling</type>
        <trkseg>${point(BigInt(0), 100)}</trkseg><trkseg>${rows.map(row => point(row.ticks, row.watts)).join('')}</trkseg></trk></gpx>`;

      const options = new ActivityParsingOptions({ generateUnitStreams: false, streams: { includeTypes } });
      recorded = (await EventImporterGPX.getFromString(xml, DOMParser, options)).getFirstActivity();
    }

    for (const candidate of [recorded, EventImporterJSON.getActivityFromJSON(recorded.toJSON())]) {
      const samples = native(candidate, DataPower.type).getSamples();
      const peak = powerIntervals(candidate).timing.intervals.find(interval => interval.sample.value === 748);

      expect(samples.find(sample => sample.value === 748)?.time).toBe(Number(`${rows[14].ticks}e-9`));
      expect(peak?.start).toBe(Number(`${rows[14].ticks}e-9`));
      expect(peak?.end).toBe(Number(`${rows[14].ticks + period}e-9`));
      expect(ActivityUtilities.calculateMeanMaxPower(candidate, [1, 2, 3]).toJSON().PowerCurve.map(item => item.power)).toEqual([748, 687, 687]);
    }
  }
});

it.each([false, true])('closes HR track endpoints before the next TCX segment (fractional separation=%s)', async fractional => {
  const start = Date.UTC(2026, 0, 1, 10, 0, 0);
  const at = (second: number, value: number, fraction = '.000Z') => `<Trackpoint><Time>${new Date(start + second * 1000).toISOString().replace('.000Z', fraction)}</Time>${hr(value)}</Trackpoint>`;
  const laps = [lap('00', track(at(0, 100), at(60, 160)), track(at(60, 160, fractional ? '.000001Z' : '.000Z'), at(120, 160)))];

  for (const selection of [undefined, [DataHeartRate.type]]) {
    const a = await activity(laps, selection);

    expect(a.getStat('Average Heart Rate')?.getValue()).toBe(145);
    fileHeartRateCalibration.set(a, { lactateThresholdHR: 160 });
    expect(ActivityUtilities.evaluateTrainingStressScore(a).hr).toMatchObject({ method: 'HR', score: 3.3 });
    fileHeartRateCalibration.set(a, { lactateThresholdHR: 160, restingHeartRate: 50, maxHeartRate: 190 });
    expect(ActivityUtilities.evaluateTrainingStressScore(a).hr).toMatchObject({ method: 'HR', score: 3.3 });
  }
});

it.each([-1, 0, 1])('uses the exact guarded HR averaging cutoff for fractional TCX time (delta=%s µs)', async delta => {
  const readings = ['00.000000', '01.000200', '02.000400', '03.000600', '04.000800', `05.${String(501100 + delta).padStart(6, '0')}`];
  const laps = [lap('00', track(...readings.map((second, index) => point(second, hr(index < 5 ? 120 : 200)))))];

  expect((await activity(laps, [DataHeartRate.type])).getStat('Average Heart Rate')?.getValue()).toBe(delta < 0 ? 131 : 128);
});
