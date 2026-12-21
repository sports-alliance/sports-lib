import { DOMParser } from '@xmldom/xmldom';
import { secondsFromMilliseconds, shiftRecordingTime } from '../../../../streams/recording-clock';
import { ActivityParsingOptions } from '../../../../activities/activity-parsing-options';
import { ActivityInterface } from '../../../../activities/activity.interface';
import { DataLatitudeDegrees } from '../../../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../../../data/data.longitude-degrees';
import { DataHeartRate } from '../../../../data/data.heart-rate';
import { DataPower } from '../../../../data/data.power';
import { DataPowerWork } from '../../../../data/data.power-work';
import { DataPause } from '../../../../data/data.pause';
import { DataStartEvent } from '../../../../data/data.start-event';
import { DataStopEvent } from '../../../../data/data.stop-event';
import { DataTimerTime } from '../../../../data/data.timer-time';
import { fileFunctionalThresholdPower, fileHeartRateCalibration } from '../../../utilities/tss/tss-evaluation';
import { DataSpeed, DataSpeedKilometersPerHour } from '../../../../data/data.speed';
import { DataCadence } from '../../../../data/data.cadence';
import { hasNativeRecording, isInternalStream } from '../../../../streams/stream-views';
import { ActivityUtilities } from '../../../utilities/activity.utilities';
import { EventImporterGPX } from './importer.gpx';
import { EventImporterJSON } from '../json/importer.json';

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
    expect(stream.getNativeTimingEvidence()?.recordingSegments).toEqual([{ id: 0, start: 0, end: 1250 }, { id: 1, start: 4250, end: 5250 }]);
    expect(stream.getNativeTimingEvidence()?.discontinuities).toBeUndefined();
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

it('interpolates within a segment and leaves the structural gap empty', async () => {
  const xml = gpx([point('00', undefined, '', '<heartrate>120</heartrate>'), point('04', undefined, '', '<heartrate>124</heartrate>')],
    [point('08', undefined, '', '<heartrate>130</heartrate>')]);

  const stream = native(await activity(xml, [DataHeartRate.type]), DataHeartRate.type);
  expect(stream.getSampledData({ resolution: 1000, fill: 'linear' })).toEqual([120, 121, 122, 123, 124, null, null, null, 130]);
});

it.each([false, true])('does not previous-fill across a shared segment endpoint with or without an HR reading there (%s)', async endpointReading => {
  const xml = gpx([point('00', undefined, '', '<heartrate>120</heartrate>'), point('04', undefined, '', endpointReading ? '<heartrate>124</heartrate>' : '')],
    [point('04'), point('12', undefined, '', '<heartrate>132</heartrate>')]);

  const stream = native(await activity(xml, [DataHeartRate.type]), DataHeartRate.type);
  const filled = stream.getSampledData({ resolution: 1000, fill: 'previous', end: 11000 });

  expect(filled.slice(endpointReading ? 5 : 1)).toEqual(Array(endpointReading ? 6 : 10).fill(null));
});

it('uses a reading from the new segment at its shared start instead of the prior segment', async () => {
  const xml = gpx([point('00', undefined, '', '<heartrate>120</heartrate>'), point('04', undefined, '', '<heartrate>124</heartrate>')],
    [point('04', undefined, '', '<heartrate>130</heartrate>'), point('12', undefined, '', '<heartrate>132</heartrate>')]);

  const stream = native(await activity(xml, [DataHeartRate.type]), DataHeartRate.type);
  expect(stream.getSampledData({ resolution: 1000, fill: 'previous', end: 11000 }).slice(5)).toEqual([130, 130, 130, 130, 130, 130]);
});

it('retains reversed and overlapping source segments without suppressing interpolation inside one', async () => {
  const reversed = gpx([point('08'), point('12', undefined, '', '<heartrate>132</heartrate>')],
    [point('00', undefined, '', '<heartrate>120</heartrate>'), point('04', undefined, '', '<heartrate>124</heartrate>')]);

  const reversedHR = native(await activity(reversed, [DataHeartRate.type]), DataHeartRate.type);
  expect(reversedHR.getSampledData({ resolution: 1000, fill: 'linear' }).slice(0, 5)).toEqual([120, 121, 122, 123, 124]);
  expect(reversedHR.getSampledData({ resolution: 1000, fill: 'previous', end: 11000 }).slice(5)).toEqual([null, null, null, null, null, null]);

  const overlapping = gpx([point('00', undefined, '', '<heartrate>120</heartrate>'), point('06', undefined, '', '<heartrate>126</heartrate>')],
    [point('04'), point('10', undefined, '', '<heartrate>130</heartrate>')]);

  const overlappingHR = native(await activity(overlapping, [DataHeartRate.type]), DataHeartRate.type);
  const linear = overlappingHR.getSampledData({ resolution: 1000, fill: 'linear' });
  expect(linear.slice(0, 7)).toEqual([120, 121, expect.closeTo(122, 10), 123, 124, 125, 126]);
  expect(linear.slice(7)).toEqual([null, null, null, 130]);
  expect(overlappingHR.getSampledData({ resolution: 1000, fill: 'previous', end: 9000 }).slice(7)).toEqual([null, null]);
});

it('prefers recorded distance for derived speed regardless of stream selection', async () => {
  const xml = gpx([0, 1, 2, 3].map(second => point(`0${second}`, 'lat="1" lon="2"', '', `<distance>${second * 4}</distance>`)));
  const full = await activity(xml), selected = await activity(xml, [DataSpeed.type]);
  expect(selected.getAllStreams().map(stream => stream.type)).toEqual([DataSpeed.type]);
  expect(selected.getStreamData(DataSpeed.type)).toEqual(full.getStreamData(DataSpeed.type));
  expect(selected.getStream(DataSpeed.type).getData(true, true)).toEqual([4, 4, 4]);
});

it('uses the same recorded distance precedence for unit-only Speed output', async () => {
  const xml = gpx([0, 1, 2, 3].map(second => point(`0${second}`, 'lat="1" lon="2"', '', `<distance>${second * 4}</distance><heartrate>120</heartrate>`)));
  const options = (selected: boolean) => new ActivityParsingOptions({ generateUnitStreams: true, streams: selected ? { includeTypes: [DataSpeedKilometersPerHour.type] } : undefined });
  const full = (await EventImporterGPX.getFromString(xml, DOMParser, options(false))).getFirstActivity();
  const selected = (await EventImporterGPX.getFromString(xml, DOMParser, options(true))).getFirstActivity();
  expect(selected.getAllStreams().map(stream => stream.type)).toEqual([DataSpeedKilometersPerHour.type]);
  expect(selected.getStreamData(DataSpeedKilometersPerHour.type)).toEqual(full.getStreamData(DataSpeedKilometersPerHour.type));
  expect(selected.getStream(DataSpeedKilometersPerHour.type).getData(true, true)).toEqual([14.4, 14.4, 14.4]);
});

it.each([false, true])('captures eligible fields in separate Garmin blocks and preserves qualified direct power alternatives (reversed=%s)', async reversed => {
  const blocks = ['<v1:TrackPointExtension><v1:cad>80</v1:cad></v1:TrackPointExtension>', '<gpxtpx:TrackPointExtension><gpxtpx:hr>120</gpxtpx:hr></gpxtpx:TrackPointExtension>'];

  const xml = gpx([point('00', undefined, '', (reversed ? [...blocks].reverse() : blocks).join('') + '<a:power>200</a:power><b:power>210</b:power>')])
    .replace('<gpx ', '<gpx xmlns:v1="http://www.garmin.com/xmlschemas/TrackPointExtension/v1" xmlns:a="urn:a" xmlns:b="urn:b" ');

  const full = await activity(xml);

  for (const [type, value] of [[DataCadence.type, 80], [DataHeartRate.type, 120], [DataPower.type, 200]] as const) {
    const chosen = await activity(xml, [type]);
    expect(chosen.getAllStreams().map(stream => stream.type)).toEqual([type]);
    expect(native(chosen, type).getSamples()).toEqual(native(full, type).getSamples());
    expect(native(chosen, type).getSamples().map(sample => sample.value)).toEqual([value]);

    if (type === DataPower.type) {
      const source = ActivityUtilities.getImportedSourceEvidence(full, type)!;
      expect(source.samples.map(sample => sample.value)).toEqual([210]);
      expect(ActivityUtilities.getImportedSourceEvidence(chosen, type)).toEqual(source);
    }
  }
});

it('supports ClueTrust scalar metadata and leaves foreign, nested and ambiguous fields ineligible', async () => {
  const xml = gpx([point('00', undefined, '', '<gpxdata:hr units="bpm">120</gpxdata:hr><x:TrackPointExtension xmlns:x="urn:foreign"><x:cad>999</x:cad></x:TrackPointExtension>'),
    point('01', undefined, '', '<gpxdata:hr><value>140</value></gpxdata:hr><gpxdata:hr>150</gpxdata:hr>')]);

  for (const selection of [undefined, [DataHeartRate.type]]) {
    const a = await activity(xml, selection);
    expect(native(a, DataHeartRate.type).getSamples().map(sample => sample.value)).toEqual([120]);
    expect(a.hasStreamData(DataCadence.type)).toBe(false);
    expect(ActivityUtilities.getImportedSourceEvidence(a, DataHeartRate.type)).toBeUndefined();
  }
});

it.each([undefined, [DataHeartRate.type]])('keeps exact GPX chronology through full-window crop and alignment (%p)', async selection => {
  const xml = (end: string) => gpx([point('00.000125', 'lat="1" lon="2"', '', '<gpxtpx:TrackPointExtension><gpxtpx:hr>120</gpxtpx:hr></gpxtpx:TrackPointExtension>'),
    point(end, 'lat="1" lon="2"', '', '<gpxtpx:TrackPointExtension><gpxtpx:hr>140</gpxtpx:hr></gpxtpx:TrackPointExtension>')]);

  const full = await activity(xml('02.000750'), selection), other = await activity(xml('02.000500'), selection);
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
  expect(full.getRecordingTimeline!().originFractionMs).toBe(0.125);
});


it.each([undefined, [DataHeartRate.type]])('keeps continuous fractional GPX timing on a one-second precise crop (%p)', async selection => {
  const xml = gpx([point('00.000125', 'lat="1" lon="2"', '', '<gpxtpx:TrackPointExtension><gpxtpx:hr>120</gpxtpx:hr></gpxtpx:TrackPointExtension>'),
    point('01.000500', 'lat="1" lon="2"', '', '<gpxtpx:TrackPointExtension><gpxtpx:hr>130</gpxtpx:hr></gpxtpx:TrackPointExtension>'),
    point('02.000750', 'lat="1" lon="2"', '', '<gpxtpx:TrackPointExtension><gpxtpx:hr>140</gpxtpx:hr></gpxtpx:TrackPointExtension>')]);

  const child = await activity(xml, selection);
  child.cropPrecise!({ start: 500, end: 1500 });
  expect(child.getDuration()?.getValue()).toBe(1);
  expect(child.getTimer()?.getValue()).toBe(1);
  expect(child.getPause()?.getValue()).toBe(0);
});


it.each([undefined, [DataHeartRate.type]])('retains continuous GPX timing through legacy then precise crops (%p)', async selection => {
  const sensor = (value: number) => `<gpxtpx:TrackPointExtension><gpxtpx:hr>${value}</gpxtpx:hr></gpxtpx:TrackPointExtension>`;

  for (const [first, middle, last] of [['00.000250', '01.000500', '02.000750'], ['00', '01', '02']]) {
    const xml = gpx([point(first, undefined, '', sensor(120)), point(middle, undefined, '', sensor(130)), point(last, undefined, '', sensor(140))]);
    const original = await activity(xml, selection);
    const direct = original.clone!();
    direct.cropPrecise!({ start: 1000 - original.getRecordingTimeline!().start, end: 1500 - original.getRecordingTimeline!().start });

    for (const regenerate of [false, true]) {
      const mixed = original.clone!();
      ActivityUtilities.cropTime(mixed, new Date(+mixed.startDate + 1000));

      if (regenerate) mixed.recalculate!();
      mixed.cropPrecise!({ start: 0, end: 500 });
      expect(mixed.getDuration()?.getValue()).toBe(0.5);
      expect(mixed.getTimer()?.getValue()).toBe(0.5);
      expect(mixed.getPause()?.getValue()).toBe(0);
      expect(mixed.getRecordingTimeline!()).toEqual(direct.getRecordingTimeline!());
      expect(native(mixed, DataHeartRate.type).getSamples()).toEqual(native(direct, DataHeartRate.type).getSamples());
    }
  }
});


it('preserves verified continuous GPX timing with long fractional endpoints through a 58-second crop', async () => {
  const start = Date.UTC(2026, 0, 1, 10, 0, 0);

  const xml = gpx(Array.from({ length: 66 }, (_, index) => point(new Date(start + index * 1000).toISOString().replace('.000Z', index === 65 ? '.000010Z' : '.000005Z'),
    'lat="1" lon="2"', '', '<power>250</power>')));

  const a = await activity(xml, [DataPower.type]);

  fileFunctionalThresholdPower.set(a, 250);
  a.cropPrecise!({ start: 0, end: 58000 });
  expect(a.getStat(DataTimerTime.type)?.getValue()).toBe(58);
  expect(ActivityUtilities.getPowerCoverage(a)).toMatchObject({ durationSeconds: 58, coveredDurationSeconds: 58, coverageRatio: 1 });
  expect(a.getStat(DataPowerWork.type)?.getValue()).toBe(14.5);
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(a).automatic).toMatchObject({ method: 'POWER', estimated: false });
});


it.each([false, true])('reconciles newly supplied pause evidence after a fractional GPX crop (located=%s)', async located => {
  const start = Date.UTC(2026, 0, 1, 10, 0, 0);

  const xml = gpx(Array.from({ length: 71 }, (_, index) => point(new Date(start + index * 1000).toISOString().replace('.000Z', index === 70 ? '.000010Z' : '.000005Z'),
    'lat="1" lon="2"', '', '<power>250</power>')));

  const a = await activity(xml, [DataPower.type]);

  fileFunctionalThresholdPower.set(a, 250);
  a.cropPrecise!({ start: 0, end: 65000 });
  a.removeStat(DataTimerTime.type);
  a.addStat(new DataPause(10));

  if (located) a.setAllEvents([new DataStopEvent(20), new DataStartEvent(30)]);
  a.recalculate!();
  a.cropPrecise!({ start: 0, end: 60000 });
  expect(a.getStat(DataTimerTime.type)?.getValue()).toBe(located ? 50 : undefined);
  expect(a.getStat(DataPowerWork.type)?.getValue()).toBe(located ? 12.5 : undefined);
});


it('does not promote a fractional GPX elapsed projection over newly supplied located pause evidence', async () => {
  const start = Date.UTC(2026, 0, 1, 10, 0, 0);

  const xml = gpx(Array.from({ length: 66 }, (_, index) => point(new Date(start + index * 1000).toISOString().replace('.000Z', index === 65 ? '.000040Z' : '.000005Z'),
    'lat="1" lon="2"', '', '<power>250</power>')));

  const a = await activity(xml, [DataPower.type]);

  fileFunctionalThresholdPower.set(a, 250);
  a.addStat(new DataPause(10));
  const origin = a.getRecordingTimeline!().start;

  a.setAllEvents([new DataStopEvent(secondsFromMilliseconds(shiftRecordingTime(origin, 20000))),
    new DataStartEvent(secondsFromMilliseconds(shiftRecordingTime(origin, 30000)))]);
  a.cropPrecise!({ start: 0, end: 60000 });
  expect(a.getTimer()?.getValue()).toBe(50);
  expect(a.getStat(DataPowerWork.type)?.getValue()).toBe(12.5);
});

it.each(['.000Z', '.000125Z'])('reconstructs the same continuous GPX timer after a located pause at precision %s', async fraction => {
  const start = Date.UTC(2026, 0, 1, 10, 0, 0);

  const xml = gpx(Array.from({ length: 66 }, (_, index) => point(new Date(start + index * 1000).toISOString().replace('.000Z', fraction),
    'lat="1" lon="2"', '', '<power>250</power>')));

  const a = await activity(xml, [DataPower.type]);

  fileFunctionalThresholdPower.set(a, 250);
  const origin = a.getRecordingTimeline!().start;
  a.editAndRecalculate!(() => a.setAllEvents([new DataStopEvent(secondsFromMilliseconds(shiftRecordingTime(origin, 20000))),
    new DataStartEvent(secondsFromMilliseconds(shiftRecordingTime(origin, 25000)))]));
  expect(a.getTimer()?.getValue()).toBe(60);
  expect(a.getStat(DataPowerWork.type)?.getValue()).toBe(15);
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(a).automatic).toMatchObject({ method: 'POWER', score: 1.7, estimated: false });
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  expect(reopened.getTimer()?.getValue()).toBe(60);
  reopened.cropPrecise!({ start: 0, end: 60000 });
  expect(reopened.getTimer()?.getValue()).toBe(55);
  expect(reopened.getStat(DataPowerWork.type)?.getValue()).toBe(13.75);
});

it.each([undefined, [DataHeartRate.type]])('keeps HR omissions and interior scoring independent of GPX selection %j', async selection => {
  const start = Date.UTC(2026, 0, 1, 10, 0, 0);

  const xml = gpx(Array.from({ length: 5 }, (_, index) => point(new Date(start + index * 60000).toISOString(),
    'lat="1" lon="2"', '', index === 0 ? '<heartrate>100</heartrate>' : index === 4 ? '<heartrate>160</heartrate>' : '')));

  const a = await activity(xml, selection);

  fileHeartRateCalibration.set(a, { lactateThresholdHR: 160 });
  expect(native(a, DataHeartRate.type).getSamples().map(sample => [sample.time, sample.value])).toEqual([[0, 100], [240000, 160]]);
  expect(native(a, DataHeartRate.type).getNativeTimingEvidence()?.omittedMeasurements).toEqual([{ times: [60000, 120000, 180000] }]);
  expect(ActivityUtilities.evaluateTrainingStressScore(a).hr).toMatchObject({ method: 'HR', score: 3.7 });
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  fileHeartRateCalibration.set(restored, { lactateThresholdHR: 160 });
  expect(ActivityUtilities.evaluateTrainingStressScore(restored).hr).toMatchObject({ method: 'HR', score: 3.7 });
});

it('preserves displayed 117 bpm as an omission rather than another original observation', async () => {
  const xml = gpx([point('00.000', 'lat="1" lon="2"', '', '<heartrate>117</heartrate>'),
    point('01.000'), point('02.000', 'lat="1" lon="2"', '', '<heartrate>121</heartrate>')]);

  const a = await activity(xml);

  expect(a.getStreamData(DataHeartRate.type)).toEqual([117, 117, 121]);
  const hr = native(a, DataHeartRate.type);

  expect(hr.getSamples().map(sample => [sample.time, sample.value])).toEqual([[0, 117], [2000, 121]]);
  expect(hr.getNativeTimingEvidence()?.omittedMeasurements).toEqual([{ times: [1000] }]);
});

it.each([false, true])('closes HR track endpoints before the next GPX segment (fractional separation=%s)', async fractional => {
  const start = Date.UTC(2026, 0, 1, 10, 0, 0);

  const at = (second: number, hr: number, fraction = '.000Z') => point(new Date(start + second * 1000).toISOString().replace('.000Z', fraction),
    'lat="1" lon="2"', '', `<heartrate>${hr}</heartrate>`);

  const xml = gpx([at(0, 100), at(60, 160)], [at(60, 160, fractional ? '.000001Z' : '.000Z'), at(120, 160)]);

  for (const selection of [undefined, [DataHeartRate.type]]) {
    const a = await activity(xml, selection);

    expect(a.getStat('Average Heart Rate')?.getValue()).toBe(145);
    fileHeartRateCalibration.set(a, { lactateThresholdHR: 160 });
    expect(ActivityUtilities.evaluateTrainingStressScore(a).hr).toMatchObject({ method: 'HR', score: 3.3 });
    fileHeartRateCalibration.set(a, { lactateThresholdHR: 160, restingHeartRate: 50, maxHeartRate: 190 });
    expect(ActivityUtilities.evaluateTrainingStressScore(a).hr).toMatchObject({ method: 'HR', score: 3.3 });
  }
});

it.each([-1, 0, 1])('uses the exact guarded HR averaging cutoff for fractional GPX time (delta=%s µs)', async delta => {
  const readings = ['00.000000', '01.000200', '02.000400', '03.000600', '04.000800', `05.${String(501100 + delta).padStart(6, '0')}`];
  const xml = gpx(readings.map((time, index) => point(time, 'lat="1" lon="2"', '', `<heartrate>${index < 5 ? 120 : 200}</heartrate>`)));

  expect((await activity(xml, [DataHeartRate.type])).getStat('Average Heart Rate')?.getValue()).toBe(delta < 0 ? 131 : 128);
});
