import { Activity } from '../../activities/activity';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { ActivityTypes } from '../../activities/activity.types';
import { Creator } from '../../creators/creator';
import { DataAirPowerAvg } from '../../data/data.air-power-avg';
import { DataAltitudeAvg } from '../../data/data.altitude-avg';
import { DataAltitudeMin } from '../../data/data.altitude-min';
import { DataAltitudeMax } from '../../data/data.altitude-max';
import { DataAirPowerMin } from '../../data/data.air-power-min';
import { DataAirPowerMax } from '../../data/data.air-power-max';
import { DataEHPEAvg } from '../../data/data.ehpe-avg';
import { DataEnergy } from '../../data/data.energy';
import { DataGroundContactTimeAvg } from '../../data/data.ground-contact-time-avg';
import { DataEffortPaceAvg, DataEffortPaceAvgMinutesPerMile } from '../../data/data.effort-pace-avg';
import { DataEffortPaceMin, DataEffortPaceMinMinutesPerMile } from '../../data/data.effort-pace-min';
import { DataEffortPaceMax, DataEffortPaceMaxMinutesPerMile } from '../../data/data.effort-pace-max';
import { DataFeeling } from '../../data/data.feeling';
import { DataRPE } from '../../data/data.rpe';
import { DataStartEvent } from '../../data/data.start-event';
import { DataStopEvent } from '../../data/data.stop-event';
import { DataTimerTime } from '../../data/data.timer-time';
import { addGeneratedStat, isGeneratedStat } from '../../stats/generated-stat-ownership';
import { Lap } from '../../laps/lap';
import { LapTypes } from '../../laps/lap.types';
import { Stream } from '../../streams/stream';
import { CapacityFingerprint } from './capacity-fingerprint';
import { FileType } from '../adapters/file-type.enum';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { Event } from '../event';
import { EventUtilities } from './event.utilities';
import { ActivityUtilities } from './activity.utilities';

const selection = new ActivityParsingOptions({ streams: { includeTypes: ['Temperature'] } });

function leg(offset: number, sport = ActivityTypes.Running) {
  const result = new Activity(new Date(offset), new Date(offset + 10000), sport, new Creator('Synthetic'));
  result.addStat(new DataTimerTime(10));
  result.addStream(new Stream('Temperature', Array(11).fill(20)));

  return result;
}

function measured(offset: number, values: readonly number[]) {
  const result = leg(offset);
  result.addStream(Stream.fromSamples('Air Power', values.map((value, index) => ({ time: index * 1000, value }))));
  result.recalculate();

  return result;
}

function eventFor(activities: Activity[]) {
  const event = new Event('Synthetic', new Date(0), new Date(30000), FileType.FIT);
  event.addActivities(activities);
  EventUtilities.reGenerateStatsForEvent(event);

  return event;
}

function countProof(activity: Activity) {
  return activity.getCalculationEvidence()?.aggregations?.find(item => item.family === DataAirPowerAvg.type);
}

it('pools genuine signed observation counts including grids and uses reported means only when counts are absent', () => {
  const first = leg(0);
  first.addStream(Stream.fromSamples('Air Power', [
    { time: 1000.125, value: -5 }, { time: 1000.125, value: 0 }, { time: 2000, value: 10 },
    { time: 3000, value: null }, { time: 4500, value: 100, validity: 'invalid' }
  ]));
  first.recalculate();
  const second = leg(10000);
  second.addStream(new Stream('Air Power', [30, null, 0]));
  second.recalculate();
  const third = leg(20000);
  third.addStat(new DataAirPowerAvg(100));
  third.addStat(new DataAirPowerMax(110));
  expect(countProof(first)).toMatchObject({ weighting: 'sample-count', numerator: 5, denominator: 3 });
  expect(countProof(second)).toMatchObject({ weighting: 'sample-count', numerator: 30, denominator: 2 });

  // An older complete native payload can establish precisely the same count
  // before selection, without changing its saved generated summary.
  second.setCalculationEvidence(undefined);
  const event = eventFor([third, second, first]);
  const narrowed = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
  const reopened = EventImporterJSON.getEventFromJSON(narrowed.toJSON(), selection);

  for (const candidate of [event, narrowed, reopened]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataAirPowerAvg.type)?.getValue()).toBe(7);
    expect(candidate.getStat(DataAirPowerMax.type)?.getValue()).toBe(110);
    expect(candidate.getStat(DataAirPowerMin.type)?.getValue()).toBe(-5);
  }

  const independent = event.getActivities().find(activity => +activity.startDate === 0)!;
  independent.addStat(new DataAirPowerAvg(5 / 3));
  expect(isGeneratedStat(independent, DataAirPowerAvg.type)).toBe(false);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataAirPowerAvg.type)?.getValue()).toBe(15);
});

it.each([0, 5000, 10000])('uses reported observation-family estimates only where the eligible timing is separate (%s ms)', offset => {
  const fields = [DataAirPowerAvg, DataAltitudeAvg, DataEHPEAvg, DataGroundContactTimeAvg], left = [0, 100, 2, 200], right = [20, 200, 8, 300];
  const first = leg(0), second = leg(offset);

  fields.forEach((Field, index) => {
    first.addStat(new Field(left[index]));
    second.addStat(new Field(right[index]));
  });
  first.addStat(new DataAirPowerMax(30));
  second.addStat(new DataAirPowerMax(40));
  first.addStat(new DataRPE(2));
  second.addStat(new DataRPE(4));
  const expected = offset === 10000 ? [10, 150, 5, 250] : fields.map(() => undefined);

  for (const order of [[first, second], [second, first]]) {
    const event = eventFor(order), selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);

    for (const candidate of [event, selected, EventImporterJSON.getEventFromJSON(selected.toJSON(), selection)]) {
      const before = candidate.getActivities().map(activity => activity.toJSON());
      EventUtilities.reGenerateStatsForEvent(candidate);
      expect(fields.map(Field => candidate.getStat(Field.type)?.getValue())).toEqual(expected);
      expect(candidate.getStat(DataAirPowerMax.type)?.getValue()).toBe(40);
      expect(candidate.getStat(DataRPE.type)?.getValue()).toBe(3);
      expect(candidate.getActivities().map(activity => activity.toJSON())).toEqual(before);
      const direct = ActivityUtilities.getSummaryStatsForActivities(candidate.getActivities());
      expect(fields.map(Field => direct.find(stat => stat.getType() === Field.type)?.getValue())).toEqual(expected);
      const supplied = new DataAltitudeAvg(0);
      candidate.addStat(supplied);
      EventUtilities.reGenerateStatsForEvent(candidate);
      expect(candidate.getStat(DataAltitudeAvg.type)).toBe(supplied);
    }
  }
});

it('keeps actual observation counts ahead of overlapping estimates and respects located pauses for estimates', () => {
  const first = leg(0), second = leg(5000);
  first.addStat(new DataAirPowerAvg(2));
  second.addStat(new DataAirPowerAvg(6));
  first.addStat(new DataTimerTime(5));
  first.setAllEvents([new DataStopEvent(5)]);
  const count = measured(2000, [10, 30]);
  const event = eventFor([first, second, count]);
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);

  for (const candidate of [event, selected, EventImporterJSON.getEventFromJSON(selected.toJSON(), selection)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataAirPowerAvg.type)?.getValue()).toBe(20);
    candidate.removeActivity(candidate.getActivities().find(activity => +activity.startDate === 2000)!);
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataAirPowerAvg.type)?.getValue()).toBe(70 / 15);
  }
});

it('keeps a selected count through same-point timer changes and unrelated transfers', () => {
  const source = measured(0, [10]), donor = measured(0, [10, 10, 10]);
  const first = EventImporterJSON.getActivityFromJSON(source.toJSON(), selection);
  const incoming = EventImporterJSON.getActivityFromJSON(donor.toJSON(), selection);

  if (!(first instanceof Activity) || !(incoming instanceof Activity)) throw new Error('Expected native activities');
  const second = measured(10001, [30, 30, 30]);
  const event = eventFor([first, second]);

  first.setAllEvents([new DataStopEvent(5), new DataStartEvent(5)]);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataAirPowerAvg.type)?.getValue()).toBe(25);
  first.recalculate();
  expect(countProof(first)?.denominator).toBe(1);
  first.setAllEvents([]);
  first.recalculate();
  first.transferStreamsFrom(incoming);
  expect(countProof(first)?.denominator).toBe(1);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataAirPowerAvg.type)?.getValue()).toBe(25);

  const save = first.toJSON();
  expect(() => first.editAndRecalculate(() => first.setAllEvents([new DataStopEvent(1), new DataStartEvent(2)]))).toThrow('original Air Power recording');
  expect(first.toJSON()).toEqual(save);
});

it('distinguishes known coincident endpoints from independently omitted observation positions', () => {
  const original = (time: number) => {
    const activity = leg(0);

    activity.addStream(Stream.fromSamples('Air Power', [{ time, value: 10 }]));
    activity.recalculate();

    return activity;
  };

  const right = measured(10000, [30, 30, 30]);
  const before = original(0), touching = original(10000);
  const left = EventImporterJSON.getActivityFromJSON(before.toJSON(), selection);
  const detachedTouching = EventImporterJSON.getActivityFromJSON(touching.toJSON(), selection);
  expect(left.toJSON()).toEqual(detachedTouching.toJSON());

  for (const [source, expected] of [[before, 25], [touching, undefined]] as const) {
    const full = new Event('Synthetic', new Date(0), new Date(20000), FileType.FIT);

    full.addActivities([source, right]);
    const narrowed = EventImporterJSON.getEventFromJSON(full.toJSON(), selection);

    for (const candidate of [full, narrowed, EventImporterJSON.getEventFromJSON(narrowed.toJSON(), selection)]) {
      EventUtilities.reGenerateStatsForEvent(candidate);
      expect(candidate.getStat(DataAirPowerAvg.type)?.getValue()).toBe(expected);
    }
  }

  const detached = new Event('Synthetic', new Date(0), new Date(20000), FileType.FIT);

  detached.addActivities([left, right]);
  EventUtilities.reGenerateStatsForEvent(detached);
  expect(detached.getStat(DataAirPowerAvg.type)).toBeUndefined();

  const later = leg(10000);

  later.addStream(Stream.fromSamples('Air Power', [1, 1000, 2000].map(time => ({ time, value: 30 }))));
  later.recalculate();
  detached.removeActivity(right);
  detached.addActivity(later);

  for (const candidate of [detached, EventImporterJSON.getEventFromJSON(detached.toJSON(), selection)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataAirPowerAvg.type)?.getValue()).toBe(25);
  }
});

it('keeps independently selected counts when located stops establish disjoint observation support', () => {
  const first = measured(0, [10, 10, 10]), second = leg(2000);

  first.setAllEvents([new DataStopEvent(4)]);
  first.recalculate();
  second.addStream(Stream.fromSamples('Air Power', [{ time: 5000, value: 30 }, { time: 6000, value: 30 }, { time: 7000, value: 30 }]));
  second.setAllEvents([new DataStopEvent(0), new DataStartEvent(4)]);
  second.recalculate();
  const event = new Event('Synthetic', new Date(0), new Date(12000), FileType.FIT);

  event.addActivities([first, second].map(activity => EventImporterJSON.getActivityFromJSON(activity.toJSON(), selection)));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataAirPowerAvg.type)?.getValue()).toBe(20);
  const restored = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);

  EventUtilities.reGenerateStatsForEvent(restored);
  expect(restored.getStat(DataAirPowerAvg.type)?.getValue()).toBe(20);
});

it('retains the overlapping component when another overlapping Date window has disjoint active observations', () => {
  const first = measured(0, [10, 10]), second = leg(0), third = leg(0);

  second.addStream(Stream.fromSamples('Air Power', [{ time: 0, value: 10 }, { time: 2000, value: 30 }]));
  third.addStream(Stream.fromSamples('Air Power', [{ time: 7000, value: 50 }]));
  first.setAllEvents([new DataStopEvent(4)]);
  second.setAllEvents([new DataStopEvent(4)]);
  third.setAllEvents([new DataStopEvent(0), new DataStartEvent(6)]);

  for (const activity of [first, second, third]) activity.recalculate();
  const event = eventFor([first, second, third]);

  expect(event.getStat(DataAirPowerAvg.type)?.getValue()).toBe(25);
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);

  expect(selected.toJSON().observationOverlaps?.[0].members).toHaveLength(2);
  selected.removeActivity(selected.getActivities()[2]);
  EventUtilities.reGenerateStatsForEvent(selected);
  expect(selected.getStat(DataAirPowerAvg.type)?.getValue()).toBe(50 / 3);
  const restored = EventImporterJSON.getEventFromJSON(selected.toJSON(), selection);

  EventUtilities.reGenerateStatsForEvent(restored);
  expect(restored.getStat(DataAirPowerAvg.type)?.getValue()).toBe(50 / 3);
});

it.each([7000.000001, 1000])('preserves selected overlap evidence while another leg has an observation at %s ms', time => {
  const first = leg(0), second = leg(1000), third = leg(4000);

  first.addStream(Stream.fromSamples('Air Power', [{ time: 1500, value: 1 }, { time: 2000, value: 3 }]));
  second.addStream(Stream.fromSamples('Air Power', [{ time: 500, value: 1 }, { time: 3000, value: 5 }]));
  third.addStream(Stream.fromSamples('Air Power', [{ time, value: 14 }]));

  for (const activity of [first, second, third]) activity.recalculate();
  const selected = EventImporterJSON.getEventFromJSON(eventFor([first, second]).toJSON(), selection);
  const expected = time > 7000 ? 23 / 4 : undefined;

  selected.addActivity(third);
  EventUtilities.reGenerateStatsForEvent(selected);
  expect(selected.getStat(DataAirPowerAvg.type)?.getValue()).toBe(expected);
  const full = EventImporterJSON.getEventFromJSON(selected.toJSON());
  const narrowed = EventImporterJSON.getEventFromJSON(selected.toJSON(), selection);
  const narrowedJSON = narrowed.toJSON();

  expect(narrowedJSON.observationOverlaps).toHaveLength(2);
  expect(narrowedJSON.observationOverlaps?.find(proof => proof.members.length === 1)?.members[0].bounds).toEqual({ start: time, end: time });

  for (const candidate of [selected, full, narrowed, EventImporterJSON.getEventFromJSON(narrowedJSON, selection)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataAirPowerAvg.type)?.getValue()).toBe(expected);
    expect(candidate.getActivities()[2].getStat(DataAirPowerAvg.type)?.getValue()).toBe(14);
    candidate.removeActivity(candidate.getActivities()[2]);
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataAirPowerAvg.type)?.getValue()).toBe(3);
  }

  const contrary = { ...narrowedJSON, activities: [...narrowedJSON.activities.slice(0, 2), third.toJSON()], observationOverlaps: narrowedJSON.observationOverlaps!.map(proof => ({ ...proof, members: proof.members.map(member => member.bounds ? { ...member, bounds: { start: 2000, end: 2000 } } : member) })) };

  expect(() => EventImporterJSON.getEventFromJSON(contrary)).toThrow('Invalid native observation overlap association');
});

it.each([10000.000001, 10000])('preserves independent reconciled subgroups around the shared endpoint %s', earliest => {
  const first = measured(0, [1, 3]), second = leg(0), third = leg(8000), fourth = leg(8000);

  second.addStream(Stream.fromSamples('Air Power', [{ time: 0, value: 1 }, { time: 2000, value: 5 }]));
  third.addStream(Stream.fromSamples('Air Power', [{ time: earliest - 8000, value: 7 }, { time: 4000, value: 9 }]));
  fourth.addStream(Stream.fromSamples('Air Power', [{ time: earliest - 8000, value: 7 }, { time: 5000, value: 11 }]));

  for (const activity of [second, third, fourth]) activity.recalculate();
  const selected = EventImporterJSON.getEventFromJSON(eventFor([first, second]).toJSON(), selection);
  selected.addActivities([third, fourth]);
  const expected = earliest > 10000 ? 6 : undefined;
  const narrowed = EventImporterJSON.getEventFromJSON(selected.toJSON(), selection);
  const nested = EventImporterJSON.getEventFromJSON(narrowed.toJSON(), selection);

  expect(narrowed.toJSON().observationOverlaps).toHaveLength(2);

  if (earliest > 10000) {
    const oneRemaining = EventImporterJSON.getEventFromJSON(narrowed.toJSON(), selection);
    oneRemaining.removeActivity(oneRemaining.getActivities()[3]);
    EventUtilities.reGenerateStatsForEvent(oneRemaining);
    expect(oneRemaining.getStat(DataAirPowerAvg.type)?.getValue()).toBe(5);
    const restored = EventImporterJSON.getEventFromJSON(oneRemaining.toJSON(), selection);
    EventUtilities.reGenerateStatsForEvent(restored);
    expect(restored.getStat(DataAirPowerAvg.type)?.getValue()).toBe(5);
  }

  for (const event of [selected, narrowed, nested]) {
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getStat(DataAirPowerAvg.type)?.getValue()).toBe(expected);

    for (const activity of event.getActivities().filter(activity => +activity.startDate === 0)) event.removeActivity(activity);
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getStat(DataAirPowerAvg.type)?.getValue()).toBe(9);
    const reopened = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
    EventUtilities.reGenerateStatsForEvent(reopened);
    expect(reopened.getStat(DataAirPowerAvg.type)?.getValue()).toBe(9);
  }
});

it('accepts the public activity summary method as an array callback with omitted originals', () => {
  const first = measured(0, [1, 3]), second = leg(0);

  second.addStream(Stream.fromSamples('Air Power', [{ time: 0, value: 1 }, { time: 2000, value: 5 }]));
  second.recalculate();
  const selected = EventImporterJSON.getEventFromJSON(eventFor([first, second]).toJSON(), selection);
  const activities = selected.getActivities();
  const summaries = [activities, activities].map(ActivityUtilities.getSummaryStatsForActivities, ActivityUtilities);

  expect(summaries.map(stats => stats.find(stat => stat.getType() === DataAirPowerAvg.type)?.getValue())).toEqual([3, 3]);
});

it('resolves the same retained proof through actual split parent memberships', () => {
  const first = measured(0, [1, 3]), second = leg(0);

  second.addStream(Stream.fromSamples('Air Power', [{ time: 0, value: 1 }, { time: 2000, value: 5 }]));
  second.recalculate();
  const original = EventImporterJSON.getEventFromJSON(eventFor([first, second]).toJSON(), selection);
  const [a, b] = original.getActivities();
  const another = new Event('Synthetic', new Date(0), new Date(10000), FileType.FIT);
  another.addActivities([a, b]);
  original.removeActivity(a);
  another.removeActivity(b);

  for (const [event, activity] of [[original, b], [another, a]] as const) {
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getStat(DataAirPowerAvg.type)?.getValue()).toBe(activity.getStat(DataAirPowerAvg.type)?.getValue());
  }

  const total = (activities: typeof a[]) => ActivityUtilities.getSummaryStatsForActivities(activities).find(stat => stat.getType() === DataAirPowerAvg.type)?.getValue();
  const joined = new Event('Synthetic', new Date(0), new Date(10000), FileType.FIT);

  expect(total([a, b])).toBe(3);
  expect(total([b, a])).toBe(3);
  joined.addActivities([a, b]);
  EventUtilities.reGenerateStatsForEvent(joined);
  expect(joined.getStat(DataAirPowerAvg.type)?.getValue()).toBe(3);
  joined.clearActivities();
  expect(total([a, b])).toBe(3);
  original.addActivity(a);
  expect(total([b, a])).toBe(3);
});

it('adopts retained contributor evidence into another event independently of the original parent', () => {
  const first = measured(0, [1, 3]), second = leg(0);

  second.addStream(Stream.fromSamples('Air Power', [{ time: 0, value: 1 }, { time: 2000, value: 5 }]));
  second.recalculate();
  const selected = EventImporterJSON.getEventFromJSON(eventFor([first, second]).toJSON(), selection);
  const adopted = new Event('Synthetic', new Date(0), new Date(10000), FileType.FIT);

  adopted.addActivities([...selected.getActivities()].reverse());
  selected.clearActivities();

  for (const event of [adopted, EventImporterJSON.getEventFromJSON(adopted.toJSON(), selection)]) {
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getStat(DataAirPowerAvg.type)?.getValue()).toBe(3);
    expect(event.toJSON().observationOverlaps).toHaveLength(1);
  }
});

it('keeps retained proof indices aligned after tied reordering and membership changes', () => {
  const first = measured(0, [1, 3]), second = leg(0);
  first.setID('first');
  second.setID('second');
  second.addStream(Stream.fromSamples('Air Power', [{ time: 0, value: 1 }, { time: 2000, value: 5 }]));
  second.recalculate();
  const selected = EventImporterJSON.getEventFromJSON(eventFor([first, second]).toJSON(), selection);
  const held = selected.getActivities();
  const original = selected.toJSON();
  const originalProof = original.observationOverlaps?.find(proof => proof.family === DataAirPowerAvg.type);
  expect(originalProof?.members).toHaveLength(2);
  const byID = new Map(originalProof?.members.map(member => [original.activities[member.activity].id, member.fingerprint]));

  function expectOrderedProof(wire: ReturnType<Event['toJSON']>, order: string[]) {
    expect(wire.activities.map(activity => activity.id)).toEqual(order);
    const proof = wire.observationOverlaps?.find(candidate => candidate.family === DataAirPowerAvg.type);
    expect(proof?.members).toHaveLength(2);
    expect(proof?.members.map(member => byID.get(wire.activities[member.activity]?.id))).toEqual(proof?.members.map(member => member.fingerprint));
    const restored = EventImporterJSON.getEventFromJSON(wire, selection);
    EventUtilities.reGenerateStatsForEvent(restored);
    expect(restored.getStat(DataAirPowerAvg.type)?.getValue()).toBe(3);
  }

  held.reverse();
  expectOrderedProof(selected.toJSON(), ['second', 'first']);
  expect(selected.getActivities()).toBe(held);
  const read = selected.getActivities.bind(selected);
  const ordered = jest.spyOn(selected, 'getActivities').mockImplementation(() => [...read()].reverse());

  try { expectOrderedProof(selected.toJSON(), ['first', 'second']); }
  finally { ordered.mockRestore(); }

  let reads = 0;
  const alternating = jest.spyOn(selected, 'getActivities').mockImplementation(() => ++reads % 2 ? [...read()] : [...read()].reverse());
  const stale = jest.spyOn(selected, 'hasStaleCalculations').mockReturnValue(false);

  try {
    const wire = selected.toJSON();
    expectOrderedProof(wire, ['second', 'first']);
    expect(alternating).toHaveBeenCalledTimes(4);
  } finally {
    alternating.mockRestore();
    stale.mockRestore();
  }

  const added = leg(20000), last = held[1], serialize = last.toJSON.bind(last);
  added.setID('added');

  const override = jest.spyOn(last, 'toJSON').mockImplementationOnce(options => {
    const payload = serialize(options);
    selected.addActivity(added);

    return payload;
  });

  try {
    expectOrderedProof(selected.toJSON(), ['second', 'first']);
    expectOrderedProof(selected.toJSON(), ['second', 'first', 'added']);
    selected.removeActivity(added);
    expectOrderedProof(selected.toJSON(), ['second', 'first']);
  } finally { override.mockRestore(); }
});

it.each([1, 2])('validates retained overlap against available original duplicate and conflict evidence (%s)', shared => {
  const first = leg(0), second = leg(0), third = leg(0);

  first.addStream(Stream.fromSamples('Air Power', [{ time: 0, value: 1 }, { time: 1000, value: 3 }]));
  second.addStream(Stream.fromSamples('Air Power', [{ time: 0, value: shared }, { time: 2000, value: 5 }]));
  third.addStream(Stream.fromSamples('Air Power', [{ time: 3000, value: 6 }]));

  for (const activity of [first, second, third]) activity.recalculate();
  const event = eventFor([first, second, third]);
  const full = event.toJSON(), selected = EventImporterJSON.getEventFromJSON(full, selection).toJSON();
  const mixed = { ...selected, activities: [full.activities[0], full.activities[1], selected.activities[2]] };

  for (const options of [undefined, selection]) {
    const restored = EventImporterJSON.getEventFromJSON(mixed, options);

    EventUtilities.reGenerateStatsForEvent(restored);
    expect(restored.getStat(DataAirPowerAvg.type)?.getValue()).toBe(shared === 1 ? 15 / 4 : undefined);
    const tampered = { ...mixed, observationOverlaps: mixed.observationOverlaps!.map(item => ({ ...item, result: { numerator: 15 + shared, denominator: 5 } })) };

    expect(() => EventImporterJSON.getEventFromJSON(tampered, options)).toThrow('Invalid native observation overlap evidence');
  }
});

const tinyHeight = 2 ** -1020;

it.each([
  { name: 'one detached decimal', readings: [0.1, 0.2, 0.3], omitted: [0.3], offset: 3000, total: 0.9, edit: 1 },
  { name: 'one detached integer', readings: [1, 2, 3], omitted: [4], offset: 0, total: 10, edit: 1 },
  { name: 'rounded detached sum', readings: [0.1, 0.2, 0.3], omitted: [0.2, 0.4], offset: 3000, total: 1.2, edit: 5 },
  { name: 'signed values', readings: [0.1, 0.2, 0.3], omitted: [-0.1, -0.3], offset: 0, total: 0.2, edit: 5 },
  { name: 'small values', readings: [tinyHeight, 2 * tinyHeight, 3 * tinyHeight], omitted: [2 * tinyHeight, 4 * tinyHeight], offset: 3000, total: 12 * tinyHeight, edit: 1 },
  { name: 'cancellation', readings: [0.1, 0.2, 0.3], omitted: [1e16, 0.4, -1e16], offset: 3000, total: 1, edit: 1e6 },
  { name: 'independent extrema', readings: [0.1, 0.2, 0.3], omitted: [1e16, 0.4, -1e16], offset: 3000, total: 1, edit: undefined }
])('preserves and validates the actual maximum possible union with $name', ({ name, readings: [a, b, c], omitted, offset, total, edit }) => {
  const options = new ActivityParsingOptions({ streams: { smooth: { altitudeSmooth: false } } });

  const height = (start: number, type: string, points: { time: number; value: number }[]) => {
    const activity = new Activity(new Date(start), new Date(start + 6000), ActivityTypes.Running, new Creator('Synthetic'), options);
    activity.addStat(new DataTimerTime(6));
    activity.addStream(Stream.fromSamples(type, points));
    activity.recalculate();

    return activity;
  };

  const first = height(0, 'Altitude', [{ time: 500, value: a }, { time: 1100, value: b }]);
  const second = height(0, 'Altitude', [{ time: 500, value: a }, { time: 2200, value: c }]);
  const third = height(offset, 'Altitude Smooth', omitted.map((value, index) => ({ time: 3400 - offset + index * 610, value })));
  const independent = name === 'independent extrema';

  if (independent) {
    third.addStat(new DataAltitudeMin(0));
    third.addStat(new DataAltitudeMax(0));
  }

  const denominator = 3 + omitted.length, mean = total / denominator;
  const original = eventFor([first, second, third]);
  const selected = EventImporterJSON.getEventFromJSON(original.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Altitude'] } }));
  const json = selected.toJSON();

  expect(original.getStat(DataAltitudeAvg.type)?.getValue()).toBe(mean);
  expect(json.observationOverlaps?.find(proof => proof.family === DataAltitudeAvg.type)?.result).toEqual({ numerator: total, denominator });

  for (const event of [selected, EventImporterJSON.getEventFromJSON(json), EventImporterJSON.getEventFromJSON(json, selection)]) {
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getStat(DataAltitudeAvg.type)?.getValue()).toBe(mean);
    expect(EventImporterJSON.getEventFromJSON(event.toJSON()).getStat(DataAltitudeAvg.type)?.getValue()).toBe(mean);

    if (independent) for (const type of [DataAltitudeMin.type, DataAltitudeMax.type]) {
      const child = event.getActivities().find(activity => +activity.startDate === offset)!;
      expect(child.getStat(type)?.getValue()).toBe(0);
      expect(isGeneratedStat(child, type)).toBe(false);
    }
  }

  if (edit !== undefined || independent) {
    const impossible = { ...json, observationOverlaps: json.observationOverlaps!.map(proof => ({ ...proof, result: { numerator: total + (edit ?? 1e12), denominator } })) };

    expect(() => EventImporterJSON.getEventFromJSON(impossible)).toThrow('Invalid native observation overlap evidence');
  }

  if (name === 'cancellation') {
    const child = selected.getActivities().find(activity => +activity.startDate === offset)!;
    child.getStat<number>(DataAltitudeMin.type)!.setValue(0);
    child.removeStat(DataAltitudeMax.type);
    const reopened = EventImporterJSON.getEventFromJSON(selected.toJSON());

    EventUtilities.reGenerateStatsForEvent(reopened);
    expect(reopened.getStat(DataAltitudeAvg.type)?.getValue()).toBe(mean);
    const edited = reopened.getActivities().find(activity => +activity.startDate === offset)!;

    expect(edited.getStat(DataAltitudeMin.type)?.getValue()).toBe(0);
    expect(isGeneratedStat(edited, DataAltitudeMin.type)).toBe(false);
    expect(edited.getStat(DataAltitudeMax.type)).toBeUndefined();
  }
});

it.each([{ values: [0, 100, 0] }, { values: [0, 100, 0, 50, 50] }, { values: [0, -100, 0, -50, -50] }])('preserves a retained raw height mean after a sibling extremum switches profile $values', ({ values }) => {
  const options = new ActivityParsingOptions({ generateUnitStreams: false, streams: { smooth: { altitudeSmooth: false } } });

  const height = () => {
    const activity = new Activity(new Date(0), new Date(6000), ActivityTypes.Running, new Creator('Synthetic'), options);
    activity.addStat(new DataTimerTime(6));
    activity.addStream(Stream.fromSamples('Altitude', values.map((value, index) => ({ time: index * 1000, value }))));
    activity.recalculate();

    return activity;
  };

  const first = height(), second = height();
  const extremum = values[1] < 0 ? DataAltitudeMin.type : DataAltitudeMax.type;
  const mean = values.reduce((total, value) => total + value, 0) / values.length;
  const originalExtremum = first.getStat<number>(extremum)?.getValue();
  first.parseOptions = new ActivityParsingOptions({ generateUnitStreams: false, streams: { smooth: { altitudeSmooth: true, grade: false, gradeSmooth: false } } });
  first.removeStat(extremum);
  first.recalculate();
  const refreshedExtremum = first.getStat<number>(extremum)?.getValue();

  expect(first.getStat(DataAltitudeAvg.type)?.getValue()).toBe(mean);
  expect(refreshedExtremum).not.toBe(originalExtremum);
  expect(isGeneratedStat(first, extremum)).toBe(true);
  const original = eventFor([first, second]), selected = EventImporterJSON.getEventFromJSON(original.toJSON(), selection);
  const saved = selected.toJSON();
  const historical = { ...saved, observationOverlaps: saved.observationOverlaps?.map(proof => ({ ...proof, associationFingerprint: undefined })) };

  for (const candidate of [original, selected, EventImporterJSON.getEventFromJSON(saved), EventImporterJSON.getEventFromJSON(saved, selection), EventImporterJSON.getEventFromJSON(historical)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataAltitudeAvg.type)?.getValue()).toBe(mean);
    expect(candidate.getActivities()[0].getStat(extremum)?.getValue()).toBe(refreshedExtremum);
    expect(candidate.getActivities()[1].getStat(extremum)?.getValue()).toBe(originalExtremum);
  }
});

it('preserves a valid larger coincident multiset when only its originals were omitted', () => {
  const first = leg(0), second = leg(0), third = leg(0);

  first.addStream(Stream.fromSamples('Air Power', [{ time: 1000, value: 1 }]));
  second.addStream(Stream.fromSamples('Air Power', [{ time: 1000, value: 2 }]));
  third.addStream(Stream.fromSamples('Air Power', [{ time: 1000, value: 1 }, { time: 1000, value: 2 }]));

  for (const activity of [first, second, third]) activity.recalculate();
  const event = eventFor([first, second, third]);
  const full = event.toJSON(), selected = EventImporterJSON.getEventFromJSON(full, selection).toJSON();
  const mixed = { ...selected, activities: [full.activities[0], full.activities[1], selected.activities[2]] };

  for (const options of [undefined, selection]) {
    const restored = EventImporterJSON.getEventFromJSON(mixed, options);

    EventUtilities.reGenerateStatsForEvent(restored);
    expect(restored.getStat(DataAirPowerAvg.type)?.getValue()).toBe(1.5);
  }
});

it('rejects a complete reduction of distinct aligned multisets and reads legitimate historical local fingerprints', () => {
  const make = (firstValues: number[], secondValues: number[], shift = 0) => {
    const first = leg(0), second = leg(1000);
    const points = [firstValues.map((value, index) => ({ time: 1500 + index * 1000, value })), secondValues.map((value, index) => ({ time: 500 + index * (1000 + shift), value }))];

    first.addStream(Stream.fromSamples('Air Power', points[0]));
    second.addStream(Stream.fromSamples('Air Power', points[1]));
    first.recalculate();
    second.recalculate();

    return { event: eventFor([first, second]), points };
  };

  const { event } = make([1, 3], [1, 5], 1000);
  const overlap = EventImporterJSON.getEventFromJSON(event.toJSON(), selection).toJSON();

  expect(overlap.observationOverlaps?.[0].result).toEqual({ numerator: 9, denominator: 3 });

  for (const numerator of [4, 6]) {
    const tampered = { ...overlap, observationOverlaps: overlap.observationOverlaps!.map(item => ({ ...item, result: { numerator, denominator: 2 } })) };

    expect(() => EventImporterJSON.getEventFromJSON(tampered)).toThrow('Invalid native observation overlap evidence');
  }

  const unequal = EventImporterJSON.getEventFromJSON(make([1, 3, 7], [1, 5], 2000).event.toJSON(), selection).toJSON();
  const reduced = { ...unequal, observationOverlaps: unequal.observationOverlaps!.map(item => ({ ...item, result: { numerator: 11, denominator: 3 } })) };

  expect(unequal.observationOverlaps?.[0].result).toEqual({ numerator: 16, denominator: 4 });
  expect(() => EventImporterJSON.getEventFromJSON(reduced)).toThrow('Invalid native observation overlap evidence');

  const historical = (recording: ReturnType<typeof make>) => {
    const selected = EventImporterJSON.getEventFromJSON(recording.event.toJSON(), selection).toJSON();

    return { ...selected, observationOverlaps: selected.observationOverlaps!.map(item => ({ ...item, reconciledFingerprint: undefined, associationFingerprint: undefined, members: item.members.map(member => {
      const hash = new CapacityFingerprint();

      for (const point of recording.points[member.activity]) {
        hash.add('time', point.time);
        hash.add('value', point.value);
      }

      return { ...member, fingerprint: hash.digest('observations-v1') };
    }) })) };
  };

  const legacy = historical(make([1, 3], [1, 3]));
  const legacyDistinct = historical(make([1, 3], [1, 5], 1000));

  for (const numerator of [4, 6]) {
    const tampered = { ...legacyDistinct, observationOverlaps: legacyDistinct.observationOverlaps.map(proof => ({ ...proof, result: { numerator, denominator: 2 } })) };

    expect(() => EventImporterJSON.getEventFromJSON(tampered)).toThrow('Invalid native observation overlap evidence');
  }

  const restored = EventImporterJSON.getEventFromJSON(legacy, selection);

  EventUtilities.reGenerateStatsForEvent(restored);
  expect(restored.getStat(DataAirPowerAvg.type)?.getValue()).toBe(2);
});

it('retains within-leg multiplicity and validates compact selected overlap evidence against the actual contributors', () => {
  const first = leg(0), second = leg(1000);

  first.addStream(Stream.fromSamples('Air Power', [{ time: 5000, value: 3 }, { time: 5000, value: 3 }, { time: 6000, value: 9 }]));
  second.addStream(Stream.fromSamples('Air Power', [{ time: 4000, value: 3 }, { time: 6000, value: 7 }]));
  first.setAllEvents([new DataStopEvent(10)]);
  first.recalculate();
  second.recalculate();
  const event = eventFor([first, second]);

  expect(event.getStat(DataAirPowerAvg.type)?.getValue()).toBe(22 / 4);
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
  const json = selected.toJSON();

  expect(json.observationOverlaps).toHaveLength(1);
  expect(json.observationOverlaps![0].result).toEqual({ numerator: 22, denominator: 4 });
  const reopened = EventImporterJSON.getEventFromJSON(json, selection);

  EventUtilities.reGenerateStatsForEvent(reopened);
  expect(reopened.getStat(DataAirPowerAvg.type)?.getValue()).toBe(22 / 4);
  const retainedFirst = reopened.getActivities()[0];

  if (!(retainedFirst instanceof Activity)) throw new Error('Expected native activity');
  retainedFirst.setAllEvents([new DataStopEvent(5), new DataStartEvent(5)]);
  EventUtilities.reGenerateStatsForEvent(reopened);
  expect(reopened.getStat(DataAirPowerAvg.type)?.getValue()).toBe(22 / 4);
  retainedFirst.recalculate();
  EventUtilities.reGenerateStatsForEvent(reopened);
  expect(reopened.getStat(DataAirPowerAvg.type)?.getValue()).toBe(22 / 4);

  for (const change of ['timer', 'date'] as const) {
    const pending = EventImporterJSON.getEventFromJSON(json), activity = pending.getActivities()[0];

    if (change === 'timer') activity.getAllEvents()[0].setValue(4);
    else activity.endDate = new Date(4000);
    EventUtilities.reGenerateStatsForEvent(pending);
    expect(pending.getStat(DataAirPowerAvg.type)).toBeUndefined();
    const pendingJSON = pending.toJSON();

    expect(pendingJSON.observationOverlaps).toHaveLength(1);
    const restored = EventImporterJSON.getEventFromJSON(pendingJSON), child = restored.getActivities()[0];

    EventUtilities.reGenerateStatsForEvent(restored);
    expect(restored.getStat(DataAirPowerAvg.type)).toBeUndefined();

    if (change === 'timer') child.getAllEvents()[0].setValue(10);
    else child.endDate = new Date(10000);
    EventUtilities.reGenerateStatsForEvent(restored);
    expect(restored.getStat(DataAirPowerAvg.type)?.getValue()).toBe(22 / 4);
  }

  const tampered = selected.toJSON();

  tampered.observationOverlaps![0].result = { numerator: 22, denominator: 5 };
  expect(() => EventImporterJSON.getEventFromJSON(tampered)).toThrow('Invalid native observation overlap evidence');

  const reordered = selected.toJSON();

  reordered.activities.reverse();
  expect(() => EventImporterJSON.getEventFromJSON(reordered)).toThrow('Invalid native observation overlap association');

  const replacement = EventImporterJSON.getActivityFromJSON(second.toJSON(), selection);
  const old = selected.getActivities()[1];

  selected.removeActivity(old);
  selected.addActivity(replacement);
  EventUtilities.reGenerateStatsForEvent(selected);
  expect(selected.getStat(DataAirPowerAvg.type)).toBeUndefined();
  selected.removeActivity(replacement);
  selected.addActivity(old);
  EventUtilities.reGenerateStatsForEvent(selected);
  expect(selected.getStat(DataAirPowerAvg.type)?.getValue()).toBe(22 / 4);
});

it('keeps body-specific effort pace and Air Power separate across sports and transitions', () => {
  const run = leg(0), bike = leg(10000, ActivityTypes.Cycling), transition = leg(20000, ActivityTypes.Transition);
  [new DataAirPowerAvg(0), new DataAirPowerMin(-4), new DataEffortPaceAvg(200), new DataEffortPaceMin(180)].forEach(stat => run.addStat(stat));
  [new DataAirPowerAvg(99), new DataAirPowerMin(-99), new DataEffortPaceAvg(90), new DataEffortPaceMin(70)].forEach(stat => transition.addStat(stat));
  [new DataAirPowerMax(50), new DataEffortPaceMax(300)].forEach(stat => bike.addStat(stat));
  const event = eventFor([bike, run, transition]);
  expect(event.getStat(DataAirPowerAvg.type)?.getValue()).toBe(0);
  expect(event.getStat(DataAirPowerMin.type)?.getValue()).toBe(-4);
  expect(event.getStat(DataAirPowerMax.type)?.getValue()).toBe(50);
  expect(event.getStat(DataEffortPaceAvg.type)?.getValue()).toBe(200);
  expect(event.getStat(DataEffortPaceMin.type)?.getValue()).toBe(180);
  expect(event.getStat(DataEffortPaceMax.type)?.getValue()).toBe(300);
  expect(event.getStat(DataEffortPaceAvgMinutesPerMile.type)?.getValue()).toBeCloseTo(200 * 1.60934, 10);

  [new DataAirPowerAvg(10), new DataEffortPaceAvg(250)].forEach(stat => bike.addStat(stat));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataAirPowerAvg.type)).toBeUndefined();
  expect(event.getStat(DataEffortPaceAvg.type)).toBeUndefined();
  expect(event.getStat(DataEffortPaceAvgMinutesPerMile.type)).toBeUndefined();
  event.addStat(new DataEffortPaceAvg(240));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataEffortPaceAvgMinutesPerMile.type)?.getValue()).toBeCloseTo(240 * 1.60934, 10);
});

it('uses valid leg timers to ceil reported ratings only after combining the terms', () => {
  const first = leg(0), second = leg(10000), third = leg(20000);
  first.addStat(new DataRPE(0));
  second.addStat(new DataRPE(2));
  third.addStat(new DataRPE(5));
  first.addStat(new DataTimerTime(1));
  second.addStat(new DataTimerTime(9));
  third.addStat(new DataTimerTime(2));
  expect(eventFor([first, second, third]).getStat(DataRPE.type)?.getValue()).toBe(3);
});


it.each([
  [[1, 5], [10.0003, 10.0003], 3],
  [[1, 5], [10.0003, 10.000300000000003], 4],
  [[1, 5], [10.000300000000003, 10.0003], 3],
  [[1, 4, 5], [2.0006, 1.0002, 1.5005], 3],
  [[1, 4, 5], [2.0006, 1.000200000000001, 1.5005], 4],
  [[-5, -1], [10.0003, 10.0003], -3],
  [[0, 0], [10.0003, 10.000300000000003], 0]
] as const)('ceilings of reported ratings %j using exact timers %j are %s', (ratings, seconds, expected) => {
  const activities = ratings.map((rating, index) => {
    const activity = new Activity(new Date(index * 20000), new Date((index + 1) * 20000), ActivityTypes.Running, new Creator('Synthetic'));
    activity.addStat(new DataTimerTime(seconds[index]));
    activity.addStat(new DataFeeling(rating));
    activity.addStat(new DataRPE(rating));

    return activity;
  });

  for (const legs of [activities, [...activities].reverse()]) {
    const event = eventFor(legs);
    const restored = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);

    for (const candidate of [event, restored]) {
      EventUtilities.reGenerateStatsForEvent(candidate);
      expect(candidate.getStat(DataFeeling.type)?.getValue()).toBe(expected);
      expect(candidate.getStat(DataRPE.type)?.getValue()).toBe(expected);
    }
  }
});


it.each([
  [DataEffortPaceAvg, DataEffortPaceAvgMinutesPerMile],
  [DataEffortPaceMin, DataEffortPaceMinMinutesPerMile],
  [DataEffortPaceMax, DataEffortPaceMaxMinutesPerMile]
] as const)('refreshes and retires only owned effort-pace units for %s', (Base, Unit) => {
  const activity = leg(0);
  activity.addStat(new Base(200));
  activity.recalculate();
  expect(isGeneratedStat(activity, Unit.type)).toBe(true);
  const row = new Lap(new Date(0), new Date(10000), 1, LapTypes.Manual);
  row.addStat(new Base(200));
  addGeneratedStat(row, new Unit(200 * 1.60934));
  activity.addLap(row);
  const event = eventFor([activity]);

  for (const value of [320, 0, Infinity]) {
    activity.addStat(new Base(value));
    row.addStat(new Base(value));
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getStat(Unit.type)?.getValue()).toBe(value * 1.60934);
    activity.recalculate();
    expect(activity.getStat(Unit.type)?.getValue()).toBe(value * 1.60934);
    expect(row.getStat(Unit.type)?.getValue()).toBe(value * 1.60934);
  }

  activity.addStat(new Unit(410));
  activity.removeStat(Base.type);
  row.removeStat(Base.type);
  expect(row.getStat(Unit.type)).toBeUndefined();
  activity.recalculate();
  EventUtilities.reGenerateStatsForEvent(event);
  expect(activity.getStat(Unit.type)?.getValue()).toBe(410);
  expect(isGeneratedStat(activity, Unit.type)).toBe(false);
  expect(event.getStat(Unit.type)?.getValue()).toBe(410);

  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
  const child = selected.getActivities()[0];
  child.removeStat(Unit.type);
  child.addStat(new Base(200));

  if (!(child instanceof Activity)) throw new Error('Expected native activity');
  child.recalculate();
  expect(child.getStat(Unit.type)?.getValue()).toBe(200 * 1.60934);
  child.removeStat(Base.type);
  expect(child.getStat(Unit.type)).toBeUndefined();
  EventUtilities.reGenerateStatsForEvent(selected);
  expect(selected.getStat(Unit.type)).toBeUndefined();
});

it.each([
  [DataEffortPaceAvg, DataEffortPaceAvgMinutesPerMile],
  [DataEffortPaceMin, DataEffortPaceMinMinutesPerMile],
  [DataEffortPaceMax, DataEffortPaceMaxMinutesPerMile]
] as const)('withdraws an event-owned effort parent immediately and preserves independent units for %s', (Base, Unit) => {
  const activity = leg(0);
  activity.recalculate();
  const event = eventFor([activity]);
  event.addStat(new Base(200));
  EventUtilities.reGenerateStatsForEvent(event);
  const base = event.getStat(Base.type), unit = event.getStat(Unit.type);
  expect(isGeneratedStat(event, Unit.type)).toBe(true);
  expect(() => activity.editAndRecalculate(() => {
    event.removeStat(Base.type);
    expect(event.getStat(Unit.type)).toBeUndefined();
    throw new Error('abort');
  })).toThrow('abort');
  expect(event.getStat(Base.type)).toBe(base);
  expect(event.getStat(Unit.type)).toBe(unit);
  event.removeStat(Base.type);
  expect(event.getStat(Unit.type)).toBeUndefined();

  const detached = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
  expect(detached.getStat(Unit.type)).toBeUndefined();
  expect(activity.getStat(Base.type)).toBeUndefined();
  event.addStat(new Base(200));
  EventUtilities.reGenerateStatsForEvent(event);
  const independent = new Unit(200 * 1.60934);
  event.addStat(independent);
  event.removeStat(Base.type);
  expect(event.getStat(Unit.type)).toBe(independent);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(Unit.type)).toBe(independent);
});

it.each([
  [DataEffortPaceAvg, DataEffortPaceAvgMinutesPerMile],
  [DataEffortPaceMin, DataEffortPaceMinMinutesPerMile],
  [DataEffortPaceMax, DataEffortPaceMaxMinutesPerMile]
] as const)('derives only valid effort-pace units while preserving supplied parent values for %s', (Base, Unit) => {
  const activity = leg(0);
  const event = eventFor([activity]);

  for (const value of [Infinity, NaN, 0, -Infinity, 320]) {
    const supplied = new Base(value);
    activity.addStat(supplied);
    activity.recalculate();
    EventUtilities.reGenerateStatsForEvent(event);
    const expected = Number.isFinite(value) || value === Infinity ? value * 1.60934 : undefined;
    expect(activity.getStat(Base.type)).toBe(supplied);
    expect(activity.getStat(Unit.type)?.getValue()).toBe(expected);
    expect(event.getStat(Unit.type)?.getValue()).toBe(expected);
    const restored = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
    expect(restored.getActivities()[0].getStat(Base.type)?.getValue()).toBe(value);
    expect(restored.getActivities()[0].getStat(Unit.type)?.getValue()).toBe(expected);
  }

  const unit = new Unit(410);
  activity.addStat(unit);
  activity.addStat(new Base(NaN));
  activity.recalculate();
  expect(activity.getStat(Unit.type)).toBe(unit);
  expect(isGeneratedStat(activity, Unit.type)).toBe(false);
});

it('retains a complete positioned observation group after removing a repeat and reopens its last singleton', () => {
  const first = measured(0, [1, 3, 5]), second = measured(0, [1, 3, 5]), prefix = measured(0, [1, 3]);
  const original = eventFor([first, second, prefix]);
  const narrowed = EventImporterJSON.getEventFromJSON(original.toJSON(), selection);
  const children = narrowed.getActivities();

  narrowed.removeActivity(children[0]);
  EventUtilities.reGenerateStatsForEvent(narrowed);
  expect(narrowed.getStat(DataAirPowerAvg.type)?.getValue()).toBe(3);
  const reopened = EventImporterJSON.getEventFromJSON(narrowed.toJSON(), selection);

  EventUtilities.reGenerateStatsForEvent(reopened);
  expect(reopened.getStat(DataAirPowerAvg.type)?.getValue()).toBe(3);
  reopened.removeActivity(reopened.getActivities().find(activity => activity.getStat(DataAirPowerAvg.type)?.getValue() === 2)!);
  const singleton = EventImporterJSON.getEventFromJSON(reopened.toJSON(), selection);

  EventUtilities.reGenerateStatsForEvent(singleton);
  expect(singleton.getStat(DataAirPowerAvg.type)?.getValue()).toBe(3);
});

it('does not serialize an unbounded retained point group as a single contributor', () => {
  const first = measured(0, [1, 3]), second = measured(0, [1, 3]);
  const narrowed = EventImporterJSON.getEventFromJSON(eventFor([first, second]).toJSON(), selection);
  const old = narrowed.getActivities()[0];

  narrowed.removeActivity(old);
  const reopened = EventImporterJSON.getEventFromJSON(narrowed.toJSON(), selection);
  EventUtilities.reGenerateStatsForEvent(reopened);
  expect(reopened.getStat(DataAirPowerAvg.type)?.getValue()).toBe(2);

  narrowed.addActivity(old);
  EventUtilities.reGenerateStatsForEvent(narrowed);
  expect(narrowed.getStat(DataAirPowerAvg.type)?.getValue()).toBe(2);
});

it.each([
  ['Air Power', DataAirPowerAvg.type], ['EHPE', DataEHPEAvg.type]
])('reprojects independent observation counts after removing a complete repeat (%s)', (recording, family) => {
  const make = (id: number, times: readonly number[], values: readonly number[]) => {
    const activity = leg(0);
    activity.addStat(new DataEnergy(id));
    activity.addStream(Stream.fromSamples(recording, times.map((time, index) => ({ time, value: values[index] }))));
    activity.recalculate();

    return activity;
  };

  const first = make(1, [0, 2000], [0.1, 0.1]), second = make(2, [0, 2000], [0.1, 0.1]);
  const other = make(3, [1000, 3000], [0.1, 0.3]);
  const expected = eventFor([second, other]).getStat(family)?.getValue();
  const selected = EventImporterJSON.getEventFromJSON(eventFor([first, other, second]).toJSON(), selection);
  selected.removeActivity(selected.getActivities().find(child => child.getStat(DataEnergy.type)?.getValue() === 1)!);
  EventUtilities.reGenerateStatsForEvent(selected);
  expect(expected).toBe(0.6000000000000001 / 4);
  expect(selected.getStat(family)?.getValue()).toBe(expected);
  const wire = selected.toJSON();

  expect(wire.observationOverlaps?.find(proof => proof.family === family)?.result).toEqual({ numerator: 0.6000000000000001, denominator: 4 });
  const tampered = selected.toJSON(), proof = tampered.observationOverlaps?.find(item => item.family === family);

  if (!proof) throw new Error('Expected retained observation projection');
  proof.result = { numerator: 0.6, denominator: 4 };
  expect(() => EventImporterJSON.getEventFromJSON(tampered, selection)).toThrow('Invalid native observation overlap evidence');
  expect(selected.toJSON()).toEqual(wire);

  for (const candidate of [EventImporterJSON.getEventFromJSON(wire), EventImporterJSON.getEventFromJSON(wire, selection)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(family)?.getValue()).toBe(expected);
  }
});
