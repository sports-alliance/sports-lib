import { Activity } from '../../activities/activity';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { ActivityTypes } from '../../activities/activity.types';
import { Creator } from '../../creators/creator';
import { DataDistance } from '../../data/data.distance';
import { DataGNSSDistance } from '../../data/data.gnss-distance';
import { DataGNSSDistanceMiles } from '../../data/data.gnss-distance-miles';
import { DataLatitudeDegrees } from '../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../data/data.longitude-degrees';
import { DataSpeed } from '../../data/data.speed';
import { DataStartEvent } from '../../data/data.start-event';
import { DataStopEvent } from '../../data/data.stop-event';
import { DataMovingTime } from '../../data/data.moving-time';
import { STRICT_GNSS_COUNTER_EVIDENCE } from '../../activities/geographic-policy';
import { retainImportedNativeSamples } from './imported-source-evidence';
import { Stream } from '../../streams/stream';
import { isNativeStream } from '../../streams/stream-views';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { ActivityUtilities } from './activity.utilities';
import { EventUtilities } from './event.utilities';
import { Event } from '../event';
import { FileType } from '../adapters/file-type.enum';
import type { NativeSampleInput, NativeTimingEvidence } from '../../streams/native-stream';

const longitudeForMeters = (meters: number) => meters * 180 / (6378137 * Math.PI);
const generate = ActivityUtilities.generateMissingStreamsAndStatsForActivity.bind(ActivityUtilities);

function activity(duration = 7000, start = 0) {
  return new Activity(new Date(start), new Date(start + duration), ActivityTypes.Running, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));
}

function coordinates(a: Activity, rows: readonly NativeSampleInput[], timing?: NativeTimingEvidence, longitudeRows = rows) {
  a.addStream(Stream.fromSamples(DataLatitudeDegrees.type, rows.map(row => ({ ...row, value: row.value === null ? null : 0 })), timing));
  a.addStream(Stream.fromSamples(DataLongitudeDegrees.type, longitudeRows.map(row => ({ ...row, value: row.value === null ? null : longitudeForMeters(row.value) })), timing));
}

function intermittent() {
  const a = activity();
  coordinates(a, Array.from({ length: 8 }, (_, index): NativeSampleInput => index === 2 || index === 5
    ? { time: index * 1000, value: null, validity: 'invalid' }
    : { time: index * 1000, value: index }));
  generate(a);

  return a;
}

function nativeSamples(a: Activity, type: string) {
  const stream = a.getStream(type);

  if (!isNativeStream(stream)) throw new Error('Expected native stream');

  return stream.getSamples();
}

it('counts defensible interrupted fixes in generated GNSS only', () => {
  const a = intermittent();
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(3);
  expect(a.getStat(DataGNSSDistance.type)?.getValue()).toBe(7);
  expect(nativeSamples(a, DataDistance.type).map(sample => Math.round(sample.value!))).toEqual([0, 1, 1, 2, 2, 3]);
  expect(nativeSamples(a, DataGNSSDistance.type).map(sample => Math.round(sample.value!))).toEqual([0, 1, 3, 4, 6, 7]);
  expect(nativeSamples(a, DataSpeed.type).map(sample => sample.time)).toEqual([1000, 4000, 7000]);
  const reopened = EventImporterJSON.getActivityFromJSON(a.toJSON());
  generate(reopened);
  expect(reopened.getStat(DataDistance.type)?.getValue()).toBe(3);
  expect(reopened.getStat(DataGNSSDistance.type)?.getValue()).toBe(7);
});

it('does not use enhanced GNSS as the canonical counter on selective transfer or crop', () => {
  const a = intermittent();
  const selected = EventImporterJSON.getActivityFromJSON(a.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataGNSSDistance.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  expect(selected.getStat(DataDistance.type)?.getValue()).toBe(3);
  expect(selected.getStat(DataGNSSDistance.type)?.getValue()).toBe(7);
  const target = activity();
  target.transferStreamsFrom(selected);
  expect(target.getStat(DataDistance.type)?.getValue()).toBe(3);
  expect(target.getStat(DataGNSSDistance.type)?.getValue()).toBe(7);
  selected.cropPrecise({ start: 500, end: 6500 });
  expect(selected.getStat(DataDistance.type)?.getValue()).toBe(2);
  expect(selected.getStat(DataGNSSDistance.type)?.getValue()).toBe(6);
});

function hasStrictEvidence(a: Activity | ReturnType<typeof EventImporterJSON.getActivityFromJSON>): boolean {
  const streams = a.toJSON().streams;

  return Array.isArray(streams) && streams.some(stream => stream.type === STRICT_GNSS_COUNTER_EVIDENCE);
}

function row(time: number, value: number | null): NativeSampleInput {
  return value === null ? { time, value, validity: 'invalid' } : { time, value };
}

it('uses neighboring valid-fix chords to corroborate repeated alternating invalid pairs, even without adjacent good readings', () => {
  const a = activity(6000);
  coordinates(a, Array.from({ length: 7 }, (_, index) => row(index * 1000, index % 2 ? null : index)));
  generate(a);
  expect(a.getStat(DataGNSSDistance.type)?.getValue()).toBe(6);
  expect(a.getStat(DataDistance.type)).toBeUndefined();
  expect(a.hasStreamData(DataSpeed.type)).toBe(false);
  expect(a.getStat(DataMovingTime.type)).toBeUndefined();
});

it.each([5000, 5000.25])('bounds the elapsed interruption to five seconds (%s ms)', span => {
  const a = activity(Math.ceil(span + 2000));
  coordinates(a, [row(0, 0), row(1000, 1), row(2000, null), row(1000 + span, 1 + span / 1000), row(2000 + span, 2 + span / 1000)]);
  generate(a);
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(2);
  expect(a.getStat(DataGNSSDistance.type)?.getValue()).toBe(span === 5000 ? 7 : 2);
});

it.each(['partial', 'omitted-and-invalid', 'source-boundary', 'source-mismatch', 'tied', 'repair', 'edited-endpoint', 'no-fix', 'jump'])('declines unsupported bridge evidence (%s)', kind => {
  const a = activity(4000);
  const points = [row(0, 0), row(1000, 1), row(2000, null), row(3000, 3), row(4000, 4)];
  let longitude = points;
  let timing: NativeTimingEvidence | undefined;

  switch (kind) {
    case 'partial': longitude = points.map((point, index) => index === 2 ? row(point.time, 2) : point); break;
    case 'omitted-and-invalid': points.splice(3, 0, { time: 2500, value: null }); break;
    case 'source-boundary': timing = { discontinuities: [{ start: 2000, end: 2000 }] }; break;
    case 'source-mismatch': longitude = points.map((point, index) => index === 2 ? { ...point, evidence: { sourceId: 'other-sensor' } } : point); break;
    case 'tied': points.splice(2, 0, row(2000, null)); break;
    case 'repair': points[2] = { ...points[2], origin: 'repaired' }; break;
    case 'edited-endpoint': points[3] = { ...points[3], origin: 'edited' }; break;
    case 'no-fix': points[3] = { ...points[3], evidence: { coordinateQuality: { fix: 'none' } } }; break;
    case 'jump': points[3] = row(3000, 1000); break;
  }

  coordinates(a, points, timing, longitude);
  generate(a);
  expect(a.getStat(DataGNSSDistance.type)?.getValue()).toBe(a.getStat(DataDistance.type)?.getValue());
  expect(hasStrictEvidence(a)).toBe(false);
});

it.each([[1, 3], [2, 2], [1, null]])('does not infer movement across a pause %s to %s', (stop, start) => {
  const a = activity(4000);
  coordinates(a, [row(0, 0), row(1000, 1), row(2000, null), row(3000, 3), row(4000, 4)]);
  a.setAllEvents([new DataStopEvent(stop!), ...(start === null ? [] : [new DataStartEvent(start)])]);
  generate(a);
  expect(a.getStat(DataGNSSDistance.type)?.getValue()).toBe(a.getStat(DataDistance.type)?.getValue());
});

it('preserves independent zero distance and GNSS values', () => {
  const a = activity(4000);
  coordinates(a, [row(0, 0), row(1000, 1), row(2000, null), row(3000, 3), row(4000, 4)]);
  a.addStream(Stream.fromSamples(DataDistance.type, [row(0, 0), row(4000, 0)]));
  a.addStream(Stream.fromSamples(DataGNSSDistance.type, [row(0, 0), row(4000, 0)]));
  generate(a);
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(0);
  expect(a.getStat(DataGNSSDistance.type)?.getValue()).toBe(0);
  expect(nativeSamples(a, DataGNSSDistance.type).every(sample => sample.value === 0)).toBe(true);
});

it('retains the independent Distance counter when only GNSS has a dropout', () => {
  const a = activity(4000);
  coordinates(a, [row(0, 0), row(1000, 1), row(2000, null), row(3000, 3), row(4000, 4)]);
  a.addStream(Stream.fromSamples(DataDistance.type, [row(0, 0), row(4000, 0)]));
  generate(a);
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(0);
  expect(a.getStat(DataGNSSDistance.type)?.getValue()).toBe(4);
});

it('excludes a dropout crossing destination timer support without using GNSS for ordinary Distance', () => {
  const source = intermittent();
  const selected = EventImporterJSON.getActivityFromJSON(source.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataGNSSDistance.type] } }));
  const target = activity(9000);
  target.setAllEvents([new DataStopEvent(3), new DataStartEvent(4)]);
  target.transferStreamsFrom(selected, { alignment: { offsetMs: 1000 } });
  expect(target.getStat(DataDistance.type)?.getValue()).toBe(3);
  expect(target.getStat(DataGNSSDistance.type)?.getValue()).toBe(5);
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(target.toJSON())));
  generate(restored);
  expect(restored.getStat(DataDistance.type)?.getValue()).toBe(3);
  expect(restored.getStat(DataGNSSDistance.type)?.getValue()).toBe(5);
});

it.each([false, true])('never interpolates through a dropout when a crop cuts it (selected=%s)', selected => {
  const source = intermittent();
  const a = selected ? EventImporterJSON.getActivityFromJSON(source.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataGNSSDistance.type] } })) : source;

  if (!(a instanceof Activity)) throw new Error('Expected native activity');
  a.cropPrecise({ start: 2000, end: 7000 });
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(2);
  expect(a.getStat(DataGNSSDistance.type)?.getValue()).toBe(4);
  expect(nativeSamples(a, DataGNSSDistance.type).some(sample => sample.time === 0)).toBe(false);
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));
  generate(restored);
  expect(restored.getStat(DataDistance.type)?.getValue()).toBe(2);
  expect(restored.getStat(DataGNSSDistance.type)?.getValue()).toBe(4);
});

it('retains the strict fallback association only with its generated GNSS recording', () => {
  const a = intermittent();
  const json = JSON.parse(JSON.stringify(a.toJSON()));
  const fallback = json.streams.find((stream: { type: string }) => stream.type === STRICT_GNSS_COUNTER_EVIDENCE);
  expect(fallback?.role).toBe('source-evidence');
  expect(json.recording.calculationState.strictGnssFallback).toMatch(/^strict-gnss-counter:/);
  expect(ActivityUtilities.getImportedSourceEvidence(a, STRICT_GNSS_COUNTER_EVIDENCE)).toBeUndefined();
  const selected = EventImporterJSON.getActivityFromJSON(json, new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } }));
  expect(selected.getStat(DataGNSSDistance.type)?.getValue()).toBe(7);
  expect(hasStrictEvidence(selected)).toBe(false);
  expect(selected.toJSON().recording?.calculationState?.strictGnssFallback).toBeUndefined();

  const missing = JSON.parse(JSON.stringify(json));
  missing.streams = missing.streams.filter((stream: { type: string }) => stream.type !== STRICT_GNSS_COUNTER_EVIDENCE);
  expect(() => EventImporterJSON.getActivityFromJSON(missing)).toThrow('strict GNSS');
  const modified = JSON.parse(JSON.stringify(json));
  modified.streams.find((stream: { type: string }) => stream.type === STRICT_GNSS_COUNTER_EVIDENCE).data[1] = 100;
  expect(() => EventImporterJSON.getActivityFromJSON(modified)).toThrow('strict GNSS');
  const noAssociation = JSON.parse(JSON.stringify(json));
  delete noAssociation.recording.calculationState.strictGnssFallback;
  expect(() => EventImporterJSON.getActivityFromJSON(noAssociation)).toThrow('strict GNSS');
});

it('keeps independently imported GNSS evidence when refreshing a derived dropout path', () => {
  const a = intermittent();
  retainImportedNativeSamples(a, DataGNSSDistance.type, [{ time: 100, id: 'hidden', value: 42, origin: 'recorded', validity: 'valid' }]);
  const longitude = a.getStream(DataLongitudeDegrees.type);

  if (!isNativeStream(longitude)) throw new Error('Expected native coordinates');
  a.editAndRecalculate(() => longitude.updateSample?.(longitude.getSamples()[7].id, longitudeForMeters(7.5)));
  expect(ActivityUtilities.getImportedSourceEvidence(a, DataGNSSDistance.type)?.samples[0].value).toBe(42);
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(3.5);
  expect(a.getStat(DataGNSSDistance.type)?.getValue()).toBe(7.5);
});

it('retires detached strict evidence on an independent GNSS edit and restores it on rollback', () => {
  const a = intermittent();
  const before = JSON.parse(JSON.stringify(a.toJSON()));
  const stream = a.getStream(DataGNSSDistance.type);

  if (!isNativeStream(stream)) throw new Error('Expected native GNSS');
  const id = stream.getSamples()[5].id;
  expect(() => a.editAndRecalculate(() => {
    stream.updateSample?.(id, 8);
    throw new Error('test rollback');
  })).toThrow('test rollback');
  expect(JSON.parse(JSON.stringify(a.toJSON()))).toEqual(before);
  a.editAndRecalculate(() => stream.updateSample?.(id, 8));
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(3);
  expect(hasStrictEvidence(a)).toBe(false);
  expect(a.toJSON().recording?.calculationState?.strictGnssFallback).toBeUndefined();
});


it.each([1, 3])('does not corroborate a GNSS dropout across a coincident stop and restart at %s seconds', boundary => {
  const a = activity(4000);
  coordinates(a, [row(0, 0), row(1000, 1), row(2000, null), row(3000, 3), row(4000, 4)]);
  a.setAllEvents([new DataStopEvent(boundary), new DataStartEvent(boundary)]);
  generate(a);
  expect(a.getStat(DataGNSSDistance.type)?.getValue()).toBe(2);
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(2);
  expect(hasStrictEvidence(a)).toBe(false);
});

it.each([1000, 3000])('does not corroborate an inferred chord across an inherited shared endpoint at %s ms', boundary => {
  const a = activity(4000);
  coordinates(a, [row(0, 0), row(1000, 1), row(2000, null), row(3000, 3), row(4000, 4)], { discontinuities: [{ start: boundary, end: boundary, sharedEndpoint: true }] });
  generate(a);
  expect(a.getStat(DataGNSSDistance.type)?.getValue()).toBe(2);
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(2);
  expect(hasStrictEvidence(a)).toBe(false);
});

it('does not admit mutually corroborating gross jumps across invalid pairs', () => {
  const a = activity(6000);
  coordinates(a, [row(0, 0), row(1000, null), row(2000, 1000), row(3000, null), row(4000, 0), row(5000, null), row(6000, 1000)]);
  generate(a);
  expect(a.getStat(DataGNSSDistance.type)).toBeUndefined();
  expect(a.getStat(DataDistance.type)).toBeUndefined();
  expect(hasStrictEvidence(a)).toBe(false);
});

it('preserves rapid continuous native movement outside the inference rule', () => {
  const a = activity(3000);
  coordinates(a, [row(0, 0), row(1000, 1000), row(2000, 2000), row(3000, 3000)]);
  generate(a);
  expect(a.getStat(DataGNSSDistance.type)?.getValue()).toBe(3000);
  expect(a.getStat(DataDistance.type)?.getValue()).toBe(3000);
  expect(nativeSamples(a, DataSpeed.type).map(sample => Math.round(sample.value!))).toEqual([1000, 1000, 1000]);
  expect(hasStrictEvidence(a)).toBe(false);
});


it.each([false, true])('preserves the independent event distance and existing event GNSS availability (enhanced=%s)', enhanced => {
  const a = activity(), b = activity(4000, 8000);

  const prepare = (rows: NativeSampleInput[]) => rows.map(point => !enhanced && point.value === null
    ? { ...point, origin: 'edited' as const } : point);

  coordinates(a, prepare([row(0, 0), row(1000, 1), row(2000, null), row(3000, 3), row(4000, 4), row(5000, null), row(6000, 6), row(7000, 7)]));
  coordinates(b, prepare([row(0, 0), row(1000, 1), row(2000, null), row(3000, 3), row(4000, 4)]));
  const event = new Event('Synthetic', new Date(0), new Date(12000), FileType.FIT);
  event.addActivities([a, b]);
  EventUtilities.generateStatsForAll(event);
  expect(a.getStat(DataGNSSDistance.type)?.getValue()).toBe(enhanced ? 7 : 3);
  expect(b.getStat(DataGNSSDistance.type)?.getValue()).toBe(enhanced ? 4 : 2);
  expect(event.getStat(DataDistance.type)?.getValue()).toBe(5);
  expect(event.getStat(DataGNSSDistance.type)).toBeUndefined();
  expect(event.getStat(DataGNSSDistanceMiles.type)).toBeUndefined();
  const reopened = EventImporterJSON.getEventFromJSON(JSON.parse(JSON.stringify(event.toJSON())));
  expect(reopened.getStat(DataDistance.type)?.getValue()).toBe(5);
  expect(reopened.getStat(DataGNSSDistance.type)).toBeUndefined();
  expect(reopened.getStat(DataGNSSDistanceMiles.type)).toBeUndefined();
});
