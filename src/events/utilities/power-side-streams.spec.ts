import { Activity } from '../../activities/activity';
import { ActivityTypes } from '../../activities/activity.types';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { DataStartEvent } from '../../data/data.start-event';
import { DataStopEvent } from '../../data/data.stop-event';
import { Creator } from '../../creators/creator';
import { Stream } from '../../streams/stream';
import { isNativeStream } from '../../streams/stream-views';
import { explicitMeasurementBounds } from '../../streams/recording-clock';
import { isGeneratedStat } from '../../stats/generated-stat-ownership';
import { DataPower } from '../../data/data.power';
import { DataPowerLeft } from '../../data/data.power-left';
import { DataPowerRight } from '../../data/data.power-right';
import { DataPowerBalanceLeft } from '../../data/data.power-balance-left';
import { DataPowerBalanceRight } from '../../data/data.power-balance-right';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { ActivityUtilities } from './activity.utilities';

const make = (power: (number | null)[], balance: (number | null)[]) => {
  const a = new Activity(new Date(0), new Date((Math.max(power.length, balance.length) - 1) * 1000),
    ActivityTypes.Cycling, new Creator('Synthetic'));
  a.addStream(new Stream(DataPower.type, power));
  a.addStream(new Stream(DataPowerBalanceLeft.type, balance));
  a.addStream(new Stream(DataPowerBalanceRight.type, balance));
  return a;
};

describe('left/right power derived from nullable readings', () => {
  it.each([
    [[200, null, 0, 400, null], [50, 50, 50, null, 50], [100, null, 0, null, null]],
    [[200, 0], [50, 50, 50, 50], [100, 0, null, null]],
    [[200, 0, 300, null], [50], [100, null, null, null]],
    [[200, Infinity, 0], [NaN, 50, 50], [null, null, 0]]
  ])('retains aligned missing values and zeros across JSON: %j', (power, balance, expected) => {
    const a = make(power, balance);
    const originalPower = power.slice(), originalBalance = balance.slice();
    ActivityUtilities.generateMissingStreamsForActivity(a);
    const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));
    for (const type of [DataPowerLeft.type, DataPowerRight.type]) {
      expect(a.getStreamData(type)).toStrictEqual(expected);
      expect(restored.getStreamData(type)).toStrictEqual(expected);
      expect(restored.getStreamDataByDuration(type)).toStrictEqual(a.getStreamDataByDuration(type));
    }
    expect(power).toStrictEqual(originalPower);
    expect(balance).toStrictEqual(originalBalance);
  });

  it.each([
    (data: (number | null)[]) => data.map(value => value ?? 50),
    (data: (number | null)[]) => data.filter(value => value !== null),
    (data: (number | null)[]) => data.map(value => value === null ? null : value / 2)
  ])('derives side power from original pairs even when both inputs have filters', filterData => {
    const a = make([200, null, 0, 400, null], [50, 40, 50, null, 60]);
    const sources = a.getAllStreams().slice();
    const before = JSON.parse(JSON.stringify(sources.map(stream => stream.toJSON())));
    sources.forEach(stream => stream.useFilter({ filterData }));
    for (let repeat = 0; repeat < 2; repeat++) {
      ActivityUtilities.generateMissingStreamsForActivity(a);
      for (const type of [DataPowerLeft.type, DataPowerRight.type]) {
        expect(a.getStreamData(type)).toEqual([100, null, 0, null, null]);
      }
    }
    const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));
    for (const type of [DataPowerLeft.type, DataPowerRight.type]) {
      expect(restored.getStreamData(type)).toEqual([100, null, 0, null, null]);
    }
    expect(sources.map(stream => stream.toJSON())).toEqual(before);
    expect(sources.every(stream => stream.hasFilter())).toBe(true);
  });

  it.each([DataPowerBalanceLeft, DataPowerBalanceRight])(
    'derives missing balance summaries from original observations on either side', Balance => {
      const a = make([200, null, 0, 400, null], [0, null, 100, null, null]);
      a.removeStream(Balance === DataPowerBalanceLeft ? DataPowerBalanceRight.type : DataPowerBalanceLeft.type);
      const stream = a.getStream(Balance.type);
      stream.useFilter({ filterData: data => data.map(value => value ?? 80) });
      ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
      for (const type of [DataPowerBalanceLeft.type, DataPowerBalanceRight.type]) {
        expect(a.getStat(type)?.getValue()).toBe(50);
      }
      expect(stream.toJSON().data).toEqual([0, null, 100, null, null]);
      expect(stream.hasFilter()).toBe(true);
    }
  );

  it('preserves recorded left/right streams during repeated generation', () => {
    const a = make([200, null, 0], [50, 50, 50]);
    const recorded = [new Stream(DataPowerLeft.type, [99, null, 0]), new Stream(DataPowerRight.type, [101, null, 0])];
    recorded.forEach(stream => a.addStream(stream));
    a.getStream(DataPower.type).useFilter({ filterData: data => data.map(value => value ?? 200) });
    for (let repeat = 0; repeat < 2; repeat++) {
      ActivityUtilities.generateMissingStreamsForActivity(a);
      for (const stream of recorded) expect(a.getStream(stream.type)).toBe(stream);
    }
  });
});

const nativeActivity = (duration = 3000) => new Activity(new Date(0), new Date(duration), ActivityTypes.Cycling,
  new Creator('synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));

const reopen = (activity: Activity, options?: ActivityParsingOptions) => EventImporterJSON.getActivityFromJSON(activity.toJSON(), options);

function sideIntervals(activity: Activity, type = DataPowerLeft.type) {
  const stream = activity.getStream(type);

  if (!isNativeStream(stream)) throw new Error('Expected native side power');

  return stream.getSamples().map(sample => ({ ...explicitMeasurementBounds(sample), watts: sample.value, origin: sample.origin }));
}

it.each(['starting', 'ending'] as const)('keeps %s balance observations independent of paired work through edits and crops', direction => {
  const a = nativeActivity();

  const samples = (values: number[]) => values.map((value, i) => ({ time: i * 1000 + (direction === 'ending' ? 1000 : 0), value,
    evidence: { interval: { direction, durationMs: 1000 } } }));

  a.addStream(Stream.fromSamples(DataPower.type, samples([100, 300])));
  a.addStream(Stream.fromSamples(DataPowerBalanceLeft.type, samples([60, 40])));
  a.recalculate();
  const expected = [{ start: 0, end: 1000, watts: 60, origin: 'calculated' }, { start: 1000, end: 2000, watts: 120, origin: 'calculated' }];
  expect(sideIntervals(a)).toEqual(expected);
  expect(a.getStat(DataPowerBalanceLeft.type)?.getValue()).toBe(50);
  expect(a.getStat(DataPowerBalanceRight.type)?.getValue()).toBe(50);
  expect((60 * 1000 + 120 * 1000) / (100 * 1000 + 300 * 1000)).toBe(0.45);
  const cropped = a.clone();
  cropped.cropPrecise({ start: 500.125, end: 1500.125 });
  expect(cropped.getStat(DataPowerBalanceLeft.type)?.getValue()).toBe(50);
  expect(sideIntervals(cropped)).toEqual([
    { start: 0, end: 499.875, watts: 60, origin: 'calculated' },
    { start: 499.875, end: 1000, watts: 120, origin: 'calculated' }
  ]);
  a.editAndRecalculate(() => a.setAllEvents([new DataStopEvent(.25), new DataStartEvent(.75)]));
  expect(sideIntervals(a)).toEqual([
    { start: 0, end: 250, watts: 60, origin: 'calculated' },
    { start: 750, end: 1000, watts: 60, origin: 'calculated' },
    expected[1]
  ]);
  const restored = reopen(a);

  if (!(restored instanceof Activity)) throw new Error('Expected native activity');
  expect(sideIntervals(restored)).toEqual(sideIntervals(a));
  a.addStat(new DataPowerBalanceLeft(0));
  a.recalculate();
  expect(a.getStat(DataPowerBalanceRight.type)?.getValue()).toBe(100);
  expect(isGeneratedStat(a, DataPowerBalanceLeft.type)).toBe(false);
  expect(isGeneratedStat(a, DataPowerBalanceRight.type)).toBe(true);
});

it('pairs irregular native intervals only where both recordings have eligible support on the receiving clock', () => {
  const source = nativeActivity();
  source.addStream(Stream.fromSamples(DataPower.type, [
    { time: 0, value: 100, evidence: { interval: { direction: 'starting', durationMs: 1000 } } },
    { time: 1500, value: 300, evidence: { interval: { direction: 'starting', durationMs: 1000 } } }
  ]));
  source.addStream(Stream.fromSamples(DataPowerBalanceLeft.type, [
    { time: 750, value: 60, evidence: { interval: { direction: 'ending', durationMs: 500 } } },
    { time: 2250, value: 40, evidence: { interval: { direction: 'ending', durationMs: 1000 } } }
  ]));
  source.recalculate();
  const target = nativeActivity(5500);
  target.setAllEvents([new DataStopEvent(1.5), new DataStartEvent(1.625)]);
  target.transferStreamsFrom(source, { alignment: { offsetMs: 1000.125 } });
  expect(sideIntervals(target)).toEqual([
    { start: 1250.125, end: 1500, watts: 60, origin: 'calculated' },
    { start: 1625, end: 1750.125, watts: 60, origin: 'calculated' },
    { start: 2500.125, end: 3250.125, watts: 120, origin: 'calculated' }
  ]);
  expect(sideIntervals(source)).toEqual([
    { start: 250, end: 750, watts: 60, origin: 'calculated' },
    { start: 1500, end: 2250, watts: 120, origin: 'calculated' }
  ]);
});

it('keeps a coincident singleton as a display point without creating paired duration', () => {
  const a = nativeActivity();
  a.addStream(Stream.fromSamples(DataPower.type, [{ time: 750.125, value: 250 }]));
  a.addStream(Stream.fromSamples(DataPowerBalanceLeft.type, [{ time: 750.125, value: 40 }]));
  a.recalculate();
  const restored = reopen(a);

  if (!(restored instanceof Activity)) throw new Error('Expected native activity');
  expect(sideIntervals(restored)).toEqual([]);
  expect(restored.getStreamData(DataPowerLeft.type)).toEqual([null, 100, null, null]);
  expect(restored.getStat(DataPowerBalanceLeft.type)?.getValue()).toBe(40);
});

it('preserves detached balance summaries for unchanged support and rejects an unreproducible pause', () => {
  const a = nativeActivity(5000);
  a.addStream(new Stream(DataPowerBalanceLeft.type, [50, 50, 90, 50, 60]));
  a.addStream(new Stream('Cadence', [80, 80, 80, 80, 80]));
  a.recalculate();
  const selected = reopen(a, new ActivityParsingOptions({ streams: { includeTypes: ['Cadence'] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  selected.editAndRecalculate(() => selected.setAllEvents([new DataStopEvent(1.75), new DataStartEvent(1.75)]));
  expect(selected.getStat(DataPowerBalanceLeft.type)?.getValue()).toBe(60);
  expect(selected.getStat(DataPowerBalanceRight.type)?.getValue()).toBe(40);
  const before = selected.toJSON();
  expect(() => selected.editAndRecalculate(() => selected.setAllEvents([new DataStopEvent(1.75), new DataStartEvent(2.5)]))).toThrow('original power balance recording');
  expect(selected.toJSON()).toEqual(before);
});


it('refreshes only the paired display when a retained terminal resume is withdrawn', () => {
  const a = nativeActivity(5000);
  a.setAllEvents([new DataStopEvent(3.25), new DataStartEvent(4)]);
  a.addStream(Stream.fromSamples(DataPower.type, [100, 200, 300, 400, 500].map((value, i) => ({ time: i * 1000, value }))));
  a.addStream(Stream.fromSamples(DataPowerBalanceLeft.type, [40, 50, 60, 70, 80].map((value, i) => ({ time: i * 1000, value }))));
  a.recalculate();
  a.cropPrecise({ start: 0, end: 4000 });
  a.addStat(new DataPowerBalanceLeft(40));
  a.addStat(new DataPowerBalanceRight(60));
  const intervals = sideIntervals(a);
  expect(a.getStreamData(DataPowerLeft.type)[4]).toBe(400);
  a.editAndRecalculate(() => a.setAllEvents(a.getAllEvents().filter(event => event.getType() !== DataStartEvent.type)));
  expect(a.getStreamData(DataPowerLeft.type)[4]).toBeNull();
  expect(sideIntervals(a)).toEqual(intervals);
  expect(a.getStat(DataPowerBalanceLeft.type)?.getValue()).toBe(40);
  expect(a.getStat(DataPowerBalanceRight.type)?.getValue()).toBe(60);
});


it('refreshes the available right balance when the left recording has no valid values', () => {
  const a = nativeActivity(5000);
  a.setAllEvents([new DataStopEvent(3.25), new DataStartEvent(4)]);
  a.addStream(Stream.fromSamples(DataPowerBalanceLeft.type, [0, 1000, 2000, 3000, 4000].map(time => ({ time, value: 101, validity: 'invalid' }))));
  a.addStream(Stream.fromSamples(DataPowerBalanceRight.type, [40, 50, 60, 70, 80].map((value, i) => ({ time: i * 1000, value }))));
  a.recalculate();
  a.cropPrecise({ start: 0, end: 4000 });
  expect(a.getStat(DataPowerBalanceRight.type)?.getValue()).toBe(60);
  a.editAndRecalculate(() => a.setAllEvents(a.getAllEvents().filter(event => event.getType() !== DataStartEvent.type)));
  expect(a.getStat(DataPowerBalanceRight.type)?.getValue()).toBe(55);
  expect(a.getStat(DataPowerBalanceLeft.type)?.getValue()).toBe(45);
});

function competingBalanceActivity() {
  const a = nativeActivity(5000);
  a.addStream(Stream.fromSamples(DataPowerBalanceLeft.type, [50, 55, 70, 65, 60].map((value, i) => ({ time: i * 1000, value }))));
  a.addStream(Stream.fromSamples(DataPowerBalanceRight.type, [null, 45, null, 35, 40].map((value, i) => ({ time: i * 1000, value }))));
  a.addStream(new Stream('Cadence', [80, 80, 80, 80, 80]));
  a.recalculate();

  return a;
}

it('keeps the original source through coincident balance averages and selective edits', () => {
  const a = competingBalanceActivity();
  const selected = reopen(a, new ActivityParsingOptions({ streams: { includeTypes: [DataPowerBalanceRight.type, 'Cadence'] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  expect(selected.toJSON().recording?.calculationState?.powerBalanceSource).toBe(DataPowerBalanceLeft.type);
  const right = selected.getStream(DataPowerBalanceRight.type);

  if (!isNativeStream(right)) throw new Error('Expected native balance recording');
  selected.editAndRecalculate(() => right.updateSample?.(1, 65));
  selected.editAndRecalculate(() => selected.setAllEvents([new DataStopEvent(1.75), new DataStartEvent(1.75)]));
  expect(selected.getStat(DataPowerBalanceLeft.type)?.getValue()).toBe(60);
  expect(selected.getStat(DataPowerBalanceRight.type)?.getValue()).toBe(40);
  const before = selected.toJSON();
  expect(() => selected.editAndRecalculate(() => selected.setAllEvents([new DataStopEvent(1.75), new DataStartEvent(2.5)]))).toThrow('original power balance recording');
  expect(selected.toJSON()).toEqual(before);
  const restored = reopen(selected.clone());
  expect(restored.toJSON().recording?.calculationState?.powerBalanceSource).toBe(DataPowerBalanceLeft.type);
  a.editAndRecalculate(() => a.setAllEvents([new DataStopEvent(1.75), new DataStartEvent(2.5)]));
  expect(a.getStat(DataPowerBalanceLeft.type)?.getValue()).toBe(57.5);
  expect(a.getStat(DataPowerBalanceRight.type)?.getValue()).toBe(42.5);
});

it('records the actual pending balance source and does not substitute a competing input on selective reopening', () => {
  const a = competingBalanceActivity(), left = a.getStream(DataPowerBalanceLeft.type);

  if (!isNativeStream(left)) throw new Error('Expected native balance recording');
  left.updateSample?.(1, 100);
  const pending = a.toJSON();
  expect(pending.recording?.calculationState?.powerBalanceSource).toBe(DataPowerBalanceLeft.type);
  const selected = EventImporterJSON.getActivityFromJSON(pending, new ActivityParsingOptions({ streams: { includeTypes: [DataPowerBalanceRight.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  const saved = selected.toJSON();
  expect(() => selected.recalculate()).toThrow('original Power Balance Left recording');
  expect(selected.toJSON()).toEqual(saved);
  const complete = EventImporterJSON.getActivityFromJSON(pending);

  if (!(complete instanceof Activity)) throw new Error('Expected native activity');
  complete.recalculate();
  expect(complete.getStat(DataPowerBalanceLeft.type)?.getValue()).toBe(69);
  selected.clearStats();
  selected.recalculate();
  expect(selected.getStat(DataPowerBalanceLeft.type)?.getValue()).toBe(60);
  expect(selected.toJSON().recording?.calculationState?.powerBalanceSource).toBe(DataPowerBalanceRight.type);
});

it('admits only structurally valid owner associations and preserves older unmarked snapshots', () => {
  const a = competingBalanceActivity(), wire = a.toJSON();
  const calculation = wire.recording?.calculationState;

  if (!calculation) throw new Error('Expected calculation state');
  calculation.powerBalanceSource = 'invalid';
  expect(() => EventImporterJSON.getActivityFromJSON(wire)).toThrow('Invalid native power balance source');
  calculation.powerBalanceSource = DataPowerBalanceRight.type;
  expect(() => EventImporterJSON.getActivityFromJSON(wire, new ActivityParsingOptions({ streams: { includeTypes: [DataPowerBalanceRight.type] } }))).toThrow('Invalid native power balance source');
  delete calculation.powerBalanceSource;
  const historical = EventImporterJSON.getActivityFromJSON(wire);
  expect(historical.getStat(DataPowerBalanceLeft.type)?.getValue()).toBe(60);
  expect(historical.toJSON().recording?.calculationState?.powerBalanceSource).toBe(DataPowerBalanceLeft.type);
  a.addStat(new DataPowerBalanceLeft(0));
  a.recalculate();
  const supplied = a.toJSON();

  if (!supplied.recording?.calculationState) throw new Error('Expected calculation state');
  supplied.recording.calculationState.powerBalanceSource = DataPowerBalanceLeft.type;
  expect(() => EventImporterJSON.getActivityFromJSON(supplied)).toThrow('Invalid native power balance source');
});

it('recovers the original balance precedence from complete historical inputs before selection', () => {
  const a = competingBalanceActivity(), wire = a.toJSON();
  const options = new ActivityParsingOptions({ streams: { includeTypes: [DataPowerBalanceRight.type, 'Cadence'] } });

  if (!wire.recording?.calculationState) throw new Error('Expected calculation state');
  delete wire.recording.calculationState.powerBalanceSource;
  const selected = EventImporterJSON.getActivityFromJSON(wire, options);

  expect(wire.recording.calculationState.powerBalanceSource).toBeUndefined();

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  const restored = reopen(selected.clone());

  if (!(restored instanceof Activity)) throw new Error('Expected native activity');
  expect(restored.toJSON().recording?.calculationState?.powerBalanceSource).toBe(DataPowerBalanceLeft.type);
  const right = restored.getStream(DataPowerBalanceRight.type);

  if (!isNativeStream(right)) throw new Error('Expected native balance recording');
  restored.editAndRecalculate(() => right.updateSample?.(1, 65));
  expect(restored.getStat(DataPowerBalanceLeft.type)?.getValue()).toBe(60);
  expect(restored.getStat(DataPowerBalanceRight.type)?.getValue()).toBe(40);
  const before = restored.toJSON();
  expect(() => restored.editAndRecalculate(() => restored.setAllEvents([new DataStopEvent(1.75), new DataStartEvent(2.5)]))).toThrow('original power balance recording');
  expect(restored.toJSON()).toEqual(before);

  if (!before.recording?.calculationState) throw new Error('Expected calculation state');
  delete before.recording.calculationState.powerBalanceSource;
  const ambiguous = EventImporterJSON.getActivityFromJSON(before);
  expect(ambiguous.getStat(DataPowerBalanceLeft.type)?.getValue()).toBe(60);
  expect(ambiguous.toJSON().recording?.calculationState?.powerBalanceSource).toBeUndefined();
});

it.each([false, true])('recovers an eligible historical fallback only without independent summary authority (supplied=%s)', supplied => {
  const a = nativeActivity(5000);
  a.addStream(Stream.fromSamples(DataPowerBalanceLeft.type, [null, null, null].map((value, i) => ({ time: i * 1000, value }))));
  a.addStream(Stream.fromSamples(DataPowerBalanceRight.type, [40, 35, 45].map((value, i) => ({ time: i * 1000, value }))));

  if (supplied) a.addStat(new DataPowerBalanceLeft(0));
  a.recalculate();
  const wire = a.toJSON();

  if (!wire.recording?.calculationState) throw new Error('Expected calculation state');
  delete wire.recording.calculationState.powerBalanceSource;
  const selected = EventImporterJSON.getActivityFromJSON(wire, new ActivityParsingOptions({ streams: { includeTypes: [DataPowerBalanceRight.type] } }));
  expect(selected.toJSON().recording?.calculationState?.powerBalanceSource).toBe(supplied ? undefined : DataPowerBalanceRight.type);
  expect(selected.getStat(DataPowerBalanceLeft.type)?.getValue()).toBe(supplied ? 0 : 60);
});

it('does not infer an earlier balance source from pending historical inputs', () => {
  const a = competingBalanceActivity(), left = a.getStream(DataPowerBalanceLeft.type);

  if (!isNativeStream(left)) throw new Error('Expected native balance recording');
  left.updateSample?.(1, 100);
  const wire = a.toJSON();

  if (!wire.recording?.calculationState) throw new Error('Expected calculation state');
  delete wire.recording.calculationState.powerBalanceSource;
  expect(EventImporterJSON.getActivityFromJSON(wire).toJSON().recording?.calculationState?.powerBalanceSource).toBeUndefined();
});

it.each([false, true])('retires the generated complement when an independent zero balance is withdrawn (recorded=%s)', recorded => {
  const a = nativeActivity();

  if (recorded) a.addStream(new Stream(DataPowerBalanceLeft.type, [50, 70]));
  a.addStat(new DataPowerBalanceLeft(0));
  a.recalculate();
  expect(a.getStat(DataPowerBalanceRight.type)?.getValue()).toBe(100);
  a.removeStat(DataPowerBalanceLeft.type);
  expect(a.getStat(DataPowerBalanceRight.type)).toBeUndefined();
  const restored = reopen(a);

  if (!(restored instanceof Activity)) throw new Error('Expected native activity');
  restored.recalculate();
  expect(restored.getStat(DataPowerBalanceLeft.type)?.getValue()).toBe(recorded ? 60 : undefined);
  expect(restored.getStat(DataPowerBalanceRight.type)?.getValue()).toBe(recorded ? 40 : undefined);
});

it('rejects a paired power input edit if its other source was selected out, but permits explicit disposal', () => {
  const a = nativeActivity();
  a.addStream(new Stream(DataPower.type, [100, 200, 300, 400]));
  a.addStream(new Stream(DataPowerBalanceLeft.type, [50, 60, 70, 50]));
  a.recalculate();
  const selected = reopen(a, new ActivityParsingOptions({ streams: { includeTypes: [DataPowerBalanceLeft.type, DataPowerLeft.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  const before = selected.toJSON(), side = selected.getStream(DataPowerLeft.type), balance = selected.getStream(DataPowerBalanceLeft.type);

  if (!(balance instanceof Stream)) throw new Error('Expected library balance recording');
  const grid = balance.getData(), buckets = balance.getSampledData({ resolution: 500 }), revision = balance.getRecordingRevision();
  const samples = balance.getSamples(), average = selected.getStat(DataPowerBalanceLeft.type);

  for (const edit of [() => balance.updateSample?.(1, 65), () => selected.editAndRecalculate(() => balance.updateSample?.(1, 65))]) {
    expect(edit).toThrow('original Power recording');
    expect(selected.toJSON()).toEqual(before);
    expect(selected.getStream(DataPowerLeft.type)).toBe(side);
    expect(selected.getStream(DataPowerBalanceLeft.type)).toBe(balance);
    expect(selected.getStat(DataPowerBalanceLeft.type)).toBe(average);
    expect(balance.getSamples()).toEqual(samples);
    expect(balance.getData()).toBe(grid);
    expect(balance.getSampledData({ resolution: 500 })).toBe(buckets);
    expect(balance.getRecordingRevision()).toBe(revision);
  }

  selected.editAndRecalculate(() => selected.removeStream(DataPowerBalanceLeft.type));
  expect(selected.hasStreamData(DataPowerLeft.type)).toBe(false);
  expect(reopen(selected).hasStreamData(DataPowerLeft.type)).toBe(false);
});

function switchingBalanceActivity(paused = false) {
  const a = nativeActivity(5000);
  a.addStream(Stream.fromSamples(DataPowerBalanceLeft.type, [{ time: 2000, value: 34 }]));
  a.addStream(new Stream(DataPowerBalanceRight.type, [40, 40, 40, 40, 40]));
  a.addStream(new Stream('Cadence', [80, 80, 80, 80, 80]));

  if (paused) a.setAllEvents([new DataStopEvent(1.5), new DataStartEvent(2.5)]);
  a.recalculate();

  return a;
}

it.each([false, true])('requires an omitted competing balance input when timing can change precedence (paused=%s)', paused => {
  const a = switchingBalanceActivity(paused);
  const kept = paused ? DataPowerBalanceRight.type : DataPowerBalanceLeft.type;
  const omitted = paused ? DataPowerBalanceLeft.type : DataPowerBalanceRight.type;
  const options = new ActivityParsingOptions({ streams: { includeTypes: [kept, 'Cadence'] } });
  const selected = reopen(a, options);
  const edited = paused ? [] : [new DataStopEvent(1.5), new DataStartEvent(2.5)];

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  a.editAndRecalculate(() => a.setAllEvents(edited));
  expect(a.getStat(DataPowerBalanceLeft.type)?.getValue()).toBe(paused ? 34 : 60);

  for (const candidate of [selected, selected.clone(), reopen(selected)]) {
    if (!(candidate instanceof Activity)) throw new Error('Expected native activity');
    const before = candidate.toJSON();
    expect(before.recording?.calculationState?.powerBalanceOmittedInput?.type).toBe(omitted);
    expect(() => candidate.editAndRecalculate(() => candidate.setAllEvents(edited))).toThrow('original Power Balance');
    expect(candidate.toJSON()).toEqual(before);
    candidate.editAndRecalculate(() => candidate.getStream('Cadence').setData([60, 80, 80, 80, 80]));
    expect(candidate.getStat(DataPowerBalanceLeft.type)?.getValue()).toBe(paused ? 60 : 34);
    expect(candidate.toJSON().recording?.calculationState?.powerBalanceOmittedInput?.type).toBe(omitted);

    if (paused) {
      candidate.editAndRecalculate(() => candidate.setAllEvents([new DataStopEvent(1.75), new DataStartEvent(2.25)]));
      expect(candidate.getStat(DataPowerBalanceLeft.type)?.getValue()).toBe(60);
    }
  }
});

it('retains the competing balance omission on exact transfer and rejects a cut that loses the preferred reading', () => {
  const a = switchingBalanceActivity();
  const selected = reopen(a, new ActivityParsingOptions({ streams: { includeTypes: [DataPowerBalanceLeft.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  const before = selected.toJSON();
  expect(() => selected.cropPrecise({ start: 0, end: 1000 })).toThrow('original Power Balance Right');
  expect(selected.toJSON()).toEqual(before);
  const target = nativeActivity(5000);
  target.transferStreamsFrom(selected, { alignment: { offsetMs: 0 } });
  expect(target.getStat(DataPowerBalanceLeft.type)?.getValue()).toBe(34);
  expect(target.toJSON().recording?.calculationState?.powerBalanceOmittedInput?.type).toBe(DataPowerBalanceRight.type);
  const restored = reopen(target);

  if (!(restored instanceof Activity)) throw new Error('Expected native activity');
  const copied = restored.toJSON();
  expect(() => restored.editAndRecalculate(() => restored.setAllEvents([new DataStopEvent(1.5), new DataStartEvent(2.5)]))).toThrow('original Power Balance Right');
  expect(restored.toJSON()).toEqual(copied);
  restored.editAndRecalculate(() => restored.addStream(new Stream(DataPowerBalanceRight.type, [40, 40, 40, 40, 40])));
  restored.editAndRecalculate(() => restored.setAllEvents([new DataStopEvent(1.5), new DataStartEvent(2.5)]));
  expect(restored.getStat(DataPowerBalanceLeft.type)?.getValue()).toBe(60);
  expect(restored.toJSON().recording?.calculationState?.powerBalanceOmittedInput).toBeUndefined();
});

it.each([false, true])('shifts omitted balance observation bounds on a retained cut (precise=%s)', precise => {
  const a = switchingBalanceActivity(true);
  const selected = reopen(a, new ActivityParsingOptions({ streams: { includeTypes: [DataPowerBalanceRight.type, 'Cadence'] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');

  if (precise) selected.cropPrecise({ start: 1000, end: 4000 });
  else {
    ActivityUtilities.cropTime(selected, new Date(1000), new Date(4000));
    selected.recalculate();
  }

  expect(selected.getStat(DataPowerBalanceLeft.type)?.getValue()).toBe(60);
  expect(selected.toJSON().recording?.calculationState?.powerBalanceOmittedInput).toEqual({ type: DataPowerBalanceLeft.type, start: 1000, end: 1000 });
  const before = selected.toJSON();
  expect(() => selected.editAndRecalculate(() => selected.setAllEvents([]))).toThrow('original Power Balance Left');
  expect(selected.toJSON()).toEqual(before);
});

it('rejects a declared omitted balance input that is present in the original document', () => {
  const wire = switchingBalanceActivity().toJSON();

  if (!wire.recording?.calculationState) throw new Error('Expected calculation state');
  wire.recording.calculationState.powerBalanceOmittedInput = { type: DataPowerBalanceRight.type, start: 0, end: 4000 };
  expect(() => EventImporterJSON.getActivityFromJSON(wire)).toThrow('Invalid native omitted power balance input');
  expect(() => EventImporterJSON.getActivityFromJSON(wire, new ActivityParsingOptions({ streams: { includeTypes: [DataPowerBalanceLeft.type] } }))).toThrow('Invalid native omitted power balance input');
  const selected = reopen(switchingBalanceActivity(), new ActivityParsingOptions({ streams: { includeTypes: [DataPowerBalanceLeft.type] } })).toJSON();
  const omission = selected.recording?.calculationState?.powerBalanceOmittedInput;

  if (!omission || !selected.recording?.calculationState) throw new Error('Expected omitted balance input');
  selected.recording.calculationState.powerBalanceOmittedInput = { ...omission, end: 6000 };
  expect(() => EventImporterJSON.getActivityFromJSON(selected)).toThrow('Invalid native omitted power balance input');
});

it.each(['pause', 'invalidate'])('checks an omitted fallback before recalculating a complete pending %s edit', edit => {
  const a = switchingBalanceActivity();
  const left = a.getStream(DataPowerBalanceLeft.type);

  if (!isNativeStream(left)) throw new Error('Expected native balance recording');

  if (edit === 'pause') a.setAllEvents([new DataStopEvent(1.5), new DataStartEvent(2.5)]);
  else left.updateSample?.(left.getSamples()[0].id, null);
  const selected = reopen(a, new ActivityParsingOptions({ streams: { includeTypes: [DataPowerBalanceLeft.type, 'Cadence'] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  const before = selected.toJSON(), retained = selected.getStream(DataPowerBalanceLeft.type);
  expect(before.recording?.calculationState?.powerBalanceOmittedInput?.type).toBe(DataPowerBalanceRight.type);
  expect(() => selected.recalculate()).toThrow('original Power Balance Right');
  expect(selected.toJSON()).toEqual(before);
  expect(selected.getStream(DataPowerBalanceLeft.type)).toBe(retained);
  expect(() => ActivityUtilities.generateMissingStreamsAndStatsForActivity(selected)).toThrow('original Power Balance Right');
  expect(selected.toJSON()).toEqual(before);
  a.recalculate();
  expect(a.getStat(DataPowerBalanceLeft.type)?.getValue()).toBe(60);
  selected.editAndRecalculate(() => selected.addStream(new Stream(DataPowerBalanceRight.type, [40, 40, 40, 40, 40])));
  expect(selected.getStat(DataPowerBalanceLeft.type)?.getValue()).toBe(60);
  expect(selected.toJSON().recording?.calculationState?.powerBalanceOmittedInput).toBeUndefined();
});
