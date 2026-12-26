import { Activity } from '../../activities/activity';
import { ActivityTypes } from '../../activities/activity.types';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { Creator } from '../../creators/creator';
import { DataDistance } from '../../data/data.distance';
import { DataDuration } from '../../data/data.duration';
import { DataElapsedTime } from '../../data/data.elapsed-time';
import { DataTimerTime } from '../../data/data.timer-time';
import { Event } from '../event';
import type { EventInterface } from '../event.interface';
import { FileType } from '../adapters/file-type.enum';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { EventUtilities } from './event.utilities';
import { Stream } from '../../streams/stream';
import { isGeneratedStat } from '../../stats/generated-stat-ownership';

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
