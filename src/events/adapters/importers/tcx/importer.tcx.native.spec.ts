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
  expect(full.hasStreamData(DataSpeed.type)).toBe(false);
  expect(selected.hasStreamData(DataSpeed.type)).toBe(false);
  expect(full.getLaps()[0].getStat(DataSpeedMax.type)?.getValue()).toBe(4);
  expect(ActivityUtilities.getImportedSourceEvidence(full, DataSpeed.type)).toBeUndefined();
});
