import xmldom from '@xmldom/xmldom';
import { Event } from '../event';
import { FileType } from '../adapters/file-type.enum';
import { EventUtilities } from './event.utilities';
import { EventImporterGPX } from '../adapters/importers/gpx/importer.gpx';
import { Activity } from '../../activities/activity';
import { ActivityParsingOptions, type GeographicSmoothing } from '../../activities/activity-parsing-options';
import { ActivityTypes } from '../../activities/activity.types';
import { setRecordingTimeline } from '../../activities/activity-recording-timeline';
import { Creator } from '../../creators/creator';
import { Lap } from '../../laps/lap';
import { LapTypes } from '../../laps/lap.types';
import { DataDistance } from '../../data/data.distance';
import { DataGNSSDistance } from '../../data/data.gnss-distance';
import { DataLatitudeDegrees } from '../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../data/data.longitude-degrees';
import { DataSpeed } from '../../data/data.speed';
import { DataSpeedAvg } from '../../data/data.speed-avg';
import { DataStartEvent } from '../../data/data.start-event';
import { DataStopEvent } from '../../data/data.stop-event';
import { DataTimerTime } from '../../data/data.timer-time';
import { Stream, type StreamJSONInterface } from '../../streams/stream';
import { isNativeStream } from '../../streams/stream-views';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { ActivityUtilities } from './activity.utilities';
import { nativeGeographicDistance } from './native-movement';
import { nativeSpeedRecording, nativeSpeedSummary } from './native-speed';
import { geographicStreamPolicy } from '../../activities/geographic-policy';
import type { ActivityInterface } from '../../activities/activity.interface';
import type { NativeSampleInput } from '../../streams/native-stream';

function requiredDistance(activity: ActivityInterface): number {
  const distance = activity.getDistance();

  if (!distance) throw new Error('Expected a distance summary');

  return distance.getValue();
}

const degrees = (meters: number) => meters * 180 / (6378137 * Math.PI);
const generate = ActivityUtilities.generateMissingStreamsAndStatsForActivity.bind(ActivityUtilities);

function options(policy?: GeographicSmoothing) {
  return new ActivityParsingOptions({ generateUnitStreams: false, streams: { smooth: { geographicSmoothing: policy } } });
}

function noisy(amplitude: number, policy?: GeographicSmoothing, dateLine = false, stepMeters = 1) {
  const a = new Activity(new Date(0), new Date(10000), ActivityTypes.Running, new Creator('Synthetic'), options(policy));
  const latitude: NativeSampleInput[] = [], longitude: NativeSampleInput[] = [];
  const quality = { horizontalAccuracy: 2, hdop: 0.8, fix: '3d' };

  for (let index = 0; index <= 40; index++) {
    const time = index * 250;
    const x = degrees(index * stepMeters) + (dateLine ? 179.9999 : 0);
    const evidence = { sourceRecordId: index, coordinateQuality: quality };

    latitude.push({ time, value: degrees(index % 2 ? amplitude : -amplitude), evidence });
    longitude.push({ time, value: x > 180 ? x - 360 : x, evidence });
  }

  a.addStream(Stream.fromSamples(DataLatitudeDegrees.type, latitude, { sensorId: 'gps' }));
  a.addStream(Stream.fromSamples(DataLongitudeDegrees.type, longitude, { sensorId: 'gps' }));
  a.setTimer(new DataTimerTime(10));

  return a;
}

function native(a: ActivityInterface, type: string) {
  const stream = a.getStream(type);

  if (!isNativeStream(stream)) throw new Error('Expected native stream');

  return stream;
}

it('evaluates the distinct 5% and 10% path-excess experiments without changing raw defaults or original observations', () => {
  const raw = noisy(0.18), five = noisy(0.18, 0.05), ten = noisy(0.18, 0.1);

  for (const a of [raw, five, ten]) generate(a);
  expect(nativeGeographicDistance(raw)).toBeCloseTo(40 * Math.hypot(1, 0.36), 9);
  expect(nativeGeographicDistance(ten)).toBe(nativeGeographicDistance(raw));
  expect(nativeGeographicDistance(five)).toBeLessThan(nativeGeographicDistance(raw)!);
  expect(nativeGeographicDistance(five)).toBeGreaterThan(40);

  for (const candidate of [five, ten]) {
    expect(native(candidate, DataLatitudeDegrees.type).getSamples()).toEqual(native(raw, DataLatitudeDegrees.type).getSamples());
    expect(native(candidate, DataLongitudeDegrees.type).getSamples()).toEqual(native(raw, DataLongitudeDegrees.type).getSamples());
    expect(nativeSpeedSummary(nativeSpeedRecording(candidate)!).average).toBeCloseTo(nativeGeographicDistance(candidate)! / 10, 10);
    expect(candidate.getStat(DataDistance.type)?.getValue()).toBe(Math.round(nativeGeographicDistance(candidate)! * 100) / 100);
    expect(candidate.getStat(DataGNSSDistance.type)?.getValue()).toBe(candidate.getStat(DataDistance.type)?.getValue());
  }
});

it.each([0.05, 0.1] as const)('fits a corroborated noisy date-line path using the selected %s policy and retains its exact clocks', policy => {
  const a = noisy(0.5, policy, true), raw = noisy(0.5, 'raw', true);

  generate(a);
  generate(raw);
  expect(nativeGeographicDistance(a)).toBeLessThan(nativeGeographicDistance(raw)!);
  expect(nativeGeographicDistance(a)).toBeGreaterThan(40);
  expect(nativeGeographicDistance(raw)).toBeCloseTo(40 * Math.SQRT2, 6);
  expect(native(a, DataLongitudeDegrees.type).getSamples()).toEqual(native(raw, DataLongitudeDegrees.type).getSamples());
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  expect(geographicStreamPolicy(native(reopened, DataSpeed.type).getNativeTimingEvidence()?.sourceId)).toBe(policy);
  expect(native(reopened, DataDistance.type).getSamples()).toEqual(native(a, DataDistance.type).getSamples());
  expect(nativeGeographicDistance(reopened)).toBe(nativeGeographicDistance(a));
});

it('preserves selected results across cloning, native selective restoration and transfers and invalidates when explicitly changing the path', () => {
  const source = noisy(0.5, 0.05);

  generate(source);
  const fitted = requiredDistance(source);
  const cloned = source.clone();
  expect(cloned.getStat(DataDistance.type)?.getValue()).toBe(fitted);
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(source.toJSON())));
  const inherited = new Activity(new Date(1000), new Date(11000), ActivityTypes.Running, new Creator('Synthetic'), options());
  const explicitRaw = new Activity(new Date(1000), new Date(11000), ActivityTypes.Running, new Creator('Synthetic'), options('raw'));

  inherited.transferStreamsFrom(reopened, { alignment: 'relative' });
  explicitRaw.transferStreamsFrom(reopened, { alignment: 'relative' });
  expect(inherited.getStat(DataDistance.type)?.getValue()).toBe(fitted);
  expect(geographicStreamPolicy(native(inherited, DataSpeed.type).getNativeTimingEvidence()?.sourceId)).toBe(0.05);
  const partial = new Activity(new Date(0), new Date(15000), ActivityTypes.Running, new Creator('Synthetic'), options());

  partial.transferStreamsFrom(reopened, { alignment: { offsetMs: 2000 } });
  expect(partial.getStat(DataDistance.type)?.getValue()).toBe(fitted);
  expect(geographicStreamPolicy(native(partial, DataSpeed.type).getNativeTimingEvidence()?.sourceId)).toBe(0.05);
  expect(nativeSpeedRecording(partial)!.timing.intervals[0].start).toBe(2000);
  expect(explicitRaw.getStat(DataDistance.type)?.getValue()).toBeGreaterThan(fitted);
  expect(geographicStreamPolicy(native(explicitRaw, DataSpeed.type).getNativeTimingEvidence()?.sourceId)).toBe('raw');

  source.editAndRecalculate(() => source.parseOptions = options('raw'));
  expect(source.getStat(DataDistance.type)?.getValue()).toBe(explicitRaw.getStat(DataDistance.type)?.getValue());
  expect(source.hasStaleCalculations()).toBe(false);
  expect(source.getStat(DataSpeedAvg.type)?.getValue()).toBe(explicitRaw.getStat(DataSpeedAvg.type)?.getValue());
  source.editAndRecalculate(() => source.parseOptions = options(0.05));
  expect(source.getStat(DataDistance.type)?.getValue()).toBe(fitted);

  const selected = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(source.toJSON())), new ActivityParsingOptions({ streams: { includeTypes: [DataSpeed.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  const before = selected.toJSON();

  expect(() => selected.editAndRecalculate(() => selected.parseOptions = options('raw'))).toThrow('original native coordinates');
  expect(selected.toJSON()).toEqual(before);
  expect(selected.getStat(DataDistance.type)?.getValue()).toBe(fitted);
});

it('leaves recorded speed and independently supplied distance authoritative when geographic fitting changes', () => {
  const a = noisy(0.5, 'raw');
  const speed = Stream.fromSamples(DataSpeed.type, Array.from({ length: 11 }, (_, i) => ({ time: i * 1000, value: 4 })));
  const distance = new DataDistance(100);

  a.setDistance(distance);
  a.addStream(speed);
  generate(a);
  const originalGnss = nativeGeographicDistance(a)!;

  a.editAndRecalculate(() => a.parseOptions = options(0.05));
  expect(a.getStat(DataDistance.type)).toBe(distance);
  expect(a.getStream(DataSpeed.type)).toBe(speed);
  expect(a.getStat(DataSpeedAvg.type)?.getValue()).toBe(4);
  expect(a.getStat(DataGNSSDistance.type)?.getValue()).toBeLessThan(originalGnss);
});

it('keeps genuine turns, acceleration and zero displacement and does not fit across pauses', () => {
  const a = new Activity(new Date(0), new Date(10000), ActivityTypes.Running, new Creator('Synthetic'), options(0.05));
  const latitude: NativeSampleInput[] = [], longitude: NativeSampleInput[] = [];

  for (let index = 0; index <= 40; index++) {
    const time = index * 250;
    const x = index < 20 ? index * index / 20 : 20;
    const y = index < 20 ? 0 : (index - 20) / 2;

    latitude.push({ time, value: degrees(y) });
    longitude.push({ time, value: degrees(x) });
  }

  a.addStream(Stream.fromSamples(DataLatitudeDegrees.type, latitude));
  a.addStream(Stream.fromSamples(DataLongitudeDegrees.type, longitude));
  generate(a);
  expect(nativeGeographicDistance(a)).toBeCloseTo(30, 8);
  // Reparse-equivalent fresh movement uses exactly the two retained active sections.
  const paused = new Activity(new Date(0), new Date(10000), ActivityTypes.Running, new Creator('Synthetic'), options(0.05));
  paused.setAllEvents([new DataStopEvent(3), new DataStartEvent(7)]);
  paused.addStream(Stream.fromSamples(DataLatitudeDegrees.type, latitude));
  paused.addStream(Stream.fromSamples(DataLongitudeDegrees.type, longitude));
  generate(paused);
  expect(nativeGeographicDistance(paused)).toBeCloseTo(7.2 + 6, 8);
  expect(nativeSpeedRecording(paused)!.timing.intervals.every(interval => interval.end <= 3000 || interval.start >= 7000)).toBe(true);
  // Use native stationary observations on both paired component clocks.
  const still = new Activity(new Date(0), new Date(1000), ActivityTypes.Running, new Creator('Synthetic'), options(0.1));
  const points = [0, 250, 500, 750, 1000].map(time => ({ time, value: 0 }));

  still.addStream(Stream.fromSamples(DataLatitudeDegrees.type, points));
  still.addStream(Stream.fromSamples(DataLongitudeDegrees.type, points));
  generate(still);
  expect(nativeGeographicDistance(still)).toBe(0);
  expect(nativeSpeedSummary(nativeSpeedRecording(still)!).average).toBe(0);
});


it('imports an explicitly fitted GPS path identically with a speed-only selection', async () => {
  const points = Array.from({ length: 41 }, (_, index) => `<trkpt lat="${degrees(index % 2 ? 0.5 : -0.5)}" lon="${degrees(index)}"><time>${new Date(Date.UTC(2026, 0, 1) + index * 250).toISOString()}</time></trkpt>`);
  const xml = `<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="Synthetic"><trk><type>Running</type><trkseg>${points.join('')}</trkseg></trk></gpx>`;
  const full = (await EventImporterGPX.getFromString(xml, xmldom.DOMParser, options(0.1))).getFirstActivity();

  const selected = (await EventImporterGPX.getFromString(xml, xmldom.DOMParser, new ActivityParsingOptions({ generateUnitStreams: false,
    streams: { smooth: { geographicSmoothing: 0.1 }, includeTypes: [DataSpeed.type] } }))).getFirstActivity();

  expect(native(selected, DataSpeed.type).getSamples()).toEqual(native(full, DataSpeed.type).getSamples());
  expect(selected.getStat(DataDistance.type)?.getValue()).toBe(full.getStat(DataDistance.type)?.getValue());
  expect(selected.hasStreamData(DataLatitudeDegrees.type)).toBe(false);
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(selected.toJSON())));

  expect(native(reopened, DataSpeed.type).getSamples()).toEqual(native(full, DataSpeed.type).getSamples());
});

it('refreshes generated parent summaries for a changed path and rolls back a failed coordinated change', () => {
  const a = noisy(0.5, 'raw');
  const event = new Event('Synthetic', a.startDate, a.endDate, FileType.GPX);

  event.addActivity(a);
  EventUtilities.generateStatsForAll(event);
  const raw = requiredDistance(a);
  const activityBefore = a.toJSON(), eventBefore = event.toJSON();
  const original = EventUtilities.reGenerateStatsForEvent;

  const spy = jest.spyOn(EventUtilities, 'reGenerateStatsForEvent').mockImplementation(value => {
    original.call(EventUtilities, value);
    throw new Error('Synthetic parent regeneration failure');
  });

  try {
    expect(() => a.editAndRecalculate(() => a.parseOptions = options(0.05))).toThrow('Synthetic parent regeneration failure');
    expect(a.toJSON()).toEqual(activityBefore);
    expect(event.toJSON()).toEqual(eventBefore);
  } finally { spy.mockRestore(); }

  a.parseOptions = options(0.05);
  expect(a.hasStaleCalculations()).toBe(true);
  expect(event.hasStaleCalculations()).toBe(true);
  a.recalculate();
  expect(requiredDistance(a)).toBeLessThan(raw);
  expect(event.getStat(DataDistance.type)?.getValue()).toBe(requiredDistance(a));
  expect(a.hasStaleCalculations()).toBe(false);
  expect(event.hasStaleCalculations()).toBe(false);
});

it('validates persisted policy and association against the original generated stream provenance', () => {
  const a = noisy(0.5, 0.05);

  generate(a);
  const invalidOption = JSON.parse(JSON.stringify(a.toJSON()));
  invalidOption.recording.options.streams.smooth.geographicSmoothing = 0.07;
  expect(() => EventImporterJSON.getActivityFromJSON(invalidOption)).toThrow('Invalid geographic smoothing policy');
  const invalidAssociation = JSON.parse(JSON.stringify(a.toJSON()));

  invalidAssociation.recording.calculationState.geographic.policy = 0.1;
  expect(() => EventImporterJSON.getActivityFromJSON(invalidAssociation)).toThrow('Invalid native geographic calculation association');
});

it('keeps drifting observations independent from optional noise fitting, and leaves recorded cumulative input untouched', () => {
  const a = noisy(0.5, 'raw');
  const recordedDistance = Stream.fromSamples(DataDistance.type, [{ time: 0, value: 0 }, { time: 10000, value: 40 }]);
  const recordedSpeed = Stream.fromSamples(DataSpeed.type, [{ time: 0, value: 4 }, { time: 5000, value: 4 }, { time: 10000, value: 4 }], { nominalFrequencyHz: 0.2 });

  a.addStream(recordedDistance);
  a.addStream(recordedSpeed);
  generate(a);
  const speed = a.getStat(DataSpeedAvg.type), distance = a.getStat(DataDistance.type);
  const originalGnss = nativeGeographicDistance(a)!;

  a.editAndRecalculate(() => a.parseOptions = options(0.05));
  expect(nativeGeographicDistance(a)).toBeLessThan(originalGnss);
  expect(a.getStream(DataDistance.type)).toBe(recordedDistance);
  expect(a.getStream(DataSpeed.type)).toBe(recordedSpeed);
  expect(a.getStat(DataDistance.type)).toBe(distance);
  expect(a.getStat(DataSpeedAvg.type)).toBe(speed);
});


it('evaluates near-stationary drift only when explicitly selected and does not invent a universal displacement cutoff', () => {
  const raw = noisy(0.1, 'raw', false, 0.01), fitted = noisy(0.1, 0.1, false, 0.01);

  generate(raw);
  generate(fitted);
  expect(nativeGeographicDistance(raw)).toBeGreaterThan(7);
  expect(nativeGeographicDistance(fitted)).toBeGreaterThan(0.4);
  expect(nativeGeographicDistance(fitted)).toBeLessThan(nativeGeographicDistance(raw)!);
  expect(native(fitted, DataLatitudeDegrees.type).getSamples()).toEqual(native(raw, DataLatitudeDegrees.type).getSamples());
});


it.each([0.05, 0.1] as const)('regenerates fitted distance and speed on both timer edits (%s)', policy => {
  const a = noisy(0.5, policy), fresh = noisy(0.5, policy);

  generate(a);
  const original = requiredDistance(a);
  fresh.setAllEvents([new DataStopEvent(3.125), new DataStartEvent(7.375)]);
  generate(fresh);
  a.editAndRecalculate(() => a.setAllEvents([new DataStopEvent(3.125), new DataStartEvent(7.375)]));
  expect(requiredDistance(a)).toBe(requiredDistance(fresh));
  expect(native(a, DataSpeed.type).getSamples()).toEqual(native(fresh, DataSpeed.type).getSamples());
  a.editAndRecalculate(() => a.setAllEvents([]));
  expect(requiredDistance(a)).toBe(original);
});

it.each(['raw', 0.05, 0.1] as const)('rejects effective timer changes atomically when %s movement was selectively retained', policy => {
  const source = noisy(0.5, policy);

  generate(source);

  for (const types of [[DataSpeed.type], [DataDistance.type], [DataGNSSDistance.type], [DataSpeed.type, DataDistance.type]]) {
    const retained = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(source.toJSON())), new ActivityParsingOptions({ streams: { includeTypes: types } }));
    const target = new Activity(new Date(1000), new Date(11000), ActivityTypes.Running, new Creator('Synthetic'), options(policy));

    if (!(retained instanceof Activity)) throw new Error('Expected native activity');
    target.transferStreamsFrom(retained, { alignment: 'relative' });

    for (const variant of [retained.clone(), EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(retained.toJSON()))), target]) {
      if (!(variant instanceof Activity)) throw new Error('Expected native activity');
      const original = JSON.parse(JSON.stringify(variant.toJSON()));
      const streams = variant.getAllStreams().slice();

      expect(() => variant.addEvent(new DataStopEvent(3.125))).toThrow('original native coordinates');
      expect(() => variant.editAndRecalculate(() => variant.setAllEvents([new DataStopEvent(3.125), new DataStartEvent(6.7)]))).toThrow('original native coordinates');
      expect(JSON.parse(JSON.stringify(variant.toJSON()))).toEqual(original);
      expect(variant.getAllStreams()).toEqual(streams);
      expect(variant.hasStaleCalculations()).toBe(false);
      variant.addEvent(new DataStartEvent(0));
      expect(variant.hasStaleCalculations()).toBe(false);
      variant.getAllEvents().push(new DataStopEvent(3.125));
      expect(variant.hasStaleCalculations()).toBe(true);
      expect(() => variant.recalculate()).toThrow('original native coordinates');
      expect(variant.getAllStreams()).toEqual(streams);
      const pending = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(variant.toJSON())));

      if (!(pending instanceof Activity)) throw new Error('Expected native activity');
      expect(pending.hasStaleCalculations()).toBe(true);
      expect(() => pending.recalculate()).toThrow('original native coordinates');
    }
  }
});


/** Recreate the prior writer's calculated arrival flags from controlled timer exclusions. */
function historicalGeographicCounters(streams: readonly StreamJSONInterface[], excluded: readonly number[], retainTimerPauses = false): StreamJSONInterface[] {
  return streams.flatMap(stream => {
    if (![DataDistance.type, DataGNSSDistance.type].includes(stream.type)) return [];
    const recording = stream.recording!;
    const overrides = new Map(recording.observations!.overrides?.map(item => [item.index, item]));

    for (const index of excluded) overrides.set(index, { ...overrides.get(index), index, evidence: { discontinuityBefore: true } });

    const timing = retainTimerPauses ? recording.timing : { ...recording.timing!, discontinuities: recording.timing!.discontinuities?.filter(gap => !gap.inheritedTimerPause) };

    return [{ ...stream, recording: { ...recording, timing, observations: { ...recording.observations!, overrides: [...overrides.values()].sort((left, right) => left.index - right.index) } } }];
  });
}

it.each(['raw', 0.05, 0.1] as const)('restores timer-only counter breaks from complete older native paths (%s)', policy => {
  const counters = [DataDistance.type, DataGNSSDistance.type];

  for (const [stop, resume, excluded] of [[0, 4.5, [1, 2, 3, 4]], [1, 3, [2, 3]]] as const) {
    for (const structural of [false, true]) {
      const a = new Activity(new Date(0), new Date(5000), ActivityTypes.Running, new Creator('Synthetic'), options(policy));
      const rows = Array.from({ length: 5 }, (_, i) => ({ time: i * 1000, value: degrees(i * 4) }));

      a.addStream(Stream.fromSamples(DataLatitudeDegrees.type, rows.map(row => ({ ...row, value: 0 }))));
      a.addStream(Stream.fromSamples(DataLongitudeDegrees.type, rows.map((row, i) => ({ ...row,
        evidence: structural && i === 1 ? { discontinuityBefore: true } : undefined }))));
      a.setAllEvents([new DataStopEvent(stop), new DataStartEvent(resume)]);
      generate(a);
      const expected = stop === 0 ? 0 : structural ? 4 : 8;

      expect(requiredDistance(a)).toBe(expected);
      const doc = a.toJSON();

      if (!Array.isArray(doc.streams)) throw new Error('Expected native recordings');
      const olderCounters = historicalGeographicCounters(doc.streams, excluded);

      const older = { ...doc, streams: doc.streams.map(stream => olderCounters.find(item => item.type === stream.type) ?? stream) };

      for (const types of [undefined, [DataDistance.type], [DataGNSSDistance.type], counters]) {
        const restored = EventImporterJSON.getActivityFromJSON(older, new ActivityParsingOptions({ streams: { includeTypes: types } }));

        if (!(restored instanceof Activity)) throw new Error('Expected native activity');
        const retained = counters.filter(type => !types || types.includes(type));

        for (const type of retained) {
          expect(native(restored, type).getSamples()).toEqual(native(a, type).getSamples());
          expect(native(restored, type).getRecordingRevision()).toBe(native(a, type).getRecordingRevision());
          expect(native(restored, type).getNativeTimingEvidence()).toEqual(native(a, type).getNativeTimingEvidence());
        }

        if (types) expect(restored.getAllStreams().map(stream => stream.type)).toEqual(types);
        restored.transferStreamsFrom(restored.clone());
        expect(requiredDistance(restored)).toBe(expected);
        expect(restored.getStat(DataGNSSDistance.type)?.getValue()).toBe(expected);
        const reopened = EventImporterJSON.getActivityFromJSON(restored.toJSON());

        expect(requiredDistance(reopened)).toBe(expected);
      }

      // A historically detached recording cannot establish which point breaks
      // belonged to its original coordinates; its retained wire remains intact.
      const selectedDoc = EventImporterJSON.getActivityFromJSON(doc, new ActivityParsingOptions({ streams: { includeTypes: counters } })).toJSON();

      if (!Array.isArray(selectedDoc.streams)) throw new Error('Expected selected native recordings');

      const detached = EventImporterJSON.getActivityFromJSON({ ...selectedDoc,
        streams: selectedDoc.streams.map(stream => olderCounters.find(item => item.type === stream.type) ?? stream) });

      expect(native(detached, DataDistance.type).getSamples().filter(sample => sample.evidence?.discontinuityBefore).length).toBeGreaterThanOrEqual(excluded.length);
      expect(native(detached, DataDistance.type).getNativeTimingEvidence()?.discontinuities?.some(gap => gap.inheritedTimerPause)).not.toBe(true);
    }
  }
});

it.each(['adjacent', 'inherited', 'pending', 'pending-partial'] as const)('reconciles older geographic counters with %s timer evidence', mode => {
  const counters = [DataDistance.type, DataGNSSDistance.type];
  const selection = new ActivityParsingOptions({ streams: { includeTypes: counters } });
  const adjacent = mode === 'adjacent', partial = mode === 'pending-partial', pending = mode.startsWith('pending');
  const [stop, resume] = adjacent ? [.5, .5] : partial ? [1, 3] : [0, 4.5];
  const excluded = adjacent ? [1] : partial ? [2, 3] : [1, 2, 3, 4];

  for (const structural of [false, true]) {
    const original = new Activity(new Date(0), new Date(5000), ActivityTypes.Running, new Creator('Synthetic'), options('raw'));
    const rows = Array.from({ length: adjacent ? 2 : 5 }, (_, i) => ({ time: i * 1000, value: degrees(i * 4) }));

    original.addStream(Stream.fromSamples(DataLatitudeDegrees.type, rows.map(row => ({ ...row, value: 0 }))));
    original.addStream(Stream.fromSamples(DataLongitudeDegrees.type, rows.map((row, i) => ({ ...row,
      evidence: structural && i === (adjacent ? 1 : 2) ? { discontinuityBefore: true } : undefined }))));
    original.setAllEvents([new DataStopEvent(stop), new DataStartEvent(resume)]);
    generate(original);
    let source = original;

    if (mode === 'inherited') {
      source = new Activity(new Date(0), new Date(8000), ActivityTypes.Running, new Creator('Synthetic'), options('raw'));
      source.transferStreamsFrom(original, { alignment: { offsetMs: 1100.125 } });
    }

    const expected = adjacent && structural ? undefined : partial ? 8 : 0;

    expect(source.getDistance()?.getValue()).toBe(expected);

    if (pending) original.getAllEvents()[1].setValue(2);
    const doc = source.toJSON();

    if (!Array.isArray(doc.streams)) throw new Error('Expected native recordings');
    const oldCounters = historicalGeographicCounters(doc.streams, excluded, adjacent || mode === 'inherited');
    const old = { ...doc, streams: doc.streams.map(stream => oldCounters.find(counter => counter.type === stream.type) ?? stream) };

    for (const opts of [undefined, selection]) {
      const restored = EventImporterJSON.getActivityFromJSON(old, opts);

      if (!(restored instanceof Activity)) throw new Error('Expected native activity');

      for (const type of counters) expect(native(restored, type).getSamples()).toEqual(native(source, type).getSamples());

      if (pending) {
        expect(restored.hasStaleCalculations()).toBe(true);
        restored.getAllEvents()[1].setValue(resume);
      }

      const donor = restored.clone(), before = donor.toJSON();

      restored.transferStreamsFrom(donor);
      expect(donor.toJSON()).toEqual(before);
      expect(restored.getDistance()?.getValue()).toBe(expected);
      expect(restored.getStat(DataGNSSDistance.type)?.getValue()).toBe(expected);
      expect(EventImporterJSON.getActivityFromJSON(restored.toJSON()).getDistance()?.getValue()).toBe(expected);
    }
  }
});

it.each([0.05, 0.1] as const)('protects a genuine 400ms stationary hold beside dense noisy movement (%s)', policy => {
  const a = new Activity(new Date(0), new Date(5000), ActivityTypes.Running, new Creator('Synthetic'), options(policy));
  const timing = { timestampPrecisionMs: 1, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 100, periodDenominator: 1 } };

  const points = Array.from({ length: 51 }, (_, index) => {
    const position = index >= 20 && index <= 24 ? 20 : index > 24 ? index - 4 : index;

    return { time: index * 100, latitude: degrees(position % 2 ? .25 : -.25), longitude: degrees(position * .5), evidence: { acquisitionPosition: index } };
  });

  a.addStream(Stream.fromSamples(DataLatitudeDegrees.type, points.map(sample => ({ time: sample.time, value: sample.latitude, evidence: sample.evidence })), timing));
  a.addStream(Stream.fromSamples(DataLongitudeDegrees.type, points.map(sample => ({ time: sample.time, value: sample.longitude, evidence: sample.evidence })), timing));
  generate(a);
  const speed = nativeSpeedRecording(a)!;
  const still = speed.timing.intervals.filter(interval => interval.start >= 2000 && interval.end <= 2400);

  expect(still).toHaveLength(4);
  expect(still.map(interval => interval.sample.value)).toEqual([0, 0, 0, 0]);
  expect(nativeGeographicDistance(a, { start: 2000, end: 2400 })).toBe(0);
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  expect(nativeGeographicDistance(reopened, { start: 2000, end: 2400 })).toBe(0);
});

it.each(['raw', 0.05, 0.1] as const)('integrates the same full selected path for native and Date subranges (%s)', policy => {
  const a = noisy(.5, policy, true);

  setRecordingTimeline(a, { start: 0, end: 10000, originFractionMs: .375 });
  generate(a);
  const speed = nativeSpeedRecording(a)!;

  for (const [start, end] of [[125, 1875], [200, 201], [1301, 8475], [7500, 9250]]) {
    const range = { start: start - .375, end: end - .375 };
    const expected = speed.timing.intervals.reduce((sum, interval) => sum + interval.sample.value! * Math.max(0, Math.min(range.end, interval.end) - Math.max(range.start, interval.start)) / 1000, 0);

    expect(nativeGeographicDistance(a, range)).toBeCloseTo(expected, 9);
    expect(ActivityUtilities.calculateTotalDistanceForActivity(a, new Date(start), new Date(end))).toBeCloseTo(expected, 9);
  }
});


it.each([0.05, 0.1] as const)('protects an equivalent date-line hold during opt-in %s fitting', policy => {
  const a = new Activity(new Date(0), new Date(3000), ActivityTypes.Running, new Creator('Synthetic'), options(policy));
  const latitude: NativeSampleInput[] = [], longitude: NativeSampleInput[] = [];

  for (let index = 0; index <= 30; index++) {
    const distance = (index - 10 - Number(index > 10)) * .5;
    const x = degrees(distance) + 180;
    const time = index * 100;

    latitude.push({ time, value: index === 10 || index === 11 ? 0 : degrees(index % 2 ? .3 : -.3) });
    longitude.push({ time, value: index === 11 ? -180 : x > 180 ? x - 360 : x });
  }

  a.addStream(Stream.fromSamples(DataLatitudeDegrees.type, latitude));
  a.addStream(Stream.fromSamples(DataLongitudeDegrees.type, longitude));
  generate(a);
  expect(native(a, DataSpeed.type).getSamples().find(sample => sample.time === 1100)?.value).toBe(0);
  expect(nativeGeographicDistance(a, { start: 1000, end: 1100 })).toBe(0);
  expect(native(a, DataLongitudeDegrees.type).getSamples().map(sample => sample.value)).toEqual(longitude.map(sample => sample.value));
  const fitted = requiredDistance(a);
  a.editAndRecalculate(() => a.parseOptions = options('raw'));
  expect(requiredDistance(a)).toBeGreaterThan(fitted);
  expect(native(a, DataSpeed.type).getSamples().find(sample => sample.time === 1100)?.value).toBe(0);
});

it.each([0.05, 0.1] as const)('regenerates missing lap distances in the first fitted calculation (%s)', policy => {
  for (const supplied of [false, true]) {
    const withLaps = (path: GeographicSmoothing) => {
      const a = noisy(.5, path);
      a.addLap(new Lap(new Date(0), new Date(5000), 1, LapTypes.Manual));
      a.addLap(new Lap(new Date(5000), new Date(10000), 2, LapTypes.Manual));

      if (supplied) a.getLaps()[0].addStat(new DataDistance(30));
      generate(a);

      return a;
    };

    const a = withLaps('raw'), fresh = withLaps(policy);
    const expected = fresh.getLaps().map(lap => lap.getStat(DataDistance.type)?.getValue());

    expect(expected.every(value => value !== undefined)).toBe(true);
    a.editAndRecalculate(() => a.parseOptions = options(policy));
    expect(a.getLaps().map(lap => lap.getStat(DataDistance.type)?.getValue())).toEqual(expected);
    expect(a.hasStaleCalculations()).toBe(false);
    const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

    expect(reopened.getLaps().map(lap => lap.getStat(DataDistance.type)?.getValue())).toEqual(expected);
    a.recalculate();
    expect(a.getLaps().map(lap => lap.getStat(DataDistance.type)?.getValue())).toEqual(expected);
  }
});

it.each(['raw', 0.05, 0.1] as const)('maps a fractional terminal Date to the same native boundary in all queries (%s)', policy => {
  const a = new Activity(new Date(0), new Date(500), ActivityTypes.Running, new Creator('Synthetic'), options(policy));
  const coordinates = Array.from({ length: 51 }, (_, index) => ({ time: index * 10, value: degrees(index) }));

  a.addStream(Stream.fromSamples(DataLatitudeDegrees.type, coordinates.map(point => ({ ...point, value: 0 }))));
  a.addStream(Stream.fromSamples(DataLongitudeDegrees.type, coordinates));
  generate(a);
  a.cropPrecise({ start: .375, end: 499.75 });
  const calculate = ActivityUtilities.calculateTotalDistanceForActivity.bind(ActivityUtilities);
  const total = calculate(a);

  expect(total).toBeCloseTo(49.9375, 10);
  expect(calculate(a, a.startDate, a.endDate)).toBe(total);
  expect(calculate(a, a.endDate, a.endDate)).toBe(0);
  expect(calculate(a, a.endDate, new Date(+a.endDate + 1))).toBe(0);
  expect(calculate(a, a.startDate, new Date(250)) + calculate(a, new Date(250), a.endDate)).toBeCloseTo(total, 10);
});

it('keeps the complete submillisecond geographic range even when both public Dates coincide', () => {
  const a = new Activity(new Date(0), new Date(0), ActivityTypes.Running, new Creator('Synthetic'), options('raw'));
  setRecordingTimeline(a, { originFractionMs: .1, start: 0, end: .75 });
  a.addStream(Stream.fromSamples(DataLatitudeDegrees.type, [{ time: 0, value: 0 }, { time: .75, value: 0 }]));
  a.addStream(Stream.fromSamples(DataLongitudeDegrees.type, [{ time: 0, value: 0 }, { time: .75, value: degrees(1) }]));
  const calculate = ActivityUtilities.calculateTotalDistanceForActivity.bind(ActivityUtilities);

  expect(calculate(a)).toBeCloseTo(1, 12);
  expect(calculate(a, a.startDate, a.endDate)).toBeCloseTo(1, 12);
  expect(calculate(a, new Date(-1), new Date(0)) + calculate(a, new Date(0), new Date(1))).toBeCloseTo(1, 12);
  expect(calculate(a, new Date(-1))).toBeCloseTo(1, 12);
  expect(calculate(a, undefined, new Date(1))).toBeCloseTo(1, 12);
  expect(calculate(a, a.startDate)).toBeCloseTo(1, 12);
  expect(calculate(a, undefined, a.endDate)).toBeCloseTo(1, 12);
});

it('regenerates the selected geographic distance summary while preserving its rejected raw counter and independent speed', () => {
  const a = noisy(.5, 'raw');
  const total = Math.round(nativeGeographicDistance(a)!);
  const counter = Stream.fromSamples(DataDistance.type, [{ time: 0, value: 0 }, ...Array.from({ length: 40 }, (_, index) => ({ time: (index + 1) * 250, value: total }))]);
  const speed = Stream.fromSamples(DataSpeed.type, Array.from({ length: 11 }, (_, index) => ({ time: index * 1000, value: 4 })));

  a.addStream(counter);
  a.addStream(speed);
  a.addLap(new Lap(new Date(0), new Date(5000), 1, LapTypes.Manual));
  a.addLap(new Lap(new Date(5000), new Date(10000), 2, LapTypes.Manual));
  generate(a);
  const before = requiredDistance(a);
  const original = native(a, DataDistance.type).getSamples();

  a.editAndRecalculate(() => a.parseOptions = options(.05));
  expect(requiredDistance(a)).toBeLessThan(before);
  expect(requiredDistance(a)).toBeCloseTo(nativeGeographicDistance(a)!, 2);
  expect(a.getLaps().every(lap => lap.getStat(DataDistance.type)?.getValue() !== undefined)).toBe(true);
  expect(native(a, DataDistance.type).getSamples()).toEqual(original);
  expect(a.getStream(DataSpeed.type)).toBe(speed);
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  expect(reopened.getStat(DataDistance.type)?.getValue()).toBe(a.getStat(DataDistance.type)?.getValue());
});

it('retains the path policy for a generated geo distance summary with no generated geographic stream', () => {
  const a = noisy(.5, 'raw');
  const total = Math.round(nativeGeographicDistance(a)!);
  const counter = Stream.fromSamples(DataDistance.type, [{ time: 0, value: 0 }, ...Array.from({ length: 40 }, (_, index) => ({ time: (index + 1) * 250, value: total }))]);
  const speed = Stream.fromSamples(DataSpeed.type, Array.from({ length: 11 }, (_, i) => ({ time: i * 1000, value: 4 })));
  const independentGNSS = Stream.fromSamples(DataGNSSDistance.type, [{ time: 0, value: 0 }, { time: 10000, value: 40 }]);

  a.addStreams([counter, speed, independentGNSS]);
  a.addLap(new Lap(new Date(0), new Date(5000), 1, LapTypes.Manual));
  a.addLap(new Lap(new Date(5000), new Date(10000), 2, LapTypes.Manual));
  generate(a);
  const raw = requiredDistance(a);
  const rawLaps = a.getLaps().map(lap => lap.getStat(DataDistance.type)?.getValue());
  const reopenedRaw = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(reopenedRaw instanceof Activity)) throw new Error('Expected native activity');
  a.editAndRecalculate(() => a.parseOptions = options(.05));
  const fitted = requiredDistance(a), fittedLaps = a.getLaps().map(lap => lap.getStat(DataDistance.type)?.getValue());

  expect(fitted).toBeLessThan(raw);
  reopenedRaw.parseOptions = options(.05);
  expect(reopenedRaw.hasStaleCalculations()).toBe(true);
  reopenedRaw.recalculate();
  expect(requiredDistance(reopenedRaw)).toBe(fitted);
  expect(reopenedRaw.getLaps().map(lap => lap.getStat(DataDistance.type)?.getValue())).toEqual(fittedLaps);
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(reopenedRaw.toJSON())));

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
  reopened.parseOptions = options('raw');
  expect(reopened.hasStaleCalculations()).toBe(true);
  reopened.recalculate();
  expect(requiredDistance(reopened)).toBe(raw);
  expect(reopened.getLaps().map(lap => lap.getStat(DataDistance.type)?.getValue())).toEqual(rawLaps);
  expect(reopened.getStat(DataGNSSDistance.type)?.getValue()).toBe(40);
  expect(reopened.getStat(DataSpeedAvg.type)?.getValue()).toBe(4);
});


it('retains the exact omitted end of a fractional fragment whose projected endpoints coincide', () => {
  const a = new Activity(new Date(0), new Date(20), ActivityTypes.Running, new Creator('Synthetic'), options('raw'));
  a.addStream(Stream.fromSamples(DataLatitudeDegrees.type, [{ time: 0, value: 0 }, { time: 10, value: 0 }, { time: 20, value: 0 }]));
  a.addStream(Stream.fromSamples(DataLongitudeDegrees.type, [{ time: 0, value: 0 }, { time: 10, value: degrees(1) }, { time: 20, value: degrees(2) }]));
  generate(a);
  a.cropPrecise({ start: 1.125, end: 1.875 });
  const calculate = ActivityUtilities.calculateTotalDistanceForActivity.bind(ActivityUtilities);

  expect(+a.startDate).toBe(+a.endDate);
  expect(calculate(a)).toBeCloseTo(.075, 12);
  expect(calculate(a, new Date(0))).toBeCloseTo(.075, 12);
  expect(calculate(a, undefined, new Date(2))).toBeCloseTo(.075, 12);
  expect(calculate(a, a.startDate, a.endDate)).toBeCloseTo(.075, 12);
});
