import { DOMParser } from '@xmldom/xmldom';
import { EventImporterGPX } from '../events/adapters/importers/gpx/importer.gpx';
import { EventImporterJSON } from '../events/adapters/importers/json/importer.json';
import { DataRiderPositionChangeEvent } from '../data/data.rider-position-change-event';
import { RiderPosition } from '../data/data.cycling-position';
import { Activity } from './activity';
import { ActivityTypes } from './activity.types';
import { ActivityParsingOptions } from './activity-parsing-options';
import { activeRecordingSegments } from './active-recording-timeline';
import { DataPowerDown } from '../data/data.power-down';
import { recordingTimeline, recordingRowBounds, setRecordingTimeline } from './activity-recording-timeline';
import { Creator } from '../creators/creator';
import { Stream } from '../streams/stream';
import { IBIStream } from '../streams/ibi-stream';
import { isNativeStream } from '../streams/stream-views';
import { DataStartEvent } from '../data/data.start-event';
import { DataStopEvent } from '../data/data.stop-event';
import { DataPowerAvg } from '../data/data.power-avg';
import { DataPowerWork } from '../data/data.power-work';
import { DataPowerMax } from '../data/data.power-max';
import { DataPowerNormalized } from '../data/data.power-normalized';
import { DataHeartRateAvg } from '../data/data.heart-rate-avg';
import { DataHeartRateMax } from '../data/data.heart-rate-max';
import { DataDistance } from '../data/data.distance';
import { DataTimerTime } from '../data/data.timer-time';
import { DataDuration } from '../data/data.duration';
import { DataMovingTime } from '../data/data.moving-time';
import { DataPause } from '../data/data.pause';
import { Event } from '../events/event';
import { EventUtilities } from '../events/utilities/event.utilities';
import { ActivityUtilities } from '../events/utilities/activity.utilities';
import { FileType } from '../events/adapters/file-type.enum';
import { importedSourceEvidence, retainImportedNativeSamples } from '../events/utilities/imported-source-evidence';
import { Lap } from '../laps/lap';
import { LapTypes } from '../laps/lap.types';
import { SwimLength } from '../swim-lengths/swim-length';
import type { ActivityInterface } from './activity.interface';

const activity = (start = 0, end = 5000, type = ActivityTypes.Cycling) => new Activity(new Date(start), new Date(end), type,
  new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));

function native(source: ActivityInterface, type: string) {
  const stream = source.getStream(type);

  if (!isNativeStream(stream)) throw new Error('Expected native stream');

  return stream;
}

it('crops fractional ordered samples, rebases distance and retains genuine overlapping interval support', () => {
  const source = activity();

  const power = Stream.fromSamples('Power', [
    { id: 'outside', time: 1000, value: 100, origin: 'recorded' },
    { id: 'first', time: 1250.25, value: 200, origin: 'recorded', evidence: { sourceRecordId: 7, sourceClockTimeMs: 1250.5 } },
    { id: 'zero', time: 1250.25, value: 0, origin: 'recorded' },
    { id: 'last', time: 2700, value: 210, origin: 'recorded' }
  ], { discontinuities: [{ start: 1000, end: 2000 }], counterObservations: [{ time: 2500, value: 700 }] });

  const speed = Stream.fromSamples('Speed', [2000, 4000].map((time, id) => ({ id, time, value: 4, origin: 'calculated', evidence: { interval: { direction: 'ending', durationMs: 2000 } } })));
  source.addStreams([power, speed, Stream.fromSamples('Distance', [
    { id: 9, time: 1250.25, value: 100, origin: 'recorded' }, { id: 10, time: 2700, value: 115, origin: 'recorded' }
  ]), new IBIStream([1000, 1000, 1000], [1500, 2500, 3500])]);
  source.addEvent(new DataStopEvent(1));
  source.addEvent(new DataStartEvent(2));
  source.addStat(new DataDistance(999));
  source.cropPrecise({ start: 1250.125, end: 3300.5 });
  expect(source.getRecordingTimeline()).toEqual({ originFractionMs: 0.125, start: 0, end: 2050.375 });
  expect(native(source, 'Power').getSamples().map(({ id, time, value }) => [id, time, value])).toEqual([
    ['first', 0.125, 200], ['zero', 0.125, 0], ['last', 1449.875, 210]
  ]);
  expect(native(source, 'Power').getSamples()[0].evidence).toMatchObject({ sourceRecordId: 7, sourceClockTimeMs: 0.375 });
  expect(native(source, 'Power').getNativeTimingEvidence()?.discontinuities).toEqual([{ start: 0, end: 749.875, originalBounds: { start: -250.125, end: 749.875 } }]);
  expect(native(source, 'Power').getNativeTimingEvidence()?.counterObservations).toEqual([{ time: 1249.875, value: 700 }]);
  expect(native(source, 'Distance').getSamples().map(s => [s.id, s.value, s.evidence?.sourceValue])).toEqual([[9, 0, 100], [10, 15, 115]]);
  expect(native(source, 'Speed').getSamples().map(s => [s.time, s.evidence?.interval])).toEqual([
    [749.875, { direction: 'ending', durationMs: 2000, support: { startOffsetMs: -749.875, endOffsetMs: 0 } }],
    [2749.875, { direction: 'ending', durationMs: 2000, support: { startOffsetMs: -2000, endOffsetMs: -699.5 } }]
  ]);
  expect(native(source, 'IBI').getSamples().map(s => [s.id, s.time, s.value])).toEqual([[0, 249.875, 1000], [1, 1249.875, 1000], [2, 2249.875, 1000]]);
  expect(source.getAllEvents().map(event => [event.getType(), event.timestamp])).toEqual([[DataStopEvent.type, 0], [DataStartEvent.type, 0.749875]]);
  expect(source.getStat(DataTimerTime.type)?.getValue()).toBeCloseTo(1.3005, 6);
  // The retained original counter pair crosses a located pause; it cannot
  // establish displacement even though the recorded endpoint delta is 15 m.
  expect(source.getStat(DataDistance.type)?.getValue()).toBe(0);
  expect(power.getSamples()[0].id).toBe('outside');
  expect(() => native(source, 'Power').insertSample?.({ id: 'outside', time: 100, value: 1 })).toThrow();
});

it.each([false, true])('preserves ordinary observations on a crop edge without manufacturing rate duration (legacy=%s)', legacy => {
  const a = activity(0, 4000);
  const expectedInterval = { direction: 'starting' as const, durationMs: 1000, support: { startOffsetMs: 0, endOffsetMs: 0 } };

  const stamina = Stream.fromSamples('Stamina', [{ time: 0, value: 10 }, { time: 1000, value: 20 },
    { time: 2000, value: 90, evidence: { interval: { direction: 'starting', durationMs: 1000 } } }]);

  a.addStream(stamina);
  a.addStream(Stream.fromSamples('Power', [{ time: 2000, value: 500, evidence: { interval: { direction: 'starting', durationMs: 1000 } } }]));
  a.recalculate();

  if (legacy) {
    ActivityUtilities.cropTime(a, new Date(0), new Date(2000));
    a.recalculate();
  } else a.cropPrecise({ start: 0, end: 2000 });
  const reopened = EventImporterJSON.getActivityFromJSON(a.toJSON());

  for (const candidate of [a, reopened, a.clone()]) {
    expect(native(candidate, 'Stamina').getSamples().map(sample => sample.value)).toEqual([10, 20, 90]);
    expect(native(candidate, 'Stamina').getSamples()[2].evidence?.interval).toEqual(expectedInterval);
    expect(candidate.getStat('Average Stamina')?.getValue()).toBe(40);
    expect(candidate.getStat('Maximum Stamina')?.getValue()).toBe(90);
    expect(native(candidate, 'Power').getSamples()[0].evidence?.interval).toEqual(expectedInterval);
    expect(ActivityUtilities.getPowerCoverage(candidate).coveredDurationSeconds).toBe(0);
    expect(candidate.getStat(DataPowerAvg.type)?.getValue()).toBeUndefined();
  }
});

it('retains the same 15 m cumulative change when both original endpoints are active', () => {
  const source = activity();

  source.addStream(Stream.fromSamples('Distance', [
    { id: 9, time: 1250.25, value: 100 }, { id: 10, time: 2700, value: 115 }
  ]));
  source.cropPrecise({ start: 1250.125, end: 3300.5 });
  expect(source.getStat(DataDistance.type)?.getValue()).toBe(15);
  expect(native(source, 'Distance').getSamples().map(sample => [sample.value, sample.evidence?.sourceValue])).toEqual([[0, 100], [15, 115]]);
});

it('intersects previously clipped support during successive fractional crops', () => {
  const source = activity();
  source.addStream(Stream.fromSamples('Speed', [{ id: 'rate', time: 4000, value: 3, evidence: { interval: { direction: 'ending', durationMs: 4000 } } }]));
  source.cropPrecise({ start: 1000.125, end: 3500.25 });
  source.cropPrecise({ start: 500.125, end: 2000.125 });
  const sample = native(source, 'Speed').getSamples()[0];
  expect(sample).toMatchObject({ id: 'rate', time: 2499.75, evidence: { interval: { durationMs: 4000, support: { startOffsetMs: -2499.75, endOffsetMs: -999.75 } } } });
  expect(source.getRecordingTimeline()).toEqual({ originFractionMs: 0.25, start: 0, end: 1500 });
  expect(native(source, 'Speed').getData().every(value => value === null)).toBe(true);
});

it('keeps the legacy grid convention and native identities without persisting display fills as observations', () => {
  const source = activity();
  const heart = Stream.fromSamples('Heart Rate', [{ id: 'a', time: 2000, value: 120 }, { id: 'b', time: 3000.25, value: 130 }]);
  source.addStream(heart);
  ActivityUtilities.cropTime(source, new Date(1250), new Date(4000));
  expect(+source.startDate).toBe(2000);
  expect(native(source, 'Heart Rate').getSamples().map(s => [s.id, s.time])).toEqual([['a', 0], ['b', 1000.25]]);
  expect(source.getStream('Heart Rate').getData()).toEqual([120, 130]);
});

it.each(['starting', 'ending'] as const)('retains explicit native %s interval weights through a legacy grid crop and reopening', direction => {
  const source = activity();
  source.addStreams(['Speed', 'Power', 'Heart Rate'].map(type => Stream.fromSamples(type,
    Array.from({ length: 5 }, (_, id) => ({ id, time: (id + Number(direction === 'ending')) * 1000,
      value: type === 'Speed' ? 3 : 150, evidence: { interval: { direction, durationMs: 1000 } } })))));
  ActivityUtilities.cropTime(source, new Date(1000), new Date(4000));
  const reopened = EventImporterJSON.getActivityFromJSON(source.toJSON());

  for (const type of ['Speed', 'Power', 'Heart Rate']) {
    const stream = native(source, type), restored = native(reopened, type);
    expect(stream.getSamples().map(({ id, time }) => [id, time])).toEqual(
      direction === 'starting' ? [[1, 0], [2, 1000], [3, 2000], [4, 3000]] : [[0, 0], [1, 1000], [2, 2000], [3, 3000]]);
    expect(stream.getIntervalSupport?.()).toEqual({ direction,
      durations: direction === 'starting' ? [1, 1, 1, null] : [null, 1, 1, 1] });
    expect(restored.getIntervalSupport?.()).toEqual(stream.getIntervalSupport?.());
    expect(restored.getSamples()).toEqual(stream.getSamples());
    expect(restored.getData()).toEqual(stream.getData());
  }
});

it.each(['starting', 'ending'] as const)('projects complete %s weights on repeated legacy crops from native and authored grids', direction => {
  for (const end of [4250, 6000]) for (const authored of [false, true]) {
    const source = activity(0, 6000);
    const values = Array.from({ length: 7 }, (_, index) => 3 + index);
    source.addStream(authored ? new Stream('Speed', values, { direction,
      durations: values.map((_, index) => index === (direction === 'starting' ? 6 : 0) ? null : 1) }) :
      Stream.fromSamples('Speed', Array.from({ length: 6 }, (_, id) => ({ id,
        time: (id + Number(direction === 'ending')) * 1000, value: 3 + id, evidence: { interval: { direction, durationMs: 1000 } } }))));
    const direct = source.clone();
    ActivityUtilities.cropTime(direct, new Date(2000), new Date(end));
    ActivityUtilities.cropTime(source, new Date(1), new Date(end));

    for (const repeated of [source, source.clone(), EventImporterJSON.getActivityFromJSON(source.toJSON())]) {
      ActivityUtilities.cropTime(repeated, new Date(2000), new Date(end));
      const expected = native(direct, 'Speed'), stream = native(repeated, 'Speed');

      const weights = end === 4250 ? (direction === 'starting' ? [1, 1, null, null] : [null, 1, 1, null]) :
        direction === 'starting' ? [1, 1, 1, 1, null] : [null, 1, 1, 1, 1];

      expect(stream.getIntervalSupport?.()).toEqual({ direction, durations: weights });
      expect(stream.getIntervalSupport?.()).toEqual(expected.getIntervalSupport?.());
      expect(stream.getSamples()).toEqual(expected.getSamples());
      expect(stream.getData()).toEqual(expected.getData());
      const reopened = native(EventImporterJSON.getActivityFromJSON(repeated.toJSON()), 'Speed');
      expect(reopened.getSamples()).toEqual(stream.getSamples());
      expect(reopened.getIntervalSupport?.()).toEqual(stream.getIntervalSupport?.());
    }
  }
});

it('owns independently cloned summaries, raw beats, interval evidence, filters and event membership', () => {
  const source = activity();
  source.setID('source');
  const power = Stream.fromSamples('Power', [{ id: 'x', time: 1000.125, value: 100 }, { id: 'y', time: 1000.125, value: 0 }]);
  power.useFilter({ filterData: values => values.map(value => value === null ? null : value * 2) });
  source.addStreams([power, new IBIStream([800, 900], [800, 2800])]);
  source.addStat(new DataPowerAvg(42));
  source.addEvent(new DataStopEvent(2));
  const lap = new Lap(new Date(0), new Date(5000), 7, LapTypes.Manual);
  source.addLap(lap);
  retainImportedNativeSamples(source, 'Power', [{ id: 'detached', time: 1200, value: null, validity: 'invalid', origin: 'recorded' }], { compressedPowerCounters: [{ time: 1250, value: 19 }] });
  const clone = source.clone();
  expect(clone.getID()).toBe('source');
  expect(clone.creator).not.toBe(source.creator);
  expect(clone.getStat(DataPowerAvg.type)).not.toBe(source.getStat(DataPowerAvg.type));
  expect(clone.getStat(DataPowerAvg.type)?.getValue()).toBe(42);
  expect(clone.getLaps()[0]).not.toBe(lap);
  expect(clone.getAllEvents()[0]).not.toBe(source.getAllEvents()[0]);
  expect(native(clone, 'Power').getSamples()).toEqual(power.getSamples());
  expect(native(clone, 'IBI').getSamples()).toEqual(native(source, 'IBI').getSamples());
  expect(clone.getStream('Power').hasFilter()).toBe(false);
  expect(power.hasFilter()).toBe(true);
  expect(importedSourceEvidence(clone, 'Power')).toEqual(importedSourceEvidence(source, 'Power'));
  native(clone, 'Power').updateSample?.('x', 300);
  expect(power.getSamples()[0].value).toBe(100);
  const a = new Event('A', source.startDate, source.endDate, FileType.FIT);
  const b = new Event('B', new Date(10000), new Date(15000), FileType.FIT);
  const second = activity(10000, 15000);
  a.addActivity(source);
  b.addActivity(second);
  const ordered = [b, a];
  const merged = EventUtilities.mergeEvents(ordered);
  expect(ordered).toEqual([b, a]);
  expect(source.getID()).toBe('source');
  expect(a.getFirstActivity()).toBe(source);
  expect(merged.getFirstActivity()).not.toBe(source);
  expect(merged.getFirstActivity().getID()).toBeNull();
  const children = merged.getActivities().slice();
  native(children[0], 'Power').updateSample?.('x', 333);
  expect(power.getSamples()[0].value).toBe(100);
  merged.removeActivity(children[0]);
  expect(merged.getActivities()).toEqual([children[1]]);
});

it('validates explicit alignment and rolls back a failed transfer before losing old recordings', () => {
  const input = activity(10000, 14000);

  const source = Stream.fromSamples('Power', [{ id: 'p', time: 100.25, value: 0 }, { id: 'q', time: 100.25, value: 200 }], {
    discontinuities: [{ start: 1000, end: 2000 }]
  });

  input.addStream(source);
  input.addStat(new DataPowerAvg(100));
  const target = activity(0, 10000);
  const prior = new Stream('Power', [150, 150]);
  target.addStream(prior);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(target);
  const summary = target.getStat(DataPowerAvg.type), views = prior.getData(), membership = target.getAllStreams();
  expect(() => target.transferStreamsFrom(input)).toThrow('alignment');
  expect(() => target.transferStreamsFrom(input, { alignment: { offsetMs: 8000 } })).toThrow('alignment');

  for (const offsetMs of [null, false, '2000']) {
    // JavaScript callers are not constrained by the TypeScript signature.
    // @ts-expect-error JavaScript can supply an invalid offset regardless of the declaration.
    expect(() => target.transferStreamsFrom(input, { alignment: { offsetMs } })).toThrow('alignment');
    expect(target.getStream('Power')).toBe(prior);
    expect(target.getStat(DataPowerAvg.type)).toBe(summary);
  }

  const generate = jest.spyOn(ActivityUtilities, 'generateMissingStreamsAndStatsForActivity').mockImplementation(() => { throw new Error('late calculation'); });

  try {
    expect(() => target.transferStreamsFrom(input, { alignment: { offsetMs: 2000 } })).toThrow('late calculation');
  } finally { generate.mockRestore(); }

  expect(target.getAllStreams()).toEqual(membership);
  expect(target.getStream('Power')).toBe(prior);
  expect(target.getStat(DataPowerAvg.type)).toBe(summary);
  expect(prior.getData()).toBe(views);
  target.transferStreamsFrom(input, { alignment: { offsetMs: 2000 } });
  expect(native(target, 'Power').getSamples().map(s => [s.id, s.time, s.value])).toEqual([['p', 2100.25, 0], ['q', 2100.25, 200]]);
  expect(native(target, 'Power').getNativeTimingEvidence()?.discontinuities).toEqual([{ start: 0, end: 2000 }, { start: 3000, end: 4000 }, { start: 6000, end: 10000 }]);
  expect(source.getSamples()[0].time).toBe(100.25);
});

it('checks fractional source bounds even when compatibility Dates coincide', () => {
  const source = activity(), target = activity();
  source.addStream(Stream.fromSamples('Power', [{ id: 1, time: 1000.25, value: 100 }]));
  setRecordingTimeline(source, { originFractionMs: 0, start: 0.125, end: 5000 });
  expect(() => target.transferStreamsFrom(source)).toThrow('alignment');
  target.transferStreamsFrom(source, { alignment: 'absolute' });
  expect(native(target, 'Power').getSamples()[0].time).toBe(1000.25);
  expect(recordingTimeline(target).start).toBe(0);
});

it('retains independent events and source evidence through aligned transfer, including pause windows', () => {
  const source = activity(10000, 14000), target = activity(0, 10000);
  source.addStream(Stream.fromSamples('Heart Rate', [{ id: 'a', time: 125.25, value: 120 }, { id: 'b', time: 3500.125, value: 135 }]));
  source.addEvent(new DataStopEvent(1));
  source.addEvent(new DataStartEvent(2));
  retainImportedNativeSamples(source, 'Power', [{ id: 'hidden', time: 1000.25, value: null, validity: 'invalid', origin: 'recorded' }],
    { compressedPowerCounters: [{ time: 1250.25, value: 119 }] });
  const stop = new DataStopEvent(8);
  target.addEvent(stop);
  target.transferStreamsFrom(source, { alignment: { offsetMs: 2000 } });
  expect(target.getAllEvents()).toEqual([stop]);
  expect(native(target, 'Heart Rate').getNativeTimingEvidence()?.discontinuities).toEqual([{ start: 0, end: 2000 }, { start: 3000, end: 4000, inheritedTimerPause: true }, { start: 6000, end: 10000 }]);
  expect(importedSourceEvidence(target, 'Power')?.samples[0].time).toBe(3000.25);
  expect(importedSourceEvidence(target, 'Power')?.timing?.compressedPowerCounters).toEqual([{ time: 3250.25, value: 119 }]);
  expect(importedSourceEvidence(source, 'Power')?.samples[0].time).toBe(1000.25);
  target.cropPrecise({ start: 2500.125, end: 4500 });
  expect(importedSourceEvidence(target, 'Power')?.samples[0].time).toBe(500.125);
  expect(Object.isFrozen(importedSourceEvidence(target, 'Power')?.samples[0])).toBe(true);
});

it('does not donate an unsituated source timer summary to a shorter crop', () => {
  const source = activity();
  source.addStat(new DataTimerTime(3));
  source.addStat(new DataDuration(3));
  source.cropPrecise({ start: 1000, end: 4000 });
  expect(source.getStat(DataTimerTime.type)).toBeUndefined();
  expect(source.getStat(DataDuration.type)).toBeUndefined();
});

it('clips pool rows without donating a partial length total', () => {
  const source = activity(0, 5000, ActivityTypes.Swimming);

  for (const [index, startDate, endDate] of [[0, 0, 2000], [1, 2000, 4000]]) {
    source.addSwimLength(SwimLength.fromJSON({ index, lapIndex: 1, startDate, endDate, type: 'active', stroke: 'freestyle', strokes: 10,
      elapsedTime: 2, timerTime: 2, distance: 25, poolLength: 25, avgSpeed: 12.5, avgCadence: 30, avgHeartRate: 120, maxHeartRate: 125, swolf: 12, calories: 2 }));
  }

  source.addLap(new Lap(new Date(0), new Date(5000), 1, LapTypes.Manual));
  source.addStat(new DataDuration(5));
  source.cropPrecise({ start: 500, end: 4000 });
  const lengths = source.getSwimLengths();
  expect(lengths.map(length => [+length.startDate, +length.endDate, length.distance?.getValue() ?? null, length.strokes])).toEqual([[500, 2000, null, null], [2000, 4000, 25, 10]]);
  expect(lengths[0].sourceLength?.distance).toBe(25);
  expect(lengths[0].sourceLength?.startDate).toBe(0);
  expect(source.getLaps()[0].lapId).toBe(1);
  expect(+source.getLaps()[0].startDate).toBe(500);
});


it('rejects incompatible cloned types and reversed chronology before target replacement', () => {
  class WrongType extends Stream {
    override clone(): Stream { return new Stream('Heart Rate', [120]); }
  }

  const bad = activity(), target = activity();
  bad.addStreams([new WrongType('Power', [200]), new Stream('Heart Rate', [130])]);
  const retained = new Stream('Power', [150]);
  target.addStream(retained);
  expect(() => target.transferStreamsFrom(bad)).toThrow('replacement');
  expect(target.getStream('Power')).toBe(retained);
  expect(() => bad.clone()).toThrow('replacement');
  bad.endDate = new Date(-1);
  expect(() => target.transferStreamsFrom(bad, { alignment: 'relative' })).toThrow('timeline');
  expect(target.getStream('Power')).toBe(retained);
});

it('retains rider position payload through clone, either crop, merge and transfer', () => {
  const source = activity();
  source.addEvent(new DataRiderPositionChangeEvent(2, RiderPosition.STANDING));
  const cloned = source.clone(), legacy = source.clone(), precise = source.clone();
  ActivityUtilities.cropTime(legacy, new Date(1000), new Date(4000));
  precise.cropPrecise({ start: 1500, end: 4000 });
  const event = new Event('Synthetic', source.startDate, source.endDate, FileType.FIT);
  event.addActivity(source);
  const merged = EventUtilities.mergeEvents([event]).getFirstActivity();
  const transferred = activity();
  transferred.transferStreamsFrom(source);

  for (const [result, timestamp] of [[cloned, 2], [legacy, 1], [precise, 0.5], [merged, 2], [transferred, 2]] as const) {
    const row = result.getAllRiderPositionChangeEvents()[0];
    expect(row.timestamp).toBe(timestamp);
    expect(row.positionChange).toBe(RiderPosition.STANDING);
    expect(row).not.toBe(source.getAllRiderPositionChangeEvents()[0]);
  }
});

it('retains only positively intersecting laps and remaps pool ownership at shared endpoints', () => {
  const source = activity(0, 6000, ActivityTypes.Swimming);

  for (let id = 1; id <= 3; id++) source.addLap(new Lap(new Date((id - 1) * 2000), new Date(id * 2000), id, LapTypes.Manual));
  source.addSwimLength(SwimLength.fromJSON({ index: 1, lapIndex: 2, startDate: 2000, endDate: 4000, type: 'active', stroke: 'freestyle', strokes: 10,
    elapsedTime: 2, timerTime: 2, distance: 25, poolLength: 25, avgSpeed: 12.5, avgCadence: 30, avgHeartRate: 120, maxHeartRate: 125, swolf: 12, calories: 2 }));
  source.cropPrecise({ start: 2000, end: 4000 });
  expect(source.getLaps().map(lap => lap.lapId)).toEqual([2]);
  expect(source.getSwimLengths()[0].lapIndex).toBe(1);
  expect(source.getSwimLengths()[0].sourceLength?.lapIndex).toBe(2);
});


it('retains independently clipped lap and pool bounds through sub-millisecond nested crops and clones', () => {
  const source = activity(0, 2000, ActivityTypes.Swimming);
  source.addLap(new Lap(new Date(0), new Date(2000), 1, LapTypes.Manual));
  source.addSwimLength(SwimLength.fromJSON({ index: 0, lapIndex: 1, startDate: 0, endDate: 2000, type: 'active', stroke: 'freestyle', strokes: 10,
    elapsedTime: 2, timerTime: 2, distance: 25, poolLength: 25, avgSpeed: 12.5, avgCadence: 30, avgHeartRate: 120, maxHeartRate: 125, swolf: 12, calories: 2 }));
  source.cropPrecise({ start: 0.25, end: 0.75 });
  const clone = source.clone();

  for (const child of [source, clone]) {
    child.cropPrecise({ start: 0.125, end: 0.375 });
    expect(child.getRecordingTimeline()).toEqual({ originFractionMs: 0.375, start: 0, end: 0.25 });
    expect(child.getLaps()).toHaveLength(1);
    expect(child.getSwimLengths()).toHaveLength(1);
    expect(recordingRowBounds(child, child.getLaps()[0])).toEqual({ start: 0, end: 0.25 });
    expect(recordingRowBounds(child, child.getSwimLengths()[0])).toEqual({ start: 0, end: 0.25 });
    expect(child.getSwimLengths()[0].sourceLength?.distance).toBe(25);
    expect(child.getSwimLengths()[0].distance).toBeNull();
  }
});

it('honors and validates the public exact timeline of a delegating activity', () => {
  const source = activity(), target = activity();
  source.addStream(Stream.fromSamples('Power', [{ id: 'precise', time: 1000.25, value: 100 }]));
  target.addStream(new Stream('Power', [200, 200]));
  setRecordingTimeline(source, { originFractionMs: 0, start: 0.25, end: 5000 });
  const previous = target.getStream('Power');

  const proxy: ActivityInterface = Object.assign(Object.create(source), { getRecordingTimeline: () => source.getRecordingTimeline() });

  expect(() => target.transferStreamsFrom(proxy)).toThrow('alignment');
  expect(target.getStream('Power')).toBe(previous);

  const malformed: ActivityInterface = Object.assign(Object.create(proxy), { getRecordingTimeline: () => ({ originFractionMs: 0, start: 1, end: 0 }) });

  expect(() => target.transferStreamsFrom(malformed, { alignment: 'relative' })).toThrow('timeline');
  expect(target.getStream('Power')).toBe(previous);
  target.transferStreamsFrom(proxy, { alignment: 'absolute' });
  expect(native(target, 'Power').getSamples()[0].time).toBe(1000.25);
});

it.each([false, true])('transfers equivalent rebased decimal clocks and rejects adjacent incompatible endpoints (selective=%s)', async selective => {
  const xml = '<gpx version="1.1" creator="Synthetic" xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg><trkpt lat="1" lon="2"><time>2020-01-01T00:00:00.000100Z</time></trkpt><trkpt lat="2" lon="3"><time>2020-01-01T00:00:01.000300Z</time></trkpt></trkseg></trk></gpx>';
  const options = new ActivityParsingOptions({ generateUnitStreams: false, streams: { includeTypes: selective ? ['Latitude', 'Longitude'] : undefined } });
  const original = await EventImporterGPX.getFromString(xml, DOMParser, options);
  const a = original.getFirstActivity(), clock = a.getRecordingTimeline!();
  const cropped = EventImporterJSON.getEventFromJSON(JSON.parse(JSON.stringify(original)), options).getFirstActivity();
  cropped.cropPrecise!({ start: 0, end: clock.end - clock.start });
  const source = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(cropped)), options);
  const zeroShift = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(cropped)), options);
  zeroShift.transferStreamsFrom!(source);
  expect(native(zeroShift, 'Latitude').getSamples()).toEqual(native(source, 'Latitude').getSamples());
  expect(zeroShift.getRecordingTimeline!()).toEqual(source.getRecordingTimeline!());

  for (const end of [1000.2999999999998, 1000.3000000000001]) {
    const target = EventImporterJSON.getEventFromJSON(JSON.parse(JSON.stringify(original)), options).getFirstActivity();
    const prior = target.getStream('Latitude'), membership = target.getAllStreams().slice();
    setRecordingTimeline(target, { ...clock, end });
    expect(() => target.transferStreamsFrom!(source)).toThrow('alignment');
    expect(target.getStream('Latitude')).toBe(prior);
    expect(target.getAllStreams()).toEqual(membership);

    if (end < clock.end) expect(() => target.transferStreamsFrom!(source, { alignment: 'absolute' })).toThrow('alignment');
    else {
      target.transferStreamsFrom!(source, { alignment: 'absolute' });
      expect(native(target, 'Latitude').getSamples().map(sample => sample.time)).toEqual([0.1, 1000.3]);
    }
  }

  a.transferStreamsFrom!(source);
  expect(native(a, 'Latitude').getSamples().map(sample => sample.time)).toEqual([0.1, 1000.3]);
  expect(a.getRecordingTimeline!()).toEqual(clock);
});


it.each([
  { duration: 6000, sourceStart: 0.125, targetStart: 0.075, foreignStop: 0.00005 },
  { duration: 3000, sourceStart: 0, targetStart: 0.125, foreignStop: 4.00005 }
])('filters foreign timer events before relative transfer into a fractional leg', ({ duration, sourceStart, targetStart, foreignStop }) => {
  const source = activity(0, duration), target = activity(0, duration);
  setRecordingTimeline(source, { originFractionMs: 0, start: sourceStart, end: duration + sourceStart });
  setRecordingTimeline(target, { originFractionMs: 0, start: targetStart, end: duration + targetStart });
  source.addEvent(new DataStopEvent(foreignStop));
  source.addEvent(new DataPowerDown(1));
  source.addStream(Stream.fromSamples('Power', [{ time: sourceStart, value: 100 }]));
  target.transferStreamsFrom(source, { alignment: 'relative' });
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(target.toJSON())));

  expect(target.getAllEvents().map(event => event.getType())).toEqual([DataPowerDown.type]);
  expect(activeRecordingSegments(target)).toEqual([{ start: targetStart, end: duration + targetStart }]);
  expect(activeRecordingSegments(reopened)).toEqual(activeRecordingSegments(target));
});


it.each([0, 1000])('invalidates generated activity, lap and event results for inputs removed by transfer (%s ms offset)', offset => {
  for (const supplied of [false, true]) {
    const source = activity(0, 4000), target = activity(0, offset === 0 ? 4000 : 6000);
    const sourcePoints = Array.from({ length: 5 }, (_, i) => ({ time: i * 1000, value: i * 2 }));
    const samples = Array.from({ length: offset === 0 ? 5 : 7 }, (_, i) => ({ time: i * 1000 }));
    source.addStream(Stream.fromSamples('Distance', sourcePoints));
    target.addStream(Stream.fromSamples('Power', samples.map(sample => ({ ...sample, value: 250 }))));
    target.addStream(Stream.fromSamples('Heart Rate', samples.map(sample => ({ ...sample, value: 125 }))));
    const lap = new Lap(target.startDate, target.endDate, 1, LapTypes.Manual);

    target.addLap(lap);

    if (supplied) {
      target.addStat(new DataPowerAvg(333));
      lap.addStat(new DataHeartRateMax(170));
    }

    const event = new Event('Synthetic', target.startDate, target.endDate, FileType.FIT);
    event.addActivity(target);
    EventUtilities.generateStatsForAll(event);

    if (supplied) event.addStat(new DataPowerAvg(444));

    expect(target.getStat(DataPowerWork.type)?.getValue()).toBe(offset === 0 ? 1 : 1.5);
    expect(target.getStat(DataHeartRateAvg.type)?.getValue()).toBe(125);
    target.transferStreamsFrom(source, { alignment: { offsetMs: offset } });
    expect(target.getAllStreams().some(stream => stream.type === 'Power' || stream.type === 'Heart Rate')).toBe(false);
    expect(target.hasStaleCalculations()).toBe(false);
    expect(event.hasStaleCalculations()).toBe(false);
    const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(target.toJSON())));
    const reopenedTwice = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(reopened.toJSON())));

    for (const variant of [target, reopened, reopenedTwice]) {
      expect(variant.getStat(DataDistance.type)?.getValue()).toBe(8);
      expect(variant.getStat(DataPowerWork.type)).toBeUndefined();
      expect(variant.getStat(DataPowerMax.type)).toBeUndefined();
      expect(variant.getStat(DataHeartRateAvg.type)).toBeUndefined();
      expect(variant.getLaps()[0].getStat(DataPowerMax.type)).toBeUndefined();
      expect(variant.getLaps()[0].getStat(DataHeartRateAvg.type)).toBeUndefined();
      expect(variant.getStat(DataPowerAvg.type)?.getValue()).toBe(supplied ? 333 : undefined);
      expect(variant.getLaps()[0].getStat(DataHeartRateMax.type)?.getValue()).toBe(supplied ? 170 : undefined);
    }

    expect(event.getStat(DataPowerWork.type)).toBeUndefined();
    expect(event.getStat(DataHeartRateAvg.type)).toBeUndefined();
    expect(event.getStat(DataPowerAvg.type)?.getValue()).toBe(supplied ? 444 : undefined);
  }
});

it('rolls back transfer removal and generated parent results together if parent regeneration fails', () => {
  const source = activity(0, 4000), target = activity(0, 4000);
  const points = Array.from({ length: 5 }, (_, i) => ({ time: i * 1000, value: i * 2 }));

  source.addStream(Stream.fromSamples('Distance', points));
  target.addStream(Stream.fromSamples('Power', points.map(point => ({ ...point, value: 250 }))));
  target.addStream(Stream.fromSamples('Heart Rate', points.map(point => ({ ...point, value: 125 }))));
  const parent = new Event('Synthetic', target.startDate, target.endDate, FileType.FIT);

  parent.addActivity(target);
  EventUtilities.generateStatsForAll(parent);
  const prior = target.toJSON(), priorParent = parent.toJSON();
  const original = EventUtilities.reGenerateStatsForEvent;

  const spy = jest.spyOn(EventUtilities, 'reGenerateStatsForEvent').mockImplementation(event => {
    original.call(EventUtilities, event);
    throw new Error('Synthetic parent regeneration failure');
  });

  try {
    expect(() => target.transferStreamsFrom(source, { alignment: 'relative' })).toThrow('Synthetic parent regeneration failure');
    expect(target.toJSON()).toEqual(prior);
    expect(parent.toJSON()).toEqual(priorParent);
  } finally { spy.mockRestore(); }
});

it.each([[35.125, 46.725], [40, 40]])('keeps omitted power summaries during partial transfer across existing receiver timer support %s–%s', (stop, start) => {
  const original = activity(0, 120000, ActivityTypes.Cycling);
  original.setAllEvents([new DataStopEvent(stop), new DataStartEvent(start)]);
  original.addStream(Stream.fromSamples('Power', Array.from({ length: 120 }, (_, index) => ({ time: index * 1000, value: index < 60 ? 100 : 350 }))));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(original);
  const target = EventImporterJSON.getActivityFromJSON(original.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } }));

  if (!(target instanceof Activity)) throw new Error('Expected library activity');
  const incoming = activity(0, 60000, ActivityTypes.Cycling);
  incoming.addStream(Stream.fromSamples('Heart Rate', Array.from({ length: 60 }, (_, index) => ({ time: index * 1000, value: 125 }))));
  const fields = [DataPowerNormalized.type, DataPowerAvg.type, DataPowerWork.type];
  const before = fields.map(type => target.getStat(type)?.getValue());
  const timer = target.toJSON().events;
  expect(before[0]).toBeDefined();
  expect(target.hasStreamData('Power')).toBe(false);
  target.transferStreamsFrom(incoming, { alignment: { offsetMs: 10000.25 } });

  for (const result of [target, target.clone(), EventImporterJSON.getActivityFromJSON(target.toJSON())]) {
    expect(fields.map(type => result.getStat(type)?.getValue())).toEqual(before);
    expect(result.toJSON().recording?.generatedStatTypes).toContain(DataPowerNormalized.type);
    expect(result.toJSON().events).toEqual(timer);
    expect(result.hasStreamData('Power')).toBe(false);
  }
});


it.each([false, true])('whole transfer reconciles a relocated pending pause without changing its duration (supplied moving=%s)', supplied => {
  const donor = activity(0, 32000);
  donor.addStream(Stream.fromSamples('Speed', Array.from({ length: 32 }, (_, second) => ({ time: second * 1000, value: second < 10 ? 4 : 0 }))));
  donor.setAllEvents([new DataStopEvent(2), new DataStartEvent(6)]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(donor);

  if (supplied) donor.addStat(new DataMovingTime(5));
  expect(donor.getStat(DataMovingTime.type)?.getValue()).toBe(supplied ? 5 : 6);
  donor.getAllEvents()[0].setValue(22);
  donor.getAllEvents()[1].setValue(26);
  const saved = donor.toJSON();
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(saved)));
  const original = native(donor, 'Speed').getSamples();

  for (const source of [donor, donor.clone(), restored]) {
    const before = source.toJSON(), target = activity(0, 32000);
    target.transferStreamsFrom(source, { alignment: 'relative' });
    expect(target.getStat(DataMovingTime.type)?.getValue()).toBe(supplied ? 5 : 10);
    expect(native(target, 'Speed').getSamples()).toEqual(original);
    expect(target.hasStaleCalculations()).toBe(false);
    expect(source.toJSON()).toEqual(before);
    const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(target.toJSON())));

    expect(reopened.getStat(DataMovingTime.type)?.getValue()).toBe(supplied ? 5 : 10);
  }

  expect(donor.toJSON()).toEqual(saved);
});


it('retains a still-eligible independent lap moving duration on pending whole transfer', () => {
  const donor = activity(0, 32000), lap = new Lap(new Date(0), new Date(32000), 1, LapTypes.Manual);
  lap.addStat(new DataMovingTime(8));
  donor.addLap(lap);
  donor.addStream(Stream.fromSamples('Heart Rate', [{ time: 0, value: 120 }, { time: 31000, value: 120 }]));
  donor.setAllEvents([new DataStopEvent(2), new DataStartEvent(6)]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(donor);
  expect(donor.getStat(DataMovingTime.type)?.getValue()).toBe(8);
  donor.getAllEvents()[0].setValue(22);
  donor.getAllEvents()[1].setValue(26);
  const target = activity(0, 32000), saved = donor.toJSON();
  target.transferStreamsFrom(donor, { alignment: 'relative' });
  expect(target.getLaps()).toHaveLength(0);
  expect(target.getStat(DataMovingTime.type)?.getValue()).toBe(8);
  expect(target.hasStaleCalculations()).toBe(false);
  expect(donor.toJSON()).toEqual(saved);
});


it('rejects a pending whole transfer when the original movement recording was selected out', () => {
  const donor = activity(0, 32000);
  donor.addStream(Stream.fromSamples('Speed', Array.from({ length: 32 }, (_, second) => ({ time: second * 1000, value: second < 10 ? 4 : 0 }))));
  donor.addStream(Stream.fromSamples('Heart Rate', [{ time: 0, value: 120 }, { time: 31000, value: 120 }]));
  donor.setAllEvents([new DataStopEvent(2), new DataStartEvent(6)]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(donor);
  const selected = EventImporterJSON.getActivityFromJSON(donor.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } }));
  selected.getAllEvents()[0].setValue(22);
  selected.getAllEvents()[1].setValue(26);
  const target = activity(0, 32000), before = target.toJSON(), saved = selected.toJSON();
  expect(() => target.transferStreamsFrom(selected, { alignment: 'relative' })).toThrow('Changing movement support requires the original native speed');
  expect(target.toJSON()).toEqual(before);
  expect(selected.toJSON()).toEqual(saved);
});


it.each([
  { source: 'counter', direct: false }, { source: 'counter', direct: true },
  { source: 'coordinates', direct: false }, { source: 'coordinates', direct: true }
])('transfers recalculated movement on the actual source clock and retains independent lap timing ($source, direct=$direct)', ({ source, direct }) => {
  const build = (pause: number) => {
    const donor = activity(0, 32000), rows = Array.from({ length: 33 }, (_, second) => ({ time: second * 1000, value: Math.min(second, 10) * 3 }));
    const lap = new Lap(new Date(0), new Date(32000), 1, LapTypes.Manual);
    lap.addStat(new DataMovingTime(8));
    donor.addLap(lap);

    if (source === 'counter') donor.addStream(Stream.fromSamples('Distance', rows));
    else {
      donor.addStream(Stream.fromSamples('Latitude', rows.map(row => ({ time: row.time, value: 0 }))));
      donor.addStream(Stream.fromSamples('Longitude', rows.map(row => ({ time: row.time, value: row.value * 180 / (Math.PI * 6378137) }))));
    }

    donor.setAllEvents([new DataStopEvent(pause), new DataStartEvent(pause + 4)]);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(donor);

    return donor;
  };

  const donor = build(2), fresh = build(22);

  if (direct) donor.setAllEvents([new DataStopEvent(22), new DataStartEvent(26)]);
  else {
    donor.getAllEvents()[0].setValue(22);
    donor.getAllEvents()[1].setValue(26);
  }

  const saved = donor.toJSON();
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(saved)));
  const types = source === 'counter' ? ['Distance', 'Speed'] : ['Distance', 'GNSS Distance', 'Speed'];
  const values = (result: ActivityInterface, type: string) => native(result, type).getSamples().map(({ time, value, origin, validity, evidence }) => [time, value, origin, validity, evidence?.interval?.durationMs]);

  for (const whole of [true, false]) {
    const transfer = (leg: ActivityInterface) => {
      const target = activity(0, whole ? 32000 : 36000);
      target.transferStreamsFrom(leg, { alignment: { offsetMs: whole ? 0 : 2000 } });

      return target;
    };

    const reference = transfer(fresh);

    for (const leg of [donor, restored, donor.clone()]) {
      const target = transfer(leg);

      for (const result of [target, EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(target.toJSON())))]) {
        expect(result.getStat(DataMovingTime.type)?.getValue()).toBe(whole ? 8 : 10);
        expect(result.getStat(DataDistance.type)?.getValue()).toBe(reference.getStat(DataDistance.type)?.getValue());

        for (const type of types) expect(values(result, type)).toEqual(values(reference, type));
      }
    }
  }

  expect(donor.toJSON()).toEqual(saved);
});


it.each(['counter', 'coordinates'])('preserves settled independent moving time when replacing a different receiver timer (%s)', kind => {
  const donor = activity(0, 32000), rows = Array.from({ length: 33 }, (_, second) => ({ time: second * 1000, value: Math.min(second, 10) * 3 }));
  const lap = new Lap(new Date(0), new Date(32000), 1, LapTypes.Manual);
  lap.addStat(new DataMovingTime(8));
  donor.addLap(lap);

  if (kind === 'counter') donor.addStream(Stream.fromSamples('Distance', rows));
  else {
    donor.addStream(Stream.fromSamples('Latitude', rows.map(row => ({ time: row.time, value: 0 }))));
    donor.addStream(Stream.fromSamples('Longitude', rows.map(row => ({ time: row.time, value: row.value * 180 / (Math.PI * 6378137) }))));
  }

  donor.setAllEvents([new DataStopEvent(22), new DataStartEvent(26)]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(donor);
  const target = activity(0, 32000), before = donor.toJSON();
  target.addStream(Stream.fromSamples('Heart Rate', [{ time: 0, value: 125 }, { time: 31000, value: 125 }]));
  target.setAllEvents([new DataStopEvent(2), new DataStartEvent(6)]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(target);
  target.transferStreamsFrom(donor, { alignment: 'relative' });
  expect(target.getStat(DataMovingTime.type)?.getValue()).toBe(8);
  expect(target.hasStaleCalculations()).toBe(false);
  expect(donor.toJSON()).toEqual(before);
  const restored = EventImporterJSON.getActivityFromJSON(target.toJSON());

  expect(restored.getStat(DataMovingTime.type)?.getValue()).toBe(8);
});

it.each(['counter', 'coordinates'])('retains the operative source bounds and inherited stop on regenerated movement after partial transfer (%s)', kind => {
  const donor = activity(0, 32000), rows = Array.from({ length: 33 }, (_, second) => ({ time: second * 1000, value: Math.min(second, 10) * 3 }));

  if (kind === 'counter') donor.addStream(Stream.fromSamples('Distance', rows, { sensorId: 'original-counter' }));
  else {
    donor.addStream(Stream.fromSamples('Latitude', rows.map(row => ({ time: row.time, value: 0 })), { sensorId: 'original-position' }));
    donor.addStream(Stream.fromSamples('Longitude', rows.map(row => ({ time: row.time, value: row.value * 180 / (Math.PI * 6378137) })), { sensorId: 'original-position' }));
  }

  donor.setAllEvents([new DataStopEvent(2), new DataStartEvent(6)]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(donor);
  donor.getAllEvents()[0].setValue(22);
  donor.getAllEvents()[1].setValue(26);
  const receiver = activity(0, 36000), before = donor.toJSON();
  receiver.transferStreamsFrom(donor, { alignment: { offsetMs: 2000.375 } });
  const types = kind === 'counter' ? ['Speed'] : ['Speed', 'Distance', 'GNSS Distance'];
  const selected = EventImporterJSON.getActivityFromJSON(receiver.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: types } }));
  const onward = activity(0, 40000);
  onward.transferStreamsFrom(selected, { alignment: { offsetMs: 1000.125 } });
  expect(donor.toJSON()).toEqual(before);

  for (const [result, delta] of [[receiver, 2000.375], [selected, 2000.375], [onward, 3000.5]] as const) {
    const stop = delta + 22000;

    for (const type of types) {
      const timing = native(result, type).getNativeTimingEvidence();
      expect(timing?.activityBounds).toEqual({ start: delta, end: delta + 32000 });
      expect(timing?.inheritedTimerStopsMs).toEqual([stop]);
      expect(timing?.discontinuities).toEqual(expect.arrayContaining([{ start: stop, end: stop + 4000, inheritedTimerPause: true }]));
      expect(timing?.sensorId).toBeUndefined();
      expect(timing?.acquisitionClock).toBeUndefined();
    }
  }
});


it('retains a source stop immediately after the final supported distance observation', () => {
  const leg = activity(0, 32000);
  const times = [...Array.from({ length: 31 }, (_, second) => second * 1000), 30999];
  leg.addStream(Stream.fromSamples('Distance', times.map(time => ({ time, value: time * .003 })), {
    activityBounds: { start: 0, end: 30999 }, inheritedTimerStopsMs: [31000]
  }));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(leg);
  const restored = EventImporterJSON.getActivityFromJSON(leg.toJSON());

  for (const result of [leg, restored]) {
    const timing = native(result, 'Speed').getNativeTimingEvidence();
    expect(timing?.activityBounds).toEqual({ start: 0, end: 30999 });
    expect(timing?.inheritedTimerStopsMs).toEqual([31000]);
  }
});


it.each([0, 8, 7.125])('keeps the independent lap aggregate through subsequent geographic policy changes (%s s)', seconds => {
  const donor = activity(0, 32000), rows = Array.from({ length: 33 }, (_, second) => ({ time: second * 1000, value: Math.min(second, 10) * 3 }));
  const lap = new Lap(new Date(0), donor.endDate, 1, LapTypes.Manual);
  lap.addStat(new DataMovingTime(seconds));
  donor.addLap(lap);
  donor.addStream(Stream.fromSamples('Latitude', rows.map(row => ({ time: row.time, value: 0 }))));
  donor.addStream(Stream.fromSamples('Longitude', rows.map(row => ({ time: row.time, value: row.value * 180 / (Math.PI * 6378137) }))));
  donor.setAllEvents([new DataStopEvent(22), new DataStartEvent(26)]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(donor);
  const saved = donor.toJSON();
  const options = (policy: 0.05 | 0.10) => new ActivityParsingOptions({ generateUnitStreams: false, streams: { smooth: { geographicSmoothing: policy } } });

  for (const policy of [undefined, 0.05] as const) {
    const receiver = activity(0, 32000);

    if (policy !== undefined) receiver.parseOptions = options(policy);
    receiver.transferStreamsFrom(donor);
    expect(receiver.getLaps()).toHaveLength(0);
    const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(receiver.toJSON())));

    for (const result of [receiver, receiver.clone(), restored]) {
      if (!(result instanceof Activity)) throw new Error('Expected native activity');
      result.editAndRecalculate(() => { result.parseOptions = options(0.10); });
      expect(result.getStat(DataMovingTime.type)?.getValue()).toBe(seconds);
      expect(result.toJSON().recording?.calculationState?.movingTimeSource).toBe('laps');
      const onward = activity(0, 32000);
      onward.parseOptions = options(0.05);
      onward.transferStreamsFrom(result);
      expect(onward.getStat(DataMovingTime.type)?.getValue()).toBe(seconds);
      expect(onward.toJSON().recording?.calculationState?.movingTimeSource).toBe('laps');

      // An independently replaced value wins, including an equal value.
      onward.addStat(new DataMovingTime(seconds));
      expect(onward.toJSON().recording?.calculationState?.movingTimeSource).toBeUndefined();
      const contradicted = JSON.parse(JSON.stringify(onward.toJSON()));
      contradicted.recording.calculationState.movingTimeSource = 'laps';
      expect(() => EventImporterJSON.getActivityFromJSON(contradicted)).toThrow('Invalid native moving-time source association');

      // A real timer edit can no longer reconstruct the detached original laps.
      result.editAndRecalculate(() => result.setAllEvents([new DataStopEvent(2), new DataStartEvent(6)]));
      expect(result.getStat(DataMovingTime.type)?.getValue()).toBe(6);
      expect(result.toJSON().recording?.calculationState?.movingTimeSource).toBeUndefined();
      expect(result.hasStaleCalculations()).toBe(false);
    }
  }

  expect(donor.toJSON()).toEqual(saved);
});


it.each(['Distance', 'Speed', 'coordinates'])('reconciles current supplied lap values before recalculation or whole transfer (%s)', kind => {
  const donor = activity(0, 32000), rows = Array.from({ length: 33 }, (_, second) => ({ time: second * 1000, value: Math.min(second, 10) * 3 }));
  const lap = new Lap(new Date(0), donor.endDate, 1, LapTypes.Manual);
  lap.addStat(new DataMovingTime(8));
  donor.addLap(lap);

  if (kind === 'coordinates') {
    donor.addStream(Stream.fromSamples('Latitude', rows.map(row => ({ time: row.time, value: 0 }))));
    donor.addStream(Stream.fromSamples('Longitude', rows.map(row => ({ time: row.time, value: row.value * 180 / (Math.PI * 6378137) }))));
  } else donor.addStream(Stream.fromSamples(kind, kind === 'Speed' ? rows.map(row => ({ time: row.time, value: row.time < 10000 ? 3 : 0 })) : rows));
  donor.setAllEvents([new DataStopEvent(22), new DataStartEvent(26)]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(donor);

  for (const result of [donor, donor.clone(), EventImporterJSON.getActivityFromJSON(donor.toJSON())]) {
    if (!(result instanceof Activity)) throw new Error('Expected native activity');
    const attachedLap = result.getLaps()[0];
    result.editAndRecalculate(() => attachedLap.addStat(new DataMovingTime(0)));
    expect(result.getStat(DataMovingTime.type)?.getValue()).toBe(0);
    attachedLap.getStat<number>(DataMovingTime.type)!.setValue(6.75);
    const saved = result.toJSON(), receiver = activity(0, 32000);
    receiver.transferStreamsFrom(result);
    expect(receiver.getStat(DataMovingTime.type)?.getValue()).toBe(6.75);
    expect(receiver.toJSON().recording?.calculationState?.movingTimeSource).toBe('laps');
    expect(result.toJSON()).toEqual(saved);
    result.recalculate();
    expect(result.getStat(DataMovingTime.type)?.getValue()).toBe(6.75);
    expect(receiver.getStat(DataPause.type)?.getValue()).toBe(result.getStat(DataPause.type)?.getValue());
    const before = result.toJSON();

    expect(() => result.editAndRecalculate(() => {
      attachedLap.addStat(new DataMovingTime(2));
      throw new Error('rollback');
    })).toThrow('rollback');
    expect(result.toJSON()).toEqual(before);
  }
});


it.each(['Distance', 'Speed'])('refreshes generated moving time when an attached independent lap source disappears (%s)', kind => {
  const donor = activity(0, 32000);
  donor.addStream(Stream.fromSamples(kind, Array.from({ length: 33 }, (_, second) => ({
    time: second * 1000, value: kind === 'Speed' ? second < 10 ? 3 : 0 : Math.min(second, 10) * 3
  }))));
  const lap = new Lap(new Date(0), donor.endDate, 1, LapTypes.Manual);
  lap.addStat(new DataMovingTime(8));
  donor.addLap(lap);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(donor);
  expect(donor.getStat(DataMovingTime.type)?.getValue()).toBe(8);
  const saved = donor.toJSON();
  expect(saved.recording?.calculationState?.movingTimeSource).toBe('attached-laps');
  const historical = structuredClone(saved);
  delete historical.recording!.calculationState!.movingTimeSource;

  for (const result of [donor.clone(), EventImporterJSON.getActivityFromJSON(saved), EventImporterJSON.getActivityFromJSON(historical)]) {
    if (!(result instanceof Activity)) throw new Error('Expected native activity');
    const before = result.toJSON();
    expect(() => result.editAndRecalculate(() => {
      result.getLaps()[0].removeStat(DataMovingTime.type);
      throw new Error('rollback');
    })).toThrow('rollback');
    expect(result.toJSON()).toEqual(before);
    result.editAndRecalculate(() => result.getLaps()[0].removeStat(DataMovingTime.type));
    expect(result.getStat(DataMovingTime.type)?.getValue()).toBe(10);
    expect(result.getLaps()[0].getStat(DataMovingTime.type)?.getValue()).toBe(10);
    expect(result.toJSON().recording?.calculationState?.movingTimeSource).not.toBe('attached-laps');
    expect(native(result, kind).getSamples()).toEqual(native(donor, kind).getSamples());
    const receiver = activity(0, 32000);
    receiver.transferStreamsFrom(EventImporterJSON.getActivityFromJSON(result.toJSON()));
    expect(receiver.getStat(DataMovingTime.type)?.getValue()).toBe(10);
  }

  donor.getLaps()[0].removeStat(DataMovingTime.type);
  const pending = donor.toJSON(), receiver = activity(0, 32000);
  receiver.transferStreamsFrom(donor);
  expect(receiver.getStat(DataMovingTime.type)?.getValue()).toBe(10);
  expect(donor.toJSON()).toEqual(pending);
  const reopened = EventImporterJSON.getActivityFromJSON(pending);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(reopened);
  expect(reopened.getStat(DataMovingTime.type)?.getValue()).toBe(10);
});


it.each([undefined, 0, 2.25])('resolves transferred pause from final movement while preserving supplied pause (%s)', supplied => {
  const donor = activity(0, 32000), rows = Array.from({ length: 33 }, (_, second) => ({ time: second * 1000, value: Math.min(second, 10) * 3 }));
  donor.addStream(Stream.fromSamples('Latitude', rows.map(row => ({ time: row.time, value: 0 }))));
  donor.addStream(Stream.fromSamples('Longitude', rows.map(row => ({ time: row.time, value: row.value * 180 / (Math.PI * 6378137) }))));
  const lap = new Lap(new Date(0), donor.endDate, 1, LapTypes.Manual);
  lap.addStat(new DataMovingTime(8));
  donor.addLap(lap);

  if (supplied !== undefined) donor.addStat(new DataPause(supplied));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(donor);
  const selection = EventImporterJSON.getActivityFromJSON(donor.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } }));

  if (!(selection instanceof Activity)) throw new Error('Expected native activity');
  selection.getLaps()[0].removeStat(DataMovingTime.type);
  const pending = selection.toJSON(), immediate = activity(0, 32000);
  immediate.transferStreamsFrom(selection);
  expect(selection.toJSON()).toEqual(pending);
  selection.recalculate();
  const settled = activity(0, 32000);
  settled.transferStreamsFrom(selection);
  const onward = activity(0, 32000);
  onward.transferStreamsFrom(EventImporterJSON.getActivityFromJSON(settled.toJSON()));

  for (const result of [immediate, settled, onward, EventImporterJSON.getActivityFromJSON(onward.toJSON())]) {
    expect(result.getStat(DataMovingTime.type)?.getValue()).toBe(10);
    expect(result.getStat(DataPause.type)?.getValue()).toBe(supplied ?? 22);
  }
});

it.each([
  ['Distance', 'raw'], ['coordinates', 'raw'], ['coordinates', 0.05], ['coordinates', 0.10]
] as const)('resolves withdrawn mixed-lap movement from retained %s (%s)', (kind, policy) => {
  const donor = activity(0, 32000);
  donor.parseOptions = new ActivityParsingOptions({ generateUnitStreams: false, streams: { smooth: { geographicSmoothing: policy } } });
  const rows = Array.from({ length: 33 }, (_, second) => ({ time: second * 1000, value: Math.min(second, 23) * 3 }));
  const originals = kind === 'Distance' ? ['Distance'] : ['Latitude', 'Longitude'];

  if (kind === 'Distance') donor.addStream(Stream.fromSamples(kind, rows));
  else {
    donor.addStream(Stream.fromSamples('Latitude', rows.map(row => ({ time: row.time, value: 0 }))));
    donor.addStream(Stream.fromSamples('Longitude', rows.map(row => ({ time: row.time, value: row.value * 180 / (Math.PI * 6378137) }))));
  }

  donor.setAllEvents([new DataStopEvent(12), new DataStartEvent(14)]);
  donor.addStat(new DataTimerTime(30));
  donor.addStat(new DataDuration(32));
  const first = new Lap(new Date(0), new Date(16000), 1, LapTypes.Manual), second = new Lap(new Date(16000), donor.endDate, 2, LapTypes.Manual);
  second.addStat(new DataMovingTime(0.75));
  donor.addLap(first);
  donor.addLap(second);
  donor.recalculate();
  expect(donor.toJSON().recording?.calculationState?.movingTimeSource).toBe('recording-laps');
  const options = new ActivityParsingOptions({ generateUnitStreams: false, streams: { includeTypes: originals } });
  const pair = (child: ActivityInterface | Event) => [child.getStat(DataMovingTime.type)?.getValue(), child.getStat(DataPause.type)?.getValue()];
  const selected = EventImporterJSON.getActivityFromJSON(donor.toJSON(), options);
  const reopened = EventImporterJSON.getActivityFromJSON(selected.toJSON(), options);

  for (const result of [selected, reopened]) {
    if (!(result instanceof Activity)) throw new Error('Expected native activity');
    expect(result.hasStreamData('Speed')).toBe(false);
    result.getLaps()[1].removeStat(DataMovingTime.type);
    const saved = result.toJSON(), applied = result.clone();
    applied.recalculate();
    expect(applied.getStat<number>(DataMovingTime.type)?.getValue()).toBeGreaterThan(0);
    const expected = pair(applied);
    const event = new Event('Synthetic', result.startDate, result.endDate, FileType.FIT);
    event.addActivity(result);
    EventUtilities.reGenerateStatsForEvent(event);
    expect(pair(event)).toEqual(expected);
    expect(ActivityUtilities.getSummaryStatsForActivities([result]).filter(stat => [DataMovingTime.type, DataPause.type].includes(stat.getType())).map(stat => stat.getValue()).sort()).toEqual(expected.slice().sort());
    const receiver = activity(0, 32000);
    receiver.parseOptions = new ActivityParsingOptions({ generateUnitStreams: false, streams: { smooth: { geographicSmoothing: policy } } });
    receiver.transferStreamsFrom(result);
    expect(pair(receiver)).toEqual(expected);
    expect(result.toJSON()).toEqual(saved);
    const narrow = EventImporterJSON.getActivityFromJSON(receiver.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Temperature'] } }));
    const onward = activity(0, 32000);
    onward.parseOptions = receiver.parseOptions;
    onward.transferStreamsFrom(narrow);
    expect(pair(onward)).toEqual(expected);
  }
});
