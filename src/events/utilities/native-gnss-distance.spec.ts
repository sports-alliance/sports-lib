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
  const before = JSON.stringify(selected.toJSON());

  expect(() => selected.cropPrecise({ start: 500, end: 6500 })).toThrow(missingGnssSource);
  expect(JSON.stringify(selected.toJSON())).toBe(before);
  const sufficient = reopenGnss(a, geographicInputs);

  sufficient.cropPrecise({ start: 500, end: 6500 });
  expect(sufficient.getStat(DataDistance.type)?.getValue()).toBe(2);
  expect(sufficient.getStat(DataGNSSDistance.type)?.getValue()).toBe(6);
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
  const before = JSON.stringify(target.toJSON());
  const incoming = JSON.stringify(selected.toJSON());

  expect(() => target.transferStreamsFrom(selected, { alignment: { offsetMs: 1000 } })).toThrow(missingGnssSource);
  expect(JSON.stringify(target.toJSON())).toBe(before);
  expect(JSON.stringify(selected.toJSON())).toBe(incoming);
  target.transferStreamsFrom(reopenGnss(source, geographicInputs), { alignment: { offsetMs: 1000 } });
  expect(target.getStat(DataDistance.type)?.getValue()).toBe(3);
  expect(target.getStat(DataGNSSDistance.type)?.getValue()).toBe(5);
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(target.toJSON())));
  generate(restored);
  expect(restored.getStat(DataDistance.type)?.getValue()).toBe(3);
  expect(restored.getStat(DataGNSSDistance.type)?.getValue()).toBe(5);
});

it.each([false, true])('never interpolates through a dropout when a crop cuts it (select original inputs=%s)', selected => {
  const source = intermittent();
  const a = selected ? reopenGnss(source, geographicInputs) : source;

  if (selected) {
    const narrowed = reopenGnss(source);
    const before = JSON.stringify(narrowed.toJSON());

    expect(() => narrowed.cropPrecise({ start: 2000, end: 7000 })).toThrow(missingGnssSource);
    expect(JSON.stringify(narrowed.toJSON())).toBe(before);
  }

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

function dropoutTrack(positions: readonly (number | null)[], partial = false) {
  const a = activity((positions.length - 1) * 1000);
  const points = positions.map((value, index) => row(index * 1000, value));
  const longitude = partial ? points.map(point => point.value === null ? row(point.time, 3) : point) : points;

  coordinates(a, points, undefined, longitude);
  generate(a);

  return a;
}

function reopenGnss(a: Activity, includeTypes = [DataGNSSDistance.type], generateUnitStreams = false): Activity {
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())),
    new ActivityParsingOptions({ generateUnitStreams, streams: { includeTypes } }));

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');

  return reopened;
}

const geographicInputs = [DataGNSSDistance.type, DataLatitudeDegrees.type, DataLongitudeDegrees.type, DataDistance.type];
const missingGnssSource = 'Changing GNSS Distance support requires the original native coordinates';

it.each([3000, 4000])('requires original support when a selective crop can overcount GNSS through %s ms', end => {
  const source = dropoutTrack([0, 1, null, 3, 4]);
  const selected = reopenGnss(source);
  const sufficient = reopenGnss(source, geographicInputs);
  const before = JSON.stringify(selected.toJSON());
  const original = JSON.stringify(source.toJSON());
  const gnss = selected.getStream(DataGNSSDistance.type);
  const stat = selected.getStat(DataGNSSDistance.type);

  expect(stat?.getValue()).toBe(4);
  sufficient.cropPrecise({ start: 1000, end });
  expect(sufficient.getStat(DataGNSSDistance.type)?.getValue()).toBe(end === 3000 ? undefined : 1);
  expect(sufficient.getStat(DataDistance.type)?.getValue()).toBe(end === 3000 ? undefined : 1);
  expect(() => selected.cropPrecise({ start: 1000, end })).toThrow(missingGnssSource);
  expect(selected.getStream(DataGNSSDistance.type)).toBe(gnss);
  expect(selected.getStat(DataGNSSDistance.type)).toBe(stat);
  expect(JSON.stringify(selected.toJSON())).toBe(before);
  expect(JSON.stringify(source.toJSON())).toBe(original);
});

it.each([[1, 1], [0.25, 0.75]])('requires the original coordinates if a receiving pause removes corroboration (%s, %s)', (stop, start) => {
  const source = dropoutTrack([0, 1, null, 3, 4]);
  const selected = reopenGnss(source);
  const sufficient = reopenGnss(source, geographicInputs);

  const destination = () => {
    const target = dropoutTrack([0, 1, 2, 3, 4, 5]);
    target.setAllEvents([new DataStopEvent(stop), new DataStartEvent(start)]);
    generate(target);

    return target;
  };

  const target = destination();
  const control = destination();
  const before = JSON.stringify(target.toJSON());
  const incoming = JSON.stringify(selected.toJSON());
  const original = JSON.stringify(source.toJSON());
  const previous = target.getStream(DataGNSSDistance.type);

  control.transferStreamsFrom(sufficient, { alignment: 'relative' });
  expect(control.getStat(DataGNSSDistance.type)?.getValue()).toBe(stop === 1 ? 2 : 1);
  expect(control.getStat(DataDistance.type)?.getValue()).toBe(stop === 1 ? 2 : 1);
  expect(() => target.transferStreamsFrom(selected, { alignment: 'relative' })).toThrow(missingGnssSource);
  expect(target.getStream(DataGNSSDistance.type)).toBe(previous);
  expect(JSON.stringify(target.toJSON())).toBe(before);
  expect(JSON.stringify(selected.toJSON())).toBe(incoming);
  expect(JSON.stringify(source.toJSON())).toBe(original);
});

it('requires original evidence even when two identical narrowed saves contain no admitted estimate', () => {
  const paired = dropoutTrack([0, 1, null, 7, 11, 15]);
  const partial = dropoutTrack([0, 1, null, 7, 11, 15], true);
  const selected = reopenGnss(paired);
  const twin = reopenGnss(partial);
  const narrowed = JSON.stringify(selected.toJSON());

  expect(JSON.stringify(twin.toJSON())).toBe(narrowed);
  expect(selected.getStat(DataGNSSDistance.type)?.getValue()).toBe(9);
  expect(hasStrictEvidence(selected)).toBe(false);

  for (const [source, expected] of [[paired, 14], [partial, 8]] as const) {
    const full = reopenGnss(source, geographicInputs);
    const transfer = activity(6000);

    transfer.setAllEvents([new DataStopEvent(1), new DataStartEvent(1)]);
    transfer.transferStreamsFrom(full, { alignment: 'relative' });
    expect(transfer.getStat(DataGNSSDistance.type)?.getValue()).toBe(expected === 14 ? 15 : 9);
    expect(transfer.getStat(DataDistance.type)?.getValue()).toBe(9);
    expect(reopenGnss(transfer).getStat(DataGNSSDistance.type)?.getValue()).toBe(expected === 14 ? 15 : 9);
    full.cropPrecise({ start: 1000, end: 5000 });
    expect(full.getStat(DataGNSSDistance.type)?.getValue()).toBe(expected);
    expect(full.getStat(DataDistance.type)?.getValue()).toBe(8);
    expect(reopenGnss(full).getStat(DataGNSSDistance.type)?.getValue()).toBe(expected);
  }

  for (const a of [reopenGnss(selected), reopenGnss(twin)]) {
    const target = activity(6000);

    target.setAllEvents([new DataStopEvent(1), new DataStartEvent(1)]);
    const before = JSON.stringify(target.toJSON());

    expect(() => a.cropPrecise({ start: 1000, end: 5000 })).toThrow(missingGnssSource);
    expect(() => target.transferStreamsFrom(a, { alignment: 'relative' })).toThrow(missingGnssSource);
    expect(JSON.stringify(a.toJSON())).toBe(narrowed);
    expect(JSON.stringify(target.toJSON())).toBe(before);
  }
});

it('keeps independently recorded GNSS editable without coordinates', () => {
  const source = activity(4000);
  coordinates(source, [row(0, 0), row(1000, 1), row(2000, null), row(3000, 3), row(4000, 4)]);
  source.addStream(Stream.fromSamples(DataGNSSDistance.type, [row(0, 0), row(1000, 2), row(3000, 6), row(4000, 8)]));
  generate(source);
  const selected = reopenGnss(source);
  const target = activity(5000);

  target.setAllEvents([new DataStopEvent(1), new DataStartEvent(1)]);
  target.transferStreamsFrom(selected, { alignment: 'relative' });
  expect(target.getStat(DataGNSSDistance.type)?.getValue()).toBe(8);
  selected.cropPrecise({ start: 1000, end: 4000 });
  expect(selected.getStat(DataGNSSDistance.type)?.getValue()).toBe(6);
  expect(reopenGnss(selected).getStat(DataGNSSDistance.type)?.getValue()).toBe(6);
});

it('distinguishes hidden omitted corroboration on the full recording', () => {
  const clean = activity();
  const hidden = activity();

  const points = [row(0, 0), row(1000, 1), row(2000, null), row(3000, 3), row(4000, 4), row(5000, null),
    row(6000, 6), { time: 6500, value: null, validity: 'missing' as const }, row(7000, 7)]
    .map(point => ({ ...point, id: `row:${point.time}` }));

  coordinates(clean, points.filter(point => point.time !== 6500));
  generate(clean);
  coordinates(hidden, points);
  generate(hidden);
  expect(hidden.getStat(DataGNSSDistance.type)?.getValue()).toBe(7);
  expect(JSON.stringify(reopenGnss(hidden).toJSON())).toBe(JSON.stringify(reopenGnss(clean).toJSON()));

  for (const [source, expected] of [[clean, 4], [hidden, 2]] as const) {
    const full = reopenGnss(source, geographicInputs);
    const target = activity(9000);

    target.setAllEvents([new DataStopEvent(3), new DataStartEvent(4)]);
    target.transferStreamsFrom(full, { alignment: { offsetMs: 1000 } });
    expect(target.getStat(DataGNSSDistance.type)?.getValue()).toBe(expected + 1);
    expect(target.getStat(DataDistance.type)?.getValue()).toBe(3);
    full.cropPrecise({ start: 2000, end: 7000 });
    expect(full.getStat(DataGNSSDistance.type)?.getValue()).toBe(expected);
    expect(full.getStat(DataDistance.type)?.getValue()).toBe(2);
  }
});

it('requires original support for a fractional crop when the neighboring gaps have unequal rates', () => {
  const source = dropoutTrack([0, 3, null, 9, 12, null, 13, 16]);
  const selected = reopenGnss(source);
  const sufficient = reopenGnss(source, geographicInputs);
  const before = JSON.stringify(selected.toJSON());

  expect(selected.getStat(DataGNSSDistance.type)?.getValue()).toBe(16);
  expect(selected.getStat(DataDistance.type)?.getValue()).toBe(9);
  sufficient.cropPrecise({ start: 500, end: 6500 });
  expect(sufficient.getStat(DataGNSSDistance.type)?.getValue()).toBe(7);
  expect(sufficient.getStat(DataDistance.type)?.getValue()).toBe(6);
  expect(() => selected.cropPrecise({ start: 500, end: 6500 })).toThrow(missingGnssSource);
  expect(JSON.stringify(selected.toJSON())).toBe(before);
});

it('keeps selective crops with intact neighboring support and wholly excluded interruptions', () => {
  const source = dropoutTrack([0, 1, 2, null, 4, 5, 6, 7, 8, 9]);
  const selected = reopenGnss(source);
  const sufficient = reopenGnss(source, geographicInputs);

  for (const a of [selected, sufficient]) {
    a.cropPrecise({ start: 0, end: 8500 });
    a.cropPrecise({ start: 0, end: 8000 });
    expect(a.getStat(DataGNSSDistance.type)?.getValue()).toBe(8);
    expect(a.getStat(DataDistance.type)?.getValue()).toBe(6);
    expect(reopenGnss(a).getStat(DataGNSSDistance.type)?.getValue()).toBe(8);
  }

  expect(nativeSamples(selected, DataGNSSDistance.type).map(({ time, value }) => [time, value]))
    .toEqual(nativeSamples(sufficient, DataGNSSDistance.type).map(({ time, value }) => [time, value]));

  const isolated = dropoutTrack([0, 1, null, 3, 4]);
  const narrowed = reopenGnss(isolated);
  const target = activity(5000);

  target.setAllEvents([new DataStopEvent(1.25), new DataStartEvent(2.25)]);
  target.transferStreamsFrom(narrowed, { alignment: 'relative' });
  expect(target.getStat(DataGNSSDistance.type)?.getValue()).toBe(2);
  expect(target.getStat(DataDistance.type)?.getValue()).toBe(2);
  narrowed.cropPrecise({ start: 3000, end: 4000 });
  expect(narrowed.getStat(DataGNSSDistance.type)?.getValue()).toBe(1);
  expect(narrowed.getStat(DataDistance.type)?.getValue()).toBe(1);
});

it('requires both coordinate streams even when the independent Distance counter is retained', () => {
  const source = activity(4000);
  coordinates(source, [row(0, 0), row(1000, 1), row(2000, null), row(3000, 3), row(4000, 4)]);
  source.addStream(Stream.fromSamples(DataDistance.type, [row(0, 0), row(1000, 3), row(2000, 6), row(3000, 9), row(4000, 12)]));
  generate(source);
  const sufficient = reopenGnss(source, geographicInputs);

  sufficient.cropPrecise({ start: 1000, end: 4000 });
  expect(sufficient.getStat(DataGNSSDistance.type)?.getValue()).toBe(1);
  expect(sufficient.getStat(DataDistance.type)?.getValue()).toBe(9);

  for (const selection of [[DataGNSSDistance.type, DataDistance.type], [DataGNSSDistance.type, DataDistance.type, DataLatitudeDegrees.type]]) {
    const selected = reopenGnss(source, selection);
    const before = JSON.stringify(selected.toJSON());

    expect(() => selected.cropPrecise({ start: 1000, end: 4000 })).toThrow(missingGnssSource);
    expect(JSON.stringify(selected.toJSON())).toBe(before);
    expect(selected.getStat(DataDistance.type)?.getValue()).toBe(12);
  }
});

it('requires original support for identical fractional crop inputs with a hidden omitted middle row', () => {
  const clean = activity(9000);
  const hidden = activity(9000);

  const points = [row(0, 0), row(1000, 1), row(2000, 2), row(3000, null), row(4000, 4),
    { time: 4500, value: null, validity: 'missing' as const }, row(5000, 5), row(6000, null), row(7000, 7), row(8000, 8), row(9000, 9)]
    .map(point => ({ ...point, id: `row:${point.time}` }));

  coordinates(clean, points.filter(point => point.time !== 4500));
  coordinates(hidden, points);
  generate(clean);
  generate(hidden);
  const narrowed = JSON.stringify(reopenGnss(clean).toJSON());

  expect(JSON.stringify(reopenGnss(hidden).toJSON())).toBe(narrowed);

  for (const [source, expected] of [[clean, 6], [hidden, 2]] as const) {
    const sufficient = reopenGnss(source, geographicInputs);
    const selected = reopenGnss(source);

    sufficient.cropPrecise({ start: 1500, end: 7500 });
    expect(sufficient.getStat(DataGNSSDistance.type)?.getValue()).toBe(expected);
    expect(sufficient.getStat(DataDistance.type)?.getValue()).toBe(2);
    expect(() => selected.cropPrecise({ start: 1500, end: 7500 })).toThrow(missingGnssSource);
    expect(JSON.stringify(selected.toJSON())).toBe(narrowed);
  }
});

it('preserves clean selected native counters when no possible dropout is retained', () => {
  const selected = reopenGnss(dropoutTrack([0, 1, 2, 3, 4]));

  selected.cropPrecise({ start: 1000, end: 4000 });
  expect(selected.getStat(DataGNSSDistance.type)?.getValue()).toBe(3);
  expect(selected.getStat(DataDistance.type)?.getValue()).toBe(3);
  expect(nativeSamples(selected, DataGNSSDistance.type).map(sample => Math.round(sample.value!))).toEqual([0, 1, 2, 3]);
});

it('requires original geographic recordings when an affected GNSS miles grid is detached from its base', () => {
  const source = dropoutTrack([0, 1, null, 3, 4]);
  source.parseOptions.generateUnitStreams = true;
  generate(source);
  const selected = reopenGnss(source, [DataGNSSDistanceMiles.type], true);
  const original = JSON.stringify(selected.toJSON());
  const grid = selected.getStreamData(DataGNSSDistanceMiles.type);
  const whole = activity(4000);
  const unpaused = activity(5000);
  const target = activity(5000);

  expect(selected.hasStreamData(DataGNSSDistance.type)).toBe(false);
  whole.transferStreamsFrom(selected);
  expect(whole.getStreamData(DataGNSSDistanceMiles.type)).toEqual(grid);
  unpaused.transferStreamsFrom(selected, { alignment: 'relative' });
  expect(unpaused.getStreamData(DataGNSSDistanceMiles.type).slice(0, grid.length)).toEqual(grid);
  target.setAllEvents([new DataStopEvent(1), new DataStartEvent(1)]);
  const before = JSON.stringify(target.toJSON());
  const stream = selected.getStream(DataGNSSDistanceMiles.type);
  const filterData = jest.fn(() => { throw new Error('Display filter should not run during source validation'); });

  stream.useFilter({ filterData });
  expect(() => selected.cropPrecise({ start: 1000, end: 4000 })).toThrow(missingGnssSource);
  expect(() => target.transferStreamsFrom(selected, { alignment: 'relative' })).toThrow(missingGnssSource);
  expect(JSON.stringify(target.toJSON())).toBe(before);
  expect(JSON.stringify(selected.toJSON())).toBe(original);
  expect(selected.getStream(DataGNSSDistanceMiles.type)).toBe(stream);
  expect(stream.hasFilter()).toBe(true);
  expect(filterData).not.toHaveBeenCalled();
  target.parseOptions.generateUnitStreams = true;
  target.transferStreamsFrom(reopenGnss(source, [...geographicInputs, DataGNSSDistanceMiles.type], true), { alignment: 'relative' });
  expect(target.getStat(DataGNSSDistance.type)?.getValue()).toBe(2);
  expect(target.getStat(DataDistance.type)?.getValue()).toBe(2);
  expect(target.getStreamData(DataGNSSDistanceMiles.type).filter(value => value !== null).map(value => Math.round(value! * 1609.344)))
    .toEqual([0, 1, 1, 2]);

  const independent = activity(4000);
  independent.parseOptions.generateUnitStreams = true;
  independent.addStream(Stream.fromSamples(DataGNSSDistance.type, [row(0, 0), row(1000, 1), row(3000, 3), row(4000, 4)]));
  generate(independent);
  const unit = reopenGnss(independent, [DataGNSSDistanceMiles.type], true);

  expect(unit.hasStreamData(DataGNSSDistance.type)).toBe(false);
  expect(unit.hasStreamData(DataGNSSDistanceMiles.type)).toBe(true);
  expect(() => unit.cropPrecise({ start: 1000, end: 4000 })).not.toThrow();
});

it('uses an older declared geographic owner when a strict native counter has no source tag', () => {
  const source = dropoutTrack([0, 1, null, 7, 11, 15]);
  const document = JSON.parse(JSON.stringify(source.toJSON()));
  const gnss = document.streams.find((stream: { type: string }) => stream.type === DataGNSSDistance.type);

  delete gnss.recording.timing.sourceId;

  const selected = EventImporterJSON.getActivityFromJSON(document,
    new ActivityParsingOptions({ generateUnitStreams: false, streams: { includeTypes: [DataGNSSDistance.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  const before = JSON.stringify(selected.toJSON());

  expect(() => selected.cropPrecise({ start: 1000, end: 5000 })).toThrow(missingGnssSource);
  expect(JSON.stringify(selected.toJSON())).toBe(before);
});
