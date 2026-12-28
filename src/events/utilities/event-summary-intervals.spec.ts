import { Activity } from '../../activities/activity';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { ActivityTypes } from '../../activities/activity.types';
import { setRecordingTimeline } from '../../activities/activity-recording-timeline';
import { Creator } from '../../creators/creator';
import { getCalculationDiagnostics } from './activity-calculation-diagnostics';
import { DataStrokeRateAvg } from '../../data/data.stroke-rate-avg';
import { DataCadenceAvg } from '../../data/data.cadence-avg';
import { DataDistance } from '../../data/data.distance';
import { DataDuration } from '../../data/data.duration';
import { DataEnergy } from '../../data/data.energy';
import { DataEHPEAvg } from '../../data/data.ehpe-avg';
import { DataGradeAvg } from '../../data/data.grade-avg';
import { DataGradeAdjustedSpeedAvg } from '../../data/data.grade-adjusted-speed-avg';
import { DataHeartRateAvg } from '../../data/data.heart-rate-avg';
import { DataPaceAvg, DataPaceAvgMinutesPerMile } from '../../data/data.pace-avg';
import { DataSpeedAvg } from '../../data/data.speed-avg';
import { DataSwimPaceAvg, DataSwimPaceAvgMinutesPer100Yard } from '../../data/data.swim-pace-avg';
import { DataTemperatureAvg } from '../../data/data.temperature-avg';
import { DataAbsolutePressureAvg } from '../../data/data.absolute-pressure-avg';
import { DataTimerTime } from '../../data/data.timer-time';
import { DataVerticalSpeedAvg } from '../../data/data.vertical-speed-avg';
import { DataStartEvent } from '../../data/data.start-event';
import { DataStopEvent } from '../../data/data.stop-event';
import { addGeneratedStat } from '../../stats/generated-stat-ownership';
import { Stream } from '../../streams/stream';
import { isNativeStream } from '../../streams/stream-views';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { FileType } from '../adapters/file-type.enum';
import { Event } from '../event';
import { ActivityUtilities } from './activity.utilities';
import { EventUtilities } from './event.utilities';

const selection = new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } });
const fields = [DataSpeedAvg, DataGradeAdjustedSpeedAvg, DataGradeAvg, DataCadenceAvg];
const recordings = ['Speed', 'Grade Adjusted Speed', 'Grade', 'Cadence'];

function leg(start: number, duration: number, values: readonly number[], subdivision = false, window = duration, fraction = 0) {
  const activity = new Activity(new Date(start), new Date(start + window), ActivityTypes.Running, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));

  if (fraction) setRecordingTimeline(activity, { start: 0, end: window, originFractionMs: fraction });
  activity.addStat(new DataTimerTime(window / 1000));
  activity.addStat(new DataDuration(window / 1000));

  for (let index = 0; index < recordings.length; index++) {
    const period = subdivision ? duration / 2 : duration;
    const samples = Array.from({ length: subdivision ? 2 : 1 }, (_, step) => ({ time: step * period, value: values[index], evidence: { interval: { direction: 'starting' as const, durationMs: period } } }));
    activity.addStream(Stream.fromSamples(recordings[index], samples));
  }

  activity.recalculate();

  return activity;
}

function eventFor(activities: Activity[]) {
  const event = new Event('Synthetic', new Date(0), new Date(20000), FileType.FIT);
  event.addActivities(activities);
  EventUtilities.reGenerateStatsForEvent(event);

  return event;
}

it.each([false, true])('uses original environmental pair endpoints even when pair means agree (conflict %s)', conflict => {
  const temperatureLeg = (start: number, readings: number[]) => {
    const activity = new Activity(new Date(start), new Date(start + 2000), ActivityTypes.Cycling, new Creator('Synthetic'));
    activity.addStat(new DataTimerTime(2));
    activity.addStat(new DataDuration(2));
    activity.addStream(Stream.fromSamples('Temperature', readings.map((value, index) => ({ time: index * 1000, value }))));
    activity.recalculate();

    return activity;
  };

  const first = temperatureLeg(0, [10, 20, 30]);
  const second = temperatureLeg(1000, conflict ? [30, 20, 50] : [20, 30, 40]);
  const third = temperatureLeg(4000, [-10, -10, -10]);
  const expected = conflict ? undefined : 11;

  for (const order of [[first, second, third], [third, second, first]]) {
    const event = eventFor(order), selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);

    for (const candidate of [event, selected, EventImporterJSON.getEventFromJSON(selected.toJSON(), selection)]) {
      EventUtilities.reGenerateStatsForEvent(candidate);
      expect(candidate.getActivities().map(activity => activity.getStat(DataTemperatureAvg.type)?.getValue())).toEqual([20, 30, -10]);
      expect(candidate.getStat(DataTemperatureAvg.type)?.getValue()).toBe(expected);
      expect(ActivityUtilities.getSummaryStatsForActivities(candidate.getActivities()).find(stat => stat.getType() === DataTemperatureAvg.type)?.getValue()).toBe(expected);
    }

    selected.removeActivity(selected.getActivities()[1]);
    EventUtilities.reGenerateStatsForEvent(selected);
    expect(selected.getStat(DataTemperatureAvg.type)?.getValue()).toBe(5);
  }
});

it.each([false, true])('reconciles point-only environmental support before selection (conflict %s)', conflict => {
  const point = (time: number, value: number) => {
    const activity = new Activity(new Date(0), new Date(2000), ActivityTypes.Cycling, new Creator('Synthetic'));
    activity.addStat(new DataTimerTime(2));
    activity.addStat(new DataDuration(2));
    activity.addStream(Stream.fromSamples('Temperature', [{ time, value }]));
    activity.recalculate();

    return activity;
  };

  const event = eventFor([point(500, 10), point(500, conflict ? 12 : 10), point(1500, -5)]);
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);

  for (const candidate of [event, selected, EventImporterJSON.getEventFromJSON(selected.toJSON(), selection)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataTemperatureAvg.type)?.getValue()).toBe(conflict ? undefined : 2.5);
  }
});

it('retains the guarded environmental pair weight with a separate contribution', () => {
  const temperatureLeg = (offset: number, readings: number[]) => {
    const activity = new Activity(new Date(offset), new Date(offset + 11000), ActivityTypes.Cycling, new Creator('Synthetic'));
    activity.addStat(new DataTimerTime(11));
    activity.addStat(new DataDuration(11));
    activity.addStream(Stream.fromSamples('Temperature', [0, 2000, 4000, 7000, 9000, 11000].map((time, index) => ({ time, value: readings[index] }))));
    activity.recalculate();

    return activity;
  };

  const first = temperatureLeg(0, [1, 2, 7, -4, 10, 5]);
  const second = temperatureLeg(0, [1, 2, 7, -4, 10, 5]);
  const disjoint = temperatureLeg(12000, [100, 100, 100, 100, 100, 100]);
  const event = eventFor([first, second, disjoint]);
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);

  // The three-second gap carries two seconds of guarded weight, giving
  // ten effective seconds per original series and a 3.6 degree mean.
  expect(first.getStat(DataTemperatureAvg.type)?.getValue()).toBe(3.6);

  for (const candidate of [event, selected, EventImporterJSON.getEventFromJSON(selected.toJSON(), selection)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataTemperatureAvg.type)?.getValue()).toBe(51.8);
  }
});

it('reopens exact guarded environmental weights without re-expanding the rounded scale', () => {
  const temperatureLeg = () => {
    const activity = new Activity(new Date(0), new Date(1536), ActivityTypes.Cycling, new Creator('Synthetic'));
    activity.addStat(new DataTimerTime(1.536));
    activity.addStat(new DataDuration(1.536));
    activity.addStream(Stream.fromSamples('Temperature', [{ time: 0, value: 0 }, { time: 1536, value: 0 }]));
    activity.addStream(Stream.fromSamples('Absolute Pressure', [{ time: 0, value: 100 }, { time: 1536, value: 100 }]));
    activity.recalculate();

    return activity;
  };

  const event = eventFor([temperatureLeg(), temperatureLeg()]);
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
  const saved = selected.toJSON();

  for (const Field of [DataTemperatureAvg, DataAbsolutePressureAvg]) {
    const proof = saved.observationOverlaps?.find(item => item.family === Field.type);

    expect(proof?.result?.denominator).toBe(1000);
    expect(proof?.result?.exact?.divisor).toBeUndefined();
  }

  const reopened = EventImporterJSON.getEventFromJSON(saved, selection);
  EventUtilities.reGenerateStatsForEvent(reopened);
  expect(reopened.getStat(DataTemperatureAvg.type)?.getValue()).toBe(0);
  expect(reopened.getStat(DataAbsolutePressureAvg.type)?.getValue()).toBe(100);
});

function heartLeg(start: number, times: number[], values: number[]) {
  const end = times[times.length - 1];
  const activity = new Activity(new Date(start), new Date(start + end), ActivityTypes.Cycling, new Creator('Synthetic'));
  activity.addStat(new DataTimerTime(end / 1000));
  activity.addStat(new DataDuration(end / 1000));
  activity.addStream(Stream.fromSamples('Heart Rate', times.map((time, index) => ({ time, value: values[index] }))));
  activity.recalculate();

  return activity;
}

it.each([false, true])('distinguishes agreeing raw HR pairs from equal midpoints (conflict %s)', conflict => {
  const first = heartLeg(0, [0, 1000, 2000, 3000, 4000], [100, 110, 120, 130, 140]);
  const second = heartLeg(2000, [0, 1000, 2000, 3000, 4000], conflict ? [140, 110, 160, 100, 110] : [120, 130, 140, 110, 110]);
  const third = heartLeg(8000, [0, 1000, 2000], [200, 200, 200]);
  const expected = conflict ? undefined : 139;
  const event = eventFor([third, second, first]), selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);

  for (const candidate of [event, selected, EventImporterJSON.getEventFromJSON(selected.toJSON(), selection)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getActivities().map(activity => activity.getStat(DataHeartRateAvg.type)?.getValue())).toEqual([120, 124, 200]);
    expect(candidate.getStat(DataHeartRateAvg.type)?.getValue()).toBe(expected);
    expect(ActivityUtilities.getSummaryStatsForActivities(candidate.getActivities()).find(stat => stat.getType() === DataHeartRateAvg.type)?.getValue()).toBe(expected);
  }
});

it.each([false, true])('reconciles point-only HR after eligible interval fallback (conflict %s)', conflict => {
  const point = (time: number, value: number) => {
    const activity = new Activity(new Date(0), new Date(2000), ActivityTypes.Cycling, new Creator('Synthetic'));
    activity.addStat(new DataTimerTime(2));
    activity.addStat(new DataDuration(2));
    activity.addStream(Stream.fromSamples('Heart Rate', [{ time, value }]));
    activity.recalculate();

    return activity;
  };

  const event = eventFor([point(500, 120), point(500, conflict ? 140 : 120), point(1500, 200)]);
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);

  for (const candidate of [event, selected, EventImporterJSON.getEventFromJSON(selected.toJSON(), selection)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataHeartRateAvg.type)?.getValue()).toBe(conflict ? undefined : 160);
  }
});

it('keeps actual HR support gaps between stopped and resumed recording intervals', () => {
  const paused = () => {
    const activity = new Activity(new Date(0), new Date(8000), ActivityTypes.Cycling, new Creator('Synthetic'));
    activity.addStat(new DataTimerTime(4));
    activity.addStat(new DataDuration(8));
    activity.setAllEvents([new DataStopEvent(2), new DataStartEvent(6)]);
    activity.addStream(Stream.fromSamples('Heart Rate', [0, 1000, 2000, 6000, 7000, 8000].map(time => ({ time, value: 120 }))));
    activity.recalculate();

    return activity;
  };

  const event = eventFor([paused(), paused(), heartLeg(2000, [0, 1000, 2000, 3000, 4000], [200, 200, 200, 200, 200])]);
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);

  for (const candidate of [event, selected, EventImporterJSON.getEventFromJSON(selected.toJSON(), selection)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataHeartRateAvg.type)?.getValue()).toBe(160);
  }
});

it.each([[9999, 128], [10000, 128], [10001, 127]] as const)('combines exact proportional HR support at offset %s before rounding', (offset, expected) => {
  const first = heartLeg(0, [0, 2000, 4000, 6000, 8000, 11000], [120, 120, 120, 120, 120, 120]);
  const second = heartLeg(offset, [0, 3000, 5000, 7000, 9000, 11000], [120, 120, 120, 120, 120, 120]);
  const disjoint = heartLeg(24000, [0, 1000, 2000], [200, 200, 200]);
  const event = eventFor([second, disjoint, first]), selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
  const saved = selected.toJSON();
  const proof = saved.observationOverlaps?.find(item => item.family === DataHeartRateAvg.type && item.members.length === 2);

  expect(proof?.result).toBeDefined();
  expect(proof?.result?.exact?.divisor).toBe(offset === 10001 ? undefined : '3');

  for (const candidate of [event, selected, EventImporterJSON.getEventFromJSON(saved, selection)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataHeartRateAvg.type)?.getValue()).toBe(expected);
    expect(ActivityUtilities.getSummaryStatsForActivities(candidate.getActivities()).find(stat => stat.getType() === DataHeartRateAvg.type)?.getValue()).toBe(expected);
  }

  selected.removeActivity(selected.getActivities()[2]);
  EventUtilities.reGenerateStatsForEvent(selected);
  expect(selected.getStat(DataHeartRateAvg.type)?.getValue()).toBe(120);
  const restored = EventImporterJSON.getEventFromJSON(selected.toJSON(), selection);
  restored.addActivity(disjoint);
  EventUtilities.reGenerateStatsForEvent(restored);
  expect(restored.getStat(DataHeartRateAvg.type)?.getValue()).toBe(expected);

  if (offset !== 10001) {
    if (!proof?.result?.exact) throw new Error('Expected exact proportional support');
    proof.result.exact.divisor = '3'.repeat(961);
    expect(() => EventImporterJSON.getEventFromJSON(saved)).toThrow('Invalid native exact aggregation terms');
  }
});

it.each([false, true])('shares equivalent eligible forward intervals and isolates conflicts (conflicting speed %s)', conflict => {
  const first = leg(0, 4000, [2, 4, -4, 80], false, 12000);
  const second = leg(2000, 4000, [conflict ? 3 : 2, 4, -4, 80], true, 12000);
  const third = leg(6000, 2000, [6, 8, 8, 104], false, 12000);
  const event = eventFor([third, second, first]);
  const childValues = event.getActivities().map(activity => fields.map(Field => activity.getStat(Field.type)?.getValue()));
  const partial = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
  const expected = [conflict ? undefined : 3, 5, -1, 86];
  expect(partial.toJSON().observationOverlaps?.some(proof => proof.family === DataPaceAvg.type)).toBe(false);

  for (const candidate of [event, partial, EventImporterJSON.getEventFromJSON(partial.toJSON(), selection)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(fields.map(Field => candidate.getStat(Field.type)?.getValue())).toEqual(expected);
    expect(candidate.getStat(DataPaceAvg.type)?.getValue()).toBe(conflict ? undefined : 1000 / 3);
    expect(candidate.getActivities().map(activity => fields.map(Field => activity.getStat(Field.type)?.getValue()))).toEqual(childValues);
    const array = ActivityUtilities.getSummaryStatsForActivities(candidate.getActivities());
    expect(fields.map(Field => array.find(stat => stat.getType() === Field.type)?.getValue())).toEqual(expected);
  }

  const detached = partial.getActivities()[2];
  partial.removeActivity(detached);
  EventUtilities.reGenerateStatsForEvent(partial);
  expect(fields.map(Field => partial.getStat(Field.type)?.getValue())).toEqual([conflict ? undefined : 2, 4, -4, 80]);
  partial.addActivity(detached);
  EventUtilities.reGenerateStatsForEvent(partial);
  expect(fields.map(Field => partial.getStat(Field.type)?.getValue())).toEqual(expected);

  const saved = partial.toJSON();
  const proof = saved.observationOverlaps?.find(item => item.family === DataGradeAvg.type && item.members.length === 2);

  if (!proof?.result) throw new Error('Expected retained interval proof');
  proof.result.numerator += 1;
  expect(() => EventImporterJSON.getEventFromJSON(saved)).toThrow('Invalid native observation overlap evidence');
});

it('retains the sport-specific speed integral when a general speed conflict involves another sport', () => {
  const first = leg(0, 4000, [2, 4, -4, 80]);
  const second = leg(2000, 4000, [2, 4, -4, 80]);
  const swimmer = new Activity(new Date(1000), new Date(5000), ActivityTypes.Swimming, new Creator('Synthetic'));
  swimmer.addStat(new DataTimerTime(4));
  swimmer.addStream(Stream.fromSamples('Speed', [{ time: 0, value: 1, evidence: { interval: { direction: 'starting', durationMs: 4000 } } }]));
  swimmer.recalculate();
  const event = eventFor([second, swimmer, first]);
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);

  for (const candidate of [event, selected, EventImporterJSON.getEventFromJSON(selected.toJSON(), selection)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataSpeedAvg.type)).toBeUndefined();
    expect(candidate.getStat(DataPaceAvg.type)?.getValue()).toBe(500);
    expect(candidate.getStat(DataSwimPaceAvg.type)?.getValue()).toBe(100);
  }

  const detached = selected.getActivities().find(activity => activity.type === ActivityTypes.Swimming)!;
  selected.removeActivity(detached);
  EventUtilities.reGenerateStatsForEvent(selected);
  expect(selected.getStat(DataSpeedAvg.type)?.getValue()).toBe(2);
  const reopened = EventImporterJSON.getEventFromJSON(selected.toJSON(), selection);
  EventUtilities.reGenerateStatsForEvent(reopened);
  expect(reopened.getStat(DataSpeedAvg.type)?.getValue()).toBe(2);
  expect(reopened.getStat(DataPaceAvg.type)?.getValue()).toBe(500);
  selected.addActivity(detached);
  EventUtilities.reGenerateStatsForEvent(selected);
  expect(selected.getStat(DataSpeedAvg.type)).toBeUndefined();
  expect(selected.getStat(DataPaceAvg.type)?.getValue()).toBe(500);
});

it('retains compatible speed and sport-specific pace across related proof membership changes', () => {
  const runners = [leg(0, 4000, [4, 4, 0, 80]), leg(0, 4000, [4, 4, 0, 80])];

  const swimmers = Array.from({ length: 2 }, () => {
    const activity = new Activity(new Date(0), new Date(4000), ActivityTypes.Swimming, new Creator('Synthetic'));
    activity.addStat(new DataTimerTime(4));
    activity.addStream(Stream.fromSamples('Speed', [{ time: 0, value: 4, evidence: { interval: { direction: 'starting', durationMs: 4000 } } }]));
    activity.recalculate();

    return activity;
  });

  const event = eventFor([...runners, ...swimmers]);
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);

  const checkMeans = (candidate: ReturnType<typeof EventImporterJSON.getEventFromJSON>) => {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect([DataSpeedAvg, DataPaceAvg, DataSwimPaceAvg].map(Field => candidate.getStat(Field.type)?.getValue())).toEqual([4, 250, 25]);
  };

  checkMeans(event);
  checkMeans(selected);
  checkMeans(EventImporterJSON.getEventFromJSON(selected.toJSON(), selection));

  for (const sport of [ActivityTypes.Running, ActivityTypes.Swimming]) {
    const detached = selected.getActivities().find(activity => activity.type === sport)!;
    selected.removeActivity(detached);
    checkMeans(selected);
    checkMeans(EventImporterJSON.getEventFromJSON(selected.toJSON(), selection));
    selected.addActivity(detached);
    checkMeans(selected);
  }
});

it.each([
  { sensor: 'Speed', stat: DataSpeedAvg, sport: ActivityTypes.Running, paired: false, value: 4, extra: 10, mean: 5 },
  { sensor: 'Grade', stat: DataGradeAvg, sport: ActivityTypes.Running, paired: false, value: 4, extra: 10, mean: 5 },
  { sensor: 'Cadence', stat: DataCadenceAvg, sport: ActivityTypes.Running, paired: false, value: 80, extra: 92, mean: 82 },
  { sensor: 'Stroke Rate', stat: DataStrokeRateAvg, sport: ActivityTypes.Swimming, paired: false, value: 32, extra: 44, mean: 34 },
  { sensor: 'Temperature', stat: DataTemperatureAvg, sport: ActivityTypes.Running, paired: false, value: 4, extra: 10, mean: 5 },
  { sensor: 'Temperature', stat: DataTemperatureAvg, sport: ActivityTypes.Running, paired: true, value: 4, extra: 10, mean: 5 },
  { sensor: 'Heart Rate', stat: DataHeartRateAvg, sport: ActivityTypes.Running, paired: true, value: 120, extra: 150, mean: 125 }
])('retains the complete equivalent $sensor effort across subdivisions and removal (paired $paired)', ({ sensor, stat, sport, paired, value, extra, mean }) => {
  const make = (start: number, duration: number, interval: number, reading: number, id: number) => {
    const activity = new Activity(new Date(start), new Date(start + duration), sport, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));
    const count = duration / interval;
    activity.addStat(new DataTimerTime(duration / 1000));
    activity.addStat(new DataEnergy(id));
    activity.addStream(Stream.fromSamples(sensor, Array.from({ length: count + Number(paired) }, (_, index) => ({ time: index * interval, value: reading,
      ...(!paired && { evidence: { interval: { direction: 'starting' as const, durationMs: interval } } }) }))));
    activity.recalculate();

    return activity;
  };

  for (const removed of [1, 2]) for (const reverse of [false, true]) {
    const legs = [make(0, 4000, 1000, value, 1), make(0, 4000, 500, value, 2), make(1000, 4000, 1000, value, 3), make(10000, 1000, 1000, extra, 4)];
    const event = eventFor(reverse ? legs.reverse() : legs);
    const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);

    const check = (candidate: ReturnType<typeof EventImporterJSON.getEventFromJSON>) => {
      const field = getCalculationDiagnostics(candidate, { aggregation: true }).aggregation?.fields.find(item => item.field === stat.type);

      expect(field?.calculatedValue).toBe(mean);
      EventUtilities.reGenerateStatsForEvent(candidate);
      expect(candidate.getStat(stat.type)?.getValue()).toBe(mean);
    };

    check(event);
    check(selected);
    const detached = selected.getActivities().find(activity => activity.getStat(DataEnergy.type)?.getValue() === removed)!;
    selected.removeActivity(detached);
    check(selected);
    check(EventImporterJSON.getEventFromJSON(selected.toJSON(), selection));
    selected.addActivity(detached);
    check(selected);
    check(EventImporterJSON.getEventFromJSON(selected.toJSON(), selection));
  }
});

it('keeps a genuine adjacent recording break distinct in a complete interval fingerprint', () => {
  const make = (broken: boolean) => {
    const activity = new Activity(new Date(0), new Date(4000), ActivityTypes.Running, new Creator('Synthetic'));
    activity.addStat(new DataTimerTime(4));
    activity.addStream(Stream.fromSamples('Speed', [0, 2000].map((time, index) => ({ time, value: 4, evidence: { interval: { direction: 'starting', durationMs: 2000 },
      ...(broken && index === 1 && { discontinuityBefore: true }) } }))));
    activity.recalculate();

    return activity;
  };

  const event = eventFor([make(false), make(true)]);
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
  const proof = selected.toJSON().observationOverlaps?.find(item => item.family === DataSpeedAvg.type);

  expect(proof?.members).toHaveLength(2);
  expect(proof?.members[0].fingerprint).not.toBe(proof?.members[1].fingerprint);
  expect(selected.getStat(DataSpeedAvg.type)?.getValue()).toBe(4);
});

it('keeps independently reported means without inventing their positions', () => {
  const first = leg(0, 4000, [2, 4, -4, 80]);
  const second = leg(2000, 4000, [2, 4, -4, 80]);
  second.addStat(new DataSpeedAvg(2));
  const event = eventFor([first, second]);

  expect(event.getStat(DataSpeedAvg.type)).toBeUndefined();
  expect(event.getStat(DataPaceAvg.type)).toBeUndefined();
  expect(event.getStat(DataCadenceAvg.type)?.getValue()).toBe(80);
  event.addStat(new DataSpeedAvg(0));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataSpeedAvg.type)?.getValue()).toBe(0);
  expect(second.getStat(DataSpeedAvg.type)?.getValue()).toBe(2);
});

it.each([
  { timer: 5, generated: false, speed: 4, energy: 20 },
  { timer: 10, generated: false, speed: undefined, energy: undefined },
  { timer: 10, generated: true, speed: 50 / 15, energy: 20 }
])('uses the same reported support for totals and means with timer $timer (generated $generated)', ({ timer, generated, speed, energy }) => {
  const first = new Activity(new Date(0), new Date(10000), ActivityTypes.Cycling, new Creator('Synthetic'));
  first.setAllEvents([new DataStopEvent(5)]);
  first.addStat(new DataDuration(10));

  if (generated) addGeneratedStat(first, new DataTimerTime(timer));
  else first.addStat(new DataTimerTime(timer));
  first.addStat(new DataSpeedAvg(2));
  first.addStat(new DataEnergy(10));
  const second = new Activity(new Date(5000), new Date(10000), ActivityTypes.Cycling, new Creator('Synthetic'));
  second.addStat(new DataDuration(5));
  second.addStat(new DataTimerTime(5));
  second.addStat(new DataSpeedAvg(6));
  second.addStat(new DataEnergy(10));

  for (const order of [[first, second], [second, first]]) {
    const event = eventFor(order), selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);

    for (const candidate of [event, selected, EventImporterJSON.getEventFromJSON(selected.toJSON(), selection)]) {
      EventUtilities.reGenerateStatsForEvent(candidate);
      expect(candidate.getStat(DataSpeedAvg.type)?.getValue()).toBe(speed);
      expect(candidate.getStat(DataEnergy.type)?.getValue()).toBe(energy);
      expect(candidate.getActivities().map(activity => activity.getStat(DataSpeedAvg.type)?.getValue())).toEqual([2, 6]);
    }
  }
});

it('retains actual native mean support when an unrelated reported timer conflicts with a stop', () => {
  const first = new Activity(new Date(0), new Date(10000), ActivityTypes.Cycling, new Creator('Synthetic'));
  first.setAllEvents([new DataStopEvent(5)]);
  first.addStat(new DataDuration(10));
  first.addStat(new DataTimerTime(10));
  first.addStream(Stream.fromSamples('Speed', [{ time: 0, value: 2, evidence: { interval: { direction: 'starting', durationMs: 5000 } } }]));
  first.recalculate();
  const second = new Activity(new Date(5000), new Date(10000), ActivityTypes.Cycling, new Creator('Synthetic'));
  second.addStat(new DataDuration(5));
  second.addStat(new DataTimerTime(5));
  second.addStat(new DataSpeedAvg(6));
  const event = eventFor([first, second]), selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);

  for (const candidate of [event, selected, EventImporterJSON.getEventFromJSON(selected.toJSON(), selection)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataSpeedAvg.type)?.getValue()).toBe(4);
  }
});

it.each([false, true])('keeps possible earlier and current reported windows through a held Date edit (extend %s)', extend => {
  for (const location of [undefined, 0, 4000]) {
    const first = new Activity(new Date(0), new Date(extend ? 5000 : 10000), ActivityTypes.Cycling, new Creator('Synthetic'));
    first.addStat(new DataTimerTime(5));
    first.addStat(new DataDuration(extend ? 5 : 10));
    first.addStat(new DataSpeedAvg(2));
    first.addStat(new DataEnergy(10));
    first.recalculate();
    const second = new Activity(new Date(8000), new Date(18000), ActivityTypes.Cycling, new Creator('Synthetic'));
    second.addStat(new DataTimerTime(5));
    second.addStat(new DataDuration(10));
    second.addStat(new DataEnergy(10));

    if (location === undefined) second.addStat(new DataSpeedAvg(6));
    else second.addStream(Stream.fromSamples('Speed', [{ time: location, value: 6, evidence: { interval: { direction: 'starting', durationMs: 2000 } } }]));
    second.recalculate();
    const event = eventFor([second, first]);
    first.endDate.setTime(extend ? 10000 : 5000);
    const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
    const expected = location === 4000 ? 22 / 7 : undefined;
    const applied = extend && location !== 4000 ? undefined : location === undefined ? 4 : 22 / 7;

    for (const candidate of [event, selected, EventImporterJSON.getEventFromJSON(selected.toJSON(), selection)]) {
      EventUtilities.reGenerateStatsForEvent(candidate);
      expect(candidate.getStat(DataSpeedAvg.type)?.getValue()).toBe(expected);
      expect(candidate.getStat(DataEnergy.type)).toBeUndefined();
      candidate.getActivities()[0].recalculate!();
      EventUtilities.reGenerateStatsForEvent(candidate);
      expect(candidate.getStat(DataSpeedAvg.type)?.getValue()).toBe(applied);
      expect(candidate.getStat(DataEnergy.type)?.getValue()).toBe(extend ? undefined : 20);
    }
  }
});

it.each([0, 2000, 4000])('retains individual reported forward means and withholds only uncertain overlap (%s ms)', offset => {
  const types = [...fields, DataVerticalSpeedAvg], left = [2, 4, -4, 80, 0.4], right = [4, 8, 8, 104, 0.8];

  const make = (start: number, values: readonly number[]) => {
    const activity = new Activity(new Date(start), new Date(start + 4000), ActivityTypes.Running, new Creator('Synthetic'));
    activity.addStat(new DataTimerTime(4));
    activity.addStat(new DataDuration(4));
    types.forEach((Field, index) => activity.addStat(new Field(values[index])));

    return activity;
  };

  for (const equal of [false, true]) {
    const first = make(0, left), second = make(offset, equal ? left : right);

    for (const order of [[first, second], [second, first]]) {
      const event = eventFor(order);
      const expected = offset === 4000 ? equal ? left : [3, 6, 2, 92, 0.6] : undefined;
      const original = event.getActivities().map(activity => activity.toJSON());

      for (const copy of [event, EventImporterJSON.getEventFromJSON(event.toJSON()), EventImporterJSON.getEventFromJSON(event.toJSON(), selection)]) {
        EventUtilities.reGenerateStatsForEvent(copy);
        types.forEach((Field, index) => {
          const actual = copy.getStat<number>(Field.type)?.getValue();

          if (expected) expect(actual).toBeCloseTo(expected[index], 10);
          else expect(actual).toBeUndefined();
        });
        copy.addStat(new DataGradeAvg(0));
        EventUtilities.reGenerateStatsForEvent(copy);
        expect(copy.getStat(DataGradeAvg.type)?.getValue()).toBe(0);
      }

      expect(event.getActivities().map(activity => activity.toJSON())).toEqual(original);
    }
  }
});

it('retains additive reported means on distinct explicitly located active sections', () => {
  const first = new Activity(new Date(0), new Date(8000), ActivityTypes.Running, new Creator('Synthetic'));
  const second = new Activity(new Date(0), new Date(8000), ActivityTypes.Running, new Creator('Synthetic'));
  first.setAllEvents([new DataStopEvent(4)]);
  second.setAllEvents([new DataStopEvent(0), new DataStartEvent(4)]);
  first.addStat(new DataSpeedAvg(2));
  second.addStat(new DataSpeedAvg(4));

  for (const child of [first, second]) {
    child.addStat(new DataTimerTime(4));
    child.addStat(new DataDuration(4));
  }

  const event = eventFor([first, second]);

  for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON(), selection)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataSpeedAvg.type)?.getValue()).toBe(3);
    expect(candidate.getStat(DataPaceAvg.type)?.getValue()).toBe(1000 / 3);
  }
});

it.each([0, 0.000001, 0.000002])('distinguishes touching and one-nanosecond overlap on a fractional origin (%s)', fraction => {
  const origin = Date.UTC(2026, 1, 1), first = leg(origin, 4000, [2, 4, -4, 80], false, 4000, 0.000001);
  const second = leg(origin + 4000, 4000, [4, 4, -4, 80], false, 4000, fraction);
  const event = eventFor([first, second]);
  const expected = fraction === 0 ? undefined : 3;

  for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON(), selection)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataSpeedAvg.type)?.getValue()).toBe(expected);
    expect(candidate.getStat(DataGradeAdjustedSpeedAvg.type)?.getValue()).toBe(4);
    expect(candidate.getStat(DataCadenceAvg.type)?.getValue()).toBe(80);
  }
});

function locatedSpeed(start: number, duration: number, sport: ActivityTypes, value: number, reported = false, fraction = 0) {
  const activity = new Activity(new Date(start), new Date(start + duration), sport, new Creator('Synthetic'));

  if (fraction) setRecordingTimeline(activity, { start: 0, end: duration, originFractionMs: fraction });
  activity.addStat(new DataTimerTime(duration / 1000));
  activity.addStat(new DataDuration(duration / 1000));

  if (reported) activity.addStat(new DataSpeedAvg(value));
  else activity.addStream(Stream.fromSamples('Speed', [{ time: 0, value, evidence: { interval: { direction: 'starting', durationMs: duration } } }]));
  activity.recalculate();

  return activity;
}

it.each([12000, 14000])('retains a measured internal gap through a reported Date edit ending at %s ms', end => {
  const measured = new Activity(new Date(0), new Date(15000), ActivityTypes.Running, new Creator('Synthetic'));
  measured.addStat(new DataTimerTime(15));
  measured.addStat(new DataDuration(15));
  measured.addStream(Stream.fromSamples('Speed', [0, 13000].map(time => ({ time, value: 6, evidence: { interval: { direction: 'starting' as const, durationMs: 2000 } } }))));
  measured.recalculate();
  const reported = locatedSpeed(5000, 5000, ActivityTypes.Running, 2, true);
  const event = eventFor([measured, reported]);
  reported.endDate.setTime(end);
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
  const expected = end > 13000 ? undefined : 34 / 9;

  for (const candidate of [event, selected, EventImporterJSON.getEventFromJSON(selected.toJSON(), selection)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataSpeedAvg.type)?.getValue()).toBe(expected);
    expect(ActivityUtilities.getSummaryStatsForActivities(candidate.getActivities()).find(stat => stat.getType() === DataSpeedAvg.type)?.getValue()).toBe(expected);
    candidate.getActivities()[1].recalculate!();
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataSpeedAvg.type)?.getValue()).toBe(expected);
  }
});

it('does not open native measurements in the skipped range of a held Date jump', () => {
  const measured = Array.from({ length: 20 }, (_, index) => locatedSpeed(30000 + index * 10000, 5000, ActivityTypes.Running, 6));
  const reported = locatedSpeed(0, 5000, ActivityTypes.Running, 2, true);
  const event = eventFor([reported, ...measured]);
  reported.startDate.setTime(240000);
  reported.endDate.setTime(247000);

  const reads = measured.map(activity => {
    const stream = activity.getStream('Speed');

    if (!isNativeStream(stream)) throw new Error('Expected native speed');

    return jest.spyOn(stream, 'getSamples');
  });

  const expected = 122 / 21;

  expect(ActivityUtilities.getSummaryStatsForActivities(event.getActivities()).find(stat => stat.getType() === DataSpeedAvg.type)?.getValue()).toBeCloseTo(expected, 14);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataSpeedAvg.type)?.getValue()).toBeCloseTo(expected, 14);

  for (const read of reads) expect(read).not.toHaveBeenCalled();
});

it.each([false, true])('uses an attached original when a measured peer retains only its internal gaps (conflict %s)', conflict => {
  const sparse = (starts: readonly number[], value: number) => {
    const activity = new Activity(new Date(0), new Date(10000), ActivityTypes.Running, new Creator('Synthetic'));
    activity.addStat(new DataTimerTime(10));
    activity.addStat(new DataDuration(10));
    activity.addStream(Stream.fromSamples('Speed', starts.map(time => ({ time, value, evidence: { interval: { direction: 'starting' as const, durationMs: 1000 } } }))));
    activity.recalculate();

    return activity;
  };

  const other = conflict ? [2000, 4000] : [2000, 6000];
  const event = eventFor([sparse([0, 4000, 8000], 2), sparse(other, 6)]);
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
  selected.removeActivity(selected.getActivities()[1]);
  selected.addActivity(sparse(other, 6));
  const expected = conflict ? undefined : 3.6;

  for (const candidate of [selected, EventImporterJSON.getEventFromJSON(selected.toJSON()), EventImporterJSON.getEventFromJSON(selected.toJSON(), selection)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataSpeedAvg.type)?.getValue()).toBe(expected);
    expect(candidate.getStat(DataPaceAvg.type)?.getValue()).toBe(expected === undefined ? undefined : 1000 / expected);
    expect(ActivityUtilities.getSummaryStatsForActivities(candidate.getActivities()).find(stat => stat.getType() === DataSpeedAvg.type)?.getValue()).toBe(expected);
  }
});

it.each([2000, 3000, 4000, 1999])('retains the actual pause gap after selection with a middle leg at %s ms', start => {
  const stopped = () => {
    const activity = locatedSpeed(0, 8000, ActivityTypes.Running, 2);
    activity.setAllEvents([new DataStopEvent(2), new DataStartEvent(6)]);
    activity.addStat(new DataTimerTime(4));
    activity.addStat(new DataDuration(4));
    activity.recalculate();

    return activity;
  };

  const expected = start === 1999 ? undefined : 3;

  for (const reported of [false, true]) {
    for (const before of [false, true]) {
      const middle = locatedSpeed(start, 2000, ActivityTypes.Running, 5, reported, start === 1999 ? 0.999999 : 0);
      const event = eventFor(before ? [stopped(), middle, stopped()] : [stopped(), stopped()]);
      const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);

      if (!before) selected.addActivity(middle);

      for (const candidate of [selected, EventImporterJSON.getEventFromJSON(selected.toJSON()), EventImporterJSON.getEventFromJSON(selected.toJSON(), selection)]) {
        const originals = candidate.getActivities().map(activity => activity.toJSON());
        EventUtilities.reGenerateStatsForEvent(candidate);
        expect(candidate.getStat(DataSpeedAvg.type)?.getValue()).toBe(expected);
        expect(candidate.getStat(DataPaceAvg.type)?.getValue()).toBe(expected === undefined ? undefined : 1000 / expected);
        expect(ActivityUtilities.getSummaryStatsForActivities(candidate.getActivities()).find(stat => stat.getType() === DataSpeedAvg.type)?.getValue()).toBe(expected);
        expect(candidate.getActivities().map(activity => activity.toJSON())).toEqual(originals);
      }
    }
  }
});

it.each([ActivityTypes.Running, ActivityTypes.Swimming])('writes one equivalent remaining horizontal-speed association for %s', sport => {
  for (const removeFirst of [true, false]) {
    const activities = [locatedSpeed(0, 4000, ActivityTypes.Running, 2), locatedSpeed(1000, 4000, ActivityTypes.Swimming, 1),
      locatedSpeed(2000, 4000, ActivityTypes.Running, 2), locatedSpeed(3000, 4000, ActivityTypes.Swimming, 1)];

    const selected = EventImporterJSON.getEventFromJSON(eventFor(activities).toJSON(), selection);
    const matches = selected.getActivities().filter(activity => activity.type === sport);
    selected.removeActivity(matches[removeFirst ? 0 : 1]);
    EventUtilities.reGenerateStatsForEvent(selected);
    const saved = selected.toJSON(), remaining = selected.getActivities().findIndex(activity => activity.type === sport);
    const scopes = [DataSpeedAvg.type, DataPaceAvg.type, DataSwimPaceAvg.type];
    expect(saved.observationOverlaps?.filter(proof => scopes.includes(proof.family) && proof.members.length === 1 && proof.members[0].activity === remaining)).toHaveLength(1);
    const expected = scopes.map(type => selected.getStat(type)?.getValue());
    const reopened = EventImporterJSON.getEventFromJSON(saved, selection);
    EventUtilities.reGenerateStatsForEvent(reopened);
    expect(scopes.map(type => reopened.getStat(type)?.getValue())).toEqual(expected);
  }
});

it.each([DataSpeedAvg, DataCadenceAvg])('keeps exact retained interval evidence independent of exported JSON (%p)', Field => {
  const first = leg(0, 4000, [2.123456789, 4, -4, 80.123456789], false, 4000, 0.000001);
  const second = leg(2000, 4000, [2.123456789, 4, -4, 80.123456789], false, 4000, 0.000002);
  const selected = EventImporterJSON.getEventFromJSON(eventFor([first, second]).toJSON(), selection);
  EventUtilities.reGenerateStatsForEvent(selected);
  const input = selected.toJSON(), reopened = EventImporterJSON.getEventFromJSON(input);
  const nested = EventImporterJSON.getEventFromJSON(reopened.toJSON(), selection);
  const expected = selected.getStat(Field.type)?.getValue();

  const tamper = (wire: ReturnType<Event['toJSON']>) => {
    const proof = wire.observationOverlaps?.find(item => item.family === Field.type);

    if (!proof?.result?.exact) throw new Error('Expected exact interval evidence');
    Object.assign(proof.result.exact, { numerator: '1' });
  };

  tamper(input);
  expect(() => EventImporterJSON.getEventFromJSON(input)).toThrow();

  for (const candidate of [selected, reopened, nested]) {
    const before = candidate.toJSON();
    const output = candidate.toJSON();
    tamper(output);
    expect(() => EventImporterJSON.getEventFromJSON(output)).toThrow();
    expect(candidate.toJSON()).toEqual(before);
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(Field.type)?.getValue()).toBe(expected);
    expect(ActivityUtilities.getSummaryStatsForActivities(candidate.getActivities()).find(stat => stat.getType() === Field.type)?.getValue()).toBe(expected);
    const child = candidate.getActivities()[0];

    const rollbackOutput = candidate.toJSON();
    expect(() => child.editAndRecalculate!(() => {
      child.endDate = new Date(+child.endDate - 1000);
      tamper(rollbackOutput);
      throw new Error('Abort evidence edit');
    })).toThrow('Abort evidence edit');
    expect(() => EventImporterJSON.getEventFromJSON(rollbackOutput)).toThrow();
    expect(candidate.toJSON()).toEqual(before);
    const copy = EventImporterJSON.getEventFromJSON(candidate.toJSON(), selection);
    EventUtilities.reGenerateStatsForEvent(copy);
    expect(copy.getStat(Field.type)?.getValue()).toBe(expected);
  }
});

it('holds and restores a detached forward component on its original clock', () => {
  const event = eventFor([leg(0, 4000, [2, 4, -4, 80]), leg(2000, 4000, [2, 4, -4, 80]), leg(6000, 2000, [6, 8, 8, 104])]);
  const partial = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
  const first = partial.getActivities()[0];
  first.endDate = new Date(3000);
  EventUtilities.reGenerateStatsForEvent(partial);
  expect(partial.getStat(DataSpeedAvg.type)).toBeUndefined();

  const reopened = EventImporterJSON.getEventFromJSON(partial.toJSON(), selection);
  const child = reopened.getActivities()[0];
  child.endDate = new Date(4000);
  EventUtilities.reGenerateStatsForEvent(reopened);
  expect(reopened.getStat(DataSpeedAvg.type)?.getValue()).toBe(3);
});

function distanceLeg(start: number, readings: readonly (readonly [number, number])[], supplied?: number, fraction = 0) {
  const activity = new Activity(new Date(start), new Date(start + 4000), ActivityTypes.Cycling, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));

  if (fraction) setRecordingTimeline(activity, { start: 0, end: 4000, originFractionMs: fraction });
  activity.addStat(new DataTimerTime(4));
  activity.addStat(new DataDuration(4));
  activity.addStat(new DataEnergy(10));

  if (supplied !== undefined) activity.addStat(new DataDistance(supplied));
  activity.addStream(Stream.fromSamples(DataDistance.type, readings.map(([time, value]) => ({ time, value }))));
  activity.recalculate();

  return activity;
}

const omitDistance = new ActivityParsingOptions({ streams: { includeTypes: ['Temperature'] } });
const wholeIncrements = [[0, 0], [1000, 2], [2000, 4], [3000, 6], [4000, 8]] as const;

it.each([
  { offset: 0, fraction: 0, other: wholeIncrements, expected: 8 },
  { offset: 2000, fraction: 0, other: [[0, 20], [1000, 22], [2000, 24], [3000, 26], [4000, 28]], expected: 12 },
  { offset: 2000, fraction: 0.000001, other: wholeIncrements, expected: undefined },
  { offset: 500, fraction: 0, other: wholeIncrements, expected: undefined },
  { offset: 0, fraction: 0, other: [[0, 0], [1000, 1], [2000, 4], [3000, 6], [4000, 8]], expected: undefined },
  { offset: 0, fraction: 0, other: [[0, 0], [2000, 4], [4000, 8]], expected: undefined },
  { offset: 0, fraction: 0, other: [[0, 0], [4000, 0]], expected: 8 }
] as const)('combines only complete compatible whole increments (%p)', ({ offset, fraction, other, expected }) => {
  for (const reverse of [false, true]) {
    const activities = [distanceLeg(0, wholeIncrements), distanceLeg(offset, other, undefined, fraction)];
    const event = eventFor(reverse ? activities.reverse() : activities);
    const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), omitDistance);
    const originals = selected.getActivities().map(activity => activity.toJSON());

    for (const candidate of [event, selected, EventImporterJSON.getEventFromJSON(selected.toJSON()), EventImporterJSON.getEventFromJSON(selected.toJSON(), omitDistance)]) {
      EventUtilities.reGenerateStatsForEvent(candidate);
      expect(candidate.getStat(DataDistance.type)?.getValue()).toBe(expected);
      expect(candidate.getStat(DataEnergy.type)).toBeUndefined();
      expect(ActivityUtilities.getSummaryStatsForActivities(candidate.getActivities()).find(stat => stat.getType() === DataDistance.type)?.getValue()).toBe(expected);
    }

    expect(selected.getActivities().map(activity => activity.toJSON())).toEqual(originals);
  }
});

it('keeps the canonical distance from matching exact fractional counter origins and rejects detached alteration', () => {
  const legs = [distanceLeg(0, [[0, 0.1], [1000, 0.3]]), distanceLeg(0, [[0, 20.1], [1000, 20.3]])];
  const expected = 0.2;
  const individual = legs.map(activity => activity.getDistance()?.getValue());
  const event = eventFor(legs);
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), omitDistance);
  const saved = selected.toJSON();
  const proof = saved.observationOverlaps?.find(item => item.family === DataDistance.type);
  expect(proof?.weighting).toBe('increment-total');
  expect(proof?.result?.numerator).toBe(expected);
  event.clearActivities();

  for (const candidate of [selected, EventImporterJSON.getEventFromJSON(saved, omitDistance)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataDistance.type)?.getValue()).toBe(expected);
    expect(candidate.getActivities().map(activity => activity.getDistance()?.getValue())).toEqual(individual);
    const original = candidate.toJSON(), tampered = candidate.toJSON();
    const result = tampered.observationOverlaps?.find(item => item.family === DataDistance.type)?.result;

    if (!result) throw new Error('Expected retained distance');
    result.numerator = 100;
    expect(() => EventImporterJSON.getEventFromJSON(tampered)).toThrow();
    expect(candidate.toJSON()).toEqual(original);
    const removed = candidate.getActivities()[0];
    candidate.removeActivity(removed);
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getDistance()?.getValue()).toBe(candidate.getActivities()[0].getDistance()?.getValue());
    candidate.addActivity(removed);
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getDistance()?.getValue()).toBe(expected);
    removed.addStat(new DataDistance(removed.getDistance()!.getValue()));
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getDistance()).toBeUndefined();
    candidate.addStat(new DataDistance(0));
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getDistance()?.getValue()).toBe(0);
  }
});

it('does not count zero displacement as an overlapping positive increment', () => {
  const first = distanceLeg(0, [[0, 0], [1000, 2], [2000, 4], [3000, 4], [4000, 4]]);
  const second = distanceLeg(0, [[0, 0], [1000, 0], [2000, 0], [3000, 2], [4000, 4]]);
  const event = eventFor([first, second]);
  expect(event.getDistance()?.getValue()).toBe(8);
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), omitDistance);
  EventUtilities.reGenerateStatsForEvent(selected);
  expect(selected.getDistance()?.getValue()).toBe(8);
  const reported = distanceLeg(0, wholeIncrements, 8);
  const mixed = eventFor([first, reported]);
  expect(mixed.getDistance()).toBeUndefined();
});

it('retains the established increment component through an undone held clock edit', () => {
  const event = eventFor([distanceLeg(0, wholeIncrements), distanceLeg(2000, wholeIncrements)]);
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), omitDistance);
  const first = selected.getActivities()[0];
  first.endDate = new Date(3000);
  EventUtilities.reGenerateStatsForEvent(selected);
  expect(selected.getDistance()).toBeUndefined();
  const reopened = EventImporterJSON.getEventFromJSON(selected.toJSON(), omitDistance);
  EventUtilities.reGenerateStatsForEvent(reopened);
  expect(reopened.getDistance()).toBeUndefined();
  reopened.getActivities()[0].endDate = new Date(4000);
  EventUtilities.reGenerateStatsForEvent(reopened);
  expect(reopened.getDistance()?.getValue()).toBe(12);
  const before = reopened.toJSON();
  expect(() => reopened.getActivities()[0].editAndRecalculate!(() => {
    reopened.getActivities()[0].endDate = new Date(3000);
    throw new Error('Abort distance edit');
  })).toThrow('Abort distance edit');
  expect(reopened.toJSON()).toEqual(before);
});

it('retains a disjoint reported contribution between measured positive counter steps', () => {
  const measured = distanceLeg(0, [[0, 0], [1000, 2], [3000, 2], [4000, 4]]);
  const report = new Activity(new Date(1000), new Date(3000), ActivityTypes.Cycling, new Creator('Synthetic'));
  report.addStat(new DataDistance(5));
  report.addStat(new DataTimerTime(2));
  report.addStat(new DataDuration(2));
  const event = eventFor([measured, report]);
  expect(event.getDistance()?.getValue()).toBe(9);
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), omitDistance);
  const reopened = EventImporterJSON.getEventFromJSON(selected.toJSON(), omitDistance);

  for (const candidate of [selected, reopened]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getDistance()?.getValue()).toBe(9);
  }
});

it.each([20, 20000])('sums repeated decimal counter increments once at origin %s', base => {
  const make = (distance: number) => {
    const activity = new Activity(new Date(0), new Date(10000), ActivityTypes.Cycling, new Creator('Synthetic'));
    activity.addStat(new DataTimerTime(10));
    activity.addStat(new DataDuration(10));
    activity.addStream(Stream.fromSamples(DataDistance.type, Array.from({ length: 11 }, (_, i) => ({ time: i * 1000, value: (distance * 10 + i) / 10 }))));
    activity.recalculate();

    return activity;
  };

  for (const legs of [[make(0), make(base)], [make(base), make(0)]]) {
    expect(legs.map(activity => activity.getDistance()?.getValue())).toEqual([1, 1]);
    const event = eventFor(legs);
    const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), omitDistance);

    for (const candidate of [event, selected, EventImporterJSON.getEventFromJSON(selected.toJSON(), omitDistance)]) {
      EventUtilities.reGenerateStatsForEvent(candidate);
      expect(candidate.getDistance()?.getValue()).toBe(1);
      expect(candidate.getActivities().map(activity => activity.getDistance()?.getValue())).toEqual([1, 1]);
    }
  }
});

it.each([0, 1])('matches whole counter steps after an equal edit of cropped endpoint %s', edited => {
  const cropped = distanceLeg(-1000, [[1000, 5], [2000, 7]]);
  cropped.cropPrecise({ start: 1000, end: 2400 });
  const stream = cropped.getStream(DataDistance.type);

  if (!(stream instanceof Stream) || !isNativeStream(stream)) throw new Error('Expected native counter');
  cropped.editAndRecalculate(() => stream.updateSample(stream.getSamples()[edited].id, edited * 2));
  expect(cropped.getDistance()?.getValue()).toBe(2);

  for (const [other, expected] of [[2, 2], [7, undefined]] as const) {
    const peer = distanceLeg(0, [[0, 0], [1000, other]]);
    const event = eventFor([cropped, peer]);
    const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), omitDistance);

    for (const candidate of [event, selected, EventImporterJSON.getEventFromJSON(selected.toJSON(), omitDistance)]) {
      EventUtilities.reGenerateStatsForEvent(candidate);
      expect(candidate.getDistance()?.getValue()).toBe(expected);
    }
  }
});

it('retains an identical fractional child projection after conflict removal and an independent contribution', () => {
  const make = () => distanceLeg(0, [[0, 0.1], [1000, 0.3]]);
  const first = make(), second = make(), conflict = distanceLeg(0, [[0, 0.1], [1000, 0.5]]);
  const expected = first.getDistance()!.getValue();
  const event = eventFor([first, second, conflict]);
  expect(event.getDistance()).toBeUndefined();
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), omitDistance);
  const removed = selected.getActivities()[2];
  selected.removeActivity(removed);
  EventUtilities.reGenerateStatsForEvent(selected);
  expect(selected.getDistance()?.getValue()).toBe(expected);
  const reopened = EventImporterJSON.getEventFromJSON(selected.toJSON(), omitDistance);
  EventUtilities.reGenerateStatsForEvent(reopened);
  expect(reopened.getDistance()?.getValue()).toBe(expected);
  selected.addActivity(removed);
  EventUtilities.reGenerateStatsForEvent(selected);
  expect(selected.getDistance()).toBeUndefined();

  const separate = distanceLeg(0, [[3000, 20000], [4000, 20000.1]]);
  const withoutCopy = eventFor([first, separate]).getDistance()?.getValue();
  const withCopy = eventFor([first, second, separate]);
  const narrowed = EventImporterJSON.getEventFromJSON(withCopy.toJSON(), omitDistance);
  EventUtilities.reGenerateStatsForEvent(narrowed);
  expect(withCopy.getDistance()?.getValue()).toBe(withoutCopy);
  expect(narrowed.getDistance()?.getValue()).toBe(withoutCopy);
});

it.each([false, true])('recognizes identical restored counter increments across revisions (changed %s)', changed => {
  const first = distanceLeg(0, [[0, 20000], [1000, 20000.1]]), revised = distanceLeg(0, [[0, 20000], [1000, 20000.1]]);
  const conflict = distanceLeg(0, [[0, 0], [1000, 1]]);
  conflict.addStat(new DataEnergy(30));
  const original = first.getStream(DataDistance.type), counter = revised.getStream(DataDistance.type);

  if (!isNativeStream(original) || !(counter instanceof Stream) || !isNativeStream(counter)) throw new Error('Expected native counters');
  const sample = counter.getSamples()[0];

  if (changed) revised.editAndRecalculate(() => counter.updateSample(sample.id, 20000.02));
  revised.editAndRecalculate(() => counter.updateSample(sample.id, 20000));
  expect(counter.getRecordingRevision()).not.toBe(original.getRecordingRevision());
  const expected = first.getDistance()?.getValue();
  expect(revised.getDistance()?.getValue()).toBe(expected);
  const event = eventFor([first, revised, conflict]), selected = EventImporterJSON.getEventFromJSON(event.toJSON(), omitDistance);
  const wire = selected.toJSON(), altered = selected.toJSON();
  const contributor = altered.observationOverlaps?.find(proof => proof.family === DataDistance.type)?.members[0];

  if (!contributor?.fingerprint) throw new Error('Expected retained increment association');
  contributor.fingerprint = contributor.fingerprint.replace(/:\d+$/, ':9007199254740991');
  expect(() => EventImporterJSON.getEventFromJSON(altered)).toThrow();
  expect(selected.toJSON()).toEqual(wire);

  for (const candidate of [event, selected, EventImporterJSON.getEventFromJSON(wire)]) {
    expect(candidate.getDistance()).toBeUndefined();
    const removed = candidate.getActivities().find(activity => activity.getStat(DataEnergy.type)?.getValue() === 30)!;

    candidate.removeActivity(removed);
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getDistance()?.getValue()).toBe(expected);
    const reopened = EventImporterJSON.getEventFromJSON(candidate.toJSON(), omitDistance);

    EventUtilities.reGenerateStatsForEvent(reopened);
    expect(reopened.getDistance()?.getValue()).toBe(expected);
    candidate.addActivity(removed);
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getDistance()).toBeUndefined();
  }
});

it('retains a proven covering distance contributor after removing a contained leg', () => {
  const whole = distanceLeg(0, wholeIncrements), middle = distanceLeg(0, [[1000, 12], [2000, 14]]), last = distanceLeg(0, [[3000, 20], [4000, 22]]);
  const event = eventFor([whole, middle, last]);
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), omitDistance);
  const wire = selected.toJSON(), overlap = wire.observationOverlaps?.find(proof => proof.family === DataDistance.type);
  expect(overlap?.members.filter(member => member.coversUnion)).toHaveLength(1);
  expect(overlap?.members.find(member => member.coversUnion)?.activity).toBe(0);
  const modified = selected.toJSON(), altered = modified.observationOverlaps?.find(proof => proof.family === DataDistance.type)?.members[1];

  if (!altered) throw new Error('Expected retained distance contributor');
  altered.coversUnion = true;
  expect(() => EventImporterJSON.getEventFromJSON(modified)).toThrow();
  expect(selected.toJSON()).toEqual(wire);
  const removed = selected.getActivities()[2];
  selected.removeActivity(removed);
  EventUtilities.reGenerateStatsForEvent(selected);
  expect(selected.getDistance()?.getValue()).toBe(8);
  const reopened = EventImporterJSON.getEventFromJSON(selected.toJSON(), omitDistance);
  EventUtilities.reGenerateStatsForEvent(reopened);
  expect(reopened.getDistance()?.getValue()).toBe(8);
  selected.addActivity(removed);
  EventUtilities.reGenerateStatsForEvent(selected);
  expect(selected.getDistance()?.getValue()).toBe(8);
});

it('separates mixed-origin overlapping increments from unrelated measured and reported distance', () => {
  const first = distanceLeg(0, [[0, 0], [1000, 0.1]]), second = distanceLeg(0, [[0, 20], [1000, 20.1]]);
  const separate = distanceLeg(0, [[2000, 20000], [3000, 20000.1]]);
  const reported = new Activity(new Date(3000), new Date(4000), ActivityTypes.Cycling, new Creator('Synthetic'));
  reported.addStat(new DataDistance(0.5));
  reported.addStat(new DataTimerTime(1));
  reported.addStat(new DataDuration(1));
  const event = eventFor([first, second, separate, reported]);
  // The separate original counter projection contributes independently of
  // the exact shared first step and its larger original child projection.
  const expected = 0.6999999999985462;
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), omitDistance);

  for (const candidate of [event, selected, EventImporterJSON.getEventFromJSON(selected.toJSON(), omitDistance)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getDistance()?.getValue()).toBe(expected);
  }
});


it.each([1, 3])('retains interleaved positive distance support after removing a third leg of %s m', thirdDistance => {
  const steps = (starts: readonly number[], amount: number, tag: number) => {
    const activity = new Activity(new Date(0), new Date(10000), ActivityTypes.Cycling, new Creator('Synthetic'));
    activity.addStat(new DataTimerTime(10));
    activity.addStat(new DataDuration(10));
    activity.addStat(new DataEnergy(tag));

    const samples = starts.flatMap((time, index) => [
      ...(index ? [{ time: time - 300, value: null }] : []),
      { time, value: index * amount }, { time: time + 1000, value: (index + 1) * amount }
    ]);

    activity.addStream(Stream.fromSamples(DataDistance.type, samples));
    activity.recalculate();

    return activity;
  };

  const legs = [steps([0, 4000, 8000], 1, 1), steps([2000, 6000], 2, 2), steps([8000], thirdDistance, 3)];
  const event = eventFor(legs), selected = EventImporterJSON.getEventFromJSON(event.toJSON(), omitDistance);
  const initial = thirdDistance === 1 ? 7 : undefined;
  expect(event.getDistance()?.getValue()).toBe(initial);
  expect(selected.getDistance()?.getValue()).toBe(initial);
  const wire = selected.toJSON(), changed = selected.toJSON();
  const gap = changed.observationOverlaps?.flatMap(proof => proof.members.flatMap(member => member.gaps ?? []))[0];

  if (!gap) throw new Error('Expected retained interval gap');
  gap.end += 0.000001;
  expect(() => EventImporterJSON.getEventFromJSON(changed)).toThrow();
  expect(selected.toJSON()).toEqual(wire);

  for (const candidate of [event, selected, EventImporterJSON.getEventFromJSON(wire, omitDistance)]) {
    const removed = candidate.getActivities().find(activity => activity.getStat(DataEnergy.type)?.getValue() === 3)!;
    candidate.removeActivity(removed);
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getDistance()?.getValue()).toBe(7);
    const reopened = EventImporterJSON.getEventFromJSON(candidate.toJSON(), omitDistance);
    EventUtilities.reGenerateStatsForEvent(reopened);
    expect(reopened.getDistance()?.getValue()).toBe(7);
    const replaced = reopened.getActivities().find(activity => activity.getStat(DataEnergy.type)?.getValue() === 2)!;

    reopened.removeActivity(replaced);
    reopened.addActivity(steps([2000, 6000], 2, 2));
    EventUtilities.reGenerateStatsForEvent(reopened);
    expect(reopened.getDistance()?.getValue()).toBe(7);
    const mixed = EventImporterJSON.getEventFromJSON(reopened.toJSON());

    EventUtilities.reGenerateStatsForEvent(mixed);
    expect(mixed.getDistance()?.getValue()).toBe(7);
    candidate.addActivity(removed);
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getDistance()?.getValue()).toBe(initial);
  }
});


it.each([false, true])('does not open separate counters through a supplied zero-distance bridge (pending %s)', pending => {
  const measured = Array.from({ length: 20 }, (_, index) => distanceLeg(10000 + index * 5000, [[0, 0], [1000, 2]]));
  const bridge = new Activity(new Date(0), new Date(120000), ActivityTypes.Cycling, new Creator('Synthetic'));
  bridge.addStat(new DataDistance(0));
  bridge.addStat(new DataTimerTime(120));
  bridge.addStat(new DataDuration(120));
  const later = new Activity(new Date(130000), new Date(135000), ActivityTypes.Cycling, new Creator('Synthetic'));
  later.addStat(new DataDistance(0));
  later.addStat(new DataTimerTime(5));
  later.addStat(new DataDuration(5));
  const event = eventFor([bridge, ...measured, later]);

  if (pending) {
    later.startDate.setTime(200000);
    later.endDate.setTime(207000);
  }

  const wire = event.toJSON(), visited = new Set<Stream>();
  const original = Stream.prototype.getSamples;

  const read = jest.spyOn(Stream.prototype, 'getSamples').mockImplementation(function(this: Stream, range) {
    if (this.type === DataDistance.type) visited.add(this);

    return original.call(this, range);
  });

  try {
    const selected = EventImporterJSON.getEventFromJSON(wire, omitDistance);
    expect(visited.size).toBe(0);
    EventUtilities.reGenerateStatsForEvent(selected);
    expect(selected.getDistance()?.getValue()).toBe(40);
  } finally {
    read.mockRestore();
  }
});

it.each([0, 5])('limits repeated selection reads to contributing families (bridge %s m)', bridgeDistance => {
  const measured = Array.from({ length: 20 }, (_, index) => {
    const activity = distanceLeg(10000 + index * 5000, [[0, 0], [1000, 2]]);

    activity.addStream(Stream.fromSamples('Air Power', [{ time: 0, value: 3 }]));
    activity.recalculate();

    return activity;
  });

  const peers = [0, 1].map(() => {
    const activity = new Activity(new Date(0), new Date(120000), ActivityTypes.Cycling, new Creator('Synthetic'));

    activity.addStat(new DataTimerTime(120));
    activity.addStat(new DataDuration(120));
    activity.addStream(Stream.fromSamples('EHPE', [{ time: 0, value: 2 }]));
    activity.addStream(Stream.fromSamples('Air Power', [{ time: 0, value: 3 }]));
    activity.recalculate();

    return activity;
  });

  peers[0].addStat(new DataDistance(bridgeDistance));
  peers[1].addStat(new DataDistance(0));
  const firstSelection = new ActivityParsingOptions({ streams: { includeTypes: ['Distance', 'Air Power'] } });
  const nextSelection = new ActivityParsingOptions({ streams: { includeTypes: ['Air Power'] } });
  const narrowed = EventImporterJSON.getEventFromJSON(eventFor([...peers, ...measured]).toJSON(), firstSelection);
  EventUtilities.reGenerateStatsForEvent(narrowed);
  expect(narrowed.getDistance()?.getValue()).toBe(bridgeDistance ? undefined : 40);
  const wire = narrowed.toJSON(), visited = new Set<Stream>();

  expect(wire.observationOverlaps?.some(proof => proof.family === DataEHPEAvg.type)).toBe(true);
  const original = Stream.prototype.getSamples;

  const read = jest.spyOn(Stream.prototype, 'getSamples').mockImplementation(function(this: Stream, range) {
    if (this.type === DataDistance.type) visited.add(this);

    return original.call(this, range);
  });

  let selected;

  try {
    selected = EventImporterJSON.getEventFromJSON(wire, nextSelection);
    expect(visited.size).toBe(bridgeDistance ? 20 : 0);
  } finally {
    read.mockRestore();
  }

  for (const candidate of [selected, EventImporterJSON.getEventFromJSON(selected.toJSON(), nextSelection), EventImporterJSON.getEventFromJSON(selected.toJSON())]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getDistance()?.getValue()).toBe(bridgeDistance ? undefined : 40);
    expect(candidate.getStat(DataEHPEAvg.type)?.getValue()).toBe(2);
  }
});

it('retains common forward interval support after a measured copy is removed', () => {
  const first = leg(0, 6000, [2, 2, 0, 80]), second = leg(0, 6000, [2, 2, 0, 80]);
  const prefix = leg(0, 3000, [2, 2, 0, 80]), separate = leg(12000, 6000, [6, 6, 0, 100]);
  first.addStat(new DataEnergy(73));
  const narrowed = EventImporterJSON.getEventFromJSON(eventFor([first, second, prefix, separate]).toJSON(), selection);

  narrowed.removeActivity(narrowed.getActivities().find(activity => activity.getStat(DataEnergy.type)?.getValue() === 73)!);

  for (const candidate of [narrowed, EventImporterJSON.getEventFromJSON(narrowed.toJSON(), selection)]) {
    const before = candidate.getActivities().map(activity => activity.toJSON());

    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataSpeedAvg.type)?.getValue()).toBe(4);
    expect(candidate.getStat(DataPaceAvg.type)?.getValue()).toBe(250);
    expect(candidate.getStat(DataCadenceAvg.type)?.getValue()).toBe(90);
    expect(candidate.getActivities().map(activity => activity.toJSON())).toEqual(before);
  }
});

it.each([false, true])('preserves proven decimal interval copies across removal (conflicting extension %s)', conflict => {
  const temperature = (start: number, times: number[], values: number[], id: number) => {
    const duration = times[times.length - 1];
    const activity = new Activity(new Date(start), new Date(start + duration), ActivityTypes.Cycling, new Creator('Synthetic'));
    activity.addStat(new DataTimerTime(duration / 1000));
    activity.addStat(new DataEnergy(id));
    activity.addStream(Stream.fromSamples('Temperature', values.map((value, index) => ({
      time: times[index], value, evidence: { interval: { direction: 'starting' as const, durationMs: times[index + 1] - times[index] } },
    }))));
    activity.recalculate();

    return activity;
  };

  const first = temperature(0, [0, 2000, 4000], [1.1, 2.2], 1);
  const second = temperature(0, [0, 200, 2000, 2750, 4000], [1.1, 1.1, 2.2, 2.2], 2);
  const third = temperature(2000, [0, 4000], [conflict ? 3.2 : 2.2], 3);

  expect(first.getStat(DataTemperatureAvg.type)?.getValue()).toBe(1.65);
  expect(second.getStat(DataTemperatureAvg.type)?.getValue()).toBe(1.6500000000000001);

  for (const id of [1, 2, 3]) {
    const raw = eventFor([first, second, third]);
    const selected = EventImporterJSON.getEventFromJSON(raw.toJSON(), selection);
    raw.removeActivity(raw.getActivities().find(activity => activity.getStat(DataEnergy.type)?.getValue() === id)!);
    selected.removeActivity(selected.getActivities().find(activity => activity.getStat(DataEnergy.type)?.getValue() === id)!);
    EventUtilities.reGenerateStatsForEvent(raw);
    const expected = id === 3 ? 1.65 : conflict ? undefined : 11 / 6;

    expect(raw.getStat(DataTemperatureAvg.type)?.getValue()).toBe(expected);

    for (const candidate of [selected, EventImporterJSON.getEventFromJSON(selected.toJSON(), selection)]) {
      const before = candidate.getActivities().map(activity => activity.toJSON());
      EventUtilities.reGenerateStatsForEvent(candidate);
      expect(candidate.getStat(DataTemperatureAvg.type)?.getValue()).toBe(expected);
      expect(candidate.getActivities().map(activity => activity.toJSON())).toEqual(before);
    }
  }
});

it('extends a validated interval union only with a matching complete original', () => {
  const first = leg(0, 4000, [4, 4, 0, 80]);
  const second = leg(0, 4000, [4, 4, 0, 80], true);
  const third = leg(1000, 4000, [4, 4, 0, 80]);
  const separate = leg(10000, 1000, [10, 10, 0, 100]);
  second.addStat(new DataEnergy(2));
  const source = eventFor([first, second, third, separate]);
  const selected = EventImporterJSON.getEventFromJSON(source.toJSON(), selection);
  selected.removeActivity(selected.getActivities().find(activity => activity.getStat(DataEnergy.type)?.getValue() === 2)!);
  EventUtilities.reGenerateStatsForEvent(selected);
  expect(selected.getStat(DataSpeedAvg.type)?.getValue()).toBe(5);

  const retained = selected.toJSON();
  const original = EventImporterJSON.getEventFromJSON(source.toJSON()).getActivities().find(activity => activity.getStat(DataEnergy.type)?.getValue() === 2)!;
  selected.addActivity(original);
  const before = selected.getActivities().map(activity => activity.toJSON());
  const diagnostic = getCalculationDiagnostics(selected, { aggregation: true }).aggregation?.fields.find(field => field.field === DataSpeedAvg.type);
  expect(diagnostic?.calculatedValue).toBe(5);
  EventUtilities.reGenerateStatsForEvent(selected);
  expect(selected.getStat(DataSpeedAvg.type)?.getValue()).toBe(5);
  expect(selected.getActivities().map(activity => activity.toJSON())).toEqual(before);

  for (const candidate of [EventImporterJSON.getEventFromJSON(selected.toJSON()), EventImporterJSON.getEventFromJSON(selected.toJSON(), selection),
    EventImporterJSON.getEventFromJSON({ ...retained, activities: [...retained.activities, original.toJSON()] }, selection)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataSpeedAvg.type)?.getValue()).toBe(5);
  }

  selected.removeActivity(original);
  selected.addActivity(leg(1, 4000, [4, 4, 0, 80], true));
  EventUtilities.reGenerateStatsForEvent(selected);
  expect(selected.getStat(DataSpeedAvg.type)).toBeUndefined();
});

it.each([DataTemperatureAvg, DataAbsolutePressureAvg])('retains complete fractional interval identity with distinct projected durations (%s)', Field => {
  const sensor = Field === DataTemperatureAvg ? 'Temperature' : 'Absolute Pressure';
  const value = Field === DataTemperatureAvg ? 1.1 : 910;

  const measurement = (id: number, start: number, rows: [number, number, number][]) => {
    const activity = new Activity(new Date(start), new Date(start + 4000), ActivityTypes.Cycling, new Creator('Synthetic'));
    activity.addStat(new DataTimerTime(4));
    activity.addStat(new DataEnergy(id));
    activity.addStream(Stream.fromSamples(sensor, rows.map(([time, durationMs, reading]) => ({ time, value: reading, evidence: { interval: { direction: 'starting' as const, durationMs } } }))));
    activity.recalculate();

    return activity;
  };

  const first = measurement(1, 0, [[0, 3999.9, value]]), copy = measurement(2, 0, [[0, 100.2, value], [100.2, 3899.7, value]]);
  const extension = measurement(3, 2000, [[0, 2000, value], [2000, 2000, value + 3]]);
  const event = eventFor([first, copy, extension]);
  const snapshot = event.toJSON(), retained = EventImporterJSON.getEventFromJSON(snapshot, selection);
  const fingerprints = retained.toJSON().observationOverlaps?.find(proof => proof.family === Field.type)?.members.slice(0, 2).map(member => member.fingerprint);

  expect(fingerprints?.[0]).toBeDefined();
  expect(fingerprints?.[0]).toBe(fingerprints?.[1]);

  for (const id of [1, 2, 3]) {
    const raw = EventImporterJSON.getEventFromJSON(snapshot), narrowed = EventImporterJSON.getEventFromJSON(retained.toJSON(), selection);

    for (const candidate of [raw, narrowed]) candidate.removeActivity(candidate.getActivities().find(activity => activity.getStat(DataEnergy.type)?.getValue() === id)!);
    EventUtilities.reGenerateStatsForEvent(raw);
    const expected = id === 3 ? value : value + 1;

    for (const candidate of [narrowed, EventImporterJSON.getEventFromJSON(narrowed.toJSON(), selection)]) {
      const before = candidate.getActivities().map(activity => activity.toJSON());
      EventUtilities.reGenerateStatsForEvent(candidate);
      expect(candidate.getStat(Field.type)?.getValue()).toBe(expected);
      expect(candidate.getStat(Field.type)?.getValue()).toBe(raw.getStat(Field.type)?.getValue());
      expect(candidate.getActivities().map(activity => activity.toJSON())).toEqual(before);
    }
  }
});

it.each([ActivityTypes.Running, ActivityTypes.Swimming])('keeps the appropriate scoped pace on fresh original reattachment (%s)', sport => {
  const other = sport === ActivityTypes.Running ? ActivityTypes.Swimming : ActivityTypes.Running;

  const measured = (type: ActivityTypes, id: number, start: number, step: number, value = 4) => {
    const activity = new Activity(new Date(start), new Date(start + 4000), type, new Creator('Synthetic'));
    activity.addStat(new DataTimerTime(4));
    activity.addStat(new DataEnergy(id));
    activity.addStream(Stream.fromSamples('Speed', Array.from({ length: 4000 / step }, (_, index) => ({ time: index * step, value,
      evidence: { interval: { direction: 'starting' as const, durationMs: step } } }))));
    activity.recalculate();

    return activity;
  };

  const source = eventFor([measured(sport, 1, 0, 1000), measured(other, 2, 0, 500), measured(sport, 3, 1000, 1000), measured(other, 4, 0, 1000)]);
  const retained = EventImporterJSON.getEventFromJSON(source.toJSON(), selection);
  retained.removeActivity(retained.getActivities().find(activity => activity.getStat(DataEnergy.type)?.getValue() === 1)!);
  retained.addActivity(measured(sport, 1, 0, 1000));
  const fields = [DataSpeedAvg, DataPaceAvg, DataSwimPaceAvg, DataPaceAvgMinutesPerMile, DataSwimPaceAvgMinutesPer100Yard];
  const expected = fields.map(Field => source.getStat(Field.type)?.getValue());

  for (const candidate of [retained, EventImporterJSON.getEventFromJSON(retained.toJSON()), EventImporterJSON.getEventFromJSON(retained.toJSON(), selection)]) {
    const before = candidate.getActivities().map(activity => activity.toJSON());
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(fields.map(Field => candidate.getStat(Field.type)?.getValue())).toEqual(expected);
    expect(candidate.getActivities().map(activity => activity.toJSON())).toEqual(before);
  }

  const conflict = eventFor([measured(sport, 1, 0, 1000), measured(sport, 2, 1000, 1000), measured(other, 3, 0, 1000, 2)]);
  const narrowed = EventImporterJSON.getEventFromJSON(conflict.toJSON(), selection), wire = narrowed.toJSON(), original = measured(sport, 4, 0, 500);
  const joint = EventImporterJSON.getEventFromJSON({ ...wire, activities: [...wire.activities, original.toJSON()] }, selection);
  EventUtilities.reGenerateStatsForEvent(joint);
  expect(joint.getStat(DataSpeedAvg.type)).toBeUndefined();
  expect(joint.getStat(sport === ActivityTypes.Running ? DataPaceAvg.type : DataSwimPaceAvg.type)?.getValue()).toBe(sport === ActivityTypes.Running ? 250 : 25);
});

it.each([false, true])('does not use a historical interval fingerprint to attach a different structural boundary (%s)', initialBreak => {
  const measurement = (start: number, broken: boolean, value: number) => {
    const activity = new Activity(new Date(start), new Date(start + 4000), ActivityTypes.Cycling, new Creator('Synthetic'));
    activity.addStat(new DataTimerTime(4));
    activity.addStream(Stream.fromSamples('Temperature', [0, 2000].map((time, index) => ({ time, value: index ? 3 : value,
      evidence: { interval: { direction: 'starting' as const, durationMs: 2000 }, ...(index && broken && { discontinuityBefore: true }) } }))));
    activity.recalculate();

    return activity;
  };

  const source = eventFor([measurement(0, initialBreak, 1), measurement(2000, false, 3)]);
  const selected = EventImporterJSON.getEventFromJSON(source.toJSON(), selection);
  selected.addActivity(measurement(0, !initialBreak, 1));
  EventUtilities.reGenerateStatsForEvent(selected);
  expect(selected.getStat(DataTemperatureAvg.type)).toBeUndefined();
  const reopened = EventImporterJSON.getEventFromJSON(selected.toJSON(), selection);
  EventUtilities.reGenerateStatsForEvent(reopened);
  expect(reopened.getStat(DataTemperatureAvg.type)).toBeUndefined();
});

it.each([ActivityTypes.Running, ActivityTypes.Swimming])('keeps a supported pace independently of an unavailable general speed (%s)', sport => {
  const other = sport === ActivityTypes.Running ? ActivityTypes.Swimming : ActivityTypes.Running;
  const Pace = sport === ActivityTypes.Running ? DataPaceAvg : DataSwimPaceAvg;

  const measured = (type: ActivityTypes, id: number, start: number, step: number, value: number) => {
    const activity = new Activity(new Date(start), new Date(start + 4000), type, new Creator('Synthetic'));
    activity.addStat(new DataTimerTime(4));
    activity.addStat(new DataEnergy(id));
    activity.addStream(Stream.fromSamples('Speed', Array.from({ length: 4000 / step }, (_, index) => ({ time: index * step, value,
      evidence: { interval: { direction: 'starting' as const, durationMs: step } } }))));
    activity.recalculate();

    return activity;
  };

  for (const pending of [false, true]) {
    const source = eventFor([measured(sport, 1, 0, 1000, 4), measured(sport, 2, 1000, 1000, 4), measured(other, 3, 0, 500, 4)]);
    const retained = EventImporterJSON.getEventFromJSON(source.toJSON(), selection);
    retained.removeActivity(retained.getActivities().find(activity => activity.getStat(DataEnergy.type)?.getValue() === 1)!);
    retained.addActivity(measured(sport, 1, 0, 500, 4));
    const unrelated = measured(ActivityTypes.Cycling, 4, pending ? 10000 : 0, 1000, 7);
    retained.addActivity(unrelated);

    if (pending) unrelated.endDate = new Date(13000);
    const expected = sport === ActivityTypes.Running ? 250 : 25;
    const before = retained.getActivities().map(activity => activity.toJSON());
    const preview = getCalculationDiagnostics(retained, { aggregation: true }).aggregation;
    expect(preview?.fields.find(field => field.field === Pace.type)?.calculatedValue).toBe(expected);
    expect(ActivityUtilities.getSummaryStatsForActivities(retained.getActivities()).find(stat => stat.getType() === Pace.type)?.getValue()).toBe(expected);
    EventUtilities.reGenerateStatsForEvent(retained);
    expect(retained.getStat(DataSpeedAvg.type)).toBeUndefined();
    expect(retained.getStat(Pace.type)?.getValue()).toBe(expected);
    expect(retained.getActivities().map(activity => activity.toJSON())).toEqual(before);
    const reopened = EventImporterJSON.getEventFromJSON(retained.toJSON(), selection);
    EventUtilities.reGenerateStatsForEvent(reopened);
    expect(reopened.getStat(Pace.type)?.getValue()).toBe(expected);
  }
});

it.each([ActivityTypes.Running, ActivityTypes.Swimming])('keeps a copied scoped effort through re-selection of a broader conflict (%s)', sport => {
  const other = sport === ActivityTypes.Running ? ActivityTypes.Swimming : ActivityTypes.Running;
  const Pace = sport === ActivityTypes.Running ? DataPaceAvg : DataSwimPaceAvg;
  const OtherPace = sport === ActivityTypes.Running ? DataSwimPaceAvg : DataPaceAvg;

  const measured = (type: ActivityTypes, id: number, value: number, step: number) => {
    const activity = new Activity(new Date(0), new Date(4000), type, new Creator('Synthetic'));
    activity.addStat(new DataTimerTime(4));
    activity.addStat(new DataEnergy(id));
    activity.addStream(Stream.fromSamples('Speed', Array.from({ length: 4000 / step }, (_, index) => ({ time: index * step, value,
      evidence: { interval: { direction: 'starting' as const, durationMs: step } } }))));
    activity.recalculate();

    return activity;
  };

  for (const copyValue of [4, 6]) {
    const source = eventFor([measured(sport, 1, 4, 1000), measured(other, 2, 2, 1000), measured(other, 3, 6, 500)]);
    const retained = EventImporterJSON.getEventFromJSON(source.toJSON(), selection);
    retained.addActivity(measured(sport, 4, copyValue, 500));
    const reopened = EventImporterJSON.getEventFromJSON(retained.toJSON(), selection);
    const expected = copyValue === 4 ? sport === ActivityTypes.Running ? 250 : 25 : undefined;

    for (const candidate of [retained, reopened, EventImporterJSON.getEventFromJSON(reopened.toJSON(), selection), EventImporterJSON.getEventFromJSON(retained.toJSON())]) {
      EventUtilities.reGenerateStatsForEvent(candidate);
      expect(candidate.getStat(DataSpeedAvg.type)).toBeUndefined();
      expect(candidate.getStat(OtherPace.type)).toBeUndefined();
      expect(candidate.getStat(Pace.type)?.getValue()).toBe(expected);
      expect(getCalculationDiagnostics(candidate, { aggregation: true }).aggregation?.fields.find(field => field.field === Pace.type)?.calculatedValue).toBe(expected ?? null);
    }
  }
});

it.each([ActivityTypes.Cycling, ActivityTypes.Running])('prepares unavailable general speed evidence only for an applicable pace scope (%s)', sport => {
  const measured = (type: ActivityTypes, start: number) => {
    const activity = new Activity(new Date(start), new Date(start + 4000), type, new Creator('Synthetic'));
    activity.addStat(new DataTimerTime(4));
    activity.addStream(Stream.fromSamples('Speed', [{ time: 0, value: 4, evidence: { interval: { direction: 'starting', durationMs: 4000 } } }]));
    activity.recalculate();

    return activity;
  };

  const event = EventImporterJSON.getEventFromJSON(eventFor([measured(ActivityTypes.Cycling, 20000), measured(ActivityTypes.Cycling, 20000)]).toJSON(), selection);
  const originals = [measured(sport, 0), measured(sport, 0), measured(sport, 5000), measured(sport, 5000)];
  event.addActivities(originals);
  const pending = measured(ActivityTypes.Cycling, 30000);
  event.addActivity(pending);
  pending.endDate = new Date(33000);

  const reads = originals.map(activity => {
    const stream = activity.getStream('Speed');

    if (!isNativeStream(stream)) throw new Error('Expected native speed');

    return jest.spyOn(stream, 'getSamples');
  });

  try {
    for (const calculate of [() => EventUtilities.reGenerateStatsForEvent(event), () => ActivityUtilities.getSummaryStatsForActivities(event.getActivities())]) {
      calculate();
      const count = reads.reduce((sum, read) => sum + read.mock.calls.length, 0);

      if (sport === ActivityTypes.Cycling) expect(count).toBe(0);
      else expect(count).toBeGreaterThan(0);

      for (const read of reads) read.mockClear();
    }

    expect(event.getStat(DataSpeedAvg.type)).toBeUndefined();
    expect(event.getStat(DataPaceAvg.type)?.getValue()).toBe(sport === ActivityTypes.Running ? 250 : undefined);
  } finally {
    for (const read of reads) read.mockRestore();
  }
});
