import { FitBaseType as B, FitEncoder } from 'fit-file-parser/encoder';
import { EventImporterFIT } from '../importers/fit/fit-importer';
import { isNativeStream } from '../../../streams/stream-views';
import type { NativeSample, SampleId } from '../../../streams/native-stream';
import type { EventInterface } from '../../event.interface';
import { ActivityParsingOptions } from '../../../activities/activity-parsing-options';
import { setRecordingTimeline } from '../../../activities/activity-recording-timeline';
import { DataAltitude } from '../../../data/data.altitude';
import { DataDistance } from '../../../data/data.distance';
import { EventImporterSuuntoJSON } from '../importers/suunto/importer.suunto.json';
import { Activity } from '../../../activities/activity';
import { ActivityTypes } from '../../../activities/activity.types';
import { Creator } from '../../../creators/creator';
import { DataLatitudeDegrees } from '../../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../../data/data.longitude-degrees';
import { DataStrokeRate } from '../../../data/data.stroke-rate';
import { Stream } from '../../../streams/stream';
import { Event } from '../../event';
import { FileType } from '../file-type.enum';
import { EventExporterGPX } from './exporter.gpx';
import xmldom from '@xmldom/xmldom';
import { DataSpeed } from '../../../data/data.speed';
import { DataHeartRate } from '../../../data/data.heart-rate';
import { DataCadence } from '../../../data/data.cadence';
import { DataTemperature } from '../../../data/data.temperature';
import { DataTime } from '../../../data/data.time';
import { DataPower } from '../../../data/data.power';
import { EventImporterGPX } from '../importers/gpx/importer.gpx';
import { EventImporterTCX } from '../importers/tcx/importer.tcx';
import { EventImporterJSON } from '../importers/json/importer.json';
import { ActivityUtilities } from '../../utilities/activity.utilities';

const trackPointNamespace = 'http://www.garmin.com/xmlschemas/TrackPointExtension/v2';
function speedEvent(values: (number | null)[]): Event {
  const event = new Event('Synthetic speed', new Date(0), new Date((values.length - 1) * 1000), FileType.FIT);
  const activity = new Activity(event.startDate, event.endDate, ActivityTypes.Running, new Creator('Synthetic'));
  activity.addStream(
    new Stream(
      DataLatitudeDegrees.type,
      values.map((_v, i) => 1 + i * 0.00001)
    )
  );
  activity.addStream(
    new Stream(
      DataLongitudeDegrees.type,
      values.map(() => 2)
    )
  );
  activity.addStream(new Stream(DataSpeed.type, values));
  event.addActivity(activity);
  return event;
}

describe('EventExporterGPX', () => {
  it('exports the activity type as the GPX track type', async () => {
    const event = new Event('TCX running activity', new Date(0), new Date(1000), FileType.TCX);
    const activity = new Activity(new Date(0), new Date(1000), ActivityTypes.Running, new Creator('Test'));
    activity.addStream(new Stream(DataLatitudeDegrees.type, [45.74588, 45.74589]));
    activity.addStream(new Stream(DataLongitudeDegrees.type, [3.075769, 3.07577]));
    event.addActivity(activity);

    const gpx = await new EventExporterGPX().getAsString(event);

    expect(gpx).toContain('<trk>');
    expect(gpx).toContain('<name>Running</name>');
    expect(gpx).toContain('<type>Running</type>');
  });

  it('writes stroke rate through the GPX cadence extension', async () => {
    const event = new Event('Open-water swim', new Date(0), new Date(1000), FileType.FIT);
    const activity = new Activity(new Date(0), new Date(1000), ActivityTypes.OpenWaterSwimming, new Creator('Test'));
    activity.addStream(new Stream(DataLatitudeDegrees.type, [45.74588, 45.74589]));
    activity.addStream(new Stream(DataLongitudeDegrees.type, [3.075769, 3.07577]));
    activity.addStream(new Stream(DataStrokeRate.type, [32, 34]));
    event.addActivity(activity);

    const gpx = await new EventExporterGPX().getAsString(event);

    expect(gpx).toContain('<gpxtpx:cad>32</gpxtpx:cad>');
    expect(gpx).toContain('<gpxtpx:cad>34</gpxtpx:cad>');
  });

  it.each([
    [2, 0, 3],
    [0, 0, 0],
    [2, null, 3],
    [2, 3, 4]
  ])('round-trips canonical speeds %j including zero and gaps', async (...values) => {
    const event = speedEvent(values);
    const before = event.toJSON();
    const xml = await new EventExporterGPX().getAsString(event);
    const doc = new xmldom.DOMParser().parseFromString(xml, 'text/xml');
    expect(doc.documentElement.getAttribute('xmlns:gpxtpx')).toBe(trackPointNamespace);
    const schema = doc.documentElement.getAttribute('xsi:schemaLocation');
    expect(schema).toContain(`${trackPointNamespace} http://www.garmin.com/xmlschemas/TrackPointExtensionv2.xsd`);
    expect(schema).not.toContain('TrackPointExtension/v1');
    const restored = await EventImporterGPX.getFromString(xml, xmldom.DOMParser);
    const native = EventImporterJSON.getEventFromJSON(JSON.parse(JSON.stringify(restored.toJSON())));
    expect(native.getFirstActivity().getStreamData(DataSpeed.type)).toEqual(values);
    ActivityUtilities.generateMissingStreamsForActivity(native.getFirstActivity());
    expect(native.getFirstActivity().getStreamData(DataSpeed.type)).toEqual(values);
    expect(event.toJSON()).toEqual(before);
  });

  it.each([NaN, Infinity, -1, null])('omits invalid speed %s while retaining independent sensors', async value => {
    const event = speedEvent([2, value, 3]);
    event.getFirstActivity().addStream(new Stream(DataHeartRate.type, [120, 121, 122]));
    const xml = await new EventExporterGPX().getAsString(event);
    const doc = new xmldom.DOMParser().parseFromString(xml, 'text/xml');
    const points = doc.getElementsByTagName('trkpt');
    expect(points[1].getElementsByTagNameNS(trackPointNamespace, 'speed').length).toBe(0);
    expect(points[1].getElementsByTagNameNS(trackPointNamespace, 'hr')[0].textContent).toBe('121');
  });

  it.each([[200, null, 0, 250], [0, 0, 0, 0]])(
    'round-trips missing power and actual coasting through GPX and native JSON: %j', async (...watts) => {
      const event = speedEvent(watts.map(() => 3));
      event.getFirstActivity().addStream(new Stream(DataPower.type, watts));
      const before = event.toJSON();
      const support = ActivityUtilities.getPowerCoverage(event.getFirstActivity());
      const xml = await new EventExporterGPX().getAsString(event);
      const restored = await EventImporterGPX.getFromString(xml, xmldom.DOMParser);
      const native = EventImporterJSON.getEventFromJSON(JSON.parse(JSON.stringify(restored.toJSON())));
      expect(native.getFirstActivity().getStreamData(DataPower.type)).toEqual(watts);
      expect(ActivityUtilities.getPowerCoverage(native.getFirstActivity())).toEqual(support);
      expect(event.toJSON()).toEqual(before);
    });

  it('leaves an existing Time stream untouched while exporting positional timestamps', async () => {
    const event = speedEvent([2, 3, 4]);
    const a = event.getFirstActivity();
    const originalTime = new Stream(DataTime.type, [90, 91, 92]);
    a.addStream(originalTime);
    const originalStreams = a.getAllStreams().slice();
    for (let repeat = 0; repeat < 2; repeat++) {
      const xml = await new EventExporterGPX().getAsString(event);
      expect(xml).toContain('<time>1970-01-01T00:00:01.000Z</time>');
      expect(a.getAllStreams()).toEqual(originalStreams);
      expect(a.getStream(DataTime.type)).toBe(originalTime);
      expect(originalTime.getData()).toEqual([90, 91, 92]);
    }
  });

  it('keeps independent extensions and emits sensor fields in v2 schema sequence', async () => {
    const event = speedEvent([0, 3]);
    const a = event.getFirstActivity();
    a.addStream(new Stream(DataTemperature.type, [20, 21]));
    a.addStream(new Stream(DataHeartRate.type, [120, 121]));
    a.addStream(new Stream(DataCadence.type, [80, 81]));
    a.addStream(new Stream(DataPower.type, [100, 110]));
    const xml = await new EventExporterGPX().getAsString(event);
    const doc = new xmldom.DOMParser().parseFromString(xml, 'text/xml');
    const block = doc.getElementsByTagNameNS(trackPointNamespace, 'TrackPointExtension')[0];
    expect(
      Array.from(block.childNodes)
        .filter(n => n.nodeType === 1)
        .map(n => n.nodeName)
    ).toEqual(['gpxtpx:atemp', 'gpxtpx:hr', 'gpxtpx:cad', 'gpxtpx:speed']);
    const restored = (await EventImporterGPX.getFromString(xml, xmldom.DOMParser)).getFirstActivity();
    for (const type of [DataSpeed.type, DataHeartRate.type, DataCadence.type, DataTemperature.type, DataPower.type]) {
      expect(restored.getStreamData(type)).toEqual(a.getStreamData(type));
    }
  });
});

function nativeEvent(end = 15000): Event {
  const event = new Event('Synthetic native', new Date(0), new Date(end), FileType.FIT);
  event.addActivity(new Activity(event.startDate, event.endDate, ActivityTypes.Cycling, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: false })));

  return event;
}

const xmlPoints = (xml: string): Element[] => Array.from(new xmldom.DOMParser().parseFromString(xml, 'text/xml').getElementsByTagName('trkpt'));
const text = (point: Element, field: string): string | undefined => point.getElementsByTagName(field)[0]?.textContent ?? undefined;
const sensor = (point: Element, field: string): string | undefined => point.getElementsByTagNameNS(trackPointNamespace, field)[0]?.textContent ?? undefined;

it('groups independent sensor clocks in the activity-relative second, while exact timing requires equality', async () => {
  const event = nativeEvent(), a = event.getFirstActivity();
  a.addStreams([
    Stream.fromSamples(DataLatitudeDegrees.type, [{ time: 10100, value: 1 }]),
    Stream.fromSamples(DataLongitudeDegrees.type, [{ time: 10100, value: 2 }]),
    Stream.fromSamples(DataHeartRate.type, [{ time: 9900, value: 111 }, { time: 10400, value: 140 }, { time: 11000, value: 155 }]),
    Stream.fromSamples(DataPower.type, [{ time: 10750, value: 200 }, { time: 11750, value: 300 }])
  ]);
  const second = await new EventExporterGPX().getAsString(event);
  const point = xmlPoints(second)[0];
  expect(text(point, 'time')).toBe('1970-01-01T00:00:10.100Z');
  expect(sensor(point, 'hr')).toBe('140');
  expect(text(point, 'power')).toBe('200');
  const exact = xmlPoints(await new EventExporterGPX({ timing: 'exact' }).getAsString(event))[0];
  expect(text(exact, 'time')).toBe(text(point, 'time'));
  expect(sensor(exact, 'hr')).toBeUndefined();
  expect(text(exact, 'power')).toBeUndefined();
  const roundtrip = (await EventImporterGPX.getFromString(second, xmldom.DOMParser, new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type, DataPower.type] } }))).getFirstActivity();
  expect(roundtrip.getStreamData(DataHeartRate.type)).toEqual([140]);
  expect(roundtrip.getStreamData(DataPower.type)).toEqual([200]);
});

it.each(['second', 'exact'] as const)('keeps atomic tied positions and sensors inside original segments (%s)', async timing => {
  const event = nativeEvent(1000), a = event.getFirstActivity();
  const segments = { recordingSegments: [{ id: 'a', start: 0, end: 500 }, { id: 'b', start: 600, end: 1000 }] };

  const position = (type: string, values: number[]) => Stream.fromSamples(type, [
    { id: 'a0', time: 100, value: values[0], evidence: { segmentId: 'a' } },
    { id: 'a1', time: 300, value: values[1], evidence: { segmentId: 'a' } },
    { id: 'b0', time: 600, value: values[2], evidence: { segmentId: 'b' } },
    { id: 'b1', time: 600, value: values[3], evidence: { segmentId: 'b' } },
    { id: 'b2', time: 800, value: 99, validity: 'invalid', evidence: { segmentId: 'b' } }
  ], segments);

  a.addStreams([
    position(DataLatitudeDegrees.type, [1, 2, 3, 0]), position(DataLongitudeDegrees.type, [4, 5, 6, 0]),
    Stream.fromSamples(DataHeartRate.type, [
      { time: 300, value: 120, evidence: { segmentId: 'a' } }, { time: 400, value: 125, evidence: { segmentId: 'a' } },
      { time: 600, value: 130, evidence: { segmentId: 'b' } }, { time: 600, value: 135, evidence: { segmentId: 'b' } }
    ], segments),
    Stream.fromSamples(DataPower.type, [{ time: 300, value: 0, evidence: { segmentId: 'a' } }], segments)
  ]);
  const xml = await new EventExporterGPX({ timing }).getAsString(event);
  const document = new xmldom.DOMParser().parseFromString(xml, 'text/xml');
  expect(document.getElementsByTagName('trkseg')).toHaveLength(2);
  const points = xmlPoints(xml);
  expect(points.map(point => [point.getAttribute('lat'), point.getAttribute('lon')])).toEqual(timing === 'second' ? [['2', '5'], ['0', '0']] : [['1', '4'], ['2', '5'], ['0', '0']]);
  const firstGroup = points[points.length - 2], secondGroup = points[points.length - 1];
  expect(sensor(firstGroup, 'hr')).toBe(timing === 'second' ? '125' : '120');
  expect(sensor(secondGroup, 'hr')).toBe('135');
  expect(text(firstGroup, 'power')).toBe('0');
  expect(text(secondGroup, 'power')).toBeUndefined();
});

it.each(['second', 'exact'] as const)('exports eligible zeroes and edits, excluding fills, invalidity, repairs and unrelated derived readings (%s)', async timing => {
  const event = nativeEvent(2000), a = event.getFirstActivity();
  const power = Stream.fromSamples(DataPower.type, [{ time: 100, value: 200 }, { time: 1100, value: 300, origin: 'calculated' }, { time: 1100, value: 65535, validity: 'invalid' }]);
  power.updateSample(0, 0);
  const heart = Stream.fromSamples(DataHeartRate.type, [{ time: 100, value: 120 }, { time: 1100, value: 0, validity: 'invalid' }]);
  heart.setCompatibilityFill([120, 120]);
  a.addStreams([
    Stream.fromSamples(DataLatitudeDegrees.type, [{ time: 100, value: 0 }, { time: 1100, value: 1 }]),
    Stream.fromSamples(DataLongitudeDegrees.type, [{ time: 100, value: 0 }, { time: 1100, value: 2 }]),
    power, heart, Stream.fromSamples(DataCadence.type, [{ time: 100, value: 0 }]),
    Stream.fromSamples(DataTemperature.type, [{ time: 100, value: 0 }, { time: 1100, value: 20, origin: 'repaired' }]),
    Stream.fromSamples(DataAltitude.type, [{ time: 100, value: 0 }]),
    Stream.fromSamples(DataDistance.type, [{ time: 100, value: 0 }, { time: 1100, value: 10, origin: 'calculated' }]),
    Stream.fromSamples(DataSpeed.type, [{ time: 100, value: 0 }, { time: 1100, value: 3, origin: 'repaired' }])
  ]);
  const before = event.toJSON(), views = a.getAllStreams().map(stream => stream.getData());
  const points = xmlPoints(await new EventExporterGPX({ timing }).getAsString(event));
  expect(points[0].getAttribute('lat')).toBe('0');
  expect(points[0].getAttribute('lon')).toBe('0');
  expect(text(points[0], 'ele')).toBe('0');
  expect(text(points[0], 'power')).toBe('0');
  expect(text(points[0], 'distance')).toBe('0');
  expect(['cad', 'atemp', 'speed'].map(field => sensor(points[0], field))).toEqual(['0', '0', '0']);
  expect(sensor(points[0], 'hr')).toBe('120');
  expect(points[1].getElementsByTagName('extensions')).toHaveLength(0);
  expect(event.toJSON()).toEqual(before);
  expect(a.getAllStreams().map(stream => stream.getData())).toEqual(views);
});

it('preserves fractional UTC through native crop, reopening, an intentional edit and aligned transfer', async () => {
  const event = nativeEvent(5000), a = event.getFirstActivity();
  setRecordingTimeline(a, { originFractionMs: 0.125, start: 0, end: 5000 });
  const latitude = Stream.fromSamples(DataLatitudeDegrees.type, [{ time: 100.25, value: 1 }]);
  latitude.updateSample(0, 0);
  a.addStreams([latitude, Stream.fromSamples(DataLongitudeDegrees.type, [{ time: 100.25, value: 2 }]), Stream.fromSamples(DataPower.type, [{ time: 100.25, value: 0 }])]);
  const expected = '1970-01-01T00:00:00.100375Z';
  expect(text(xmlPoints(await new EventExporterGPX({ timing: 'exact' }).getAsString(event))[0], 'time')).toBe(expected);
  a.cropPrecise!({ start: 100.25, end: 1500 });
  const reopened = EventImporterJSON.getEventFromJSON(JSON.parse(JSON.stringify(event)));
  expect(text(xmlPoints(await new EventExporterGPX().getAsString(reopened))[0], 'time')).toBe(expected);
  const target = nativeEvent(3000);
  target.getFirstActivity().transferStreamsFrom!(reopened.getFirstActivity(), { alignment: { offsetMs: 125.125 } });
  const shifted = xmlPoints(await new EventExporterGPX({ timing: 'exact' }).getAsString(target))[0];
  expect(text(shifted, 'time')).toBe('1970-01-01T00:00:00.125125Z');
  expect(shifted.getAttribute('lat')).toBe('0');
  expect(text(shifted, 'power')).toBe('0');
});

it('uses only qualifying Suunto RR-derived HR in native GPX export', async () => {
  const timestamp = (seconds: number) => new Date(seconds * 1000).toISOString();

  const payload = (count: number) => ({ DeviceLog: { Device: { Name: 'Synthetic', Info: { HW: '1', SW: '1' } }, Header: { DateTime: timestamp(0), Duration: 12 }, Windows: [], Samples: [
    { TimeISO8601: timestamp(0), Events: [{ Activity: { ActivityType: 3 } }] },
    { TimeISO8601: timestamp(2), Latitude: 0.5, Longitude: 0.5 },
    { TimeISO8601: timestamp(12), Events: [{ Lap: { Type: 'Stop' } }] }
  ], 'R-R': { Data: Array(count).fill(771) } } });

  for (const count of [10, 11]) {
    const event = await EventImporterSuuntoJSON.getFromJSONString(JSON.stringify(payload(count)));
    const point = xmlPoints(await new EventExporterGPX().getAsString(event))[0];
    expect(point).toBeDefined();
    expect(sensor(point, 'hr') !== undefined).toBe(count === 11);
  }
});


it.each([undefined, [DataLatitudeDegrees.type, DataLongitudeDegrees.type]])('keeps actual FIT coordinate Record ownership at tied timestamps (%p)', async includeTypes => {
  const encoder = new FitEncoder();
  const start = FitEncoder.toFitTimestamp(new Date('2026-01-01T10:00:00Z'));
  const field = (number: number, value: number, baseType = B.Uint8) => ({ number, value, baseType, size: baseType === B.Uint32 || baseType === B.Sint32 ? 4 : baseType === B.Uint16 ? 2 : 1 });
  encoder.writeMessage(0, [field(0, 4, B.Enum), field(1, 1, B.Uint16), field(4, start, B.Uint32)]);

  for (const [second, latitude, longitude] of [[0, 100000000, 200000000], [1, 300000000, undefined], [1, undefined, 400000000],
    [2, 0, 0], [2, 500000000, undefined], [2, undefined, 600000000], [3, 100000000, 200000000]]) {
    encoder.writeMessage(20, [field(253, start + second!, B.Uint32), ...(latitude === undefined ? [] : [field(0, latitude, B.Sint32)]), ...(longitude === undefined ? [] : [field(1, longitude, B.Sint32)])], 1);
  }

  encoder.writeMessage(18, [field(254, 0, B.Uint16), field(253, start + 4, B.Uint32), field(2, start, B.Uint32), field(5, 2, B.Enum), field(7, 4000, B.Uint32), field(8, 4000, B.Uint32)], 2);
  const event = await EventImporterFIT.getFromArrayBuffer(Buffer.from(encoder.close()), new ActivityParsingOptions({ generateUnitStreams: false, streams: { includeTypes } }));
  const latitude = event.getFirstActivity().getStream(DataLatitudeDegrees.type), longitude = event.getFirstActivity().getStream(DataLongitudeDegrees.type);

  if (!isNativeStream(latitude) || !isNativeStream(longitude)) throw new Error('Expected native coordinates');
  expect(latitude.getSamples().find(sample => sample.time === 1000)?.evidence?.sourceRecordId).not.toBe(longitude.getSamples().find(sample => sample.time === 1000)?.evidence?.sourceRecordId);
  const restored = EventImporterJSON.getEventFromJSON(JSON.parse(JSON.stringify(event)));

  for (const timing of ['second', 'exact'] as const) {
    const points = xmlPoints(await new EventExporterGPX({ timing }).getAsString(restored));
    expect(points.map(point => text(point, 'time'))).toEqual(['2026-01-01T10:00:00.000Z', '2026-01-01T10:00:02.000Z', '2026-01-01T10:00:03.000Z']);
    expect(points[1].getAttribute('lat')).toBe('0');
    expect(points[1].getAttribute('lon')).toBe('0');
  }
});

it('separates coordinates and sensor readings on either side of a pause within the same second', async () => {
  const event = nativeEvent(1000), a = event.getFirstActivity();
  const timing = { discontinuities: [{ start: 300, end: 500 }] };
  a.addStreams([
    Stream.fromSamples(DataLatitudeDegrees.type, [{ time: 100, value: 1 }, { time: 700, value: 2 }], timing),
    Stream.fromSamples(DataLongitudeDegrees.type, [{ time: 100, value: 3 }, { time: 700, value: 4 }], timing),
    Stream.fromSamples(DataPower.type, [{ time: 200, value: 100 }], timing),
    Stream.fromSamples(DataHeartRate.type, [{ time: 800, value: 140 }], timing)
  ]);
  const xml = await new EventExporterGPX().getAsString(event);
  const document = new xmldom.DOMParser().parseFromString(xml, 'text/xml');
  expect(document.getElementsByTagName('trkseg')).toHaveLength(2);
  const points = xmlPoints(xml);
  expect(text(points[0], 'power')).toBe('100');
  expect(sensor(points[0], 'hr')).toBeUndefined();
  expect(text(points[1], 'power')).toBeUndefined();
  expect(sensor(points[1], 'hr')).toBe('140');
});

it('uses actual fractional activity origin for second buckets without merging different exact sample times', async () => {
  const event = nativeEvent(3000), a = event.getFirstActivity();
  a.addStreams([
    Stream.fromSamples(DataLatitudeDegrees.type, [{ time: 0.1, value: 1 }, { time: 1000.1, value: 2 }]),
    Stream.fromSamples(DataLongitudeDegrees.type, [{ time: 0.1, value: 3 }, { time: 1000.1, value: 4 }]),
    Stream.fromSamples(DataPower.type, [{ time: 1000.0999, value: 100 }, { time: 1000.1, value: 200 }])
  ]);
  setRecordingTimeline(a, { originFractionMs: 0, start: 0.1, end: 3000 });
  const grouped = xmlPoints(await new EventExporterGPX().getAsString(event));
  expect(grouped.map(point => text(point, 'power'))).toEqual(['100', '200']);
  const exact = xmlPoints(await new EventExporterGPX({ timing: 'exact' }).getAsString(event));
  expect(exact.map(point => text(point, 'power'))).toEqual([undefined, '200']);
});

it('retains independently identified coordinate pairs at a shared segment endpoint', async () => {
  const event = nativeEvent(1000), a = event.getFirstActivity();
  const timing = { recordingSegments: [{ id: 'a', start: 0, end: 500 }, { id: 'b', start: 500, end: 1000 }] };
  a.addStreams([
    Stream.fromSamples(DataLatitudeDegrees.type, [{ id: 'lat-a', time: 500, value: 1, evidence: { segmentId: 'a' } }, { id: 'lat-b', time: 500, value: 2, evidence: { segmentId: 'b' } }], timing),
    Stream.fromSamples(DataLongitudeDegrees.type, [{ id: 'lon-a', time: 500, value: 3, evidence: { segmentId: 'a' } }, { id: 'lon-b', time: 500, value: 4, evidence: { segmentId: 'b' } }], timing),
    Stream.fromSamples(DataHeartRate.type, [{ time: 500, value: 120, evidence: { segmentId: 'a' } }, { time: 500, value: 140, evidence: { segmentId: 'b' } }], timing)
  ]);

  for (const timing of ['second', 'exact'] as const) {
    const points = xmlPoints(await new EventExporterGPX({ timing }).getAsString(event));
    expect(points.map(point => [point.getAttribute('lat'), point.getAttribute('lon'), sensor(point, 'hr')])).toEqual([['1', '3', '120'], ['2', '4', '140']]);
  }
});

it.each([['01.100000', [0.1, 0.3]], ['01.100123', [128.333333]]] as const)('renders the original UTC source precision after fractional crops (%s)', async (seconds, starts) => {
  const expected = `2020-01-01T00:00:${seconds}Z`;
  const xml = `<gpx version="1.1" creator="Synthetic" xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg>${['00.900123', seconds, '01.900123'].map((time, index) => `<trkpt lat="${index}" lon="${index + 1}"><time>2020-01-01T00:00:${time}Z</time></trkpt>`).join('')}</trkseg></trk></gpx>`;
  let event = await EventImporterGPX.getFromString(xml, xmldom.DOMParser, new ActivityParsingOptions({ generateUnitStreams: false }));

  for (const start of starts) {
    const activity = event.getFirstActivity(), clock = activity.getRecordingTimeline!();
    activity.cropPrecise!({ start, end: clock.end - clock.start });
    event = EventImporterJSON.getEventFromJSON(JSON.parse(JSON.stringify(event)));
  }

  const exported = await new EventExporterGPX({ timing: 'exact' }).getAsString(event);
  const points = xmlPoints(exported);
  expect(text(points[0], 'time')).toBe(expected);
  expect(new Date(text(points[0], 'time')!).toISOString()).toBe('2020-01-01T00:00:01.100Z');
  expect(text(points[1], 'time')).toBe('2020-01-01T00:00:01.900123Z');
  const restored = await EventImporterGPX.getFromString(exported, xmldom.DOMParser);
  expect(+restored.getFirstActivity().startDate).toBe(Date.parse(expected));
});

it('keeps genuine finer timestamps and deliberate alignment shifts beyond declared source precision', async () => {
  const source = nativeEvent(1000), a = source.getFirstActivity();

  for (const [type, value] of [[DataLatitudeDegrees.type, 1], [DataLongitudeDegrees.type, 2]] as const) {
    a.addStream(Stream.fromSamples(type, [{ time: 100.123456, value }], { timestampPrecisionMs: 0.001 }));
  }

  const exported = new EventExporterGPX({ timing: 'exact' });
  expect(text(xmlPoints(await exported.getAsString(source))[0], 'time')).toBe('1970-01-01T00:00:00.100123456Z');
  const target = nativeEvent(2000);
  target.getFirstActivity().transferStreamsFrom!(a, { alignment: { offsetMs: 0.000001 } });
  const shifted = text(xmlPoints(await exported.getAsString(target))[0], 'time')!;
  expect(shifted).not.toBe('1970-01-01T00:00:00.100123Z');
  expect(Number(`0.${shifted.slice(20, -1)}`)).toBeCloseTo(0.100123457, 12);

  for (const type of [DataLatitudeDegrees.type, DataLongitudeDegrees.type]) {
    const stream = a.getStream(type);

    if (!isNativeStream(stream)) throw new Error('Expected native coordinates');
    const original = stream.getSamples()[0];
    stream.replaceSamples!([{ id: original.id, time: 100.12300000000002, value: original.value }]);
  }

  const edited = text(xmlPoints(await exported.getAsString(source))[0], 'time')!;
  expect(edited).not.toBe('1970-01-01T00:00:00.100123Z');
  expect(Number(`0.${edited.slice(20, -1)}`)).toBe(0.10012300000000002);
});

it.each(['second', 'exact'] as const)('omits nonpositive legacy HR while retaining genuine power and speed zeroes (%s)', async timing => {
  const event = speedEvent([0, 0, 0]), activity = event.getFirstActivity();
  activity.addStreams([new Stream(DataHeartRate.type, [0, -1, 120]), new Stream(DataPower.type, [0, 0, 0])]);

  for (const input of [event, EventImporterJSON.getEventFromJSON(JSON.parse(JSON.stringify(event)))]) {
    const points = xmlPoints(await new EventExporterGPX({ timing }).getAsString(input));
    expect(points.map(point => sensor(point, 'hr'))).toEqual([undefined, undefined, '120']);
    expect(points.map(point => sensor(point, 'speed'))).toEqual(['0', '0', '0']);
    expect(points.map(point => text(point, 'power'))).toEqual(['0', '0', '0']);
  }
});

function originalLatitudeIds(event: EventInterface) {
  const latitude = event.getFirstActivity().getStream(DataLatitudeDegrees.type);

  if (!isNativeStream(latitude)) throw new Error('Expected native coordinates');

  return latitude.getSamples().map(sample => sample.id);
}

/** A movement crop supplies an interpolated boundary for calculations, but
 * GPX exports the retained original coordinates in their original order. */
function retainedCoordinateRows(samples: readonly NativeSample[], originalIds: readonly SampleId[]) {
  const originals = samples.filter(sample => !sample.evidence?.cropBoundary);

  expect(samples.filter(sample => sample.evidence?.cropBoundary)).toMatchObject([{ time: 0, origin: 'calculated', evidence: { cropBoundary: true } }]);
  expect(originals.map(sample => sample.id)).toEqual(originalIds);

  return originals;
}

it.each([false, true])('preserves the activity-relative second boundary after fractional rebasing (selective=%s)', async selective => {
  const xml = `<gpx version="1.1" creator="Synthetic" xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg>${['00.000000', '00.400000', '01.000300'].map((time, index) => `<trkpt lat="${index}" lon="${index + 1}"><time>2020-01-01T00:00:${time}Z</time>${index === 1 ? '<extensions><power>123</power></extensions>' : ''}</trkpt>`).join('')}</trkseg></trk></gpx>`;
  const options = new ActivityParsingOptions({ generateUnitStreams: false, streams: { includeTypes: selective ? [DataLatitudeDegrees.type, DataLongitudeDegrees.type, DataPower.type] : undefined } });
  let event = await EventImporterGPX.getFromString(xml, xmldom.DOMParser, options);
  const originalIds = originalLatitudeIds(event).slice(1);

  for (const start of [0.1, 0.2]) {
    const activity = event.getFirstActivity(), clock = activity.getRecordingTimeline!();
    activity.cropPrecise!({ start, end: clock.end - clock.start });
    event = EventImporterJSON.getEventFromJSON(JSON.parse(JSON.stringify(event)), options);
  }

  const activity = event.getFirstActivity(), latitude = activity.getStream(DataLatitudeDegrees.type);

  if (!isNativeStream(latitude)) throw new Error('Expected native coordinates');
  const [, terminal] = retainedCoordinateRows(latitude.getSamples(), originalIds);
  // An exactly coincident reading may have no independent precision declaration.
  activity.addStream(Stream.fromSamples(DataHeartRate.type, [{ time: terminal.time, value: 140 }]));

  for (const timing of ['second', 'exact'] as const) {
    for (const input of [event, EventImporterJSON.getEventFromJSON(JSON.parse(JSON.stringify(event)))]) {
      const points = xmlPoints(await new EventExporterGPX({ timing }).getAsString(input));
      expect(points.map(point => text(point, 'time'))).toEqual(['2020-01-01T00:00:00.400000Z', '2020-01-01T00:00:01.000300Z']);
      expect(points.map(point => text(point, 'power'))).toEqual(['123', undefined]);
      expect(points.map(point => sensor(point, 'hr'))).toEqual([undefined, '140']);
    }
  }
});

it('retains the original UTC after a short final window even when cancellation used much larger source offsets', async () => {
  const xml = `<gpx version="1.1" creator="Synthetic" xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg>${['00.000000', '04.500000', '05.000000'].map((time, index) => `<trkpt lat="${index}" lon="${index + 1}"><time>2020-01-01T00:00:${time}Z</time></trkpt>`).join('')}</trkseg></trk></gpx>`;
  let event = await EventImporterGPX.getFromString(xml, xmldom.DOMParser, new ActivityParsingOptions({ generateUnitStreams: false }));

  for (const start of [0.1, 4000.1]) {
    const activity = event.getFirstActivity(), clock = activity.getRecordingTimeline!();
    activity.cropPrecise!({ start, end: clock.end - clock.start });
    event = EventImporterJSON.getEventFromJSON(JSON.parse(JSON.stringify(event)));
  }

  const exact = xmlPoints(await new EventExporterGPX({ timing: 'exact' }).getAsString(event));
  expect(exact.map(point => text(point, 'time'))).toEqual(['2020-01-01T00:00:04.500000Z', '2020-01-01T00:00:05.000000Z']);
  const grouped = xmlPoints(await new EventExporterGPX().getAsString(event));
  expect(grouped.map(point => text(point, 'time'))).toEqual(['2020-01-01T00:00:05.000000Z']);
});

it.each(['sensor', 'clock', 'segment', 'source'] as const)('rejects equal elapsed coordinates with contradictory %s evidence, including after reopening', async conflict => {
  const event = nativeEvent(1000), a = event.getFirstActivity();
  const segment = (id: string) => ({ recordingSegments: [{ id, start: 0, end: 1000 }] });
  const latitudeTiming = conflict === 'sensor' ? { sensorId: 'lat-device' } : conflict === 'segment' ? segment('a') : conflict === 'source' ? { sourceId: 'tcx:Trackpoint/Position/LatitudeDegrees' } : undefined;
  const longitudeTiming = conflict === 'sensor' ? { sensorId: 'lon-device' } : conflict === 'segment' ? segment('b') : conflict === 'source' ? { sourceId: 'gpx:trkpt/lon' } : undefined;
  a.addStreams([
    Stream.fromSamples(DataLatitudeDegrees.type, [{ time: 100, value: 1, evidence: conflict === 'clock' ? { sourceClockTimeMs: 100 } : undefined }], latitudeTiming),
    Stream.fromSamples(DataLongitudeDegrees.type, [{ time: 100, value: 2, evidence: conflict === 'clock' ? { sourceClockTimeMs: 400 } : undefined }], longitudeTiming)
  ]);

  for (const input of [event, EventImporterJSON.getEventFromJSON(JSON.parse(JSON.stringify(event)))]) {
    for (const timing of ['second', 'exact'] as const) {
      expect(xmlPoints(await new EventExporterGPX({ timing }).getAsString(input))).toHaveLength(0);
    }
  }
});

it.each([DataLatitudeDegrees.type, DataLongitudeDegrees.type, DataHeartRate.type])('honors discontinuityBefore from each supplied stream (%s)', async source => {
  const event = nativeEvent(1000), a = event.getFirstActivity();
  const position = (type: string) => Stream.fromSamples(type, [{ time: 100, value: 1 }, { time: 800, value: 2, evidence: source === type ? { discontinuityBefore: true } : undefined }]);
  a.addStreams([position(DataLatitudeDegrees.type), position(DataLongitudeDegrees.type), Stream.fromSamples(DataHeartRate.type, [
    { time: 100, value: 120 }, ...(source === DataHeartRate.type ? [{ time: 500, value: null, evidence: { discontinuityBefore: true } }] : [])
  ])]);

  for (const input of [event, EventImporterJSON.getEventFromJSON(JSON.parse(JSON.stringify(event)))]) {
    for (const timing of ['second', 'exact'] as const) {
      const xml = await new EventExporterGPX({ timing }).getAsString(input);
      const points = xmlPoints(xml);
      const separated = source !== DataHeartRate.type || timing === 'exact';
      expect(points.map(point => sensor(point, 'hr'))).toEqual(separated ? ['120', undefined] : [undefined]);

      if (source !== DataHeartRate.type) expect(new xmldom.DOMParser().parseFromString(xml, 'text/xml').getElementsByTagName('trkseg').length).toBe(2);
    }
  }
});

it.each([[false, false], [false, true], [true, false], [true, true]])('matches a shared original TCX Track despite independent metric continuation groups (reversed=%s, selective=%s)', async (reversed, selective) => {
  const time = (second: number) => `2020-01-01T00:00:0${second}.000Z`;
  const point = (second: number, fields: string) => `<Trackpoint><Time>${time(second)}</Time>${fields}</Trackpoint>`;
  const track = (...points: string[]) => `<Track>${points.join('')}</Track>`;
  const gps = (n: number) => `<Position><LatitudeDegrees>${n}</LatitudeDegrees><LongitudeDegrees>${n + 10}</LongitudeDegrees></Position>`;
  const hr = (n: number) => `<HeartRateBpm><Value>${n}</Value></HeartRateBpm>`;
  const records = [track(point(0, gps(1)), point(1, gps(2))), track(point(0, hr(120)), point(1, hr(121)))];

  if (reversed) records.reverse();
  const xml = `<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"><Activities><Activity Sport="Biking"><Lap StartTime="${time(0)}">${records.join('')}</Lap><Lap StartTime="${time(2)}">${track(point(2, gps(3) + hr(122)), point(3, gps(4) + hr(123)))}</Lap></Activity></Activities></TrainingCenterDatabase>`;
  const options = new ActivityParsingOptions({ generateUnitStreams: false, streams: { includeTypes: selective ? [DataLatitudeDegrees.type, DataLongitudeDegrees.type, DataHeartRate.type] : undefined } });
  const event = await EventImporterTCX.getFromXML(new xmldom.DOMParser().parseFromString(xml, 'application/xml'), options);

  for (const input of [event, EventImporterJSON.getEventFromJSON(JSON.parse(JSON.stringify(event)), options)]) {
    for (const timing of ['second', 'exact'] as const) {
      const points = xmlPoints(await new EventExporterGPX({ timing }).getAsString(input));
      expect(points.map(point => sensor(point, 'hr'))).toEqual([undefined, undefined, '122', '123']);
    }
  }
});

it('preserves a near-grid intentional alignment after crop and JSON reopening', async () => {
  const source = nativeEvent(1000), target = nativeEvent(2000);

  for (const [type, value] of [[DataLatitudeDegrees.type, 1], [DataLongitudeDegrees.type, 2]] as const) {
    source.getFirstActivity().addStream(Stream.fromSamples(type, [{ time: 100.123, value }], { timestampPrecisionMs: 0.001 }));
  }

  const activity = target.getFirstActivity();
  activity.transferStreamsFrom!(source.getFirstActivity(), { alignment: { offsetMs: 0.000001 } });
  activity.cropPrecise!({ start: 0.1, end: 1500 });
  const input = EventImporterJSON.getEventFromJSON(JSON.parse(JSON.stringify(target)));

  for (const timing of ['second', 'exact'] as const) {
    const timestamp = text(xmlPoints(await new EventExporterGPX({ timing }).getAsString(input))[0], 'time')!;
    expect(timestamp).not.toBe('1970-01-01T00:00:00.100123Z');
    expect(Number(`0.${timestamp.slice(20, -1)}`)).toBeCloseTo(0.100123001, 12);
  }
});

it.each(['03:20:00.000123', '03:20:00.000000'])('keeps decimal UTC on a short final window of a long original (%s)', async terminal => {
  const xml = `<gpx version="1.1" creator="Synthetic" xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg>${['00:00:00.000000', '03:19:59.500123', terminal].map((time, index) => `<trkpt lat="${index}" lon="${index + 1}"><time>2020-01-01T${time}Z</time></trkpt>`).join('')}</trkseg></trk></gpx>`;
  let event = await EventImporterGPX.getFromString(xml, xmldom.DOMParser, new ActivityParsingOptions({ generateUnitStreams: false }));

  for (const start of [0.1, 11999000.1]) {
    const activity = event.getFirstActivity(), clock = activity.getRecordingTimeline!();
    activity.cropPrecise!({ start, end: clock.end - clock.start });
    event = EventImporterJSON.getEventFromJSON(JSON.parse(JSON.stringify(event)));
  }

  const points = xmlPoints(await new EventExporterGPX({ timing: 'exact' }).getAsString(event));
  expect(points.map(point => text(point, 'time'))).toEqual(['2020-01-01T03:19:59.500123Z', `2020-01-01T${terminal}Z`]);
});

it.each(['update', 'replace'] as const)('retains the fractional second boundary after a value-only coordinate edit (%s)', async operation => {
  const xml = `<gpx version="1.1" creator="Synthetic" xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg>${['00.000000', '00.400000', '01.000300'].map((time, index) => `<trkpt lat="${index}" lon="${index + 1}"><time>2020-01-01T00:00:${time}Z</time>${index === 1 ? '<extensions><power>123</power></extensions>' : ''}</trkpt>`).join('')}</trkseg></trk></gpx>`;
  let event = await EventImporterGPX.getFromString(xml, xmldom.DOMParser, new ActivityParsingOptions({ generateUnitStreams: false }));
  const originalIds = originalLatitudeIds(event).slice(1);

  for (const start of [0.1, 0.2]) {
    const activity = event.getFirstActivity(), clock = activity.getRecordingTimeline!();
    activity.cropPrecise!({ start, end: clock.end - clock.start });
    event = EventImporterJSON.getEventFromJSON(JSON.parse(JSON.stringify(event)));
  }

  const latitude = event.getFirstActivity().getStream(DataLatitudeDegrees.type);

  if (!isNativeStream(latitude)) throw new Error('Expected native coordinates');
  const [, terminal] = retainedCoordinateRows(latitude.getSamples(), originalIds);

  if (operation === 'update') latitude.updateSample!(terminal.id, 3);
  else latitude.replaceSamples!(latitude.getSamples().map(sample => sample.id === terminal.id ? { ...sample, value: 3 } : sample));

  for (const input of [event, EventImporterJSON.getEventFromJSON(JSON.parse(JSON.stringify(event)))]) {
    for (const timing of ['second', 'exact'] as const) {
      const points = xmlPoints(await new EventExporterGPX({ timing }).getAsString(input));
      expect(points.map(point => text(point, 'time'))).toEqual(['2020-01-01T00:00:00.400000Z', '2020-01-01T00:00:01.000300Z']);
      expect(points.map(point => text(point, 'power'))).toEqual(['123', undefined]);
      expect(points.map(point => point.getAttribute('lat'))).toEqual(['1', '3']);
    }
  }
});

it.each([false, true])('does not associate separately imported TCX Tracks with conflicting original laps (selective=%s)', async selective => {
  const time = (second: number) => `2020-01-01T00:00:0${second}.000Z`;
  const point = (second: number, fields: string) => `<Trackpoint><Time>${time(second)}</Time>${fields}</Trackpoint>`;
  const track = (...points: string[]) => `<Track>${points.join('')}</Track>`;
  const lap = (second: number, ...tracks: string[]) => `<Lap StartTime="${time(second)}">${tracks.join('')}</Lap>`;
  const gps = (n: number) => `<Position><LatitudeDegrees>${n}</LatitudeDegrees><LongitudeDegrees>${n + 10}</LongitudeDegrees></Position>`;
  const heart = (n: number) => `<HeartRateBpm><Value>${n}</Value></HeartRateBpm>`;
  const distance = (n: number) => `<DistanceMeters>${n}</DistanceMeters>`;
  const document = (laps: string[]) => new xmldom.DOMParser().parseFromString(`<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"><Activities><Activity Sport="Biking">${laps.join('')}</Activity></Activities></TrainingCenterDatabase>`, 'application/xml');
  const options = new ActivityParsingOptions({ generateUnitStreams: false, streams: { includeTypes: selective ? [DataLatitudeDegrees.type, DataLongitudeDegrees.type, DataHeartRate.type] : undefined } });
  const coordinates = await EventImporterTCX.getFromXML(document([lap(0, track(point(0, distance(0))), track(point(1, gps(1)), point(2, gps(2))))]), options);
  const sensorEvent = await EventImporterTCX.getFromXML(document([lap(0, track(point(0, heart(120)))), lap(1, track(point(1, heart(121)), point(2, heart(122))), track(point(3, distance(3))))]), options);
  const destination = coordinates.getFirstActivity(), source = sensorEvent.getFirstActivity().getStream(DataHeartRate.type), latitude = destination.getStream(DataLatitudeDegrees.type);

  if (!isNativeStream(source) || !isNativeStream(latitude)) throw new Error('Expected native TCX');
  expect(latitude.getSamples()[0].evidence).toMatchObject({ sourceTrackId: 1, sourceLapId: 0, segmentId: 1 });
  expect(source.getSamples()[1].evidence).toMatchObject({ sourceTrackId: 1, sourceLapId: 1, segmentId: 0 });
  destination.addStream(source.clone());

  for (const input of [coordinates, EventImporterJSON.getEventFromJSON(JSON.parse(JSON.stringify(coordinates)))]) {
    for (const timing of ['second', 'exact'] as const) {
      expect(xmlPoints(await new EventExporterGPX({ timing }).getAsString(input)).map(point => sensor(point, 'hr'))).toEqual([undefined, undefined]);
    }
  }
});

it.each([DataLatitudeDegrees.type, DataLongitudeDegrees.type, 'both'])('retains sequence breaks between tied coordinate observations (%s)', async source => {
  const event = nativeEvent(1000), a = event.getFirstActivity();

  const position = (type: string) => Stream.fromSamples(type, [
    { id: 'before', time: 500, value: 1 }, { id: 'after', time: 500, value: 2, evidence: type === source || source === 'both' ? { discontinuityBefore: true } : undefined }
  ]);

  a.addStreams([
    position(DataLatitudeDegrees.type), position(DataLongitudeDegrees.type),
    Stream.fromSamples(DataHeartRate.type, [{ time: 400, value: 120 }, { time: 500, value: 121 }, { time: 600, value: 122 }])
  ]);

  for (const input of [event, EventImporterJSON.getEventFromJSON(JSON.parse(JSON.stringify(event)))]) {
    for (const timing of ['second', 'exact'] as const) {
      const xml = await new EventExporterGPX({ timing }).getAsString(input);
      const points = xmlPoints(xml);
      expect(new xmldom.DOMParser().parseFromString(xml, 'text/xml').getElementsByTagName('trkseg').length).toBe(2);
      expect(points.map(point => [point.getAttribute('lat'), point.getAttribute('lon')])).toEqual([['1', '1'], ['2', '2']]);
      expect(points.map(point => sensor(point, 'hr'))).toEqual(timing === 'second' ? ['120', '122'] : [undefined, undefined]);
    }
  }
});

it.each([1000.2999999999998, 1000.3, 1000.3000000000001])('rebases an intentional timestamp move across the activity-relative second boundary (%s)', async moved => {
  const elapsed = 1000 + (moved - 1000.3);
  const xml = `<gpx version="1.1" creator="Synthetic" xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg>${['00.000000', '00.400000', '01.100000'].map((time, index) => `<trkpt lat="${index}" lon="${index + 1}"><time>2020-01-01T00:00:${time}Z</time>${index === 1 ? '<extensions><power>123</power></extensions>' : ''}</trkpt>`).join('')}</trkseg></trk></gpx>`;

  for (const reopen of [false, true]) {
    let event = await EventImporterGPX.getFromString(xml, xmldom.DOMParser, new ActivityParsingOptions({ generateUnitStreams: false }));
    const activity = event.getFirstActivity();
    const originalIds = originalLatitudeIds(event).slice(1);

    for (const type of [DataLatitudeDegrees.type, DataLongitudeDegrees.type]) {
      const stream = activity.getStream(type);

      if (!isNativeStream(stream)) throw new Error('Expected native coordinates');
      const original = stream.getSamples(), terminal = original[2];

      stream.replaceSamples!(original.map(sample => sample.id === terminal.id ? { ...sample, time: moved } : sample));
    }

    for (const start of [0.1, 0.2]) {
      const a = event.getFirstActivity(), clock = a.getRecordingTimeline!();
      a.cropPrecise!({ start, end: clock.end - clock.start });

      if (reopen) event = EventImporterJSON.getEventFromJSON(JSON.parse(JSON.stringify(event)));
    }

    const latitude = event.getFirstActivity().getStream(DataLatitudeDegrees.type);

    if (!isNativeStream(latitude)) throw new Error('Expected native coordinates');
    const [, terminal] = retainedCoordinateRows(latitude.getSamples(), originalIds);
    expect(terminal.time).toBe(elapsed);
    const exact = xmlPoints(await new EventExporterGPX({ timing: 'exact' }).getAsString(event));
    expect(exact.map(point => text(point, 'power'))).toEqual(['123', undefined]);
    const grouped = xmlPoints(await new EventExporterGPX().getAsString(event));
    expect(grouped.map(point => point.getAttribute('lat'))).toEqual(elapsed < 1000 ? ['2'] : ['1', '2']);
    expect(grouped.map(point => text(point, 'power'))).toEqual(elapsed < 1000 ? ['123'] : ['123', undefined]);

    if (moved === 1000.3) expect(text(exact[1], 'time')).toBe('2020-01-01T00:00:01.000300Z');
  }
});

it('keeps distinct edited decimal timestamps through an intermediate crop and exact GPX reopening', async () => {
  const event = nativeEvent(2000), a = event.getFirstActivity();

  for (const [type, value] of [[DataLatitudeDegrees.type, 1], [DataLongitudeDegrees.type, 2]] as const) {
    const stream = Stream.fromSamples(type, [{ time: 1000, value }, { time: 1200, value: value + 1 }], { timestampPrecisionMs: 0.001 });
    stream.replaceSamples(stream.getSamples().map((sample, index) => ({ ...sample, time: index ? 1000.3000000000001 : 1000.3 })));
    a.addStream(stream);
  }

  a.cropPrecise!({ start: 0.1, end: 1900 });
  const reopened = EventImporterJSON.getEventFromJSON(JSON.parse(JSON.stringify(event)));
  const coordinates = reopened.getFirstActivity().getStream(DataLatitudeDegrees.type);

  if (!isNativeStream(coordinates)) throw new Error('Expected native coordinates');
  expect(coordinates.getSamples().map(sample => sample.time)).toEqual([1000.2, 1000.2000000000002]);
  const xml = await new EventExporterGPX({ timing: 'exact' }).getAsString(reopened);
  expect(xmlPoints(xml).map(point => text(point, 'time'))).toEqual(['1970-01-01T00:00:01.000300Z', '1970-01-01T00:00:01.0003000000000001Z']);
  const restored = await EventImporterGPX.getFromString(xml, xmldom.DOMParser);
  const position = restored.getFirstActivity().getStream(DataLatitudeDegrees.type);

  if (!isNativeStream(position)) throw new Error('Expected native coordinates');
  expect(position.getSamples().map(sample => sample.time)).toEqual([0.3, 0.3000000000001]);
});

it.each([0.9999999999999999, 1000.2999999999998, 1000.3000000000001])('retains the moved observation exactly at the crop origin (%s)', moved => {
  const event = nativeEvent(2000), activity = event.getFirstActivity();

  for (const [type, value] of [[DataLatitudeDegrees.type, 1], [DataLongitudeDegrees.type, 2]] as const) {
    const stream = Stream.fromSamples(type, [{ time: 100, value }, { time: 1500, value: value + 1 }]);
    const original = stream.getSamples();
    stream.replaceSamples([{ ...original[0], time: moved }, original[1]]);
    activity.addStream(stream);
  }

  activity.cropPrecise!({ start: moved, end: 2000 });
  const restored = EventImporterJSON.getEventFromJSON(JSON.parse(JSON.stringify(event)));
  const latitude = restored.getFirstActivity().getStream(DataLatitudeDegrees.type);

  if (!isNativeStream(latitude)) throw new Error('Expected native coordinates');
  expect(latitude.getSamples()[0]).toMatchObject({ time: 0, value: 1, origin: 'edited' });
});
