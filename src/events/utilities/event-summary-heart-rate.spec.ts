import { Activity } from '../../activities/activity';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { ActivityTypes } from '../../activities/activity.types';
import { activeRecordingSegments, activeRecordingDurationMs } from '../../activities/active-recording-timeline';
import { Creator } from '../../creators/creator';
import { DataDuration } from '../../data/data.duration';
import { DataHeartRate } from '../../data/data.heart-rate';
import { DataHeartRateAvg } from '../../data/data.heart-rate-avg';
import { DataHeartRateMax } from '../../data/data.heart-rate-max';
import { DataHeartRateMin } from '../../data/data.heart-rate-min';
import { DataStartEvent } from '../../data/data.start-event';
import { DataStopEvent } from '../../data/data.stop-event';
import { DataTimerTime } from '../../data/data.timer-time';
import { isGeneratedStat } from '../../stats/generated-stat-ownership';
import { Stream } from '../../streams/stream';
import { isNativeStream } from '../../streams/stream-views';
import { FileType } from '../adapters/file-type.enum';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { Event } from '../event';
import { ActivityUtilities } from './activity.utilities';
import { EventUtilities } from './event.utilities';
import { aggregateEventHeartRate } from './measurement-aggregation';

const selected = new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } });

function leg(offset: number, values: Parameters<typeof Stream.fromSamples>[1], type = ActivityTypes.Cycling) {
  const activity = new Activity(new Date(offset), new Date(offset + 10000), type, new Creator('Synthetic'));

  activity.addStat(new DataTimerTime(10));
  activity.addStat(new DataDuration(10));
  activity.addStream(Stream.fromSamples(DataHeartRate.type, values));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

  return activity;
}

function eventFor(activities: Activity[]) {
  const event = new Event('Synthetic', new Date(0), new Date(30000), FileType.FIT);

  event.addActivities(activities);
  EventUtilities.reGenerateStatsForEvent(event);

  return event;
}

it('combines unrounded native supported duration and independently supplied timer estimates across sport legs', () => {
  const first = leg(0, [{ time: 0, value: 110 }, { time: 1000, value: 130 }, { time: 2000, value: 110 }]);
  const second = leg(10000, [160, 170, 170, 170, 180].map((value, index) => ({ time: index * 1000, value })), ActivityTypes.Transition);
  const event = eventFor([second, first]);

  for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON()), EventImporterJSON.getEventFromJSON(event.toJSON(), selected)]) {
    const child = candidate.getActivities().find(activity => +activity.startDate === 0)!;
    const before = child.toJSON();

    expect(child.getCalculationEvidence?.()?.aggregations?.find(item => item.family === DataHeartRateAvg.type)).toMatchObject({ numerator: 240000, denominator: 2000, weighting: 'measurement-integral' });
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataHeartRateAvg.type)?.getValue()).toBe(153);
    expect(candidate.getStat(DataHeartRateMin.type)?.getValue()).toBe(110);
    expect(candidate.getStat(DataHeartRateMax.type)?.getValue()).toBe(180);
    expect(child.toJSON()).toEqual(before);
    child.addStat(new DataHeartRateAvg(120));
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataHeartRateAvg.type)?.getValue()).toBe(134);
    expect(child.getCalculationEvidence?.()?.aggregations?.some(item => item.family === DataHeartRateAvg.type)).not.toBe(true);
    candidate.addStat(new DataHeartRateAvg(0));
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataHeartRateAvg.type)?.getValue()).toBe(0);
    expect(isGeneratedStat(candidate, DataHeartRateAvg.type)).toBe(false);
  }
});

it('pools isolated duplicate-resolved counts only when no timed contributions exist', () => {
  const first = leg(0, [{ time: 0, value: 194 }, { time: 0, value: 100 }, { time: 2750.25, value: 140, evidence: { discontinuityBefore: true } }]);
  const second = leg(10000, [{ time: 1500.125, value: 175 }]);
  const timed = leg(20000, [{ time: 500, value: 146 }, { time: 1500, value: 150 }]);

  for (const extra of [[], [timed]]) {
    const event = eventFor([first, second, ...extra]);

    for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON(), selected)]) {
      EventUtilities.reGenerateStatsForEvent(candidate);
      expect(candidate.getStat(DataHeartRateAvg.type)?.getValue()).toBe(extra.length ? 148 : 138);
      expect(candidate.getStat(DataHeartRateMax.type)?.getValue()).toBe(194);
      expect(candidate.getStat(DataHeartRateMin.type)?.getValue()).toBe(100);
    }
  }
});

it.each([[1, 140], [1.0000000000000002, 141], [1.0000000000000004, 141]])('rounds combined decimal terms once at %s ms', (duration, expected) => {
  const lower = leg(0, [{ time: 0, value: 140.1 }, { time: 1.0000000000000002, value: 140.1 }]);
  const higher = leg(10000, [{ time: 0, value: 140.9 }, { time: duration, value: 140.9 }]);
  const event = eventFor([higher, lower]);

  expect(lower.getCalculationEvidence()?.aggregations?.find(item => item.family === DataHeartRateAvg.type)?.exact).toBeDefined();

  for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON()), EventImporterJSON.getEventFromJSON(event.toJSON(), selected)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataHeartRateAvg.type)?.getValue()).toBe(expected);
  }
});

it('validates retained native integral admission and suppresses pending generated evidence without editing the child', () => {
  const first = leg(0, [{ time: 0, value: 110 }, { time: 1000, value: 130 }, { time: 2000, value: 110 }]);
  const second = leg(10000, [{ time: 0, value: 180 }, { time: 1000, value: 180 }]);
  const evidence = first.getCalculationEvidence()!;
  const contradiction = { ...evidence, aggregations: evidence.aggregations!.map(item => item.family === DataHeartRateAvg.type ? { ...item, numerator: 360000, denominator: 3000 } : item) };

  expect(() => first.setCalculationEvidence(contradiction)).toThrow(/heart-rate aggregation/);
  expect(first.getCalculationEvidence()).toEqual(evidence);
  const wire = first.toJSON();

  if (!Array.isArray(wire.streams)) throw new Error('Expected native recordings');

  const malformed = { ...wire, streams: wire.streams.map(stream => stream.sourceContext?.calculationEvidence ?
    { ...stream, sourceContext: { ...stream.sourceContext, calculationEvidence: contradiction } } : stream) };

  expect(() => EventImporterJSON.getActivityFromJSON(malformed, selected)).toThrow(/heart-rate aggregation/);
  first.getAllEvents().push(new DataStopEvent(1));
  const pending = first.toJSON();
  expect(aggregateEventHeartRate([first, second]).mean).toBeNull();
  expect(first.toJSON()).toEqual(pending);
  first.getAllEvents().pop();
  expect(aggregateEventHeartRate([first, second]).mean).toBe(140);
  first.addStat(new DataTimerTime(-1));
  expect(aggregateEventHeartRate([first, second]).mean).toBeNull();
});


it('refreshes native numerator and denominator after edits, shifted transfer and crop, with atomic rollback', () => {
  const activity = leg(0, [{ time: 0, value: 100 }, { time: 1000, value: 120 }, { time: 2000, value: 140 }]);
  const stream = activity.getStream(DataHeartRate.type), before = activity.toJSON();

  if (!isNativeStream(stream) || !stream.updateSample) throw new Error('Expected native heart rate');

  const id = stream.getSamples()[2].id;

  expect(() => activity.editAndRecalculate(() => {
    stream.updateSample!(id, 180);
    throw new Error('Abort');
  })).toThrow('Abort');
  expect(activity.toJSON()).toEqual(before);
  activity.editAndRecalculate(() => stream.updateSample!(id, 180));
  expect(activity.getCalculationEvidence()?.aggregations?.find(item => item.family === DataHeartRateAvg.type)).toMatchObject({ numerator: 260000, denominator: 2000 });
  const receiver = new Activity(new Date(0), new Date(11000), ActivityTypes.Cycling, new Creator('Synthetic'));

  receiver.transferStreamsFrom(activity, { alignment: { offsetMs: 1000 } });
  expect(receiver.getCalculationEvidence()?.aggregations?.find(item => item.family === DataHeartRateAvg.type)).toMatchObject({ numerator: 260000, denominator: 2000 });
  receiver.cropPrecise({ start: 2000, end: 3000 });
  expect(receiver.getCalculationEvidence()?.aggregations?.find(item => item.family === DataHeartRateAvg.type)).toMatchObject({ numerator: 150000, denominator: 1000 });
  expect(EventImporterJSON.getActivityFromJSON(receiver.toJSON(), selected).getStat(DataHeartRateAvg.type)?.getValue()).toBe(150);
});


it('admits the actual represented compressed heart-rate clock after fractional pauses', () => {
  const activity = new Activity(new Date(0), new Date(5000), ActivityTypes.Cycling, new Creator('Synthetic'));

  activity.setAllEvents([new DataStopEvent(22 / 7000), new DataStartEvent(1 + 22 / 11000), new DataStopEvent(2 + 22 / 13000), new DataStartEvent(3 + 22 / 17000)]);
  const ranges = activeRecordingSegments(activity), times = ranges.flatMap(({ start, end }) => [start, (start + end) / 2, end]);

  activity.addStream(Stream.fromSamples(DataHeartRate.type, times.map(time => ({ time, value: 120 }))));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
  const proof = activity.getCalculationEvidence()?.aggregations?.find(item => item.family === DataHeartRateAvg.type);

  expect(proof?.denominator).toBeGreaterThan(activeRecordingDurationMs(ranges));

  for (const options of [undefined, selected]) {
    const reopened = EventImporterJSON.getActivityFromJSON(activity.toJSON(), options);

    expect(reopened.getCalculationEvidence?.()?.aggregations?.find(item => item.family === DataHeartRateAvg.type)).toEqual(proof);
    expect(reopened.getStat(DataHeartRateAvg.type)?.getValue()).toBe(120);
  }
});

it.each([false, true])('rejects a detached exact denominator outside its measurement contract (count=%s)', count => {
  const source = new Activity(new Date(0), new Date(1000), ActivityTypes.Cycling, new Creator('Synthetic'));
  const rows = count ? [{ time: 0, value: 120 }] : [{ time: 0, value: 120 }, { time: 1000, value: 120 }];

  source.addStream(Stream.fromSamples(DataHeartRate.type, rows));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(source);
  const detached = EventImporterJSON.getActivityFromJSON(source.toJSON(), selected);
  const evidence = detached.getCalculationEvidence!()!, proof = evidence.aggregations!.find(item => item.family === DataHeartRateAvg.type)!;
  const scale = 21, unit = BigInt(`1${'0'.repeat(scale)}`);
  const denominator = BigInt(proof.denominator!) * unit, numerator = BigInt(proof.numerator!) * unit;
  const before = detached.toJSON();

  for (const change of count ? [BigInt(-1), BigInt(1)] : [BigInt(1)]) {
    const exact = { numerator: String(numerator), denominator: String(denominator + change), scale };
    const modified = { ...evidence, aggregations: evidence.aggregations!.map(item => item === proof ? { ...item, exact } : item) };

    expect(Number(`${exact.denominator}e-${scale}`)).toBe(proof.denominator);
    expect(() => detached.setCalculationEvidence!(modified)).toThrow(/heart-rate aggregation/);
    expect(detached.toJSON()).toEqual(before);

    if (!Array.isArray(before.streams)) throw new Error('Expected native recordings');

    const malformed = { ...before, streams: before.streams.map(stream => stream.sourceContext?.calculationEvidence ?
      { ...stream, sourceContext: { ...stream.sourceContext, calculationEvidence: modified } } : stream) };

    expect(() => EventImporterJSON.getActivityFromJSON(malformed)).toThrow(/heart-rate aggregation/);
    expect(() => EventImporterJSON.getActivityFromJSON(malformed, selected)).toThrow(/heart-rate aggregation/);
  }

  detached.setCalculationEvidence!(evidence);
  expect(EventImporterJSON.getActivityFromJSON(detached.toJSON(), selected).getCalculationEvidence?.()).toEqual(evidence);
});


it.each([0.1, Number.MIN_VALUE])('preserves a positive native heart-rate integral rounding to zero (%s)', value => {
  const source = leg(0, [{ time: 0, value }, { time: 0.1, value }]);
  const detached = EventImporterJSON.getActivityFromJSON(source.toJSON(), selected);
  const evidence = detached.getCalculationEvidence!()!, proof = evidence.aggregations!.find(item => item.family === DataHeartRateAvg.type)!;
  const before = detached.toJSON();
  const zero = { ...evidence, aggregations: evidence.aggregations!.map(item => item === proof ? { ...item, numerator: 0, exact: undefined } : item) };

  expect(proof.numerator === 0 ? BigInt(proof.exact!.numerator) > BigInt(0) : proof.numerator! > 0).toBe(true);
  expect(detached.getStat(DataHeartRateAvg.type)?.getValue()).toBe(0);
  expect(() => detached.setCalculationEvidence!(zero)).toThrow(/heart-rate aggregation/);
  expect(detached.toJSON()).toEqual(before);
  detached.setCalculationEvidence!(evidence);
  expect(EventImporterJSON.getActivityFromJSON(detached.toJSON(), selected).getStat(DataHeartRateAvg.type)?.getValue()).toBe(0);
  expect(aggregateEventHeartRate([detached]).mean).toBe(0);
});
