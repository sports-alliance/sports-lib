import { DOMParser } from '@xmldom/xmldom';
import { ActivityParsingOptions } from '../../../../activities/activity-parsing-options';
import { ActivityInterface } from '../../../../activities/activity.interface';
import { DataLatitudeDegrees } from '../../../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../../../data/data.longitude-degrees';
import { DataHeartRate } from '../../../../data/data.heart-rate';
import { DataPower } from '../../../../data/data.power';
import { DataSpeed } from '../../../../data/data.speed';
import { DataCadence } from '../../../../data/data.cadence';
import { hasNativeRecording, isInternalStream } from '../../../../streams/stream-views';
import { ActivityUtilities } from '../../../utilities/activity.utilities';
import { EventImporterGPX } from './importer.gpx';

const date = '2026-01-01T10:00:';

const point = (time: string, coordinates = 'lat="1" lon="2"', content = '', extensions = '') =>
  `<trkpt ${coordinates}><time>${time.includes('T') || /^\d{13}$/.test(time) ? time : date + time + 'Z'}</time>${content}<extensions>${extensions}</extensions></trkpt>`;

const gpx = (...segments: string[][]) => `<gpx version="1.1" creator="Synthetic" xmlns="http://www.topografix.com/GPX/1/1"
  xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v2" xmlns:gpxdata="http://www.cluetrust.com/XML/GPXDATA/1/0">
  <trk><type>Running</type>${segments.map(segment => `<trkseg>${segment.join('')}</trkseg>`).join('')}</trk></gpx>`;

async function activity(xml: string, includeTypes?: string[]) {
  return (await EventImporterGPX.getFromString(xml, DOMParser,
    new ActivityParsingOptions({ generateUnitStreams: false, streams: { includeTypes } }))).getFirstActivity();
}

function native(a: ActivityInterface, type: string) {
  const stream = a.getStream(type);

  if (!isInternalStream(stream) || !hasNativeRecording(stream)) throw new Error('Expected native GPX recording');

  return stream;
}

it('retains fractional, duplicate and out-of-order atomic coordinates, including genuine stationary zero coordinates', async () => {
  const xml = gpx([
    point('01.250', 'lat="1" lon="2"'),
    point('00.125', 'lat="0" lon="0"', '<hdop>0.8</hdop><vdop>1.2</vdop><pdop>1.4</pdop><fix>3d</fix><sat>8</sat>', '<horizontalAccuracy>3</horizontalAccuracy><verticalAccuracy>4</verticalAccuracy>'),
    point('00.125', 'lat="0" lon="0"'), point('00.625', 'lat="0" lon="0"')
  ]);

  const full = await activity(xml);
  const lat = native(full, DataLatitudeDegrees.type), lon = native(full, DataLongitudeDegrees.type);

  expect(lat.getSamples().map(({ id, time, value, origin }) => [id, time, value, origin])).toEqual([
    [1, 0, 0, 'recorded'], [2, 0, 0, 'recorded'], [3, 500, 0, 'recorded'], [0, 1125, 1, 'recorded']
  ]);
  expect(lon.getSamples().map(({ id, time, value }) => [id, time, value])).toEqual([[1, 0, 0], [2, 0, 0], [3, 500, 0], [0, 1125, 2]]);
  expect(lat.getSamples()[0].evidence?.coordinateQuality).toMatchObject({ horizontalAccuracy: 3, verticalAccuracy: 4, hdop: 0.8, vdop: 1.2, pdop: 1.4, fix: '3d', satellites: 8 });
  expect(lon.getSamples()[0].evidence?.coordinateQuality).toEqual(lat.getSamples()[0].evidence?.coordinateQuality);
  expect(lat.getNativeTimingEvidence()?.timestampPrecisionMs).toBe(1);
  expect(lat.getData()[0]).toBe(0);
  expect(lon.getData()[0]).toBe(0);

  for (const stream of [lat, lon]) {
    const selected = native(await activity(xml, [stream.type]), stream.type);
    expect(selected.getSamples()).toEqual(stream.getSamples());
    expect(selected.getNativeTimingEvidence()).toEqual(stream.getNativeTimingEvidence());
    expect(selected.getData()).toEqual(stream.getData());
    expect(Object.isFrozen(selected.getData())).toBe(true);
    expect(Object.isFrozen(selected.getSamples()[0].evidence?.coordinateQuality)).toBe(true);
  }
});

it('keeps explicit invalid pairs atomic and preserves fix evidence without inventing a usable coordinate', async () => {
  const xml = gpx([
    point('00', 'lat="0" lon="10"'), point('01', 'lat="91" lon="11"'),
    point('02', 'lon="12"'), point('03', 'lat="0" lon="12"'),
    point('04', 'lat="2" lon="13"', '<fix>none</fix>'), point('05', 'lat="3" lon="14"')
  ]);

  const a = await activity(xml);
  const lat = native(a, DataLatitudeDegrees.type), lon = native(a, DataLongitudeDegrees.type);

  for (const stream of [lat, lon]) {
    expect(stream.getSamples().map(sample => sample.validity)).toEqual(['valid', 'invalid', 'invalid', 'valid', 'invalid', 'valid']);
    expect(stream.getData()[1]).toBeNull();
    expect(stream.getData()[2]).toBeNull();
    expect(stream.getData()[4]).toBeNull();
    expect(stream.getSamples()[4].evidence?.coordinateQuality?.fix).toBe('none');
  }

  expect(lat.getData()[0]).toBe(0);
  expect(lon.getSamples()[1].value).toBe(11);
});

it('preserves fractional timing beyond the compatibility Date resolution and mixed precision', async () => {
  const xml = gpx([point('00.123456', 'lat="1" lon="2"'), point('00.123457', 'lat="2" lon="3"'),
    point('01.5', 'lat="3" lon="4"')]);

  const stream = native(await activity(xml), DataLatitudeDegrees.type);
  const samples = stream.getSamples();

  expect(samples[0].time).toBeCloseTo(0.456, 8);
  expect(samples[1].time).toBeCloseTo(0.457, 8);
  expect(samples[2].time).toBe(1377);
  expect(samples.map(sample => sample.evidence?.precisionMs)).toEqual([0.001, 0.001, 100]);
  expect(samples.map(sample => sample.value)).toEqual([1, 2, 3]);
});

it('retains segments and independent eligible sensor timings with no custom filling across their break', async () => {
  const xml = gpx([
    point('00', 'lat="1" lon="2"', '', '<power>200</power><heartrate>120</heartrate>'),
    point('01.250', undefined, '', '<gpxtpx:TrackPointExtension><gpxtpx:hr>122</gpxtpx:hr></gpxtpx:TrackPointExtension>')
  ], [point('04.250', undefined, '', '<power>220</power><gpxdata:hr>130</gpxdata:hr>'), point('05.250')]);

  const full = await activity(xml);

  for (const type of [DataLatitudeDegrees.type, DataPower.type, DataHeartRate.type]) {
    const stream = native(full, type), selected = native(await activity(xml, [type]), type);
    expect(stream.getNativeTimingEvidence()?.discontinuities).toEqual([{ start: 1250, end: 4250 }]);
    expect(stream.getSamples().map(sample => sample.evidence?.segmentId)).toContain(1);
    expect(stream.getSamples()).toEqual(selected.getSamples());
    expect(stream.getNativeTimingEvidence()).toEqual(selected.getNativeTimingEvidence());
    expect(stream.getData()).toEqual(selected.getData());

    for (const fill of ['previous', 'linear'] as const) {
      expect(stream.getSampledData({ resolution: 1000, fill }).slice(2, 4)).toEqual([null, null]);
    }
  }

  const hr = native(full, DataHeartRate.type);
  expect(hr.getSamples().map(sample => sample.evidence?.sourceId ?? hr.getNativeTimingEvidence()?.sourceId)).toEqual([
    expect.stringContaining('heartrate'), expect.stringContaining('TrackPointExtension'), expect.stringContaining('GPXDATA')
  ]);
});

it('distinguishes supplied invalid readings, omitted fields and zeroes in timestamp ties', async () => {
  const xml = gpx([
    point('00.125', undefined, '', '<power>200</power><heartrate>120</heartrate><cadence>80</cadence>'),
    point('00.125', undefined, '', '<heartrate>125</heartrate>'),
    point('00.125', undefined, '', '<power>0</power><heartrate>0</heartrate><cadence>0</cadence>'),
    point('01.125', undefined, '', '<power>bad</power><cadence>bad</cadence><gpxtpx:TrackPointExtension><gpxtpx:speed>0</gpxtpx:speed></gpxtpx:TrackPointExtension>'),
    point('02.125', undefined, '', '<power>220</power><gpxtpx:TrackPointExtension><gpxtpx:speed>-1</gpxtpx:speed></gpxtpx:TrackPointExtension>'),
    point('03.125', undefined, '', '<gpxtpx:TrackPointExtension><gpxtpx:speed>3</gpxtpx:speed></gpxtpx:TrackPointExtension>')
  ]);

  const full = await activity(xml);
  const power = native(full, DataPower.type);
  expect(power.getSamples().map(sample => [sample.time, sample.value, sample.validity])).toEqual([[0, 200, 'valid'], [0, 0, 'valid'], [1000, null, 'invalid'], [2000, 220, 'valid']]);
  expect(power.getData()).toEqual([0, null, 220, null]);
  const speed = native(full, DataSpeed.type);
  expect(speed.getSamples().map(sample => [sample.time, sample.value, sample.validity])).toEqual([[1000, 0, 'valid'], [2000, -1, 'invalid'], [3000, 3, 'valid']]);
  expect(speed.getData()).toEqual([null, 0, null, 3]);
  expect(native(full, DataHeartRate.type).getData()[0]).toBe(0);
  expect(native(full, DataCadence.type).getSamples().map(sample => [sample.value, sample.validity])).toEqual([[80, 'valid'], [0, 'valid'], [null, 'invalid']]);

  for (const stream of [power, speed, native(full, DataHeartRate.type), native(full, DataCadence.type)]) {
    const selected = native(await activity(xml, [stream.type]), stream.type);
    expect(selected.getSamples()).toEqual(stream.getSamples());
    expect(selected.getNativeTimingEvidence()).toEqual(stream.getNativeTimingEvidence());
    expect(selected.getData()).toEqual(stream.getData());
  }
});

it.each([false, true])('preserves HR-only fill occupancy without retaining unrelated streams (power=%s)', async power => {
  const xml = gpx([point('00', undefined, '', '<heartrate>120</heartrate>' + (power ? '<power>200</power>' : '')),
    point('01'), point('02', undefined, '', '<heartrate>130</heartrate>')]);

  const full = await activity(xml), chosen = await activity(xml, [DataHeartRate.type]);

  for (let repeat = 0; repeat < 3; repeat++) {
    expect(chosen.getAllStreams().map(stream => stream.type)).toEqual([DataHeartRate.type]);
    expect(native(chosen, DataHeartRate.type).getSamples()).toEqual(native(full, DataHeartRate.type).getSamples());
    expect(chosen.getStreamData(DataHeartRate.type)).toEqual(full.getStreamData(DataHeartRate.type));
    expect(chosen.getStreamData(DataHeartRate.type)).toEqual([120, 120, 130]);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(full);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(chosen);
  }
});

it('retains explicit invalid-only and quality-only evidence without creating usable streams', async () => {
  const xml = gpx([point('00', '', '<hdop>2</hdop>', '<gpxdata:hr>bad</gpxdata:hr><power>bad</power>'),
    point('01', 'lat="" lon=""', '', '<gpxtpx:TrackPointExtension><gpxtpx:speed>-1</gpxtpx:speed></gpxtpx:TrackPointExtension>')]);

  const full = await activity(xml);

  for (const type of [DataLatitudeDegrees.type, DataLongitudeDegrees.type, DataHeartRate.type, DataPower.type]) {
    const selected = await activity(xml, [type]);
    const source = ActivityUtilities.getImportedSourceEvidence(full, type)!;

    expect(full.hasStreamData(type)).toBe(false);
    expect(selected.hasStreamData(type)).toBe(false);
    expect(source).toBeDefined();
    expect(ActivityUtilities.getImportedSourceEvidence(selected, type)).toEqual(source);
    expect(Object.isFrozen(source.samples)).toBe(true);
  }

  expect(ActivityUtilities.getImportedSourceEvidence(full, DataLatitudeDegrees.type)?.samples).toMatchObject([
    { time: 0, value: null, validity: 'missing', evidence: { coordinateQuality: { hdop: 2 } } }, { time: 1000, value: null, validity: 'invalid' }
  ]);
  expect(ActivityUtilities.getImportedSourceEvidence(full, DataSpeed.type)?.samples).toMatchObject([{ time: 1000, value: -1, validity: 'invalid' }]);
});

it('retains independently supplied extension alternatives in source order while honoring recorded precedence', async () => {
  const xml = gpx([
    point('00', undefined, '', '<gpxtpx:TrackPointExtension><gpxtpx:hr>120</gpxtpx:hr><gpxtpx:speed>3</gpxtpx:speed></gpxtpx:TrackPointExtension><gpxdata:hr>130</gpxdata:hr><heartrate>110</heartrate><speed>2</speed>'),
    point('01', undefined, '', '<heartrate>bad</heartrate><gpxtpx:TrackPointExtension><gpxtpx:hr>150</gpxtpx:hr></gpxtpx:TrackPointExtension>')
  ]);

  const full = await activity(xml);
  expect(native(full, DataHeartRate.type).getSamples().map(sample => [sample.value, sample.validity])).toEqual([[110, 'valid'], [null, 'invalid']]);
  expect(native(full, DataSpeed.type).getSamples().map(sample => sample.value)).toEqual([2]);

  for (const type of [DataHeartRate.type, DataSpeed.type]) {
    const selected = await activity(xml, [type]);
    const reference = ActivityUtilities.getImportedSourceEvidence(full, type)!;
    expect(reference.samples.map(sample => [sample.time, sample.value])).toEqual(type === DataHeartRate.type ? [[0, 120], [0, 130], [1000, 150]] : [[0, 3]]);
    expect(ActivityUtilities.getImportedSourceEvidence(selected, type)).toEqual(reference);
    expect(native(selected, type).getSamples()).toEqual(native(full, type).getSamples());
  }
});

it('retains both preferred invalid and compatible suppressed HR in detached wire order when none supplies a usable primary stream', async () => {
  const xml = gpx([point('00', undefined, '', '<gpxtpx:TrackPointExtension><gpxtpx:hr>120</gpxtpx:hr></gpxtpx:TrackPointExtension><heartrate>bad</heartrate>')]);

  for (const selection of [undefined, [DataHeartRate.type]]) {
    const result = await activity(xml, selection);
    const source = ActivityUtilities.getImportedSourceEvidence(result, DataHeartRate.type)!;
    expect(result.hasStreamData(DataHeartRate.type)).toBe(false);
    expect(source.samples.map(sample => [sample.value, sample.validity])).toEqual([[120, 'valid'], [null, 'invalid']]);
  }
});
