import { Activity } from '../../activities/activity';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { ActivityTypes } from '../../activities/activity.types';
import { Creator } from '../../creators/creator';
import { DataHeartRate } from '../../data/data.heart-rate';
import { DataHeartRateAvg } from '../../data/data.heart-rate-avg';
import { DataHeartRateMax } from '../../data/data.heart-rate-max';
import { DataPower } from '../../data/data.power';
import { DataSpeed } from '../../data/data.speed';
import { DataSpeedAvg } from '../../data/data.speed-avg';
import { DataSpeedMax } from '../../data/data.speed-max';
import { DataStartEvent } from '../../data/data.start-event';
import { DataStopEvent } from '../../data/data.stop-event';
import { DataTimerTime } from '../../data/data.timer-time';
import { Lap } from '../../laps/lap';
import { LapTypes } from '../../laps/lap.types';
import { Stream } from '../../streams/stream';
import { recordedPoolHeartRate } from '../../streams/recorded-pool-heart-rate';
import type { NativeSampleInput } from '../../streams/native-stream';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { ActivityUtilities } from './activity.utilities';
import { fileHeartRateCalibration } from './tss/tss-evaluation';
import { nativeSwimmingSpeed, swimmingSpeedSummary } from './swimming-speed';
import { heartRateRecording, heartRateScoringSamples } from './native-heart-rate';

const generate = ActivityUtilities.generateMissingStreamsAndStatsForActivity.bind(ActivityUtilities);
const evaluate = ActivityUtilities.evaluateTrainingStressScore.bind(ActivityUtilities);

function lengths(values: readonly number[]) {
  const observations: NativeSampleInput[] = [
    { time: 0.5, value: values[0], origin: 'calculated', evidence: { interval: { direction: 'starting', durationMs: 20000 }, sourceRecordId: 0 } },
    { time: 50000.5, value: values[1], origin: 'calculated', evidence: { interval: { direction: 'starting', durationMs: 40000 }, sourceRecordId: 1 } },
    { time: 110000, value: values[2], origin: 'calculated' }
  ];

  return observations;
}

function syntheticSwim() {
  const a = new Activity(new Date(0), new Date(120000), ActivityTypes.Swimming, new Creator('Synthetic'),
    new ActivityParsingOptions({ tss: { overrides: { thresholdSwimSpeed: 2 } } }));

  a.addStream(Stream.fromSamples(DataSpeed.type, lengths([1, 2, 9]), { sourceId: 'fit:length' }));
  a.setTimer(new DataTimerTime(110));
  a.setAllEvents([new DataStopEvent(60), new DataStartEvent(70)]);
  fileHeartRateCalibration.set(a, { lactateThresholdHR: 160 });

  return a;
}

it('uses exact supported swimming length intervals for speed, HR and separate pace and HR scoring', () => {
  const a = syntheticSwim();
  const lap = new Lap(new Date(10000), new Date(80000), 1, LapTypes.Manual);

  a.addLap(lap);
  a.addStream(Stream.fromSamples(DataHeartRate.type, lengths([120, 160, 220]), { sourceId: 'fit:length' }));
  generate(a);
  expect(a.getStat(DataSpeedAvg.type)?.getValue()).toBe(1.6);
  expect(a.getStat(DataSpeedMax.type)?.getValue()).toBe(2);
  expect(a.getStat(DataHeartRateAvg.type)?.getValue()).toBe(144);
  expect(a.getStat(DataHeartRateMax.type)?.getValue()).toBe(160);
  expect(lap.getStat(DataSpeedAvg.type)?.getValue()).toBeCloseTo((10000.5 + 2 * 19999.5) / 30000, 12);
  expect(evaluate(a).automatic).toMatchObject({ method: 'SWIM_PACE', score: 1.6 });
  expect(evaluate(a).hr).toMatchObject({ method: 'HR', score: 1.1 });
  const hr = heartRateScoringSamples(heartRateRecording(a)!);

  expect(hr.some(sample => sample.hr === 220)).toBe(false);
  expect(hr.some(sample => Number.isNaN(sample.hr))).toBe(true);
  const clone = a.clone();

  clone.cropPrecise({ start: 10000.5, end: 80000.5 });
  expect(clone.getStat(DataSpeedAvg.type)?.getValue()).toBeCloseTo(5 / 3, 10);
  expect(clone.getStat(DataHeartRateAvg.type)?.getValue()).toBe(147);
  expect(evaluate(clone).hr).toMatchObject({ method: 'HR', score: 0.7 });
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(clone.toJSON())), new ActivityParsingOptions({ streams: { includeTypes: [DataSpeed.type, DataHeartRate.type] } }));

  fileHeartRateCalibration.set(reopened, { lactateThresholdHR: 160 });
  expect(evaluate(reopened).hr).toMatchObject({ method: 'HR', score: 0.7 });
  expect(ActivityUtilities.evaluateTrainingStressScoreWithSwimThreshold(reopened, 2).automatic).toMatchObject({ method: 'SWIM_PACE', score: 1 });
  expect(swimmingSpeedSummary(nativeSwimmingSpeed(reopened)!).average).toBeCloseTo(5 / 3, 10);
});

it('keeps independently recorded pool sensors from extending length-derived speed and preserves supplied average authority', () => {
  const a = syntheticSwim();
  const supplied = new DataSpeedAvg(1.2);

  a.addStat(supplied);
  a.addStream(Stream.fromSamples(DataHeartRate.type, [{ time: 0, value: 160 }, { time: 120000, value: 160 }]));
  a.addStream(Stream.fromSamples(DataPower.type, [{ time: 0, value: 100 }, { time: 120000, value: 1000 }]));
  recordedPoolHeartRate.add(a);
  generate(a);
  expect(a.getStat(DataSpeedAvg.type)).toBe(supplied);
  expect(a.getStat(DataSpeedMax.type)?.getValue()).toBe(2);
  expect(swimmingSpeedSummary(nativeSwimmingSpeed(a)!).average).toBe(1.6);
  expect(heartRateScoringSamples(heartRateRecording(a)!)).toEqual([{ duration: 0, hr: 160 }, { duration: 110, hr: 160 }]);
  expect(evaluate(a).automatic).toMatchObject({ method: 'SWIM_PACE', score: 0.7 });
  expect(evaluate(a).hr).toMatchObject({ method: 'HR', score: 3.1 });
  const source = a.getStream(DataSpeed.type);

  if (!(source instanceof Stream)) throw new Error('Expected native pool speed');
  expect(source.getSamples().map(sample => sample.origin)).toEqual(['calculated', 'calculated', 'calculated']);
});

it.each(['starting', 'ending'] as const)('retains explicit %s length ownership through record ties, edits and transfers', direction => {
  for (const streamSource of ['fit:length', 'fit:record']) {
    for (const validity of ['valid', 'invalid'] as const) {
      const a = new Activity(new Date(0), new Date(120000), ActivityTypes.Swimming, new Creator('Synthetic'));
      a.setTimer(new DataTimerTime(120));

      const mixedSamples = (values: number[], alternative: number): NativeSampleInput[] => values.flatMap((value, index) => {
        const time = index * 60000 + (direction === 'starting' ? 0 : 40000);

        return [
          { time, value, origin: 'calculated', evidence: { sourceId: streamSource === 'fit:record' ? 'fit:length' : undefined,
            sourceRecordId: index, interval: { direction, durationMs: 40000 } } },
          { time, value: alternative, validity, origin: 'recorded', evidence: { sourceId: 'fit:record', sourceRecordId: index } }
        ];
      });

      const speed = Stream.fromSamples(DataSpeed.type, mixedSamples([1, 2], 9), { sourceId: streamSource });
      const hr = Stream.fromSamples(DataHeartRate.type, mixedSamples([120, 160], 220), { sourceId: streamSource });

      a.addStream(speed);
      a.addStream(hr);
      generate(a);

      const check = (activity: Activity, edited = false) => {
        expect(activity.getStat(DataSpeedAvg.type)?.getValue()).toBe(edited ? 2.5 : 1.5);
        expect(activity.getStat(DataSpeedMax.type)?.getValue()).toBe(edited ? 3 : 2);
        expect(activity.getStat(DataHeartRateAvg.type)?.getValue()).toBe(edited ? 145 : 140);
        expect(activity.getStat(DataHeartRateMax.type)?.getValue()).toBe(160);
        const speedStream = activity.getStream(DataSpeed.type), hrStream = activity.getStream(DataHeartRate.type);

        if (!(speedStream instanceof Stream) || !(hrStream instanceof Stream)) throw new Error('Expected native pool streams');
        expect(speedStream.getSamples()).toHaveLength(4);
        expect(hrStream.getSamples()).toHaveLength(4);
      };

      check(a);
      expect(ActivityUtilities.evaluateTrainingStressScoreWithSwimThreshold(a, 2).automatic).toMatchObject({ method: 'SWIM_PACE', score: 1.4 });
      expect(() => a.editAndRecalculate(() => {
        speed.updateSample(speed.getSamples()[0].id, 3);
        throw new Error('rollback');
      })).toThrow('rollback');
      check(a);
      a.editAndRecalculate(() => {
        for (const sample of speed.getSamples().filter(sample => sample.evidence?.interval)) speed.updateSample(sample.id, sample.value! + 1);

        for (const sample of hr.getSamples().filter(sample => sample.evidence?.interval)) hr.updateSample(sample.id, Math.max(130, sample.value!));
      });
      check(a, true);
      const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())), new ActivityParsingOptions({ streams: { includeTypes: [DataSpeed.type, DataHeartRate.type] } }));

      if (!(reopened instanceof Activity)) throw new Error('Expected a native activity');
      check(reopened, true);
      check(reopened.clone(), true);

      for (const alignment of ['relative', 'absolute'] as const) {
        const start = alignment === 'relative' ? 10000 : 0;
        const destination = new Activity(new Date(start), new Date(start + 120000), ActivityTypes.Swimming, new Creator('Synthetic'));
        destination.transferStreamsFrom(reopened, { alignment });
        check(destination, true);
      }
    }
  }
});

it('rounds an exactly balanced fractional crop of four explicit HR lengths consistently', () => {
  const a = new Activity(new Date(0), new Date(80000), ActivityTypes.Swimming, new Creator('Synthetic'));

  a.addStream(Stream.fromSamples(DataHeartRate.type, [120, 121, 120, 121].map((value, index) => ({
    value, time: index * 20000, origin: 'calculated', evidence: { interval: { direction: 'starting', durationMs: 20000 }, sourceRecordId: index }
  })), { sourceId: 'fit:length' }));
  a.setTimer(new DataTimerTime(80));
  generate(a);
  a.cropPrecise({ start: 5192.7, end: 74807.3 });
  expect(a.getStat(DataHeartRateAvg.type)?.getValue()).toBe(121);
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));
  expect(reopened.getStat(DataHeartRateAvg.type)?.getValue()).toBe(121);
});

it('keeps independently owned explicit lengths meeting at the same timestamp', () => {
  const a = new Activity(new Date(0), new Date(80000), ActivityTypes.Swimming, new Creator('Synthetic'));

  a.addStream(Stream.fromSamples(DataSpeed.type, [
    { time: 40000, value: 1, origin: 'calculated', evidence: { interval: { direction: 'ending', durationMs: 40000 }, sourceRecordId: 0 } },
    { time: 40000, value: 2, origin: 'calculated', evidence: { interval: { direction: 'starting', durationMs: 40000 }, sourceRecordId: 1 } },
    { time: 40000, value: 9, origin: 'recorded', evidence: { sourceId: 'fit:record' } }
  ], { sourceId: 'fit:length' }));
  a.setTimer(new DataTimerTime(80));
  generate(a);
  expect(a.getStat(DataSpeedAvg.type)?.getValue()).toBe(1.5);
  expect(a.getStat(DataSpeedMax.type)?.getValue()).toBe(2);
});

it.each(['fit:length', 'fit:record'])('uses surviving recorded sensor evidence after cropping away the explicit length (%s)', sourceId => {
  const a = new Activity(new Date(0), new Date(60000), ActivityTypes.Swimming, new Creator('Synthetic'));

  const samples = (lengthValue: number, sensorValue: number): NativeSampleInput[] => [
    { time: 0, value: lengthValue, origin: 'calculated', evidence: { sourceId: 'fit:length', interval: { direction: 'starting', durationMs: 20000 } } },
    ...Array.from({ length: 31 }, (_, index): NativeSampleInput => ({ time: 30000 + index * 1000, value: sensorValue, origin: 'recorded', evidence: { sourceId: 'fit:record' } }))
  ];

  a.addStream(Stream.fromSamples(DataSpeed.type, samples(1, 2), { sourceId }));
  a.addStream(Stream.fromSamples(DataHeartRate.type, samples(120, 160), { sourceId }));
  a.setTimer(new DataTimerTime(60));
  generate(a);
  expect(a.getStat(DataSpeedAvg.type)?.getValue()).toBe(1);
  expect(a.getStat(DataHeartRateAvg.type)?.getValue()).toBe(120);
  a.cropPrecise({ start: 30000, end: 60000 });
  expect(a.getStat(DataSpeedAvg.type)?.getValue()).toBe(2);
  expect(a.getStat(DataHeartRateAvg.type)?.getValue()).toBe(160);
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  expect(swimmingSpeedSummary(nativeSwimmingSpeed(reopened)!).average).toBe(2);
  expect(heartRateScoringSamples(heartRateRecording(reopened)!)).toHaveLength(31);
  expect(reopened.getStat(DataHeartRateAvg.type)?.getValue()).toBe(160);
});
