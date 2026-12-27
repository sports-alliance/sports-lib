import { Activity } from '../../activities/activity';
import { ActivityTypes } from '../../activities/activity.types';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { Creator } from '../../creators/creator';
import { DataDistance } from '../../data/data.distance';
import { DataDuration } from '../../data/data.duration';
import { DataElapsedTime } from '../../data/data.elapsed-time';
import { DataTimerTime } from '../../data/data.timer-time';
import { DataPause } from '../../data/data.pause';
import { DataMovingTime } from '../../data/data.moving-time';
import { DataStartEvent } from '../../data/data.start-event';
import { DataStopEvent } from '../../data/data.stop-event';
import { DataRecoveryTime } from '../../data/data.recovery-time';
import { setRecordingTimeline } from '../../activities/activity-recording-timeline';
import { ActivityUtilities } from './activity.utilities';
import { Event } from '../event';
import type { EventInterface } from '../event.interface';
import { FileType } from '../adapters/file-type.enum';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { EventImporterGPX } from '../adapters/importers/gpx/importer.gpx';
import { DOMParser } from '@xmldom/xmldom';
import { EventUtilities } from './event.utilities';
import { Stream } from '../../streams/stream';
import { addGeneratedStat, isGeneratedStat } from '../../stats/generated-stat-ownership';

function workout() {
  const event = new Event('Synthetic multisport', new Date(0), new Date(100000), FileType.FIT);
  [ActivityTypes.Running, ActivityTypes.Swimming, ActivityTypes.Cycling].forEach((type, index) => {
    const activity = new Activity(new Date(index * 30000), new Date((index + 1) * 30000), type, new Creator('Test'));
    [new DataDistance(0), new DataDuration(20), new DataTimerTime(index * 10), new DataElapsedTime(30)].forEach(stat =>
      activity.addStat(stat)
    );
    event.addActivity(activity);
  });
  return event;
}

describe('complete event timer and elapsed summaries', () => {
  it('preserves independent clocks, including a zero timer, through regeneration and JSON', () => {
    let event = workout();
    for (let pass = 0; pass < 3; pass++) {
      EventUtilities.reGenerateStatsForEvent(event);
      expect(event.getStat(DataTimerTime.type)?.getValue()).toBe(30);
      expect(event.getStat(DataElapsedTime.type)?.getValue()).toBe(90);
      expect(event.getDuration()?.getValue()).toBe(60);
      event = EventImporterJSON.getEventFromJSON(event.toJSON()) as Event;
    }
  });

  it.each([undefined, -1, NaN, Infinity])('does not publish a partial timer for %p', value => {
    const event = workout();
    event.getFirstActivity().removeStat(DataTimerTime.type);
    if (value !== undefined) event.getFirstActivity().addStat(new DataTimerTime(value));
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getStat(DataTimerTime.type)).toBeUndefined();
    expect(event.getStat(DataElapsedTime.type)?.getValue()).toBe(90);
  });

  it('does not substitute timer or wall-clock dates for a missing elapsed time', () => {
    const event = workout();
    event.getFirstActivity().removeStat(DataElapsedTime.type);
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getStat(DataTimerTime.type)?.getValue()).toBe(30);
    expect(event.getStat(DataElapsedTime.type)).toBeUndefined();
  });

  it('rejects an overflowing total', () => {
    const event = workout();
    event.getActivities().forEach(activity => activity.addStat(new DataTimerTime(Number.MAX_VALUE)));
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getStat(DataTimerTime.type)).toBeUndefined();
  });
});

describe('complete event distance summaries', () => {
  it.each([undefined, -1])('withdraws an incomplete generated distance and preserves a supplied total (%p)', value => {
    let event: EventInterface = workout();
    event.getFirstActivity().setDistance(new DataDistance(2));
    event.getLastActivity().setDistance(new DataDistance(3));
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getDistance()?.getValue()).toBe(5);
    expect(isGeneratedStat(event, DataDistance.type)).toBe(true);
    event.getFirstActivity().removeStat(DataDistance.type);

    if (value !== undefined) event.getFirstActivity().setDistance(new DataDistance(value));
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getDistance()).toBeUndefined();
    expect(event.getStat(DataTimerTime.type)?.getValue()).toBe(30);
    const supplied = new DataDistance(0);
    event.setDistance(supplied);
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getDistance()).toBe(supplied);
    expect(isGeneratedStat(event, DataDistance.type)).toBe(false);
    event = EventImporterJSON.getEventFromJSON(event.toJSON());
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getDistance()?.getValue()).toBe(0);
    event.removeStat(DataDistance.type);
    event.getFirstActivity().setDistance(new DataDistance(0));
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getDistance()?.getValue()).toBe(3);
    expect(isGeneratedStat(event, DataDistance.type)).toBe(true);
  });

  it.each([undefined, 0, 100])('requires distance evidence from every leg on full regeneration (supplied event=%p)', authority => {
    const event = workout();
    const first = event.getFirstActivity(), last = event.getLastActivity();
    first.setDistance(new DataDistance(120));
    last.removeStat(DataDistance.type);
    last.addStream(new Stream('Heart Rate', [120, 130, 140]));
    event.getActivities()[1].removeStat(DataDistance.type);
    event.getActivities()[1].addStream(Stream.fromSamples(DataDistance.type, [{ time: 0, value: 100 }, { time: 1000, value: 100 }]));

    if (authority !== undefined) event.setDistance(new DataDistance(authority));
    EventUtilities.generateStatsForAll(event);
    const options = new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } });

    for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON()), EventImporterJSON.getEventFromJSON(event.toJSON(), options)]) {
      EventUtilities.generateStatsForAll(candidate);
      expect(candidate.getDistance()?.getValue()).toBe(authority);
      expect(candidate.getLastActivity().getDistance()).toBeUndefined();
      expect(candidate.getActivities()[1].getDistance()?.getValue()).toBe(0);
      expect(isGeneratedStat(candidate.getActivities()[1], DataDistance.type)).toBe(true);
      expect(isGeneratedStat(candidate, DataDistance.type)).toBe(false);
      candidate.removeStat(DataDistance.type);
      EventUtilities.generateStatsForAll(candidate);
      expect(candidate.getDistance()).toBeUndefined();
      candidate.getLastActivity().setDistance(new DataDistance(0));
      EventUtilities.generateStatsForAll(candidate);
      expect(candidate.getDistance()?.getValue()).toBe(120);
      expect(isGeneratedStat(candidate, DataDistance.type)).toBe(true);
    }
  });

  it('withholds an overflowing distance total', () => {
    const event = workout();
    event.getActivities().forEach(activity => activity.setDistance(new DataDistance(Number.MAX_VALUE)));
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getDistance()).toBeUndefined();
    expect(event.getStat(DataTimerTime.type)?.getValue()).toBe(30);
  });

  it('regenerates a legacy event with raw streams but no leg summaries without manufacturing distance', () => {
    const event = new Event('Synthetic legacy event', new Date(0), new Date(6000), FileType.FIT);

    for (const offset of [0, 3000]) {
      const activity = new Activity(new Date(offset), new Date(offset + 3000), ActivityTypes.Cycling, new Creator('Test'));
      activity.addStream(new Stream('Power', [0, null, 200, 300]));
      activity.addStream(new Stream('Heart Rate', [120, null, 125, 130]));
      event.addActivity(activity);
    }

    const restored = EventImporterJSON.getEventFromJSON(event.toJSON({ format: 'legacy' }));
    const before = restored.getActivities().map(activity => activity.toJSON());
    expect(restored.getActivities().every(activity => !activity.getDistance())).toBe(true);
    EventUtilities.reGenerateStatsForEvent(restored);
    expect(restored.getDistance()).toBeUndefined();
    restored.setDistance(new DataDistance(42));
    EventUtilities.reGenerateStatsForEvent(restored);
    expect(restored.getDistance()?.getValue()).toBe(42);
    expect(restored.getActivities().map(activity => activity.toJSON())).toEqual(before);
  });
});


const clockFields = [DataTimerTime.type, DataDuration.type, DataElapsedTime.type, DataPause.type, DataMovingTime.type];

function clockLeg(start: number, end: number, values: readonly number[]) {
  const activity = new Activity(new Date(start), new Date(end), ActivityTypes.Cycling, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));
  const [timer, duration, elapsed, pause, moving] = values;
  [new DataTimerTime(timer), new DataDuration(duration), new DataElapsedTime(elapsed), new DataPause(pause), new DataMovingTime(moving), new DataDistance(0)].forEach(stat => activity.addStat(stat));

  return activity;
}

function clockValues(target: Activity | EventInterface) {
  return clockFields.map(type => target.getStat(type)?.getValue());
}

it('unions the actual active and paused support and keeps the independent event clock authoritative', () => {
  const event = new Event('Synthetic', new Date(0), new Date(12000), FileType.FIT);
  const left = clockLeg(0, 12000, [8, 8, 12, 4, 8]), right = clockLeg(0, 12000, [8, 8, 12, 4, 8]);
  left.setAllEvents([new DataStopEvent(2), new DataStartEvent(6)]);
  right.setAllEvents([new DataStopEvent(4), new DataStartEvent(8)]);
  event.addActivities([right, left]);
  const owned = new DataTimerTime(0);
  event.addStat(owned);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(clockValues(event)).toEqual([0, 10, 12, 2, 10]);
  expect(event.getTimer()).toBe(owned);
  event.removeStat(DataTimerTime.type);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(clockValues(event)).toEqual([10, 10, 12, 2, 10]);
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } }));

  for (const candidate of [event, selected, EventImporterJSON.getEventFromJSON(selected.toJSON())]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(clockValues(candidate)).toEqual([10, 10, 12, 2, 10]);
    expect(candidate.getActivities().map(activity => clockFields.map(type => activity.getStat(type)?.getValue()))).toEqual([[8, 8, 12, 4, 8], [8, 8, 12, 4, 8]]);
  }

  const before = event.toJSON();
  expect(() => right.editAndRecalculate(() => {
    right.setAllEvents([new DataStopEvent(2), new DataStartEvent(6)]);
    throw new Error('cancel');
  })).toThrow('cancel');
  expect(event.toJSON()).toEqual(before);
  right.editAndRecalculate(() => right.setAllEvents([new DataStopEvent(2), new DataStartEvent(6)]));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(clockValues(event)).toEqual([8, 8, 12, 4, 8]);
  event.removeActivity(right);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(clockValues(event)).toEqual([8, 8, 12, 4, 8]);
  event.addActivity(right);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(clockValues(event)).toEqual([8, 8, 12, 4, 8]);
});

it('places each clock independently and retains disjoint reported contributions', () => {
  const first = clockLeg(0, 12000, [8, 12, 12, 4, 3]), second = clockLeg(6000, 18000, [12, 12, 12, 0, 12]);
  const event = new Event('Synthetic', new Date(0), new Date(18000), FileType.FIT);
  event.addActivities([first, second]);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(clockValues(event)).toEqual([undefined, 18, 18, undefined, undefined]);
  first.setTimer(new DataTimerTime(0));
  first.setMovingTime(new DataMovingTime(0));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(clockValues(event)).toEqual([12, 18, 18, undefined, 12]);
  // Earlier legacy scalar values can contribute from a genuinely disjoint leg.
  const other = clockLeg(30000, 40000, [3, 5, 10, 2, 1]);
  event.addActivity(other);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(clockValues(event)).toEqual([15, 23, 28, undefined, 13]);
  expect(+event.endDate).toBe(40000);
  expect(clockValues(first)).toEqual([0, 12, 12, 4, 0]);
});

it('covers every nested activity without changing which leg supplies recovery', () => {
  const first = clockLeg(0, 28000, [28, 28, 28, 0, 28]), last = clockLeg(7000, 16000, [9, 9, 9, 0, 9]);
  first.addStat(new DataRecoveryTime(30));
  last.addStat(new DataRecoveryTime(7));
  const event = new Event('Synthetic', new Date(7000), new Date(16000), FileType.FIT);
  event.addActivities([last, first]);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(+event.startDate).toBe(0);
  expect(+event.endDate).toBe(28000);
  expect(clockValues(event)).toEqual([28, 28, 28, 0, 28]);
  expect(event.getLastActivity()).toBe(last);
  expect(event.getStat(DataRecoveryTime.type)?.getValue()).toBe(7);
});

it.each([-1, 0, 1])('preserves fractional leg boundaries across a %s ns gap at a large Date origin', gap => {
  const firstEnd = 20000000002, pieces = [[125001, firstEnd], [firstEnd + gap, 40000455999]];
  const epoch = Date.UTC(2020, 0, 1, 23, 59, 50);
  const event = new Event('Synthetic', new Date(epoch), new Date(epoch + 40000), FileType.FIT);
  const duration = pieces.reduce((sum, [a, b]) => sum + b - a, 0) + Math.min(gap, 0);

  for (const [a, b] of pieces.reverse()) {
    const elapsed = (b - a) / 1e9;
    const activity = clockLeg(epoch + Math.floor(a / 1e6), epoch + Math.floor(b / 1e6), [elapsed, elapsed, elapsed, 0, elapsed]);
    setRecordingTimeline(activity, { originFractionMs: a % 1e6 / 1e6, start: 0, end: (b - a) / 1e6 });
    event.addActivity(activity);
  }

  EventUtilities.reGenerateStatsForEvent(event);
  const direct = ActivityUtilities.getSummaryStatsForActivities(event.getActivities());
  const reopened = EventImporterJSON.getEventFromJSON(event.toJSON());
  EventUtilities.reGenerateStatsForEvent(reopened);

  for (const type of [DataTimerTime.type, DataDuration.type, DataElapsedTime.type, DataMovingTime.type]) {
    expect(event.getStat(type)?.getValue()).toBeCloseTo(duration / 1e9, 12);
    expect(reopened.getStat(type)?.getValue()).toBeCloseTo(duration / 1e9, 12);
    expect(direct.find(stat => stat.getType() === type)?.getValue()).toBeCloseTo(duration / 1e9, 12);
  }
});

it.each([8000, 5000, 4000])('does not place a retained generated clock on a pending activity ending at %s ms', requestedEnd => {
  const first = clockLeg(0, 10000, [10, 10, 10, 0, 10]);
  const second = clockLeg(5000, 15000, [10, 10, 10, 0, 10]);

  for (const stat of [new DataTimerTime(10), new DataDuration(10), new DataElapsedTime(10), new DataPause(0), new DataMovingTime(10)]) addGeneratedStat(first, stat);
  first.recalculate();
  const event = new Event('Synthetic', new Date(0), new Date(15000), FileType.FIT);
  event.addActivities([first, second]);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(clockValues(event)).toEqual([15, 15, 15, 0, 15]);
  const independent = new DataPause(0);
  event.addStat(independent);
  first.endDate.setTime(requestedEnd);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(clockValues(event)).toEqual([undefined, undefined, undefined, 0, undefined]);
  expect(event.getPause()).toBe(independent);
  first.endDate.setTime(10000);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(clockValues(event)).toEqual([15, 15, 15, 0, 15]);
});


it.each([true, false])('combines explicit GPX timer stops across concurrent legs (%s segmented)', async segmented => {
  const point = (seconds: number) => `<trkpt lat="0" lon="0"><time>${new Date(seconds * 1000).toISOString()}</time></trkpt>`;
  const event = await EventImporterGPX.getFromString(`<gpx version="1.1" creator="Synthetic"><trk><type>running</type><trkseg>${point(0)}${point(1)}${segmented ? '</trkseg><trkseg>' : ''}${point(19)}${point(20)}</trkseg></trk><trk><type>running</type><trkseg>${point(4)}${point(6)}</trkseg></trk></gpx>`, DOMParser);
  const first = event.getFirstActivity();
  first.setAllEvents([new DataStopEvent(8), new DataStartEvent(12)]);
  const selected = new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } });

  for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON(), selected)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getTimer()?.getValue()).toBe(16);
    expect(candidate.getStat(DataElapsedTime.type)?.getValue()).toBe(20);
  }

  first.setAllEvents([new DataStopEvent(0)]);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getTimer()?.getValue()).toBe(2);
  const before = event.toJSON();
  expect(() => first.editAndRecalculate!(() => {
    first.setAllEvents([]);
    throw new Error('cancel');
  })).toThrow('cancel');
  expect(event.toJSON()).toEqual(before);
  first.editAndRecalculate!(() => first.setAllEvents([]));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getTimer()?.getValue()).toBe(20);
});

it.each([DataDuration, DataPause])('withholds invalid disjoint %p totals while retaining independent event authority', Clock => {
  const event = new Event('Synthetic', new Date(0), new Date(30000), FileType.FIT);
  const first = clockLeg(0, 10000, [10, 10, 10, 0, 10]);
  const second = clockLeg(20000, 30000, [10, 10, 10, 0, 10]);
  first.addStat(new Clock(-3));
  event.addActivities([first, second]);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(Clock.type)).toBeUndefined();
  expect(event.getTimer()?.getValue()).toBe(20);
  const owned = new Clock(0);
  event.addStat(owned);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(Clock.type)).toBe(owned);
});

it('withholds generated clocks when a leg cannot be placed on the event timeline', () => {
  const event = new Event('Synthetic', new Date(0), new Date(15000), FileType.FIT);
  const first = clockLeg(0, 10000, [10, 10, 10, 0, 10]);
  const second = clockLeg(5000, 15000, [10, 10, 10, 0, 10]);
  event.addActivities([first, second]);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getTimer()?.getValue()).toBe(15);
  first.endDate.setTime(-1);
  const owned = new DataTimerTime(0);
  event.addStat(owned);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(clockValues(event)).toEqual([0, undefined, undefined, undefined, undefined]);
  expect(event.getTimer()).toBe(owned);
});
