import { Activity } from '../../activities/activity';
import { ActivityTypes } from '../../activities/activity.types';
import { setRecordingTimeline } from '../../activities/activity-recording-timeline';
import { Creator } from '../../creators/creator';
import { DataDistance } from '../../data/data.distance';
import { DataDuration } from '../../data/data.duration';
import { DataElapsedTime } from '../../data/data.elapsed-time';
import { fileActiveDuration } from './tss/tss-evaluation';
import { isGeneratedStat } from '../../stats/generated-stat-ownership';
import { DataTimerTime } from '../../data/data.timer-time';
import { DataPowerAvg } from '../../data/data.power-avg';
import { DataPowerWork } from '../../data/data.power-work';
import { DataPowerIntensityFactor } from '../../data/data.power-intensity-factor';
import { DataPowerBalanceLeft } from '../../data/data.power-balance-left';
import { DataPowerBalanceRight } from '../../data/data.power-balance-right';
import { DataFTP } from '../../data/data.ftp';
import { DataCriticalPower } from '../../data/data.critical-power';
import { DataWPrime } from '../../data/data.w-prime';
import { DataPowerPedalSmoothnessLeft } from '../../data/data.power-pedal-smoothness-left';
import { DataPowerTorqueEffectivenessRight } from '../../data/data.power-torque-effectiveness-right';
import { DataPowerZoneOneDuration } from '../../data/data.power-zone-one-duration';
import { DataPowerZoneTwoDuration } from '../../data/data.power-zone-two-duration';
import { DataPowerZoneThreeDuration } from '../../data/data.power-zone-three-duration';
import { DataPowerZoneFourDuration } from '../../data/data.power-zone-four-duration';
import { DataPowerZoneFiveDuration } from '../../data/data.power-zone-five-duration';
import { DataPowerZoneSixDuration } from '../../data/data.power-zone-six-duration';
import { DataPowerZoneSevenDuration } from '../../data/data.power-zone-seven-duration';
import { DataHeartRateZoneThreeDuration } from '../../data/data.heart-rate-zone-three-duration';
import { DataSpeedAvg } from '../../data/data.speed-avg';
import * as rollingIntervals from './normalized-intervals';
import { DataSpeedZoneThreeDuration } from '../../data/data.speed-zone-three-duration';
import { Lap } from '../../laps/lap';
import { LapTypes } from '../../laps/lap.types';
import { DataTrainingStressScore } from '../../data/data.training-stress-score';
import { DataEnergy } from '../../data/data.energy';
import { DataPowerMin } from '../../data/data.power-min';
import { DataPowerCurve, type DataPowerCurvePoint } from '../../data/data.power-curve';
import { DataPower } from '../../data/data.power';
import { DataPaceAvg, DataPaceAvgMinutesPerMile } from '../../data/data.pace-avg';
import { DataSwimPaceAvg } from '../../data/data.swim-pace-avg';
import { DataAirPowerAvg } from '../../data/data.air-power-avg';
import { DataEffortPaceAvg } from '../../data/data.effort-pace-avg';
import { DataPowerMax } from '../../data/data.power-max';
import { DataPowerNormalized } from '../../data/data.power-normalized';
import { DataHeartRate } from '../../data/data.heart-rate';
import { DataStopEvent } from '../../data/data.stop-event';
import { DataStartEvent } from '../../data/data.start-event';
import { Stream } from '../../streams/stream';
import { isNativeStream } from '../../streams/stream-views';
import { shiftRecordingTime } from '../../streams/recording-clock';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { aggregateEventPower } from './power-aggregation';
import type { NativeAggregationEvidence } from '../../activities/activity-calculation-evidence';
import { DataPowerWattsPerKg } from '../../data/data.power-watts-per-kg';
import { DataWeight } from '../../data/data.weight';
import { ActivityUtilities } from './activity.utilities';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { Event } from '../event';
import { FileType } from '../adapters/file-type.enum';
import { EventUtilities } from './event.utilities';

function leg(watts: number | null, seconds = 10, start = 0) {
  const a = new Activity(new Date(start), new Date(start + 100000), ActivityTypes.Cycling, new Creator('Synthetic'));
  a.addStat(new DataDistance(0));
  a.addStat(new DataDuration(99));
  a.addStat(new DataTimerTime(seconds));
  if (watts !== null) {
    a.addStat(new DataPowerAvg(watts));
    a.addStat(new DataPowerMax(watts));
  }
  return a;
}
const summary = (legs: Activity[]) => Object.assign({}, ...ActivityUtilities.getSummaryStatsForActivities(legs).map(s => s.toJSON()));

function nativeLeg(offset: number, duration: number, support: number, watts: number, weight: number, cuts: readonly number[] = []): Activity {
  const activity = new Activity(new Date(offset), new Date(offset + duration), ActivityTypes.Cycling, new Creator('Test'));

  if (offset % 1) setRecordingTimeline(activity, { originFractionMs: offset % 1, start: 0, end: duration });
  [new DataDuration(duration / 1000), new DataTimerTime(duration / 1000), new DataWeight(weight)].forEach(stat => activity.addStat(stat));
  const boundaries = [0, ...cuts, support];
  activity.addStream(Stream.fromSamples('Power', boundaries.slice(0, -1).map((time, index) =>
    ({ time, value: watts, evidence: { interval: { direction: 'starting', durationMs: shiftRecordingTime(boundaries[index + 1], -time) } } }))));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

  return activity;
}

it('combines actual native power integrals and rolling windows across independently timed legs', () => {
  const first = nativeLeg(0, 120000, 30000, 100, 50), second = nativeLeg(120000, 60000, 60000, 200, 100);
  const event = new Event('Synthetic', first.startDate, second.endDate, FileType.FIT);
  event.addActivities([second, first]);
  EventUtilities.reGenerateStatsForEvent(event);
  const selection = new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } });
  const normalized = Math.pow((100 ** 4 + 31 * 200 ** 4) / 32, 0.25);

  for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON()), EventImporterJSON.getEventFromJSON(event.toJSON(), selection)]) {
    const child = candidate.getFirstActivity(), before = child.toJSON();
    const evidence = child.getCalculationEvidence?.()?.aggregations;

    expect(evidence?.find(item => item.family === DataPowerAvg.type)).toMatchObject({ numerator: 3000000, denominator: 30000, support: [{ start: 0, end: 30000 }] });
    expect(evidence?.find(item => item.family === DataPowerNormalized.type)).toMatchObject({ numerator: 100 ** 4, denominator: 1 });
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataPowerAvg.type)?.getValue()).toBeCloseTo(500 / 3, 10);
    expect(candidate.getStat(DataPowerWattsPerKg.type)?.getValue()).toBe(2);
    expect(candidate.getStat(DataPowerNormalized.type)?.getValue()).toBeCloseTo(normalized, 10);
    expect(aggregateEventPower(candidate.getActivities()).normalized?.method).toBe('native');
    expect(child.toJSON()).toEqual(before);

    child.addStat(new DataPowerAvg(100));
    child.addStat(new DataPowerNormalized(210));
    child.addStat(new DataPowerWattsPerKg(0));
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataPowerAvg.type)?.getValue()).toBeCloseTo(400 / 3, 10);
    expect(candidate.getStat(DataPowerWattsPerKg.type)?.getValue()).toBeCloseTo(2 / 3, 10);
    expect(candidate.getStat(DataPowerNormalized.type)?.getValue()).toBe(205);
    expect(aggregateEventPower(candidate.getActivities()).normalized?.method).toBe('mixed');
    expect(child.getCalculationEvidence?.()?.aggregations?.some(item => item.family === DataPowerAvg.type)).not.toBe(true);
  }
});

it.each([30000, 31000])('counts only identical native rolling windows at a %s ms offset', offset => {
  const first = nativeLeg(0, 60000, 60000, 100, 50), second = nativeLeg(offset, 60000, 60000, 100, 50);
  const third = nativeLeg(offset + 60000, 60000, 60000, 300, 50);
  const mean = (100 * (offset + 60000) + 300 * 60000) / (offset + 120000);
  const windows = offset === 30000 ? 61 : 62, normalized = Math.pow((windows * 100 ** 4 + 31 * 300 ** 4) / (windows + 31), 0.25);
  const selection = new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } });

  for (const ordered of [[first, second, third], [third, second, first]]) {
    const event = new Event('Synthetic', first.startDate, third.endDate, FileType.FIT);
    event.addActivities(ordered);
    const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);

    for (const candidate of [event, selected, EventImporterJSON.getEventFromJSON(selected.toJSON(), selection)]) {
      const before = candidate.getActivities().map(activity => activity.toJSON());
      EventUtilities.reGenerateStatsForEvent(candidate);
      expect(candidate.getStat(DataPowerAvg.type)?.getValue()).toBeCloseTo(mean, 10);
      expect(candidate.getStat(DataPowerWattsPerKg.type)?.getValue()).toBeCloseTo(mean / 50, 10);
      expect(candidate.getStat(DataPowerNormalized.type)?.getValue()).toBeCloseTo(normalized, 10);
      expect(candidate.getActivities().map(activity => activity.toJSON())).toEqual(before);
    }
  }
});

it.each([0, 100, 200])('withholds uncertain overlapping reported power even where a scalar agrees (%s W)', watts => {
  const first = leg(100, 10), second = leg(watts, 20);
  first.addStat(new DataPowerNormalized(100));
  second.addStat(new DataPowerNormalized(watts));
  first.addStat(new DataWeight(50));
  second.addStat(new DataWeight(50));
  const selection = new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } });

  for (const ordered of [[first, second], [second, first]]) {
    const event = new Event('Synthetic', first.startDate, second.endDate, FileType.FIT);
    event.addActivities(ordered);

    for (const candidate of [event, EventImporterJSON.getEventFromJSON(event.toJSON()), EventImporterJSON.getEventFromJSON(event.toJSON(), selection)]) {
      const children = candidate.getActivities().map(activity => activity.toJSON());
      EventUtilities.reGenerateStatsForEvent(candidate);
      expect(candidate.getStat(DataPowerAvg.type)).toBeUndefined();
      expect(candidate.getStat(DataPowerNormalized.type)).toBeUndefined();
      expect(candidate.getStat(DataPowerWattsPerKg.type)).toBeUndefined();
      expect(candidate.getStat(DataPowerMax.type)?.getValue()).toBe(Math.max(100, watts));

      for (const Stat of [DataPowerAvg, DataPowerNormalized, DataPowerWattsPerKg]) candidate.addStat(new Stat(0));
      EventUtilities.reGenerateStatsForEvent(candidate);

      for (const Stat of [DataPowerAvg, DataPowerNormalized, DataPowerWattsPerKg]) expect(candidate.getStat(Stat.type)?.getValue()).toBe(0);
      expect(candidate.getActivities().map(activity => activity.toJSON())).toEqual(children);
    }
  }
});

it.each([{ cuts: [] }, { cuts: [10000, 45000] }])('recovers identical native power contributors after removing a conflict from a selected event ($cuts subdivisions)', ({ cuts }) => {
  const first = nativeLeg(0, 60000, 60000, 100, 50), second = nativeLeg(0, 60000, 60000, 100, 50, cuts);
  const conflict = nativeLeg(0, 60000, 60000, 300, 150);
  const event = new Event('Synthetic', first.startDate, first.endDate, FileType.FIT);
  event.addActivities([first, second, conflict]);
  const selection = new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } });
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);

  for (const candidate of [event, selected, EventImporterJSON.getEventFromJSON(selected.toJSON(), selection)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);

    for (const Stat of [DataPowerAvg, DataPowerNormalized, DataPowerWattsPerKg]) expect(candidate.getStat(Stat.type)).toBeUndefined();
    const removed = candidate.getActivities().find(activity => activity.getStat(DataPowerAvg.type)?.getValue() === 300)!;

    candidate.removeActivity(removed);
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataPowerAvg.type)?.getValue()).toBe(100);
    expect(candidate.getStat(DataPowerNormalized.type)?.getValue()).toBe(100);
    expect(candidate.getStat(DataPowerWattsPerKg.type)?.getValue()).toBe(2);
    const reopened = EventImporterJSON.getEventFromJSON(candidate.toJSON(), selection);

    EventUtilities.reGenerateStatsForEvent(reopened);
    expect(reopened.getStat(DataPowerAvg.type)?.getValue()).toBe(100);
    expect(reopened.getStat(DataPowerNormalized.type)?.getValue()).toBe(100);
    expect(reopened.getStat(DataPowerWattsPerKg.type)?.getValue()).toBe(2);
    candidate.addActivity(removed);
    EventUtilities.reGenerateStatsForEvent(candidate);

    for (const Stat of [DataPowerAvg, DataPowerNormalized, DataPowerWattsPerKg]) expect(candidate.getStat(Stat.type)).toBeUndefined();
  }
});

it.each([1234.000001, 999.99])('keeps the original fractional power projection when identical readings are repeated (%s ms)', support => {
  const first = nativeLeg(0, 4000, support, 0.1, 63), second = nativeLeg(0, 4000, support, 0.1, 63);
  const separate = new Activity(new Date(0), new Date(4000), ActivityTypes.Cycling, new Creator('Synthetic'));
  separate.addStat(new DataTimerTime(4));
  separate.addStat(new DataDuration(4));
  separate.addStat(new DataWeight(63));
  separate.addStream(Stream.fromSamples('Power', [{ time: 2000, value: 0.3, evidence: { interval: { direction: 'starting', durationMs: support } } }]));
  separate.recalculate();
  const single = aggregateEventPower([first]), withoutCopy = aggregateEventPower([first, separate]);
  const duplicate = aggregateEventPower([first, second]);
  expect(duplicate.mean).toBe(single.mean);
  expect(duplicate.relative).toBe(single.relative);
  const event = new Event('Synthetic', first.startDate, first.endDate, FileType.FIT);
  event.addActivities([first, second, separate]);
  const selection = new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } });
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);

  for (const candidate of [event, selected, EventImporterJSON.getEventFromJSON(selected.toJSON(), selection)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataPowerAvg.type)?.getValue()).toBe(withoutCopy.mean);
    expect(candidate.getStat(DataPowerWattsPerKg.type)?.getValue()).toBe(withoutCopy.relative);
  }
});

it.each([0, 1000])('visits rolling windows only for power contributors whose recordings can overlap (%s ms gap)', gap => {
  const first = nativeLeg(0, 60000, 60000, 100, 50), second = nativeLeg(60000 + gap, 60000, 60000, 300, 50);
  first.addStat(new DataSpeedAvg(2));
  const speed = new Activity(new Date(0), new Date(121000), ActivityTypes.Cycling, new Creator('Synthetic'));
  speed.addStat(new DataTimerTime(121));
  speed.addStat(new DataDuration(121));
  speed.addStat(new DataSpeedAvg(6));
  const event = new Event('Synthetic', first.startDate, second.endDate, FileType.FIT);
  event.addActivities([first, second, speed]);
  const selection = new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } });
  const normalize = jest.spyOn(rollingIntervals, 'normalizeIntervals');

  try {
    const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
    expect(normalize.mock.calls.some(([, , visit]) => visit !== undefined)).toBe(false);
    EventUtilities.reGenerateStatsForEvent(selected);
    expect(selected.getStat(DataPowerAvg.type)?.getValue()).toBe(200);
    const overlapping = new Event('Synthetic', first.startDate, second.endDate, FileType.FIT);
    overlapping.addActivities([first, nativeLeg(30000, 60000, 60000, 100, 50)]);
    normalize.mockClear();
    EventImporterJSON.getEventFromJSON(overlapping.toJSON(), selection);
    expect(normalize.mock.calls.some(([, , visit]) => visit !== undefined)).toBe(true);
  } finally {
    normalize.mockRestore();
  }
});

it('retains the original power overlap through selection, a held Date edit and its reversal', () => {
  const first = nativeLeg(0, 60000, 60000, 100, 50), second = nativeLeg(30000, 60000, 60000, 100, 50);
  const third = nativeLeg(90000, 60000, 60000, 300, 50);
  const event = new Event('Synthetic', first.startDate, third.endDate, FileType.FIT);
  event.addActivities([first, second, third]);
  EventUtilities.reGenerateStatsForEvent(event);
  const selection = new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } });
  const expected = Math.pow((61 * 100 ** 4 + 31 * 300 ** 4) / 92, 0.25);
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
  const wire = selected.toJSON(), changed = selected.toJSON();
  const result = changed.observationOverlaps?.find(proof => proof.family === DataPowerNormalized.type)?.result;

  if (!result) throw new Error('Expected retained rolling power evidence');
  expect(result.denominator).toBe(61);
  result.denominator++;
  expect(() => EventImporterJSON.getEventFromJSON(changed)).toThrow();
  expect(selected.toJSON()).toEqual(wire);
  first.endDate.setTime(50000);
  const held = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);

  for (const candidate of [held, EventImporterJSON.getEventFromJSON(held.toJSON(), selection)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);

    for (const Stat of [DataPowerAvg, DataPowerNormalized, DataPowerWattsPerKg]) expect(candidate.getStat(Stat.type)).toBeUndefined();
    candidate.getActivities()[0].endDate.setTime(60000);
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataPowerAvg.type)?.getValue()).toBe(180);
    expect(candidate.getStat(DataPowerWattsPerKg.type)?.getValue()).toBeCloseTo(3.6, 10);
    expect(candidate.getStat(DataPowerNormalized.type)?.getValue()).toBeCloseTo(expected, 10);
  }
});

it('withholds measured and estimated power means for contradictory or rejected timer evidence', () => {
  const selection = new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } });

  for (const timer of [-1, NaN, Infinity, 121.125]) {
    for (const measured of [true, false]) {
      const first = nativeLeg(0, 120000, 30000, 100, 50), second = nativeLeg(120000, 60000, 60000, 300, 75);

      if (!measured) first.addStat(new DataPowerAvg(100));
      first.addStat(new DataTimerTime(timer));
      first.addStat(new DataElapsedTime(120));

      for (const candidate of [first, EventImporterJSON.getActivityFromJSON(first.toJSON()), EventImporterJSON.getActivityFromJSON(first.toJSON(), selection)]) {
        expect(aggregateEventPower([candidate, second]).mean).toBeNull();
        expect(aggregateEventPower([candidate, second]).relative).toBeNull();
      }
    }
  }

  const first = leg(100, 100.5), second = leg(300, 80, 100000);

  first.addStat(new DataElapsedTime(100));
  expect(aggregateEventPower([first, leg(300, 80)]).mean).toBeNull();
  expect(aggregateEventPower([first, second]).mean).toBeCloseTo((100 * 100.5 + 300 * 80) / 180.5, 10);
  first.removeStat(DataTimerTime.type);
  fileActiveDuration.set(first, null);
  expect(aggregateEventPower([first, second]).mean).toBeNull();
  expect(aggregateEventPower([EventImporterJSON.getActivityFromJSON(first.toJSON()), second]).mean).toBeNull();
});

it('uses the reconstructed current timer instead of former-window independent timing', () => {
  const first = leg(100, 100), second = leg(300, 60, 100000);

  first.addStat(new DataElapsedTime(100));
  first.addStat(new DataDuration(100));
  ActivityUtilities.cropTime(first, new Date(20000), new Date(80000));
  expect(first.getTimer()?.getValue()).toBe(100);
  expect(aggregateEventPower([first, leg(300, 60)]).mean).toBeNull();
  expect(aggregateEventPower([first, second]).mean).toBe(200);
  expect(aggregateEventPower([EventImporterJSON.getActivityFromJSON(first.toJSON()), second]).mean).toBe(200);
});

it('refreshes generated relative power from current parents and preserves independently supplied ratios', () => {
  const selection = new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } });
  const first = nativeLeg(0, 120000, 60000, 100, 50), second = nativeLeg(120000, 60000, 60000, 300, 75);
  const wire = first.toJSON();

  for (const child of [first, EventImporterJSON.getActivityFromJSON(wire), EventImporterJSON.getActivityFromJSON(wire, selection)]) {
    child.addStat(new DataWeight(100));
    const before = child.toJSON();

    expect(aggregateEventPower([child, second]).relative).toBe(2.5);
    expect(child.toJSON()).toEqual(before);
    expect(ActivityUtilities.getSummaryStatsForActivities([child]).find(stat => stat.getType() === DataPowerWattsPerKg.type)?.getValue()).toBe(1);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(child);
    expect(child.getStat(DataPowerWattsPerKg.type)?.getValue()).toBe(1);
    expect(isGeneratedStat(child, DataPowerWattsPerKg.type)).toBe(true);
    child.removeStat(DataWeight.type);
    expect(child.getStat(DataPowerWattsPerKg.type)).toBeUndefined();
    expect(aggregateEventPower([child, second]).relative).toBe(4);
    expect(aggregateEventPower([EventImporterJSON.getActivityFromJSON(child.toJSON()), second]).relative).toBe(4);
    child.addStat(new DataWeight(50));
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(child);
    expect(child.getStat(DataPowerWattsPerKg.type)?.getValue()).toBe(2);
    child.addStat(new DataPowerAvg(200));
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(child);
    expect(child.getStat(DataPowerWattsPerKg.type)?.getValue()).toBe(4);
    child.removeStat(DataPowerAvg.type);
    expect(child.getStat(DataPowerWattsPerKg.type)).toBeUndefined();
    expect(aggregateEventPower([child, second]).relative).toBe(4);
    child.addStat(new DataPowerAvg(200));
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(child);
    child.addStat(new DataWeight(0));
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(child);
    expect(child.getStat(DataPowerWattsPerKg.type)).toBeUndefined();
    child.addStat(new DataPowerWattsPerKg(0));
    child.removeStat(DataWeight.type);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(child);
    expect(child.getStat(DataPowerWattsPerKg.type)?.getValue()).toBe(0);
    expect(isGeneratedStat(child, DataPowerWattsPerKg.type)).toBe(false);
  }
});

it('retains existing independent evidence and the native family admission limit', () => {
  const activity = nativeLeg(0, 60000, 30000, 100, 50);

  const supplied: NativeAggregationEvidence = { evidenceVersion: 1, calculationVersion: 1, family: DataPowerAvg.type,
    provenance: 'device', validity: 'valid', weighting: 'active-timer-estimate', numerator: 6000, denominator: 60, recordings: [] };

  const aggregations = [supplied, ...Array.from({ length: 1023 }, (_, index) => ({ ...supplied, family: `Historical ${index}`, provenance: 'historical' as const }))];
  activity.setCalculationEvidence({ aggregations });
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
  expect(activity.getCalculationEvidence()?.aggregations).toEqual(aggregations);
  const restored = EventImporterJSON.getActivityFromJSON(activity.toJSON());

  expect(restored.getCalculationEvidence?.()?.aggregations).toEqual(aggregations);
  const wire = activity.toJSON();
  const retained = EventImporterJSON.getActivityFromJSON(wire, new ActivityParsingOptions({ streams: { includeTypes: ['Power'] } }));

  expect(retained.getCalculationEvidence?.()?.aggregations).toEqual(aggregations);
  expect(() => EventImporterJSON.getActivityFromJSON(wire, new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } })))
    .toThrow('Native aggregation evidence limit prevents preserving selected measurement support');
  expect(activity.toJSON()).toEqual(wire);
});

it.each(['device', 'historical'] as const)('retains independently admitted %s evidence alongside generated power support', provenance => {
  const first = nativeLeg(0, 120000, 30000, 100, 50), second = nativeLeg(120000, 60000, 60000, 200, 100);

  const external: NativeAggregationEvidence[] = [DataPowerAvg.type, DataPowerNormalized.type].map(family => ({
    family, provenance, evidenceVersion: 1, calculationVersion: 1, validity: 'valid', weighting: 'active-timer-estimate',
    numerator: 12000, denominator: 120, recordings: []
  }));

  first.setCalculationEvidence({ aggregations: external });
  const event = new Event('Synthetic', first.startDate, second.endDate, FileType.FIT);
  event.addActivities([first, second]);
  const wire = event.toJSON(), selection = new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } });
  const selected = EventImporterJSON.getEventFromJSON(wire, selection);
  const normalized = Math.pow((100 ** 4 + 31 * 200 ** 4) / 32, 0.25);

  expect(first.getCalculationEvidence()?.generatedAggregations).toBeUndefined();
  expect(EventImporterJSON.getEventFromJSON(wire).getFirstActivity().getCalculationEvidence?.()?.generatedAggregations).toBeUndefined();

  for (const candidate of [selected, EventImporterJSON.getEventFromJSON(selected.toJSON()), EventImporterJSON.getEventFromJSON(selected.toJSON(), selection)]) {
    const child = candidate.getFirstActivity(), evidence = child.getCalculationEvidence!()!;

    expect(evidence.aggregations).toEqual(external);
    expect(evidence.generatedAggregations?.find(item => item.family === DataPowerAvg.type)).toMatchObject({ numerator: 3000000, denominator: 30000 });
    expect(evidence.generatedAggregations?.find(item => item.family === DataPowerNormalized.type)).toMatchObject({ numerator: 100 ** 4, denominator: 1 });
    expect(aggregateEventPower(candidate.getActivities()).mean).toBeCloseTo(500 / 3, 10);
    expect(aggregateEventPower(candidate.getActivities()).normalized?.value).toBeCloseTo(normalized, 10);
    expect(child.clone!().getCalculationEvidence?.()).toEqual(evidence);
    child.addStat(new DataPowerAvg(100));
    expect(child.getCalculationEvidence?.()?.aggregations).toEqual(external);
    expect(child.getCalculationEvidence?.()?.generatedAggregations?.map(item => item.family)).toEqual([DataPowerNormalized.type]);
  }

  expect(event.toJSON()).toEqual(wire);
});

it('validates generated companions through the same proof admission and combined envelope limit', () => {
  const activity = nativeLeg(0, 60000, 60000, 100, 50);
  const original = activity.getCalculationEvidence()!.aggregations!.find(item => item.family === DataPowerAvg.type)!;

  const supplied: NativeAggregationEvidence = { evidenceVersion: 1, calculationVersion: 1, family: DataPowerAvg.type,
    provenance: 'device', validity: 'valid', weighting: 'active-timer-estimate', numerator: 6000, denominator: 60, recordings: [] };

  const external = [supplied, ...Array.from({ length: 1022 }, (_, index) => ({ ...supplied, family: `External ${index}` }))];
  const proof = { aggregations: external, generatedAggregations: [original] };
  activity.setCalculationEvidence(proof);
  const wire = activity.toJSON();

  expect(EventImporterJSON.getActivityFromJSON(wire).getCalculationEvidence?.()).toEqual(proof);

  if (!Array.isArray(wire.streams)) throw new Error('Expected native recordings');

  const malformed = [
    { aggregations: [supplied, supplied], generatedAggregations: [original] },
    { aggregations: [original], generatedAggregations: [original] },
    { aggregations: [], generatedAggregations: [original] },
    { aggregations: [supplied], generatedAggregations: [original, original] },
    { aggregations: [supplied], generatedAggregations: [{ ...original, provenance: 'historical' as const }] },
    { aggregations: [supplied], generatedAggregations: [{ ...original, numerator: original.numerator! * 2 }] },
    { aggregations: [supplied], generatedAggregations: [{ ...original, numerator: 3000000, denominator: 30000, support: [{ start: 0, end: 30000 }] }] },
    { aggregations: [...external, { ...supplied, family: 'Extra' }], generatedAggregations: [original] }
  ];

  for (const candidate of malformed) {
    expect(() => activity.setCalculationEvidence(candidate)).toThrow();
    expect(activity.toJSON()).toEqual(wire);

    const invalidWire = { ...wire, streams: wire.streams.map(stream => stream.sourceContext?.calculationEvidence ?
      { ...stream, sourceContext: { ...stream.sourceContext, calculationEvidence: candidate } } : stream) };

    expect(() => EventImporterJSON.getActivityFromJSON(invalidWire)).toThrow();
    expect(() => EventImporterJSON.getActivityFromJSON(invalidWire, new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } }))).toThrow();
  }

  const unavailable = { ...original, validity: 'unavailable' as const, numerator: null, denominator: null, support: undefined };

  activity.setCalculationEvidence({ aggregations: [supplied], generatedAggregations: [unavailable] });
  const detached = EventImporterJSON.getActivityFromJSON(activity.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } }));

  expect(detached.getCalculationEvidence?.()?.generatedAggregations).toEqual([unavailable]);
  expect(() => detached.setCalculationEvidence!({ aggregations: [supplied], generatedAggregations: [{ ...unavailable, weighting: 'active-timer-estimate' }] })).toThrow();
  expect(detached.getCalculationEvidence?.()?.generatedAggregations).toEqual([unavailable]);

  activity.setCalculationEvidence({ aggregations: [original] });
  expect(activity.getCalculationEvidence()?.generatedAggregations).toBeUndefined();
  expect(activity.getCalculationEvidence()?.aggregations).toEqual([original]);
  activity.setCalculationEvidence();
  expect(activity.getCalculationEvidence()).toBeUndefined();
});

it('promotes surviving calculated support when an external association is removed', () => {
  const activity = nativeLeg(0, 60000, 30000, 100, 50);
  const temperature = Stream.fromSamples('Temperature', [{ time: 0, value: 20 }]);

  activity.addStream(temperature);
  activity.recalculate();
  const original = activity.getCalculationEvidence()!.aggregations!.find(item => item.family === DataPowerAvg.type)!;

  const supplied: NativeAggregationEvidence = { evidenceVersion: 1, calculationVersion: 1, family: DataPowerAvg.type,
    provenance: 'historical', validity: 'valid', weighting: 'active-timer-estimate', numerator: 6000, denominator: 60,
    recordings: [{ type: temperature.type, revision: temperature.getRecordingRevision() }] };

  activity.setCalculationEvidence({ aggregations: [supplied], generatedAggregations: [original] });
  activity.removeStream(temperature);
  const retained = activity.getCalculationEvidence();

  expect(retained?.aggregations?.find(item => item.family === DataPowerAvg.type)).toEqual(original);
  expect(retained?.generatedAggregations).toBeUndefined();
  expect(EventImporterJSON.getActivityFromJSON(activity.toJSON()).getCalculationEvidence?.()).toEqual(retained);
});

it('rejects native aggregation counts that cannot fit their recorded support', () => {
  const activity = nativeLeg(0, 120000, 60000, 100, 50);
  const evidence = activity.getCalculationEvidence()!;
  const original = evidence.aggregations!;
  const selection = new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } });

  for (const [family, changed] of [[DataPowerAvg.type, { numerator: 12000000, denominator: 120000 }],
    [DataPowerNormalized.type, { numerator: 3100 * 100 ** 4, denominator: 3100 }],
    [DataPowerNormalized.type, { numerator: 100 ** 4, denominator: 1, support: [{ start: 0, end: 29999 }] }],
    [DataPowerAvg.type, { numerator: 3000000, denominator: 30000, support: [{ start: 0, end: 30000 }] }]] as const) {
    const aggregations = original.map(item => item.family === family ? { ...item, ...changed } : item);
    expect(() => activity.setCalculationEvidence({ ...evidence, aggregations })).toThrow(/native power aggregation/i);
    expect(activity.getCalculationEvidence()).toEqual(evidence);
    const wire = activity.toJSON();

    if (!Array.isArray(wire.streams)) throw new Error('Expected native recordings');

    const malformed = { ...wire, streams: wire.streams.map(stream => stream.sourceContext?.calculationEvidence ?
      { ...stream, sourceContext: { ...stream.sourceContext, calculationEvidence: { ...evidence, aggregations } } } : stream) };

    expect(() => EventImporterJSON.getActivityFromJSON(malformed)).toThrow(/native power aggregation/i);
    expect(() => EventImporterJSON.getActivityFromJSON(malformed, selection)).toThrow(/native power aggregation/i);
  }
});

it('rejects contradictory mean and rolling evidence even after the original Power stream was omitted', () => {
  const first = nativeLeg(0, 120000, 60000, 100, 50);
  const selection = new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } });
  const detached = EventImporterJSON.getActivityFromJSON(first.toJSON(), selection);
  const evidence = detached.getCalculationEvidence!()!;
  const original = evidence.aggregations!;
  const wire = detached.toJSON();

  if (!Array.isArray(wire.streams)) throw new Error('Expected native recordings');

  const changes = [
    [DataPowerNormalized.type, { numerator: 61 * 100 ** 4, denominator: 61, support: [{ start: 0, end: 90000 }] }],
    [DataPowerNormalized.type, { support: [{ start: 1000, end: 61000 }] }],
    [DataPowerAvg.type, { numerator: 4500000, denominator: 45000, support: [{ start: 0, end: 45000 }] }],
    [DataPowerAvg.type, { support: [{ start: 0, end: 30000 }, { start: 30001, end: 60001 }] }],
    [DataPowerNormalized.type, { recordings: [{ type: 'Power', revision: original.find(item => item.family === DataPowerNormalized.type)!.recordings[0].revision + 1 }] }]
  ] as const;

  for (const [family, changed] of changes) {
    const modified = original.map(item => item.family === family ? { ...item, ...changed } : item);

    for (const aggregations of [modified, [...modified].reverse()]) {
      expect(() => detached.setCalculationEvidence!({ ...evidence, aggregations })).toThrow(/native power aggregation/i);
      expect(detached.toJSON()).toEqual(wire);

      const malformed = { ...wire, streams: wire.streams.map(stream => stream.sourceContext?.calculationEvidence ?
        { ...stream, sourceContext: { ...stream.sourceContext, calculationEvidence: { ...evidence, aggregations } } } : stream) };

      expect(() => EventImporterJSON.getActivityFromJSON(malformed)).toThrow(/native power aggregation/i);
      expect(() => EventImporterJSON.getActivityFromJSON(malformed, selection)).toThrow(/native power aggregation/i);
    }
  }

  for (const family of [DataPowerAvg.type, DataPowerNormalized.type]) {
    const aggregations = original.filter(item => item.family === family);

    detached.setCalculationEvidence!({ ...evidence, aggregations });
    expect(EventImporterJSON.getActivityFromJSON(detached.toJSON()).getCalculationEvidence?.()?.aggregations).toEqual(aggregations);
  }
});

it('requires rolling proof to respect timer splits, shifted tails and the prior applied timer', () => {
  const selection = new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } });
  const source = nativeLeg(0, 120000, 60000, 100, 50);

  source.editAndRecalculate(() => source.setAllEvents([new DataStopEvent(30), new DataStartEvent(30)]));
  const split = EventImporterJSON.getActivityFromJSON(source.toJSON(), selection);
  const evidence = split.getCalculationEvidence!()!;
  const rolling = evidence.aggregations!.find(item => item.family === DataPowerNormalized.type)!;

  expect(rolling.support).toEqual([{ start: 0, end: 30000 }, { start: 30000, end: 60000 }]);
  expect(() => split.setCalculationEvidence!({ aggregations: [{ ...rolling, support: [{ start: 0, end: 60000 }], numerator: 31 * 100 ** 4, denominator: 31 }] })).toThrow(/rolling support/i);
  source.editAndRecalculate(() => source.setAllEvents([new DataStopEvent(59.999)]));
  const stopped = EventImporterJSON.getActivityFromJSON(source.toJSON(), selection);
  const stoppedEvidence = stopped.getCalculationEvidence!()!;
  const stoppedRolling = stoppedEvidence.aggregations!.find(item => item.family === DataPowerNormalized.type)!;
  const forged = { ...stoppedRolling, support: [{ start: 0, end: 59999 }], numerator: 31 * 100 ** 4, denominator: 31 };

  expect(() => stopped.setCalculationEvidence!({ aggregations: [forged] })).toThrow(/rolling support/i);
  stopped.getAllEvents()[0].setValue(120);
  const pending = EventImporterJSON.getActivityFromJSON(stopped.toJSON(), selection);

  expect(pending.getCalculationEvidence!()).toEqual(stoppedEvidence);
  expect(() => pending.setCalculationEvidence!({ aggregations: [forged] })).toThrow(/rolling support/i);
  pending.getAllEvents()[0].setValue(59.999);
  expect(pending.getCalculationEvidence!()).toEqual(stoppedEvidence);
});

it('requires known terminal-window evidence to agree with selected rolling support', () => {
  const selection = new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } });

  for (const dense of [false, true]) for (const stopped of [false, true]) {
    const source = new Activity(new Date(0), new Date(30999), ActivityTypes.Cycling, new Creator('Synthetic'));

    const samples = dense ? Array.from({ length: 31 }, (_, index) => ({ time: index * 1000, value: 100 })) : [
      { time: 0, value: 100, evidence: { interval: { direction: 'starting' as const, durationMs: 30000 } } },
      { time: 30000, value: 100, evidence: { interval: { direction: 'starting' as const, durationMs: 999 } } }
    ];

    source.addStream(Stream.fromSamples('Power', samples));
    source.addStat(new DataTimerTime(30.999));
    source.addStat(new DataDuration(30.999));

    if (stopped) source.setAllEvents([new DataStopEvent(30.999)]);
    source.recalculate();
    const detached = EventImporterJSON.getActivityFromJSON(source.toJSON(), selection);
    const wire = detached.toJSON(), evidence = detached.getCalculationEvidence!()!;
    const known = wire.recording!.calculationState!.powerRollingTails;
    const expected = dense && !stopped ? 2 : 1;

    expect(known).toHaveLength(dense ? 1 : 0);
    expect(evidence.aggregations!.find(item => item.family === DataPowerNormalized.type)?.denominator).toBe(expected);
    detached.setCalculationEvidence!(evidence);
    expect(EventImporterJSON.getActivityFromJSON(detached.toJSON()).getCalculationEvidence!()).toEqual(evidence);
    const count = 3 - expected;

    const aggregations = evidence.aggregations!.map(item => item.family === DataPowerNormalized.type ?
      { ...item, numerator: count * 100 ** 4, denominator: count, support: [{ start: 0, end: count === 2 ? 30999 : 30000 }] } : item);

    const contradicted = { ...evidence, aggregations };

    expect(() => detached.setCalculationEvidence!(contradicted)).toThrow(/rolling support/i);
    expect(detached.toJSON()).toEqual(wire);

    if (!Array.isArray(wire.streams)) throw new Error('Expected native recordings');

    const malformed = { ...wire, streams: wire.streams.map(stream => stream.sourceContext?.calculationEvidence ?
      { ...stream, sourceContext: { ...stream.sourceContext, calculationEvidence: contradicted } } : stream) };

    expect(() => EventImporterJSON.getActivityFromJSON(malformed)).toThrow(/rolling support/i);
    expect(() => EventImporterJSON.getActivityFromJSON(malformed, selection)).toThrow(/rolling support/i);

    if (!stopped) {
      const historical = { ...malformed, recording: { ...wire.recording!, calculationState: {
        ...wire.recording!.calculationState!, powerRollingTails: undefined
      } } };

      const reopened = EventImporterJSON.getActivityFromJSON(historical);

      expect(reopened.getCalculationEvidence!()).toEqual(contradicted);
      reopened.setCalculationEvidence!(contradicted);
    }

    if (dense && stopped) {
      const truncated = { ...evidence, aggregations: evidence.aggregations!.map(item => item.family === DataPowerAvg.type ?
        { ...item, numerator: 3000000, denominator: 30000, support: [{ start: 0, end: 30000 }] } : item) };

      const altered = { ...wire, streams: wire.streams.map(stream => stream.sourceContext?.calculationEvidence ?
        { ...stream, sourceContext: { ...stream.sourceContext, calculationEvidence: truncated } } : stream) };

      expect(() => detached.setCalculationEvidence!(truncated)).toThrow(/terminal support/i);
      expect(detached.toJSON()).toEqual(wire);
      expect(() => EventImporterJSON.getActivityFromJSON(altered, selection)).toThrow(/terminal support/i);
      detached.getAllEvents().pop();
      const pending = EventImporterJSON.getActivityFromJSON(detached.toJSON(), selection);

      expect(pending.getCalculationEvidence!()).toEqual(evidence);
      expect(() => pending.setCalculationEvidence!(truncated)).toThrow(/terminal support/i);
    }

    if (dense && !stopped) {
      detached.getAllEvents().push(new DataStopEvent(30.999));
      const pending = EventImporterJSON.getActivityFromJSON(detached.toJSON(), selection);

      expect(pending.getCalculationEvidence!()).toEqual(evidence);
      pending.setCalculationEvidence!(evidence);
      pending.getAllEvents().pop();
      expect(pending.getCalculationEvidence!()).toEqual(evidence);
    }
  }
});

it('validates a blocked rolling tail on the original fractional run clock', () => {
  const selection = new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } });

  for (const offset of [6000 + 1 / 3, 6000 + 1000 / 59, 2000 / 3, 125.125]) {
    const source = new Activity(new Date(0), new Date(60000), ActivityTypes.Cycling, new Creator('Synthetic'));

    source.addStream(Stream.fromSamples('Power', Array.from({ length: 60 }, (_, index) => ({ time: index * 1000, value: 100 }))));
    source.recalculate();
    source.cropPrecise({ start: 0, end: 59999 });
    const receiver = new Activity(new Date(0), new Date(80000), ActivityTypes.Cycling, new Creator('Synthetic'));

    receiver.transferStreamsFrom(source, { alignment: { offsetMs: offset } });
    const end = shiftRecordingTime(offset, 59999), normalEnd = shiftRecordingTime(offset, 59000);

    receiver.editAndRecalculate(() => receiver.setAllEvents([new DataStopEvent((end + .5) / 1000)]));
    const evidence = receiver.getCalculationEvidence()!;
    const normal = evidence.aggregations!.find(item => item.family === DataPowerNormalized.type)!;

    expect(normal).toMatchObject({ denominator: 30, support: [{ start: offset, end: normalEnd }] });

    for (const candidate of [receiver, EventImporterJSON.getActivityFromJSON(receiver.toJSON()), EventImporterJSON.getActivityFromJSON(receiver.toJSON(), selection)]) {
      const before = candidate.toJSON();

      candidate.setCalculationEvidence!(evidence);
      expect(candidate.toJSON()).toEqual(before);
      const earlier = { ...normal, numerator: 29 * 100 ** 4, denominator: 29, support: [{ start: offset, end: shiftRecordingTime(offset, 58000) }] };

      expect(() => candidate.setCalculationEvidence!({ ...evidence, aggregations: [earlier] })).toThrow(/rolling support/i);
      expect(candidate.toJSON()).toEqual(before);
      const stop = candidate.getAllEvents().pop()!;

      const pending = EventImporterJSON.getActivityFromJSON(candidate.toJSON(), selection);

      expect(pending.getCalculationEvidence!()).toEqual(evidence);
      pending.setCalculationEvidence!(evidence);
      expect(aggregateEventPower([pending]).normalized).toBeNull();
      candidate.getAllEvents().push(stop);
    }

    receiver.editAndRecalculate(() => receiver.setAllEvents([]));
    expect(receiver.getCalculationEvidence()!.aggregations!.find(item => item.family === DataPowerNormalized.type)).toMatchObject({ denominator: 31, support: [{ start: offset, end }] });
  }
});

it('admits historical native power evidence before narrowing while the original survives', () => {
  const first = nativeLeg(0, 120000, 30000, 100, 50), second = nativeLeg(120000, 60000, 60000, 200, 100);
  first.setCalculationEvidence();
  second.setCalculationEvidence();
  const event = new Event('Synthetic', first.startDate, second.endDate, FileType.FIT);
  event.addActivities([first, second]);
  const wire = event.toJSON(), restored = EventImporterJSON.getEventFromJSON(wire);
  const before = restored.toJSON();
  const selected = EventImporterJSON.getEventFromJSON(wire, new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } }));

  expect(aggregateEventPower(restored.getActivities()).mean).toBeCloseTo(500 / 3, 10);
  expect(aggregateEventPower(restored.getActivities()).normalized?.method).toBe('native');
  expect(restored.toJSON()).toEqual(before);

  for (const candidate of [selected, EventImporterJSON.getEventFromJSON(selected.toJSON())]) {
    expect(aggregateEventPower(candidate.getActivities()).mean).toBeCloseTo(500 / 3, 10);
    expect(aggregateEventPower(candidate.getActivities()).normalized?.method).toBe('native');
  }

  // An older document already missing its original recording cannot recover
  // measured support or rolling-window counts from the saved summary alone.
  selected.getActivities().forEach(activity => activity.setCalculationEvidence?.());
  const detached = EventImporterJSON.getEventFromJSON(selected.toJSON());

  expect(aggregateEventPower(detached.getActivities()).mean).toBeCloseTo(400 / 3, 10);
  expect(aggregateEventPower(detached.getActivities()).normalized?.method).toBe('reported-only');
});

it('retains the applied native proof during a pending timer edit without using it prematurely', () => {
  const first = nativeLeg(0, 60000, 60000, 100, 50), second = nativeLeg(60000, 60000, 60000, 300, 75);
  first.setAllEvents([new DataStopEvent(60)]);
  first.recalculate();
  first.getAllEvents()[0].setValue(30);
  const selection = new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } });

  for (const candidate of [first, EventImporterJSON.getActivityFromJSON(first.toJSON()), EventImporterJSON.getActivityFromJSON(first.toJSON(), selection)]) {
    expect(aggregateEventPower([candidate, second]).mean).toBeNull();
    expect(aggregateEventPower([candidate, second]).relative).toBeNull();
    expect(aggregateEventPower([candidate, second]).normalized).toBeNull();
    candidate.getAllEvents()[0].setValue(60);
    expect(aggregateEventPower([candidate, second]).mean).toBe(200);
    expect(aggregateEventPower([candidate, second]).normalized?.value).toBeCloseTo(Math.pow((100 ** 4 + 300 ** 4) / 2, 0.25), 10);
  }
});

it('keeps independently supplied watts and timer eligible for relative power during a pending timer edit', () => {
  const first = nativeLeg(0, 120000, 60000, 100, 50), second = nativeLeg(120000, 60000, 60000, 300, 75);

  first.addStat(new DataPowerAvg(100));
  first.recalculate();
  expect(isGeneratedStat(first, DataPowerWattsPerKg.type)).toBe(true);
  first.getAllEvents().push(new DataStopEvent(30));
  const selection = new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } });

  for (const candidate of [first, EventImporterJSON.getActivityFromJSON(first.toJSON()), EventImporterJSON.getActivityFromJSON(first.toJSON(), selection)]) {
    const before = candidate.toJSON();

    expect(aggregateEventPower([candidate, second]).mean).toBeCloseTo(500 / 3, 10);
    expect(aggregateEventPower([candidate, second]).relative).toBeCloseTo(8 / 3, 10);
    expect(candidate.toJSON()).toEqual(before);
    candidate.getAllEvents().pop();
    expect(aggregateEventPower([candidate, second]).relative).toBeCloseTo(8 / 3, 10);
  }
});

it('refreshes native aggregation evidence atomically after power edits and crops', () => {
  const activity = nativeLeg(0, 60000, 60000, 100, 50);
  const power = activity.getStream('Power');
  const before = activity.toJSON();

  if (!isNativeStream(power) || !power.updateSample) throw new Error('Expected native power');
  const id = power.getSamples()[0].id;

  expect(() => activity.editAndRecalculate(() => {
    power.updateSample!(id, 250);
    throw new Error('Abort');
  })).toThrow('Abort');
  expect(activity.toJSON()).toEqual(before);
  activity.editAndRecalculate(() => power.updateSample!(id, 250));
  expect(activity.getCalculationEvidence()?.aggregations?.find(item => item.family === DataPowerAvg.type)?.numerator).toBe(15000000);
  const receiver = new Activity(new Date(0), new Date(61000), ActivityTypes.Cycling, new Creator('Test'));

  receiver.transferStreamsFrom(activity, { alignment: { offsetMs: 1000 } });
  expect(receiver.getCalculationEvidence()?.aggregations?.find(item => item.family === DataPowerAvg.type)).toMatchObject({ numerator: 15000000, denominator: 60000, support: [{ start: 1000, end: 61000 }] });
  activity.cropPrecise({ start: 10000.125, end: 40000.125 });
  const evidence = activity.getCalculationEvidence()?.aggregations;

  expect(evidence?.find(item => item.family === DataPowerAvg.type)).toMatchObject({ numerator: 7500000, denominator: 30000, support: [{ start: 0, end: 30000 }] });
  expect(evidence?.find(item => item.family === DataPowerNormalized.type)).toMatchObject({ numerator: 250 ** 4, denominator: 1 });
});

describe('multisport power summaries', () => {
  it('weights leg means by timer duration, independently of leg order and JSON restoration', () => {
    const legs = [leg(100, 10), leg(200, 20, 100000), leg(300, 30, 200000)];
    const before = JSON.stringify(legs.map(a => a.toJSON()));
    for (const ordered of [legs, [...legs].reverse(), [legs[1], legs[0], legs[2]]]) {
      expect(summary(ordered)['Average Power']).toBeCloseTo(14000 / 60);
      const restored = ordered.map(a => EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON()))) as Activity);
      expect(summary(restored)['Average Power']).toBeCloseTo(14000 / 60);
    }
    expect(JSON.stringify(legs.map(a => a.toJSON()))).toBe(before);
    expect(summary([leg(100), leg(200, 10, 100000), leg(300, 10, 200000)])['Average Power']).toBe(200);
    const overlapping = [leg(100, 10), leg(200, 20), leg(300, 30)];

    for (const ordered of [overlapping, [...overlapping].reverse()]) {
      expect(summary(ordered)['Average Power']).toBeUndefined();
      expect(summary(ordered)['Maximum Power']).toBe(300);
    }
  });

  it('retains zero, skips absent power and ignores zero-duration means', () => {
    expect(summary([leg(0), leg(0, 10, 100000)])).toMatchObject({ 'Average Power': 0, 'Maximum Power': 0 });
    expect(summary([leg(0), leg(0)])).toEqual(expect.objectContaining({ 'Maximum Power': 0 }));
    expect(summary([leg(0), leg(0)])['Average Power']).toBeUndefined();
    expect(summary([leg(0), leg(200, 10, 100000)])['Average Power']).toBe(100);
    expect(summary([leg(null), leg(200), leg(900, 0)])['Average Power']).toBe(200);
    expect(summary([leg(null), leg(null)])['Average Power']).toBeUndefined();
    expect(summary([leg(100, 0), leg(200, 0)])['Average Power']).toBeUndefined();
  });

  it('uses legacy active Duration only when no explicit timer exists', () => {
    const a = leg(100);
    a.removeStat(DataTimerTime.type);
    a.addStat(new DataDuration(30));
    expect(summary([a, leg(200, 10, 100000)])['Average Power']).toBe(125);
    a.removeStat(DataDuration.type);
    expect(summary([a, leg(200, 10, 100000)])['Average Power']).toBeUndefined();
  });

  it.each([-1, NaN, Infinity])('does not substitute dates or Duration for invalid timer %p', seconds => {
    expect(summary([leg(100, seconds), leg(200, 10, 100000)])['Average Power']).toBeUndefined();
  });

  it('omits non-finite totals and ignores invalid power summaries', () => {
    expect(summary([leg(Number.MAX_VALUE), leg(Number.MAX_VALUE, 10, 100000)])['Average Power']).toBeUndefined();
    expect(summary([leg(Number.MAX_VALUE), leg(Number.MAX_VALUE)])['Average Power']).toBeUndefined();
    expect(summary([leg(NaN), leg(-1), leg(0)])).toMatchObject({ 'Average Power': 0, 'Maximum Power': 0 });
  });

  it('refreshes a saved event summary without reparsing or changing its legs', () => {
    let event = new Event('Synthetic', new Date(0), new Date(100000), FileType.FIT);
    const first = leg(175);
    event.addActivities([first, leg(200, 10, 100000), leg(300, 10, 200000)]);
    EventUtilities.reGenerateStatsForEvent(event);
    expect(event.getStat(DataPowerAvg.type)?.getValue()).toBe(225);
    first.addStat(new DataPowerAvg(100));
    first.addStat(new DataPowerMax(100));
    const legs = JSON.stringify(event.getActivities().map(a => a.toJSON()));
    for (let pass = 0; pass < 3; pass++) {
      event = EventImporterJSON.getEventFromJSON(JSON.parse(JSON.stringify(event.toJSON()))) as Event;
      EventUtilities.reGenerateStatsForEvent(event);
      expect(event.getStat(DataPowerAvg.type)?.getValue()).toBe(200);
      expect(event.getStat(DataPowerMax.type)?.getValue()).toBe(300);
      expect(JSON.stringify(event.getActivities().map(a => a.toJSON()))).toBe(legs);
    }
  });

  it('weights W/kg by the same active durations as watts through repeated JSON restoration', () => {
    let legs = [leg(100, 10), leg(200, 20, 100000), leg(300, 30, 200000)];
    legs.forEach(a => a.addStat(new DataWeight(50)));
    const before = JSON.stringify(legs.map(a => a.toJSON()));
    for (let pass = 0; pass < 3; pass++) {
      for (const ordered of [legs, [...legs].reverse()]) {
        const stats = summary(ordered);
        expect(stats[DataPowerWattsPerKg.type]).toBeCloseTo(stats[DataPowerAvg.type] / 50, 10);
      }
      expect(JSON.stringify(legs.map(a => a.toJSON()))).toBe(before);
      legs = legs.map(a => EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON()))) as Activity);
    }
  });

  it('preserves supplied zero W/kg and includes measured zero power when deriving W/kg', () => {
    const suppliedZero = leg(100, 30);
    suppliedZero.addStat(new DataWeight(50));
    suppliedZero.addStat(new DataPowerWattsPerKg(0));
    const supplied = leg(null, 10, 100000);
    supplied.addStat(new DataPowerWattsPerKg(4));
    expect(summary([suppliedZero, supplied])[DataPowerWattsPerKg.type]).toBe(1);
    const zero = leg(0, 30);
    zero.addStat(new DataWeight(50));
    expect(summary([zero, supplied])[DataPowerWattsPerKg.type]).toBe(1);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(zero);
    expect(zero.getStat(DataPowerWattsPerKg.type)?.getValue()).toBe(0);
  });

  it('keeps unavailable W/kg distinct from zero and respects missing or invalid timing', () => {
    const known = leg(200, 10);
    known.addStat(new DataWeight(50));
    const unavailable = leg(200, 30, 100000); // No body mass or supplied W/kg.
    expect(summary([known, unavailable])[DataPowerWattsPerKg.type]).toBe(4);
    const overlapping = leg(200, 30);

    expect(summary([known, overlapping])[DataPowerWattsPerKg.type]).toBe(4);
    overlapping.addStat(new DataPowerWattsPerKg(2));
    expect(summary([known, overlapping])[DataPowerWattsPerKg.type]).toBeUndefined();
    unavailable.addStat(new DataPowerWattsPerKg(2));
    unavailable.removeStat(DataTimerTime.type);
    unavailable.addStat(new DataDuration(30));
    expect(summary([known, unavailable])[DataPowerWattsPerKg.type]).toBe(2.5);
    unavailable.removeStat(DataDuration.type);
    expect(summary([known, unavailable])[DataPowerWattsPerKg.type]).toBeUndefined();
    unavailable.addStat(new DataDuration(30));
    unavailable.addStat(new DataTimerTime(-1));
    expect(summary([known, unavailable])[DataPowerWattsPerKg.type]).toBeUndefined();
    unavailable.addStat(new DataTimerTime(0));
    expect(summary([known, unavailable])[DataPowerWattsPerKg.type]).toBe(4);
  });
});

it.each([false, true])('admits earlier generated rolling power and its actual fractional terminal support (stopped=%s)', stopped => {
  const child = new Activity(new Date(0), new Date(30999), ActivityTypes.Cycling, new Creator('Synthetic'));

  child.addStream(Stream.fromSamples('Power', Array.from({ length: 31 }, (_, index) => ({ time: index * 1000, value: 100 }))));
  child.addStat(new DataTimerTime(30.999));
  child.addStat(new DataDuration(30.999));

  if (stopped) child.setAllEvents([new DataStopEvent(30.999)]);
  child.recalculate();
  const expected = child.getCalculationEvidence()?.aggregations?.find(item => item.family === DataPowerNormalized.type);
  const wire = child.toJSON();

  if (!Array.isArray(wire.streams) || !wire.recording?.calculationState) throw new Error('Expected native recordings');
  const context = wire.streams.find(stream => stream.role === 'source-context')?.sourceContext;

  if (!context?.calculationEvidence) throw new Error('Expected rolling evidence');
  delete context.calculationEvidence;
  delete wire.recording.calculationState.powerRollingTails;
  delete wire.recording.powerCapacityCurve;
  wire.streams = wire.streams.filter(stream => stream.role !== 'source-context' || Object.values(stream.sourceContext ?? {}).some(Boolean));
  const selection = new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } });
  const complete = EventImporterJSON.getActivityFromJSON(wire), partial = EventImporterJSON.getActivityFromJSON(wire, selection);

  expect(complete.getCalculationEvidence?.()?.aggregations).toBeUndefined();
  expect(partial.getCalculationEvidence?.()?.aggregations?.find(item => item.family === DataPowerNormalized.type)).toEqual(expected);
  expect(partial.toJSON().recording?.calculationState?.powerRollingTails).toHaveLength(1);
  const reopened = EventImporterJSON.getActivityFromJSON(partial.toJSON());

  expect(reopened.getCalculationEvidence?.()?.aggregations).toEqual(partial.getCalculationEvidence?.()?.aggregations);
  expect(reopened.getStat(DataPowerNormalized.type)?.getValue()).toBe(100);
});


const powerFields = [DataPowerAvg.type, DataPowerMin.type, DataPowerMax.type, DataPowerNormalized.type, DataPowerWattsPerKg.type, DataPowerCurve.type];

it.each([
  [ActivityTypes.Running, ActivityTypes.TrailRunning, true],
  [ActivityTypes.Cycling, ActivityTypes.MountainBiking, true],
  [ActivityTypes.IndoorRowing, ActivityTypes.VirtualRowing, true],
  [ActivityTypes.Running, ActivityTypes.Cycling, false],
  [ActivityTypes.Rowing, ActivityTypes.IndoorRowing, false],
  [ActivityTypes.IndoorRowing, ActivityTypes.IndoorSkiing, false],
  [ActivityTypes.Rowing, ActivityTypes.Kayaking, false]
] as const)('uses the same sport scope for power scalars and curves (%s, %s)', (left, right, compatible) => {
  const first = nativeLeg(0, 60000, 60000, 0, 50), second = nativeLeg(60000, 60000, 60000, 300, 75);
  first.type = left;
  second.type = right;
  first.addStat(new DataEffortPaceAvg(200));
  second.addStat(new DataEffortPaceAvg(400));
  first.addStat(new DataAirPowerAvg(0));
  second.addStat(new DataAirPowerAvg(40));
  const event = new Event('Synthetic', first.startDate, second.endDate, FileType.FIT);
  event.addActivities([second, first]);
  EventUtilities.reGenerateStatsForEvent(event);
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } }));

  for (const candidate of [event, selected]) {
    const children = candidate.getActivities().map(activity => activity.toJSON());
    EventUtilities.reGenerateStatsForEvent(candidate);

    if (compatible) {
      expect(candidate.getStat(DataPowerMin.type)?.getValue()).toBe(0);
      expect(candidate.getStat(DataPowerMax.type)?.getValue()).toBe(300);
      expect(candidate.getStat(DataPowerAvg.type)?.getValue()).toBe(150);
      expect(candidate.getStat(DataEffortPaceAvg.type)?.getValue()).toBe(300);
      expect(candidate.getStat(DataAirPowerAvg.type)?.getValue()).toBe(20);
      expect(candidate.getStat<DataPowerCurvePoint[]>(DataPowerCurve.type)?.getValue().find(point => point.duration.getValue() === 5)?.power.getValue()).toBe(300);
    } else {
      for (const type of [...powerFields, DataEffortPaceAvg.type, DataAirPowerAvg.type]) expect(candidate.getStat(type)).toBeUndefined();
      expect(candidate.powerCurve).toBeUndefined();
    }

    expect(candidate.getActivities().map(activity => activity.toJSON())).toEqual(children);
  }
});

it('separately scopes valid independent extrema and ignores a transition curve', () => {
  const first = leg(null), second = leg(null), transition = leg(null);
  first.type = ActivityTypes.Running;
  second.type = ActivityTypes.Cycling;
  transition.type = ActivityTypes.Transition;
  first.addStat(new DataPowerMin(0));
  second.addStat(new DataPowerMin(-4));
  second.addStat(new DataPowerMax(300));
  transition.addStat(new DataPowerMin(99));
  transition.addStat(new DataPowerMax(500));
  first.addStat(new DataPowerCurve([{ duration: new DataDuration(5), power: new DataPower(100) }]));
  transition.addStat(new DataPowerCurve([{ duration: new DataDuration(5), power: new DataPower(500) }]));
  const event = new Event('Synthetic', first.startDate, second.endDate, FileType.FIT);
  event.addActivities([first, second, transition]);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataPowerMin.type)?.getValue()).toBe(0);
  expect(event.getStat(DataPowerMax.type)?.getValue()).toBe(300);
  expect(event.powerCurve).toBeUndefined();
  second.removeStat(DataPowerMax.type);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.powerCurve?.getValue()[0].power.getValue()).toBe(100);
  second.addStat(new DataPowerMax(300));
  second.addStat(new DataPowerMin(150));
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataPowerMin.type)).toBeUndefined();
  expect(event.getStat(DataPowerMax.type)?.getValue()).toBe(300);
  expect(event.powerCurve).toBeUndefined();
});

it('excludes a transition-only leg from performance copies but retains an event owner and general measurements', () => {
  const transition = nativeLeg(0, 60000, 60000, 300, 75);
  transition.type = ActivityTypes.Transition;
  transition.addStat(new DataPaceAvg(500));
  transition.addStat(new DataPaceAvgMinutesPerMile(805));
  transition.addStat(new DataSwimPaceAvg(50));
  transition.addStat(new DataDistance(60));
  const event = new Event('Synthetic', transition.startDate, transition.endDate, FileType.FIT);
  event.addActivity(transition);
  const independent = new DataPowerMax(480);
  event.addStat(independent);
  EventUtilities.reGenerateStatsForEvent(event);
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } }));

  for (const candidate of [event, selected]) {
    EventUtilities.reGenerateStatsForEvent(candidate);

    for (const type of [...powerFields.filter(field => field !== DataPowerMax.type), DataPaceAvg.type, DataPaceAvgMinutesPerMile.type, DataSwimPaceAvg.type])
      expect(candidate.getStat(type)).toBeUndefined();
    expect(candidate.getStat(DataPowerMax.type)?.getValue()).toBe(480);
    expect(isGeneratedStat(candidate, DataPowerMax.type)).toBe(false);
    expect(candidate.getStat(DataDistance.type)?.getValue()).toBe(60);
    expect(candidate.getStat(DataDuration.type)?.getValue()).toBe(60);
    expect(candidate.powerCurve).toBeUndefined();
  }

  expect(event.getStat(DataPowerMax.type)).toBe(independent);
  expect(transition.getStat(DataPaceAvg.type)?.getValue()).toBe(500);
});


it('retires incompatible generated curves on sport changes and preserves a supplied event curve and rollback', () => {
  const first = nativeLeg(0, 60000, 60000, 100, 50), second = nativeLeg(60000, 60000, 60000, 300, 75);
  const event = new Event('Synthetic', first.startDate, second.endDate, FileType.FIT);
  event.addActivities([first, second]);
  EventUtilities.reGenerateStatsForEvent(event);
  const previous = event.toJSON();
  const held = event.powerCurve;

  expect(() => second.editAndRecalculate(() => {
    second.type = ActivityTypes.Running;
    throw new Error('cancel sport change');
  })).toThrow('cancel sport change');
  expect(event.toJSON()).toEqual(previous);
  expect(event.powerCurve).toBe(held);
  second.type = ActivityTypes.Running;
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.powerCurve).toBeUndefined();
  expect(event.getStat(DataPowerCurve.type)).toBeUndefined();
  const supplied = new DataPowerCurve([{ duration: new DataDuration(5), power: new DataPower(450) }]);
  event.addStat(supplied);
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataPowerCurve.type)).toBe(supplied);
  expect(event.powerCurve).toBeUndefined();
  event.powerCurve = supplied;
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.powerCurve).toBe(supplied);
  event.removeStat(DataPowerCurve.type);
  second.type = ActivityTypes.MountainBiking;
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.powerCurve?.getValue().find(point => point.duration.getValue() === 5)?.power.getValue()).toBe(300);
});


it.each([ActivityTypes.Transition, ActivityTypes.Cycling])('scopes actual power performance fields and retains general totals (%s)', sport => {
  const child = new Activity(new Date(0), new Date(60000), sport, new Creator('Synthetic'),
    new ActivityParsingOptions({ generateUnitStreams: false, tss: { overrides: { functionalThresholdPower: 250 } } }));

  child.addStat(new DataTimerTime(60));
  child.addStat(new DataDistance(17));
  child.addStreams([Stream.fromSamples(DataPower.type, [{ time: 0, value: 300, evidence: { interval: { direction: 'starting', durationMs: 60000 } } }]),
    new Stream(DataPowerBalanceLeft.type, Array(61).fill(60))]);
  child.recalculate();
  child.addStat(new DataFTP(250));
  child.addStat(new DataCriticalPower(240));
  child.addStat(new DataWPrime(12000));
  child.addStat(new DataPowerPedalSmoothnessLeft(20));
  child.addStat(new DataPowerTorqueEffectivenessRight(87));
  child.addStat(new DataPowerZoneOneDuration(4));
  child.addStat(new DataTrainingStressScore(0));
  child.addStat(new DataEnergy(10));

  const performance = [DataPowerWork, DataPowerIntensityFactor, DataPowerBalanceLeft, DataPowerBalanceRight, DataFTP, DataCriticalPower, DataWPrime,
    DataPowerPedalSmoothnessLeft, DataPowerTorqueEffectivenessRight];

  const event = new Event('Synthetic', child.startDate, child.endDate, FileType.FIT);
  event.addActivity(child);
  EventUtilities.reGenerateStatsForEvent(event);
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } }));

  for (const candidate of [event, selected]) {
    const source = candidate.getFirstActivity(), before = source.toJSON();
    expect(source.getStat(DataPowerWork.type)?.getValue()).toBe(18);
    expect(source.getStat(DataPowerIntensityFactor.type)?.getValue()).toBe(1.2);
    EventUtilities.reGenerateStatsForEvent(candidate);

    for (const { type } of performance) expect(candidate.getStat(type)?.getValue()).toBe(sport === ActivityTypes.Transition ? undefined : source.getStat(type)?.getValue());

    for (const { type } of [DataDistance, DataDuration, DataTrainingStressScore, DataEnergy])
      expect(candidate.getStat(type)?.getValue()).toBe(source.getStat(type)?.getValue());
    expect(candidate.getStat(DataPowerZoneOneDuration.type)?.getValue()).toBe(sport === ActivityTypes.Transition ? undefined : 4);
    candidate.addStat(new DataPowerWork(0));
    candidate.addStat(new DataPowerBalanceRight(55));
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataPowerWork.type)?.getValue()).toBe(0);
    expect(candidate.getStat(DataPowerBalanceRight.type)?.getValue()).toBe(55);
    expect(isGeneratedStat(candidate, DataPowerWork.type)).toBe(false);
    expect(source.toJSON()).toEqual(before);
  }
});

it.each([
  [0, undefined, 0], [undefined, undefined, undefined], [0, 0, 0], [6, 5, 6], [0, 3, 3]
] as const)('combines curve watts and genuine relative power independently (%s, %s)', (left, right, expected) => {
  const create = (offset: number, watts: number, ratio?: number) => {
    const activity = new Activity(new Date(offset), new Date(offset + 60000), ActivityTypes.Cycling, new Creator('Synthetic'));
    const point: DataPowerCurvePoint = { duration: new DataDuration(5), power: new DataPower(watts) };

    if (ratio !== undefined) point.wattsPerKg = new DataPowerWattsPerKg(ratio);
    const curve = new DataPowerCurve([point]);
    activity.addStat(curve);
    activity.powerCurve = curve;

    return activity;
  };

  const first = create(0, 300, left), second = create(60000, 350, right);
  const event = new Event('Synthetic', first.startDate, second.endDate, FileType.FIT);
  event.addActivities([second, first]);
  EventUtilities.reGenerateStatsForEvent(event);
  const reopened = EventImporterJSON.getEventFromJSON(event.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } }));

  for (const candidate of [event, reopened]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.powerCurve).toBe(candidate.getStat(DataPowerCurve.type));
    expect(candidate.powerCurve?.getValue()[0].power.getValue()).toBe(350);
    expect(candidate.powerCurve?.getValue()[0].wattsPerKg?.getValue()).toBe(expected);
  }
});


it('sums only compatible zone contributors and distinguishes zero, missing and independent event authority', () => {
  const sports = [ActivityTypes.Cycling, ActivityTypes.Transition, ActivityTypes.Running, ActivityTypes.MountainBiking];

  const zones = [DataPowerZoneOneDuration, DataPowerZoneTwoDuration, DataPowerZoneThreeDuration, DataPowerZoneFourDuration,
    DataPowerZoneFiveDuration, DataPowerZoneSixDuration, DataPowerZoneSevenDuration];

  const values = [[0, 5, 600, undefined, undefined, 10, 10], [50, 50, 120, 50, 50, 50, 50],
    [undefined, 0, 300, undefined, 15, -4, undefined], [undefined, undefined, undefined, undefined, undefined, undefined, 20]];

  const legs = sports.map((sport, index) => {
    const activity = new Activity(new Date(index * 900000), new Date((index + 1) * 900000), sport, new Creator('Synthetic'));
    activity.addStat(new DataTimerTime(900));
    activity.addStat(new DataDuration(900));
    activity.addStat(new DataHeartRateZoneThreeDuration(12 + index));
    activity.addStat(new DataSpeedZoneThreeDuration(21 - index));

    for (const [j, Zone] of zones.entries()) {
      const seconds = values[index][j];

      if (seconds !== undefined) activity.addStat(new Zone(seconds));
    }

    return activity;
  });

  const event = new Event('Synthetic', legs[0].startDate, legs[3].endDate, FileType.FIT);
  event.addActivities([legs[2], legs[0], legs[3], legs[1]]);
  EventUtilities.reGenerateStatsForEvent(event);
  const expected = [0, undefined, undefined, undefined, 15, 10, 30];
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } }));

  for (const candidate of [event, selected]) {
    const before = candidate.getActivities().map(activity => activity.toJSON());
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(zones.map(Zone => candidate.getStat(Zone.type)?.getValue())).toEqual(expected);
    expect(candidate.getStat(DataHeartRateZoneThreeDuration.type)?.getValue()).toBe(54);
    expect(candidate.getStat(DataSpeedZoneThreeDuration.type)?.getValue()).toBe(78);
    candidate.addStat(new DataPowerZoneThreeDuration(0));
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataPowerZoneThreeDuration.type)?.getValue()).toBe(0);
    expect(isGeneratedStat(candidate, DataPowerZoneThreeDuration.type)).toBe(false);
    expect(candidate.getActivities().map(activity => activity.toJSON())).toEqual(before);
  }

  event.removeStat(DataPowerZoneThreeDuration.type);
  EventUtilities.reGenerateStatsForEvent(event);
  const before = event.toJSON();
  expect(() => legs[2].editAndRecalculate(() => {
    legs[2].type = ActivityTypes.MountainBiking;
    legs[2].addStat(new DataPowerZoneThreeDuration(100));
    throw new Error('cancel zone edit');
  })).toThrow('cancel zone edit');
  expect(event.toJSON()).toEqual(before);
  legs[2].type = ActivityTypes.MountainBiking;
  EventUtilities.reGenerateStatsForEvent(event);
  expect(event.getStat(DataPowerZoneThreeDuration.type)?.getValue()).toBe(900);
  expect(event.getStat(DataPowerZoneTwoDuration.type)?.getValue()).toBe(5);
  expect(event.getStat(DataPowerZoneFourDuration.type)).toBeUndefined();
  const generic = ActivityUtilities.getIntensityZonesStatsAggregated(legs);
  expect(generic.find(stat => stat.getType() === DataPowerZoneThreeDuration.type)?.getValue()).toBe(1020);
});

it('keeps the generic intensity-zone sum available for arbitrary stat containers', () => {
  const first = new Lap(new Date(0), new Date(5000), 1, LapTypes.Manual), second = new Lap(new Date(5000), new Date(10000), 2, LapTypes.Manual);
  first.addStat(new DataPowerZoneOneDuration(0));
  second.addStat(new DataPowerZoneOneDuration(0));
  first.addStat(new DataPowerZoneThreeDuration(3));
  second.addStat(new DataPowerZoneThreeDuration(5));
  const aggregate = ActivityUtilities.getIntensityZonesStatsAggregated;
  const result = aggregate([first, second]);

  expect(result.find(stat => stat.getType() === DataPowerZoneOneDuration.type)?.getValue()).toBe(0);
  expect(result.find(stat => stat.getType() === DataPowerZoneThreeDuration.type)?.getValue()).toBe(8);
});


it('sums fractional compatible power zones identically in all six contributor orders', () => {
  const legs = [0.1, 0.2, 0.3].map((seconds, index) => {
    const activity = new Activity(new Date(index * 1000), new Date((index + 1) * 1000), ActivityTypes.Cycling, new Creator('Synthetic'));
    activity.addStat(new DataPowerZoneThreeDuration(seconds));

    return activity;
  });

  for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
    const result = ActivityUtilities.getSummaryStatsForActivities(order.map(index => legs[index]));

    expect(result.find(stat => stat.getType() === DataPowerZoneThreeDuration.type)?.getValue()).toBe(0.6);
  }

  expect(ActivityUtilities.getIntensityZonesStatsAggregated(legs).find(stat => stat.getType() === DataPowerZoneThreeDuration.type)?.getValue()).toBe(0.1 + 0.2 + 0.3);
});

it.each([false, true])('counts a complete positioned effort once in a mixed NP estimate (strict prefix: %s)', prefix => {
  const first = nativeLeg(0, 60000, 60000, 100, 50);
  const second = prefix ? nativeLeg(0, 30000, 30000, 100, 50) : nativeLeg(0, 60000, 60000, 100, 50, [17000, 39000]);
  const reported = leg(null, 60, 120000);
  reported.addStat(new DataPowerNormalized(300));
  const event = new Event('Synthetic', first.startDate, reported.endDate, FileType.FIT);
  event.addActivities([first, second, reported]);
  const selection = new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } });
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
  const denominator = prefix ? 3 : 2, numerator = prefix ? 500 : 400;

  for (const candidate of [event, selected, EventImporterJSON.getEventFromJSON(selected.toJSON())]) {
    const before = candidate.getActivities().map(activity => activity.toJSON());
    const result = aggregateEventPower(candidate.getActivities()).normalized;

    expect(result).toEqual({ value: numerator / denominator, numerator, denominator, method: 'mixed' });
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataPowerNormalized.type)?.getValue()).toBe(numerator / denominator);
    expect(candidate.getActivities().map(activity => activity.toJSON())).toEqual(before);
  }
});

it('derives a weighted relative power from the retained watts after a common mass edit', () => {
  const first = nativeLeg(0, 60000, 60000, 100, 50), second = nativeLeg(15000, 60000, 60000, 100, 50);
  const separate = nativeLeg(140000, 60000, 60000, 300, 50);
  const event = new Event('Synthetic', first.startDate, separate.endDate, FileType.FIT);
  event.addActivities([second, separate, first]);
  const selection = new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } });
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
  const children = selected.getActivities().filter(child => child.getStat(DataPowerAvg.type)?.getValue() === 100);

  children[0].removeStat(DataPowerWattsPerKg.type);

  for (const child of children) child.addStat(new DataWeight(100));

  const reopened = EventImporterJSON.getEventFromJSON(selected.toJSON());

  for (const candidate of [selected, reopened, EventImporterJSON.getEventFromJSON(reopened.toJSON(), selection)]) {
    const before = candidate.getActivities().map(activity => activity.toJSON());
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataPowerAvg.type)?.getValue()).toBe((75000 * 100 + 60000 * 300) / 135000);
    expect(candidate.getStat(DataPowerWattsPerKg.type)?.getValue()).toBe((75000 + 60000 * 6) / 135000);
    expect(candidate.getActivities().map(activity => activity.toJSON())).toEqual(before);
    candidate.getActivities()[0].addStat(new DataPowerWattsPerKg(0));
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataPowerWattsPerKg.type)).toBeUndefined();
  }
});

it('recognizes the same decimal waveform and windows despite different numerical projections', () => {
  const first = nativeLeg(0, 60000, 60000, Math.PI, 63), second = nativeLeg(0, 60000, 60000, Math.PI, 63, [137, 11360]);
  const reported = leg(null, 60, 120000);
  reported.addStat(new DataPowerNormalized(300));
  const conflict = nativeLeg(0, 60000, 60000, 300, 63);
  const selection = new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } });
  const a = first.getStat<number>(DataPowerNormalized.type)!.getValue(), b = second.getStat<number>(DataPowerNormalized.type)!.getValue();

  expect(a).not.toBe(b);

  for (const pair of [[first, second], [second, first]]) {
    const mixed = new Event('Synthetic', first.startDate, reported.endDate, FileType.FIT);
    mixed.addActivities([...pair, reported]);
    const ambiguous = new Event('Synthetic', first.startDate, conflict.endDate, FileType.FIT);
    ambiguous.addActivities([...pair, conflict]);
    const selected = EventImporterJSON.getEventFromJSON(ambiguous.toJSON(), selection);
    const removed = selected.getActivities().find(child => child.getStat(DataPowerAvg.type)?.getValue() === 300)!;

    selected.removeActivity(removed);
    EventUtilities.reGenerateStatsForEvent(selected);
    expect(selected.getStat(DataPowerAvg.type)?.getValue()).toBeCloseTo(Math.PI, 12);
    expect(selected.getStat(DataPowerWattsPerKg.type)?.getValue()).toBeCloseTo(Math.PI / 63, 12);
    expect(selected.getStat(DataPowerNormalized.type)?.getValue()).toBe(Math.min(a, b));

    for (const candidate of [mixed, EventImporterJSON.getEventFromJSON(mixed.toJSON(), selection)]) {
      const expected = aggregateEventPower(candidate.getActivities()).normalized;

      expect(expected?.denominator).toBe(2);
      expect(expected?.numerator).toBe(Math.min(a, b) + 300);
      expect(expected?.value).toBe((Math.min(a, b) + 300) / 2);
    }

    const wire = selected.toJSON(), changed = selected.toJSON();
    const proof = changed.observationOverlaps?.find(item => item.family === DataPowerNormalized.type);

    if (!proof?.members[0].fingerprint) throw new Error('Expected retained rolling identity');
    proof.members[0].fingerprint = 'intervals-v1:0000000000000000';
    expect(() => EventImporterJSON.getEventFromJSON(changed, selection)).toThrow();
    expect(selected.toJSON()).toEqual(wire);
    const reordered = EventImporterJSON.getEventFromJSON(wire, selection);

    EventUtilities.reGenerateStatsForEvent(reordered);
    expect(reordered.getStat(DataPowerNormalized.type)?.getValue()).toBe(selected.getStat(DataPowerNormalized.type)?.getValue());
    expect(first.getStat(DataPowerNormalized.type)?.getValue()).toBe(a);
    expect(second.getStat(DataPowerNormalized.type)?.getValue()).toBe(b);
  }
});

it.each([false, true])('retains the distinct native effort after removing a complete repeat (mixed %s)', mixed => {
  const first = nativeLeg(0, 60000, 60000, 100, 50), second = nativeLeg(0, 60000, 60000, 100, 50, [17000, 39000]);
  const prefix = nativeLeg(0, 30000, 30000, 100, 50);
  const separate = mixed ? leg(null, 60, 120000) : nativeLeg(120000, 60000, 60000, 300, 50);

  if (mixed) separate.addStat(new DataPowerNormalized(300));
  [first, second, prefix, separate].forEach((activity, index) => activity.addStat(new DataEnergy(index + 1)));
  const selection = new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } });
  const expected = mixed ? 500 / 3 : Math.pow((100 ** 4 + 300 ** 4) / 2, 0.25);

  for (const removed of [1, 2]) {
    const event = new Event('Synthetic', first.startDate, separate.endDate, FileType.FIT);
    event.addActivities([second, prefix, separate, first]);
    const narrowed = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
    const copy = narrowed.getActivities().find(activity => activity.getStat(DataEnergy.type)?.getValue() === removed)!;

    narrowed.removeActivity(copy);
    EventUtilities.reGenerateStatsForEvent(narrowed);
    expect(narrowed.getStat(DataPowerAvg.type)?.getValue()).toBe(mixed ? 100 : 200);
    expect(narrowed.getStat(DataPowerWattsPerKg.type)?.getValue()).toBe(mixed ? 2 : 4);
    expect(narrowed.getStat(DataPowerNormalized.type)?.getValue()).toBe(expected);
    const selected = EventImporterJSON.getEventFromJSON(narrowed.toJSON(), selection);
    expect(aggregateEventPower(selected.getActivities()).normalized?.denominator).toBe(mixed ? 3 : 62);
    expect(aggregateEventPower(selected.getActivities()).normalized?.value).toBe(expected);
    narrowed.addActivity(copy);
    EventUtilities.reGenerateStatsForEvent(narrowed);
    expect(narrowed.getStat(DataPowerNormalized.type)?.getValue()).toBe(expected);
  }
});

it('keeps the measured subgroup when an uncertain overlapping reported power contributor is removed', () => {
  const first = nativeLeg(0, 60000, 60000, 100, 50), second = nativeLeg(0, 60000, 60000, 100, 50);
  const unknown = leg(100, 30), separate = leg(null, 60, 120000);

  unknown.addStat(new DataPowerNormalized(100));
  unknown.addStat(new DataPowerWattsPerKg(2));
  unknown.addStat(new DataEnergy(23));
  separate.addStat(new DataPowerNormalized(300));
  const event = new Event('Synthetic', first.startDate, separate.endDate, FileType.FIT);
  event.addActivities([first, unknown, second, separate]);
  const selection = new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } });
  const narrowed = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);

  EventUtilities.reGenerateStatsForEvent(narrowed);
  expect(narrowed.getStat(DataPowerNormalized.type)).toBeUndefined();
  narrowed.removeActivity(narrowed.getActivities().find(activity => activity.getStat(DataEnergy.type)?.getValue() === 23)!);

  for (const candidate of [narrowed, EventImporterJSON.getEventFromJSON(narrowed.toJSON(), selection)]) {
    const originals = candidate.getActivities().map(activity => activity.toJSON());

    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataPowerAvg.type)?.getValue()).toBe(100);
    expect(candidate.getStat(DataPowerWattsPerKg.type)?.getValue()).toBe(2);
    expect(candidate.getStat(DataPowerNormalized.type)?.getValue()).toBe(200);
    expect(candidate.getActivities().map(activity => activity.toJSON())).toEqual(originals);
  }
});

it.each([0, 30000, 30000.000001, 31000, 60000])('retains the valid decimal rolling projection when a repeat is removed (other start %s ms)', offset => {
  const first = nativeLeg(0, 60000, 60000, Math.PI, 63), second = nativeLeg(0, 60000, 60000, Math.PI, 63, [137, 11360]);
  const other = offset ? nativeLeg(offset, 60000, 60000, Math.PI, 63) : nativeLeg(0, 30000, 30000, Math.PI, 63);
  first.addStat(new DataEnergy(31));
  const event = new Event('Synthetic', first.startDate, other.endDate, FileType.FIT);
  event.addActivities([first, second, other]);
  const original = aggregateEventPower(event.getActivities()).normalized;
  const selection = new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } });
  const narrowed = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);

  narrowed.removeActivity(narrowed.getActivities().find(activity => activity.getStat(DataEnergy.type)?.getValue() === 31)!);
  const result = aggregateEventPower(narrowed.getActivities()).normalized;
  const survivor = aggregateEventPower([second, other]).normalized;

  expect(result?.denominator).toBe(offset === 0 ? 31 : offset === 30000 ? 61 : 62);
  expect(result?.value).toBeCloseTo(Math.PI, 12);
  expect(result?.numerator).toBe(offset === 30000 ? original?.numerator : survivor?.numerator);
  expect(aggregateEventPower(EventImporterJSON.getEventFromJSON(narrowed.toJSON(), selection).getActivities()).normalized).toEqual(result);
});

it('does not reapply a retained union when the surviving power mean is replaced independently', () => {
  const first = nativeLeg(0, 60000, 60000, 100, 50), second = nativeLeg(0, 60000, 60000, 100, 50);
  const prefix = nativeLeg(0, 30000, 30000, 100, 50);
  first.addStat(new DataEnergy(10));
  second.addStat(new DataEnergy(20));
  const event = new Event('Synthetic', first.startDate, first.endDate, FileType.FIT);
  event.addActivities([first, second, prefix]);
  const selection = new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } });
  const narrowed = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
  const old = narrowed.getActivities().find(activity => activity.getStat(DataEnergy.type)?.getValue() === 10)!;
  const survivor = narrowed.getActivities().find(activity => activity.getStat(DataEnergy.type)?.getValue() === 20)!;

  narrowed.removeActivity(old);
  EventUtilities.reGenerateStatsForEvent(narrowed);
  expect(narrowed.getStat(DataPowerAvg.type)?.getValue()).toBe(100);
  survivor.addStat(new DataPowerAvg(100));

  for (const candidate of [narrowed, EventImporterJSON.getEventFromJSON(narrowed.toJSON(), selection)]) {
    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(candidate.getStat(DataPowerAvg.type)).toBeUndefined();
    expect(candidate.getStat(DataPowerWattsPerKg.type)).toBeUndefined();
    expect(candidate.getStat(DataPowerNormalized.type)?.getValue()).toBe(100);
  }
});

it('reprojects independent rolling counts after a repeated variable integer effort is removed', () => {
  const make = (id: number) => {
    const activity = new Activity(new Date(0), new Date(60000), ActivityTypes.Cycling, new Creator('Synthetic'));
    activity.addStat(new DataTimerTime(60));
    activity.addStat(new DataWeight(63));
    activity.addStat(new DataEnergy(id));
    activity.addStream(Stream.fromSamples('Power', [
      { time: 0, value: 100, evidence: { interval: { direction: 'starting', durationMs: 10000 } } },
      { time: 10000, value: 107, evidence: { interval: { direction: 'starting', durationMs: 50000 } } }
    ]));
    activity.recalculate();

    return activity;
  };

  const first = make(1), second = make(2), other = nativeLeg(31000, 60000, 60000, 107, 63);
  const event = new Event('Synthetic', first.startDate, other.endDate, FileType.FIT);
  const selection = new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } });
  event.addActivities([other, first, second]);
  const expected = aggregateEventPower([second, other]).normalized;
  const selected = EventImporterJSON.getEventFromJSON(event.toJSON(), selection);
  const remove = selected.getActivities().find(child => child.getStat(DataEnergy.type)?.getValue() === 1)!;
  selected.removeActivity(remove);
  expect(expected?.denominator).toBe(62);
  const wire = selected.toJSON(), tampered = selected.toJSON();
  const proof = tampered.observationOverlaps?.find(item => item.family === DataPowerNormalized.type);

  if (!proof?.result) throw new Error('Expected retained rolling projection');
  proof.result.numerator += 1;
  expect(() => EventImporterJSON.getEventFromJSON(tampered, selection)).toThrow('Invalid native observation overlap evidence');
  expect(selected.toJSON()).toEqual(wire);

  for (const candidate of [selected, EventImporterJSON.getEventFromJSON(wire, selection), EventImporterJSON.getEventFromJSON(wire)]) {
    const originals = candidate.getActivities().map(child => child.toJSON());

    EventUtilities.reGenerateStatsForEvent(candidate);
    expect(aggregateEventPower(candidate.getActivities()).normalized).toEqual(expected);
    expect(candidate.getStat(DataPowerNormalized.type)?.getValue()).toBe(expected?.value);
    expect(candidate.getActivities().map(child => child.toJSON())).toEqual(originals);
  }
});
