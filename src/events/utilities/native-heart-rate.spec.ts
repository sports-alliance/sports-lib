import { Activity } from '../../activities/activity';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { ActivityTypes } from '../../activities/activity.types';
import { recordingTimeline, setRecordingTimeline, setRowBoundsOnClock } from '../../activities/activity-recording-timeline';
import { Creator } from '../../creators/creator';
import { DataHeartRate } from '../../data/data.heart-rate';
import { DataHeartRateAvg } from '../../data/data.heart-rate-avg';
import { DataHeartRateMin } from '../../data/data.heart-rate-min';
import { DataHeartRateMax } from '../../data/data.heart-rate-max';
import { DataPower } from '../../data/data.power';
import { DataTimerTime } from '../../data/data.timer-time';
import { DataTrainingStressScore } from '../../data/data.training-stress-score';
import { DataTrainingStressScoreMethod, TrainingStressScoreMethod } from '../../data/data.training-stress-score-method';
import { DataPowerWork } from '../../data/data.power-work';
import { DataPowerMax } from '../../data/data.power-max';
import { DataDistance } from '../../data/data.distance';
import { retainedTimerBoundary } from '../../activities/timer-event-clock';
import { DataStartEvent } from '../../data/data.start-event';
import { DataStopEvent } from '../../data/data.stop-event';
import { Lap } from '../../laps/lap';
import { LapTypes } from '../../laps/lap.types';
import { Stream } from '../../streams/stream';
import { isNativeStream } from '../../streams/stream-views';
import type { NativeSampleInput, NativeTimingEvidence } from '../../streams/native-stream';
import { Event } from '../event';
import { FileType } from '../adapters/file-type.enum';
import { EventUtilities } from './event.utilities';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { ActivityUtilities } from './activity.utilities';
import { heartRateScoringSamples, heartRateSummary, heartRateRecording } from './native-heart-rate';
import { fileHeartRateCalibration, trainingStressScoreEvaluations } from './tss/tss-evaluation';

const generate = ActivityUtilities.generateMissingStreamsAndStatsForActivity.bind(ActivityUtilities);
const evaluate = ActivityUtilities.evaluateTrainingStressScore.bind(ActivityUtilities);

function activity(durationMs: number, samples: readonly NativeSampleInput[], timing?: NativeTimingEvidence) {
  const a = new Activity(new Date(0), new Date(durationMs), ActivityTypes.Cycling, new Creator('Synthetic'));

  a.addStream(Stream.fromSamples(DataHeartRate.type, samples, timing));
  fileHeartRateCalibration.set(a, { lactateThresholdHR: 160 });

  return a;
}

it.each([[121, 1000, 3.3], [2, 240000, 6.7]])('retains the approved %s-reading HR score through selection and aligned transfer', (count, period, score) => {
  const a = activity(600000, Array.from({ length: count }, (_, index) => ({ time: index * period, value: 160 })));

  generate(a);
  expect(evaluate(a).automatic).toMatchObject({ method: 'HR', score, hrAlgorithm: 'THRESHOLD' });
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())), new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } }));
  const transferred = activity(600000, []);

  transferred.transferStreamsFrom(a, { alignment: 'relative' });

  for (const candidate of [restored, transferred, a.clone()]) {
    fileHeartRateCalibration.set(candidate, { lactateThresholdHR: 160 });
    expect(evaluate(candidate).automatic).toMatchObject({ method: 'HR', score });
    expect(candidate.getStat(DataHeartRateAvg.type)?.getValue()).toBe(160);
  }
});

it.each([false, true])('interrupts native HR load for conflicting duplicate invalid evidence (invalid last=%s)', invalidLast => {
  const group = [{ time: 120000, value: 150 }, { time: 120000, value: 0, validity: 'invalid' as const }];
  const a = activity(240000, [{ time: 0, value: 160 }, ...(invalidLast ? group : group.reverse()), { time: 240000, value: 160 }]);

  generate(a);
  expect(evaluate(a).automatic.score).toBeNull();
  expect(a.getStat(DataHeartRateMin.type)?.getValue()).toBe(150);
  expect(a.getStat(DataHeartRateMax.type)?.getValue()).toBe(160);
  expect(heartRateScoringSamples(heartRateRecording(a)!)).toEqual([{ duration: 0, hr: 160 }, { duration: 120, hr: NaN }, { duration: 240, hr: 160 }]);
});

it('uses last valid exact ties for duration, all valid duplicates for extrema and genuine endpoints', () => {
  const a = activity(120000, [{ time: 0, value: 140 }, { time: 60000, value: 100 }, { time: 60000, value: 170 },
    { time: 60000, value: null }, { time: 120000, value: 160 }]);

  generate(a);
  expect(heartRateScoringSamples(heartRateRecording(a)!)).toEqual([{ duration: 0, hr: 140 }, { duration: 60, hr: 170 }, { duration: 120, hr: 160 }]);
  expect(evaluate(a).automatic.score).toBe(4);
  expect(a.getStat(DataHeartRateMin.type)?.getValue()).toBe(100);
  expect(a.getStat(DataHeartRateMax.type)?.getValue()).toBe(170);
  expect(a.getStat(DataHeartRateAvg.type)?.getValue()).toBe(160);
});

it('removes paused measurements before reconstructing interior HR for both score methods', () => {
  const a = activity(180000, [{ time: 0, value: 160 }, { time: 30000, value: 160 }, { time: 60000, value: 210 },
    { time: 120000, value: 160 }, { time: 180000, value: 160 }], { omittedMeasurements: [{ times: [50000, 70000, 100000, 110000] }] });

  a.setAllEvents([new DataStopEvent(40), new DataStartEvent(100)]);
  generate(a);
  expect(evaluate(a).automatic).toMatchObject({ method: 'HR', score: 3.3, hrAlgorithm: 'THRESHOLD' });
  expect(a.getStat(DataHeartRateMax.type)?.getValue()).toBe(160);
  fileHeartRateCalibration.set(a, { lactateThresholdHR: 160, restingHeartRate: 55, maxHeartRate: 190 });
  expect(evaluate(a).automatic).toMatchObject({ method: 'HR', score: 3.3, hrAlgorithm: 'BANISTER' });
});

it('retains stop-edge closure and fractional active clock without extrapolation', () => {
  const a = activity(10000, [{ time: 0.125, value: 140 }, { time: 2000.375, value: 160 }, { time: 4000, value: 199 },
    { time: 6000.625, value: 120 }, { time: 8000.875, value: 150 }]);

  a.setAllEvents([new DataStopEvent(2.000375), new DataStartEvent(6.000625)]);
  generate(a);
  expect(heartRateScoringSamples(heartRateRecording(a)!)).toEqual([{ duration: 0.000125, hr: 140 }, { duration: 2.000375, hr: 160 },
    { duration: 2.000375, hr: 120 }, { duration: 4.000625, hr: 150 }]);
  expect(a.getStat(DataHeartRateMax.type)?.getValue()).toBe(160);
});

it('retains the documented two-endpoint symmetric mean and guards a long unsupported pair', () => {
  const endpoints = activity(301000, [{ time: 1000, value: 120 }, { time: 301000, value: 140 }]);

  const a = activity(105000, [{ time: 0, value: 100 }, { time: 1000, value: 100 }, { time: 2000, value: 100 },
    { time: 102000, value: 200 }, { time: 103000, value: 200 }, { time: 104000, value: 200 }, { time: 105000, value: 200 }]);

  generate(endpoints);
  generate(a);
  expect(endpoints.getStat(DataHeartRateAvg.type)?.getValue()).toBe(130);
  expect(a.getStat(DataHeartRateAvg.type)?.getValue()).toBe(158);
});

it('clips symmetric weights to native lap boundaries and respects independent summary fields', () => {
  const a = activity(3000, [100, 120, 140, 160].map((value, index) => ({ time: index * 1000, value })));
  const lap = new Lap(new Date(500), new Date(2500), 1, LapTypes.Manual);
  const supplied = new DataHeartRateAvg(123);

  a.addLap(lap);
  a.addStat(supplied);
  generate(a);
  expect(a.getStat(DataHeartRateAvg.type)).toBe(supplied);
  expect(lap.getStat(DataHeartRateAvg.type)?.getValue()).toBe(130);
  expect(lap.getStat(DataHeartRateMin.type)?.getValue()).toBe(120);
  expect(lap.getStat(DataHeartRateMax.type)?.getValue()).toBe(140);
});

it('never joins structural breaks or fills from another original measurement segment', () => {
  const a = activity(240000, [{ time: 0, value: 100, evidence: { segmentId: 1 } }, { time: 60000, value: 160, evidence: { segmentId: 1 } },
    { time: 180000, value: 100, evidence: { segmentId: 2 } }, { time: 240000, value: 160, evidence: { segmentId: 2 } }],
    { recordingSegments: [{ id: 1, start: 0, end: 60000 }, { id: 2, start: 180000, end: 240000 }], omittedMeasurements: [{ segmentId: 3, times: [30000, 210000] }] });

  generate(a);
  expect(evaluate(a).automatic.score).toBe(3.3);
  expect(heartRateSummary(heartRateRecording(a)!)).toMatchObject({ extrema: [100, 160], average: 130 });
});

it('reconstructs bounded interior previous values from original omitted rows only', () => {
  const a = activity(300000, [{ time: 0, value: 100 }, { time: 240000, value: 160 }], { omittedMeasurements: [{ times: [60000, 120000, 180000, 300000] }] });

  generate(a);
  expect(heartRateScoringSamples(heartRateRecording(a)!)).toEqual([{ duration: 0, hr: 100 }, { duration: 180, hr: 100 }, { duration: 240, hr: 160 }]);
  expect(evaluate(a).automatic.score).toBe(3.7);
});

it('removes paused legacy grid readings before retaining interior display occupancy', () => {
  const a = new Activity(new Date(0), new Date(180000), ActivityTypes.Cycling, new Creator('Synthetic'));
  const values = Array.from({ length: 181 }, (_, index) => [0, 30, 120, 180].includes(index) ? 160 : index === 60 ? 210 : null);

  a.addStream(new Stream(DataHeartRate.type, values));
  a.addStream(new Stream('Cadence', Array(181).fill(90)));
  a.setAllEvents([new DataStopEvent(40), new DataStartEvent(100)]);
  fileHeartRateCalibration.set(a, { lactateThresholdHR: 160 });
  generate(a);
  expect(a.getStreamData(DataHeartRate.type)[110]).toBe(210);
  expect(a.getStat(DataHeartRateMax.type)?.getValue()).toBe(160);
  expect(a.getStat(DataHeartRateAvg.type)?.getValue()).toBe(160);
  expect(evaluate(a).automatic).toMatchObject({ method: 'HR', score: 3.3 });
  fileHeartRateCalibration.set(a, { lactateThresholdHR: 160, restingHeartRate: 55, maxHeartRate: 190 });
  expect(evaluate(a).automatic).toMatchObject({ method: 'HR', score: 3.3 });
});

it('refreshes native HR dependencies after an edit and restores original evidence on rollback', () => {
  const a = activity(120000, Array.from({ length: 121 }, (_, index) => ({ time: index * 1000, value: 160 })));
  const parent = new Event('Synthetic', a.startDate, a.endDate, FileType.FIT);
  const supplied = new DataHeartRateMax(177);

  a.addStat(supplied);
  parent.addActivity(a);
  EventUtilities.generateStatsForAll(parent);
  const stream = a.getStream(DataHeartRate.type);

  if (!(stream instanceof Stream)) throw new Error('Expected a library-owned native HR stream');
  expect(evaluate(a).automatic.score).toBe(3.3);
  a.editAndRecalculate(() => stream.replaceSamples(stream.getSamples().map(sample => ({ ...sample, value: 120 }))));
  expect(a.getStat(DataHeartRateAvg.type)?.getValue()).toBe(120);
  expect(parent.getStat(DataHeartRateAvg.type)?.getValue()).toBe(120);
  expect(a.getStat(DataHeartRateMax.type)).toBe(supplied);
  expect(evaluate(a).automatic.score).toBe(1.3);
  const before = a.toJSON(), parentBefore = parent.toJSON();

  expect(() => a.editAndRecalculate(() => {
    stream.replaceSamples(stream.getSamples().map(sample => ({ ...sample, value: 180 })));
    throw new Error('Synthetic rollback');
  })).toThrow('Synthetic rollback');
  expect(a.toJSON()).toEqual(before);
  expect(parent.toJSON()).toEqual(parentBefore);
  expect(a.getStat(DataHeartRateMax.type)).toBe(supplied);
  expect(evaluate(a).automatic.score).toBe(1.3);
});

it('resolves verified fractional acquisition positions before rounded timestamp duplicates', () => {
  const a = activity(1000, [100, 120, 140, 160].map((value, index) => ({ time: Math.round(index / 4) * 1000, value, evidence: { acquisitionPosition: index } })),
    { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 250, periodDenominator: 1 } });

  generate(a);
  expect(heartRateScoringSamples(heartRateRecording(a)!)).toEqual([{ duration: 0, hr: 100 }, { duration: 0.25, hr: 120 }, { duration: 0.5, hr: 140 }, { duration: 0.75, hr: 160 }]);
  expect(a.getStat(DataHeartRateAvg.type)?.getValue()).toBe(130);
});

it('leaves all-invalid original HR summaries and isolated HR scoring unavailable', () => {
  const invalid = activity(120000, [{ time: 0, value: 0 }, { time: 60000, value: NaN }, { time: 120000, value: 999, validity: 'invalid' }]);
  const isolated = activity(120000, [{ time: 60000, value: 117 }]);

  isolated.addStream(new Stream('Cadence', Array(121).fill(90)));
  generate(invalid);
  generate(isolated);
  expect(invalid.getStat(DataHeartRateMin.type)).toBeUndefined();
  expect(invalid.getStat(DataHeartRateMax.type)).toBeUndefined();
  expect(invalid.getStat(DataHeartRateAvg.type)).toBeUndefined();
  expect(evaluate(invalid).automatic.score).toBeNull();
  expect(isolated.getStat(DataHeartRateAvg.type)?.getValue()).toBe(117);
  expect(evaluate(isolated).automatic.score).toBeNull();
});

it.each([false, true])('preserves both same-time HR section endpoints through transfer and reopening (explicit break=%s)', explicit => {
  const a = activity(120000, [{ time: 0, value: 100, evidence: { segmentId: 1 } }, { time: 60000, value: 160, evidence: { segmentId: 1 } },
    { time: 60000, value: 160, evidence: explicit ? { segmentId: 1, discontinuityBefore: true } : { segmentId: 2 } },
    { time: 120000, value: 160, evidence: { segmentId: explicit ? 1 : 2 } }]);

  generate(a);
  const transferred = activity(120000, []);

  setRecordingTimeline(transferred, { originFractionMs: 0, start: 0.125, end: 120000.125 });
  transferred.transferStreamsFrom(a, { alignment: 'relative' });
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(transferred.toJSON())));

  for (const candidate of [a, transferred, reopened]) {
    expect(heartRateScoringSamples(heartRateRecording(candidate)!)).toEqual([{ duration: 0, hr: 100 },
      { duration: 60, hr: 160 }, { duration: 60, hr: NaN }, { duration: 60, hr: 160 }, { duration: 120, hr: 160 }]);
    expect(candidate.getStat(DataHeartRateAvg.type)?.getValue()).toBe(145);
    fileHeartRateCalibration.set(candidate, { lactateThresholdHR: 160 });
    expect(evaluate(candidate).automatic.score).toBe(3.3);
    fileHeartRateCalibration.set(candidate, { lactateThresholdHR: 160, restingHeartRate: 50, maxHeartRate: 190 });
    expect(evaluate(candidate).automatic.score).toBe(3.3);
  }
});

it('estimates HR summary cadence on the active clock rather than across pauses', () => {
  const a = activity(140000, [0, 10000, 20000, 30000, 40000, 140000].map((time, index) => ({ time, value: index < 5 ? 120 : 200 })));
  const compressed = activity(104000, [0, 1000, 2000, 3000, 4000, 104000].map((time, index) => ({ time, value: index < 5 ? 120 : 200 })));

  a.setAllEvents(Array.from({ length: 4 }, (_, index) => [new DataStopEvent(index * 10 + 0.5), new DataStartEvent(index * 10 + 9.5)]).flat());
  generate(a);
  generate(compressed);
  expect(a.getStat(DataHeartRateAvg.type)?.getValue()).toBe(128);
  expect(compressed.getStat(DataHeartRateAvg.type)?.getValue()).toBe(128);
  expect(evaluate(a).automatic.score).toBe(evaluate(compressed).automatic.score);
});

it.each([[1000200, 4], [10300, 10], [250200, 4]])('uses the exact inclusive 1.5-period summary cap at %s microseconds', (periodUs, count) => {
  for (const delta of [-1, 0, 1]) {
    const end = (count * periodUs + periodUs * 1.5 + delta) / 1000;
    const a = activity(Math.floor(end), [...Array.from({ length: count + 1 }, (_, index) => ({ time: index * periodUs / 1000, value: 120 })), { time: end, value: 200 }]);

    setRecordingTimeline(a, { originFractionMs: 0, start: 0, end });
    generate(a);
    const weight = delta < 0 ? 1.5 - 1 / periodUs : 1;

    expect(a.getStat(DataHeartRateAvg.type)?.getValue()).toBe(Math.round((120 * count + 160 * weight) / (count + weight)));
  }
});

it('preserves an exact half-bpm weighted mean at a fractional recording cadence', () => {
  const a = activity(90018, Array.from({ length: 91 }, (_, index) => ({ time: index * 10002 / 10, value: 120 + index % 2 })));

  generate(a);
  expect(heartRateSummary(heartRateRecording(a)!).average).toBe(120.5);
  expect(a.getStat(DataHeartRateAvg.type)?.getValue()).toBe(121);
});

it.each([false, true])('retains the ordinary legacy HR closing slot only when the endpoint is active (paused=%s)', paused => {
  const a = new Activity(new Date(0), new Date(4500), ActivityTypes.Cycling, new Creator('Synthetic'));
  const lap = new Lap(new Date(2000), a.endDate, 1, LapTypes.Manual);

  a.addLap(lap);
  a.addStream(new Stream(DataHeartRate.type, [100, 110, 120, 130, 140, 210]));

  if (paused) a.addEvent(new DataStopEvent(4.25));
  generate(a);
  expect(a.getStat(DataHeartRateMax.type)?.getValue()).toBe(paused ? 140 : 210);
  expect(lap.getStat(DataHeartRateMax.type)?.getValue()).toBe(paused ? 140 : 210);
  expect(a.getStat(DataHeartRateAvg.type)?.getValue()).toBe(120);
});

it.each([0, 7])('keeps verified HR pair periods after a remote pause edit (first position %s)', offset => {
  const positions = [0, 1, 6, 11, 16, 21].map(position => position + offset);

  const a = activity(40000, positions.map((position, index) => ({ time: position * 1000, value: index < 2 ? 120 : 200,
    evidence: { acquisitionPosition: position } })), { acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 1 } });

  const lap = new Lap(new Date(offset * 1000), new Date((offset + 24) * 1000), 1, LapTypes.Manual);

  a.addLap(lap);
  generate(a);
  expect(lap.getStat(DataHeartRateAvg.type)?.getValue()).toBe(176);
  const pause = offset ? 1 : 25;

  a.editAndRecalculate(() => a.setAllEvents([new DataStopEvent(pause), new DataStartEvent(pause + 1)]));
  expect(a.getStat(DataHeartRateAvg.type)?.getValue()).toBe(176);
  expect(lap.getStat(DataHeartRateAvg.type)?.getValue()).toBe(176);
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  expect(heartRateSummary(heartRateRecording(reopened)!).average).toBe(176);
  expect(reopened.getLaps()[0].getStat(DataHeartRateAvg.type)?.getValue()).toBe(176);
  a.editAndRecalculate(() => a.setAllEvents([]));
  expect(lap.getStat(DataHeartRateAvg.type)?.getValue()).toBe(176);
});

it('infers cadence only for pairs crossing a positive located pause on the verified clock', () => {
  const a = activity(30000, [0, 5, 10, 20, 25, 30].map((position, index) => ({ time: position * 1000, value: [120, 120, 120, 200, 200, 120][index],
    evidence: { acquisitionPosition: position } })), { acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 1 } });

  a.setAllEvents([new DataStopEvent(12), new DataStartEvent(17)]);
  generate(a);
  expect(heartRateSummary(heartRateRecording(a)!).average).toBeCloseTo(1400 / 9, 12);
  expect(a.getStat(DataHeartRateAvg.type)?.getValue()).toBe(156);
  a.editAndRecalculate(() => a.setAllEvents([new DataStopEvent(12), new DataStartEvent(12)]));
  expect(a.getStat(DataHeartRateAvg.type)?.getValue()).toBe(152);
});

it('preserves fractional score ties on the native HR clock through JSON', () => {
  for (const count of [1, 9, 90]) {
    for (const delta of [-1, 0, 1]) {
      const end = (37800000 + delta) / 1000;
      const a = activity(Math.floor(end), Array.from({ length: count + 1 }, (_, index) => ({ time: index === count ? end : end * index / count, value: 160 })));

      setRecordingTimeline(a, { originFractionMs: 0, start: 0, end });
      generate(a);
      const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));
      const expected = delta < 0 ? 1 : 1.1;

      for (const item of [a, reopened]) {
        fileHeartRateCalibration.set(item, { lactateThresholdHR: 160 });
        expect(evaluate(item).hr?.score).toBe(expected);
        fileHeartRateCalibration.set(item, { lactateThresholdHR: 160, restingHeartRate: 50, maxHeartRate: 190 });
        expect(evaluate(item).hr?.score).toBe(expected);
      }
    }
  }
});

it.each([[10002000, 43801200, 120, 160, 1.1], [5940006, 44125716, 160, 173, 1.7]])(
  'retains exact fractional mixed-band threshold score ties after reopening and transfer', (middle, total, first, last, rounded) => {
    for (const delta of [-1, 0, 1]) {
      const end = (total + delta) / 1000;
      const a = activity(Math.floor(end), [{ time: 0, value: first }, { time: middle / 1000, value: first }, { time: end, value: last }]);

      setRecordingTimeline(a, { originFractionMs: 0, start: 0, end });
      generate(a);
      const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));
      const target = activity(Math.floor(end), []);

      setRecordingTimeline(target, { originFractionMs: 0, start: 0.125, end: end + 0.125 });
      target.transferStreamsFrom(reopened, { alignment: 'relative' });
      const expected = delta < 0 ? (Math.round(rounded * 10) - 1) / 10 : rounded;

      for (const candidate of [a, reopened, target]) {
        fileHeartRateCalibration.set(candidate, { lactateThresholdHR: 160 });
        expect(evaluate(candidate).hr?.score).toBe(expected);
      }
    }
  });


it.each([0, 2000.375])('keeps a paused HR reading unavailable after transfer with an interior point break (%s ms)', offset => {
  const source = activity(6000, Array.from({ length: 7 }, (_, index) => ({ time: index * 1000, value: index === 3 ? 200 : 120 })),
    { discontinuities: [{ start: 3000, end: 3000 }] });

  source.setAllEvents([new DataStopEvent(2), new DataStartEvent(4)]);
  generate(source);
  expect(source.getStat(DataHeartRateAvg.type)?.getValue()).toBe(120);
  expect(source.getStat(DataHeartRateMax.type)?.getValue()).toBe(120);
  const target = activity(12000, []);

  target.transferStreamsFrom(source, { alignment: { offsetMs: offset } });
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(target.toJSON())));

  for (const variant of [target, reopened]) {
    if (!(variant instanceof Activity)) throw new Error('Expected native activity');
    expect(variant.getStat(DataHeartRateAvg.type)?.getValue()).toBe(120);
    expect(variant.getStat(DataHeartRateMax.type)?.getValue()).toBe(120);
    variant.cropPrecise({ start: offset, end: offset + 6000 });
    expect(variant.getStat(DataHeartRateAvg.type)?.getValue()).toBe(120);
    expect(variant.getStat(DataHeartRateMax.type)?.getValue()).toBe(120);
    const stream = variant.getStream(DataHeartRate.type);

    if (!isNativeStream(stream)) throw new Error('Expected native heart rate');
    expect(stream.getSamples().find(sample => sample.time === 3000)?.value).toBe(200);
    expect(stream.getNativeTimingEvidence()?.discontinuities).toEqual(expect.arrayContaining([{ start: 3000, end: 3000 }, { start: 2000, end: 4000, inheritedTimerPause: true }]));
  }
});


it.each([0, 2000.375])('preserves the genuine HR endpoint between touching source gaps after transfer (%s ms)', offset => {
  const source = activity(4000, [{ time: 1000, value: 125 }, { time: 2000, value: 190 }, { time: 3000, value: 125 }],
    { discontinuities: [{ start: 1000, end: 2000 }, { start: 2000, end: 2000 }] });

  source.setAllEvents([new DataStopEvent(2), new DataStartEvent(3)]);
  generate(source);
  expect(source.getStat(DataHeartRateAvg.type)?.getValue()).toBe(147);
  expect(source.getStat(DataHeartRateMax.type)?.getValue()).toBe(190);
  const target = activity(10000, []);

  target.transferStreamsFrom(source, { alignment: { offsetMs: offset } });
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(target.toJSON())));

  for (const variant of [target, reopened]) {
    if (!(variant instanceof Activity)) throw new Error('Expected native activity');
    expect(variant.getStat(DataHeartRateAvg.type)?.getValue()).toBe(147);
    expect(variant.getStat(DataHeartRateMax.type)?.getValue()).toBe(190);
    variant.cropPrecise({ start: offset, end: offset + 4000 });
    expect(variant.getStat(DataHeartRateAvg.type)?.getValue()).toBe(147);
    expect(variant.getStat(DataHeartRateMax.type)?.getValue()).toBe(190);
  }
});

it.each([0, 2000.375].flatMap(offset => [0, 2000].flatMap(start => [false, true].map(cropFirst => ({ offset, start, cropFirst })))))('preserves original gap-interior HR eligibility (offset=$offset, start=$start, cropFirst=$cropFirst)', ({ offset, start, cropFirst }) => {
  const source = activity(4000, [{ time: 1000, value: 125 }, { time: 2000, value: 190 }, { time: 3000, value: 125 }]);
  source.setAllEvents([new DataStopEvent(1), new DataStartEvent(3)]);
  generate(source);

  if (cropFirst) source.cropPrecise({ start, end: start + 2000 });
  const target = activity(10000, []);

  target.transferStreamsFrom(source, { alignment: { offsetMs: offset } });
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(target.toJSON())));

  for (const variant of [target, reopened]) {
    if (!(variant instanceof Activity)) throw new Error('Expected native activity');
    const begin = cropFirst ? offset : offset + start;

    variant.cropPrecise({ start: begin, end: begin + 2000 });
    expect(variant.getStat(DataHeartRateAvg.type)?.getValue()).toBe(125);
    expect(variant.getStat(DataHeartRateMax.type)?.getValue()).toBe(125);
    const roundTrip = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(variant.toJSON())));

    expect(roundTrip.getStat(DataHeartRateMax.type)?.getValue()).toBe(125);
  }
});

it('restricts original gap-interior eligibility to the retained recording range', () => {
  const a = activity(4000, [{ time: 1000, value: 125 }, { time: 2000, value: 200 }, { time: 3000, value: 190 }],
    { discontinuities: [{ start: 1000, end: 2000, originalBounds: { start: 1000, end: 4000 } }] });

  generate(a);
  expect(a.getStat(DataHeartRateMax.type)?.getValue()).toBe(190);
  expect(EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON()))).getStat(DataHeartRateMax.type)?.getValue()).toBe(190);
});

it.each([0, 2000.375])('retains the exclusion of a clipped-away pause at its remaining point (%s ms)', offset => {
  const source = activity(4000, [{ time: 1000, value: 125 }, { time: 2000, value: 190 }, { time: 3000, value: 125 }]);

  source.setAllEvents([new DataStopEvent(1), new DataStartEvent(3)]);
  generate(source);
  source.cropPrecise({ start: 0, end: 2000 });
  const target = activity(10000, []);

  target.transferStreamsFrom(source, { alignment: { offsetMs: offset } });
  target.cropPrecise({ start: offset + 2000, end: offset + 4000 });
  expect(target.getStat(DataHeartRateAvg.type)).toBeUndefined();
  expect(target.getStat(DataHeartRateMax.type)).toBeUndefined();
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(target.toJSON())));

  expect(reopened.getStat(DataHeartRateMax.type)).toBeUndefined();
  expect(heartRateRecording(reopened)?.points).toEqual([]);
});

it.each([false, true].flatMap(resume => [0, 2000.375].map(offset => ({ resume, offset }))))('preserves a real zero-duration timer-edge HR observation across crop and transfer (resume=$resume, offset=$offset)', ({ resume, offset }) => {
  const source = activity(4000, [{ time: 1000, value: resume ? 125 : 190 }, { time: 2000, value: 210 }, { time: 3000, value: resume ? 190 : 125 }]);
  const start = resume ? 0 : 1000, end = resume ? 3000 : 4000;

  source.setAllEvents([new DataStopEvent(1), new DataStartEvent(3)]);
  generate(source);
  const reopen = (value: Activity) => EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(value.toJSON())));

  for (const cropFirst of [false, true]) {
    const variant = source.clone();

    if (cropFirst) variant.cropPrecise({ start, end });
    const before = reopen(variant);

    if (!(before instanceof Activity)) throw new Error('Expected native activity');

    if (cropFirst) {
      expect(before.getStat(DataHeartRateAvg.type)?.getValue()).toBe(158);
      expect(before.getStat(DataHeartRateMax.type)?.getValue()).toBe(190);
    }

    const target = activity(10000, []);

    target.transferStreamsFrom(before, { alignment: { offsetMs: offset } });
    target.cropPrecise({ start: cropFirst ? offset : offset + start, end: cropFirst ? offset + end - start : offset + end });
    const after = reopen(target);

    for (const a of [target, after, target.clone()]) {
      expect(a.getStat(DataHeartRateAvg.type)?.getValue()).toBe(158);
      expect(a.getStat(DataHeartRateMax.type)?.getValue()).toBe(190);
    }
  }
});

it('recalculates HR when an observed crop edge is replaced by an ordinary initial pause', () => {
  const a = activity(4000, [{ time: 1000, value: 190 }, { time: 2000, value: 210 }, { time: 3000, value: 125 }]);

  a.setAllEvents([new DataStopEvent(1), new DataStartEvent(3)]);
  generate(a);
  a.cropPrecise({ start: 1000, end: 4000 });
  expect(a.getStat(DataHeartRateMax.type)?.getValue()).toBe(190);
  const opened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(opened instanceof Activity)) throw new Error('Expected native activity');
  opened.editAndRecalculate(() => opened.setAllEvents([new DataStopEvent(0), new DataStartEvent(2)]));
  expect(opened.getStat(DataHeartRateAvg.type)?.getValue()).toBe(125);
  expect(opened.getStat(DataHeartRateMax.type)?.getValue()).toBe(125);
});

it.each([false, true].flatMap(resume => [false, true].map(legacy => ({ resume, legacy }))))('invalidates only HR-dependent summaries when an observed boundary loses its status (resume=$resume, legacy=$legacy)', ({ resume, legacy }) => {
  const readings = [{ time: 1000, value: resume ? 125 : 190 }, { time: 2000, value: 210 }, { time: 3000, value: resume ? 190 : 125 }];
  const a = activity(4000, readings);

  if (legacy) {
    a.removeStream(DataHeartRate.type);
    a.addStream(new Stream(DataHeartRate.type, [null, ...readings.map(point => point.value), null]));
  }

  a.addStream(Stream.fromSamples(DataPower.type, [{ time: 0, value: 250, evidence: { interval: { direction: 'starting', durationMs: 4000 } } }]));
  a.addStat(new DataTimerTime(2));
  a.addStream(Stream.fromSamples(DataDistance.type, Array.from({ length: 5 }, (_, i) => ({ time: i * 1000, value: 2 * i }))));
  a.setAllEvents([new DataStopEvent(1), new DataStartEvent(3)]);
  generate(a);
  a.cropPrecise(resume ? { start: 0, end: 3000 } : { start: 1000, end: 4000 });
  const selected = EventImporterJSON.getActivityFromJSON(a.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  expect(selected.getStat(DataHeartRateMax.type)?.getValue()).toBe(190);
  const previous = [DataPowerWork.type, DataPowerMax.type, DataDistance.type].map(type => selected.getStat(type)?.getValue());

  expect(previous).toEqual([0.25, 250, 2]);
  selected.editAndRecalculate(() => selected.setAllEvents(resume ? [new DataStopEvent(1), new DataStartEvent(3)] : [new DataStopEvent(0), new DataStartEvent(2)]));
  expect(selected.getStat(DataHeartRateMax.type)?.getValue()).toBe(125);
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(selected.toJSON())));

  for (const candidate of [selected, reopened]) {
    expect([DataPowerWork.type, DataPowerMax.type, DataDistance.type].map(type => candidate.getStat(type)?.getValue())).toEqual(previous);
    expect(candidate.getStat(DataHeartRateMax.type)?.getValue()).toBe(125);
  }
});

it.each([false, true])('retires observed endpoint provenance after a resolved retime and preserves it on rollback (resume=%s)', resume => {
  const a = activity(4000, [{ time: 1000, value: resume ? 125 : 190 }, { time: 2000, value: 210 }, { time: 3000, value: resume ? 190 : 125 }]);

  a.setAllEvents([new DataStopEvent(1), new DataStartEvent(3)]);
  generate(a);
  a.cropPrecise(resume ? { start: 0, end: 3000 } : { start: 1000, end: 4000 });
  const initial = resume ? 3 : 0, moved = resume ? 2.5 : .5;
  const type = resume ? DataStartEvent.type : DataStopEvent.type;
  const marker = a.getAllEvents().find(event => event.getType() === type)!;
  const before = a.toJSON();

  expect(() => a.editAndRecalculate(() => {
    marker.setValue(moved);
    expect(retainedTimerBoundary(marker)).toBe(false);
    throw new Error('Synthetic rollback');
  })).toThrow('Synthetic rollback');
  expect(a.toJSON()).toEqual(before);
  expect(retainedTimerBoundary(marker)).toBe(true);
  a.editAndRecalculate(() => marker.setValue(moved));
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  for (const variant of [a, a.clone(), restored]) {
    if (!(variant instanceof Activity)) throw new Error('Expected native activity');
    const event = variant.getAllEvents().find(item => item.getType() === type)!;

    variant.editAndRecalculate(() => event.setValue(initial));
    expect(variant.getStat(DataHeartRateMax.type)?.getValue()).toBe(125);
    expect(retainedTimerBoundary(event)).toBe(false);
  }
});

it.each([false, true].flatMap(resume => ['none', 'stale', 'json'].map(read => ({ resume, read }))))('keeps interim reads pure when one coordinated edit restores a timer boundary (resume=$resume, read=$read)', ({ resume, read }) => {
  const a = activity(4000, [{ time: 1000, value: resume ? 125 : 190 }, { time: 2000, value: 210 }, { time: 3000, value: resume ? 190 : 125 }]);

  a.setAllEvents([new DataStopEvent(1), new DataStartEvent(3)]);
  generate(a);
  a.cropPrecise(resume ? { start: 0, end: 3000 } : { start: 1000, end: 4000 });
  const marker = a.getAllEvents().find(event => event.getType() === (resume ? DataStartEvent.type : DataStopEvent.type))!;
  const initial = marker.timestamp;

  a.editAndRecalculate(() => {
    marker.setValue(resume ? 2.5 : .5);

    if (read === 'stale') a.hasStaleCalculations();
    else if (read === 'json') expect(() => a.toJSON()).toThrow('Cannot serialize during an unfinished coordinated edit');
    marker.setValue(initial);
  });
  expect(retainedTimerBoundary(marker)).toBe(true);
  expect(a.getStat(DataHeartRateAvg.type)?.getValue()).toBe(158);
  expect(a.getStat(DataHeartRateMax.type)?.getValue()).toBe(190);
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  expect(reopened.getStat(DataHeartRateAvg.type)?.getValue()).toBe(158);
  expect(reopened.getStat(DataHeartRateMax.type)?.getValue()).toBe(190);
});

it.each([false, true].flatMap(resume => [false, true].map(imported => ({ resume, imported }))))('does not commit an uncached score read during unfinished timer edits (resume=$resume, imported=$imported)', ({ resume, imported }) => {
  const a = activity(4000, [{ time: 1000, value: resume ? 125 : 190 }, { time: 2000, value: 210 }, { time: 3000, value: resume ? 190 : 125 }]);

  a.addStat(new DataTimerTime(2));
  a.setAllEvents([new DataStopEvent(1), new DataStartEvent(3)]);
  generate(a);
  a.cropPrecise(resume ? { start: 0, end: 3000 } : { start: 1000, end: 4000 });
  const opened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(opened instanceof Activity)) throw new Error('Expected native activity');

  if (imported) {
    opened.addStat(new DataTrainingStressScore(7));
    opened.addStat(new DataTrainingStressScoreMethod(TrainingStressScoreMethod.IMPORTED));
  }

  trainingStressScoreEvaluations.delete(opened);
  const marker = opened.getAllEvents().find(event => event.getType() === (resume ? DataStartEvent.type : DataStopEvent.type))!;
  const initial = marker.timestamp;

  opened.editAndRecalculate(() => {
    marker.setValue(resume ? 2.5 : .5);
    const evaluation = ActivityUtilities.getTrainingStressScoreEvaluations(opened);

    expect(evaluation.automatic.score).toBe(imported ? 7 : null);
    expect(trainingStressScoreEvaluations.get(opened)).toBeUndefined();
    marker.setValue(initial);
  });
  expect(retainedTimerBoundary(marker)).toBe(true);
  expect(opened.getStat(DataTimerTime.type)?.getValue()).toBe(1);
  expect(opened.getStat(DataHeartRateAvg.type)?.getValue()).toBe(158);
  expect(opened.getStat(DataHeartRateMax.type)?.getValue()).toBe(190);
  const roundTrip = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(opened.toJSON())));

  expect(roundTrip.getStat(DataTimerTime.type)?.getValue()).toBe(1);
  expect(roundTrip.getStat(DataHeartRateMax.type)?.getValue()).toBe(190);

  if (imported) expect(ActivityUtilities.getTrainingStressScoreEvaluations(roundTrip).automatic.score).toBe(7);
});

it.each([false, true].flatMap(resume => ['score', 'generation'].map(operation => ({ resume, operation }))))('rejects intermediate explicit calculations before they can commit timing (resume=$resume, operation=$operation)', ({ resume, operation }) => {
  const a = activity(4000, [{ time: 1000, value: resume ? 125 : 190 }, { time: 2000, value: 210 }, { time: 3000, value: resume ? 190 : 125 }]);

  a.addStat(new DataTimerTime(2));
  a.setAllEvents([new DataStopEvent(1), new DataStartEvent(3)]);
  generate(a);
  a.cropPrecise(resume ? { start: 0, end: 3000 } : { start: 1000, end: 4000 });
  const opened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(opened instanceof Activity)) throw new Error('Expected native activity');
  const marker = opened.getAllEvents().find(event => event.getType() === (resume ? DataStartEvent.type : DataStopEvent.type))!;
  const initial = marker.timestamp, before = opened.toJSON();
  const calculate = () => operation === 'score' ? evaluate(opened) : generate(opened);

  expect(() => opened.editAndRecalculate(() => {
    marker.setValue(resume ? 2.5 : .5);
    calculate();
  })).toThrow('Cannot calculate during an unfinished coordinated edit');
  expect(opened.toJSON()).toEqual(before);

  opened.editAndRecalculate(() => {
    marker.setValue(resume ? 2.5 : .5);
    expect(calculate).toThrow('Cannot calculate during an unfinished coordinated edit');
    marker.setValue(initial);
  });
  expect(opened.getStat(DataTimerTime.type)?.getValue()).toBe(1);
  expect(opened.getStat(DataHeartRateAvg.type)?.getValue()).toBe(158);
  expect(opened.getStat(DataHeartRateMax.type)?.getValue()).toBe(190);
  expect(calculate).not.toThrow();
  expect(EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(opened.toJSON()))).getStat(DataTimerTime.type)?.getValue()).toBe(1);
});


it('rounds equal fractional native heart-rate pair weights independently of measurement order', () => {
  for (const readings of [[179, 21, 21], [21, 21, 179]]) {
    const a = activity(1800, readings.map((value, i) => ({ time: i * 900.1, value })));
    setRecordingTimeline(a, { originFractionMs: 0, start: 0, end: 1800.2 });
    a.addLap(new Lap(new Date(0), new Date(1800), 1, LapTypes.Manual));
    generate(a);

    for (const copy of [a, a.clone(), EventImporterJSON.getActivityFromJSON(a.toJSON())]) {
      expect(copy.getStat(DataHeartRateAvg.type)?.getValue()).toBe(61);
      expect(copy.getLaps()[0].getStat(DataHeartRateAvg.type)?.getValue()).toBe(61);
    }
  }
});


it('uses the exact clipped pair durations for an unguarded fractional heart-rate lap', () => {
  const a = activity(1585, [{ time: 0, value: 21 }, { time: 750.03, value: 21 }, { time: 1585.579, value: 179 }]);
  setRecordingTimeline(a, { originFractionMs: 0, start: 0, end: 1585.579 });
  const lap = new Lap(new Date(624), new Date(875), 1, LapTypes.Manual);
  setRowBoundsOnClock(0, recordingTimeline(a), lap, { start: 624.93, end: 875.13 });
  a.addLap(lap);
  generate(a);

  for (const copy of [a, a.clone(), EventImporterJSON.getActivityFromJSON(a.toJSON())]) {
    expect(copy.getLaps()[0].getStat(DataHeartRateAvg.type)?.getValue()).toBe(61);
  }
});

it.each([[142, 140, 140], [140, 140, 142]])('rounds guarded lap weights from the original clipped pair boundaries (%s, %s, %s)', (...readings) => {
  for (const delta of [-0.001, 0, 0.001]) {
    const a = activity(3000, readings.map((value, i) => ({ time: [0, 1000, 3000][i], value })));
    const lap = new Lap(new Date(499), new Date(2001), 1, LapTypes.Manual);
    setRowBoundsOnClock(0, recordingTimeline(a), lap, { start: 499.3, end: 2001.4 + delta });
    a.addLap(lap);
    generate(a);
    const expected = (readings[0] === 142 ? delta <= 0 : delta >= 0) ? 141 : 140;

    for (const copy of [a, a.clone(), EventImporterJSON.getActivityFromJSON(a.toJSON())]) {
      expect(copy.getStat(DataHeartRateAvg.type)?.getValue()).toBe(141);
      expect(copy.getLaps()[0].getStat(DataHeartRateAvg.type)?.getValue()).toBe(expected);
    }
  }
});

it.each([[140.1, 141], [140.09999999999997, 140], [140.10000000000002, 141]])('uses the original decimal HR values at the rounding boundary (%s)', (middle, expected) => {
  for (const readings of [[140.1, middle, 141.7], [141.7, middle, 140.1]]) {
    const a = activity(2000, readings.map((value, i) => ({ time: i * 1000, value })));
    a.addLap(new Lap(new Date(0), new Date(2000), 1, LapTypes.Manual));
    generate(a);

    for (const copy of [a, a.clone(), EventImporterJSON.getActivityFromJSON(a.toJSON())]) {
      expect(copy.getStat(DataHeartRateAvg.type)?.getValue()).toBe(expected);
      expect(copy.getLaps()[0].getStat(DataHeartRateAvg.type)?.getValue()).toBe(expected);
    }
  }
});


it.each([1, 2])('accounts for cancellation in displaced HR lap overlaps, including guarded pair ratios (%sx period)', factor => {
  const middle = 1048576;

  const cuts = factor === 1 ? [
    { start: 1048451.0000000002, end: 1048700.9999999995, side: -1 },
    { start: 1048451.0000000002, end: 1048700.9999999998, side: 0 },
    { start: 1048451.0000000002, end: 1048701, side: 1 }
  ] : [
    { start: 1048451.0000000002, end: 1048825.9999999995, side: -1 },
    { start: 1048451, end: 1048826, side: 0 },
    { start: 1048451.0000000002, end: 1048825.9999999998, side: 1 }
  ];

  for (const { start, end, side } of cuts) for (const readings of [[120, 100, 162], [162, 100, 120]]) {
    const a = activity(middle + 2000, readings.map((value, i) => ({ time: [middle - 1000, middle, middle + 1000 * factor][i], value })));
    const lap = new Lap(new Date(Math.floor(start)), new Date(Math.floor(end)), 1, LapTypes.Manual);
    setRowBoundsOnClock(0, recordingTimeline(a), lap, { start, end });
    a.addLap(lap);
    generate(a);
    const expected = (readings[0] === 120 ? side >= 0 : side <= 0) ? 121 : 120;
    const heart = heartRateRecording(a)!;

    expect(heartRateSummary(heart, { start, end }, true).average).toBe(heartRateSummary(heart, { start, end }).average);

    for (const copy of [a, a.clone(), EventImporterJSON.getActivityFromJSON(a.toJSON())]) {
      expect(copy.getStat(DataHeartRateAvg.type)?.getValue()).toBe(121);
      expect(copy.getLaps()[0].getStat(DataHeartRateAvg.type)?.getValue()).toBe(expected);
    }
  }
});
