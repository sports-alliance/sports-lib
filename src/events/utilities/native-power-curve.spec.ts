import { Activity } from '../../activities/activity';
import { ActivityTypes } from '../../activities/activity.types';
import { setRecordingTimeline } from '../../activities/activity-recording-timeline';
import { Creator } from '../../creators/creator';
import { DataFTP } from '../../data/data.ftp';
import { DataPower } from '../../data/data.power';
import { DataPowerMax } from '../../data/data.power-max';
import { DataPowerNormalized } from '../../data/data.power-normalized';
import { DataPowerWork } from '../../data/data.power-work';
import { DataStartEvent } from '../../data/data.start-event';
import { DataStopEvent } from '../../data/data.stop-event';
import { DataTimerTime } from '../../data/data.timer-time';
import { DataWeight } from '../../data/data.weight';
import type { NativeSampleInput, NativeTimingEvidence } from '../../streams/native-stream';
import { Stream } from '../../streams/stream';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { exactRatioAsNumber } from './exact-rational';
import { ActivityUtilities } from './activity.utilities';
import { nativeCurveEfforts } from './native-power-curve';
import { powerIntervals } from './power-intervals';
import { fileFunctionalThresholdPower } from './tss/tss-evaluation';

const generate = ActivityUtilities.generateMissingStreamsAndStatsForActivity.bind(ActivityUtilities);
const curve = (a: Activity, durations: number[]) => ActivityUtilities.calculateMeanMaxPower(a, durations).toJSON().PowerCurve;

function activity(durationMs: number, samples: readonly NativeSampleInput[], timing?: NativeTimingEvidence): Activity {
  const a = new Activity(new Date(0), new Date(Math.floor(durationMs)), ActivityTypes.Cycling, new Creator('Synthetic'));

  setRecordingTimeline(a, { originFractionMs: 0, start: 0, end: durationMs });
  a.addStream(Stream.fromSamples(DataPower.type, samples, timing));
  a.addStat(new DataTimerTime(durationMs / 1000));

  return a;
}

function intervals(values: readonly { watts: number; durationMs: number }[]): NativeSampleInput[] {
  let time = 0;

  return values.map(({ watts, durationMs }) => {
    const sample: NativeSampleInput = { time, value: watts, evidence: { interval: { direction: 'starting', durationMs } } };
    time += durationMs;

    return sample;
  });
}

it('places a five-second effort at its actual fractional start and preserves its earliest provenance', () => {
  const a = activity(8000, intervals([{ watts: 100, durationMs: 1250 }, { watts: 500, durationMs: 5000 }, { watts: 100, durationMs: 1750 }]));

  a.addStat(new DataWeight(80));
  expect(curve(a, [5, 1])).toEqual([{ duration: 1, power: 500, wattsPerKg: 6.25 }, { duration: 5, power: 500, wattsPerKg: 6.25 }]);
  expect(nativeCurveEfforts(powerIntervals(a).timing, [5])).toEqual([{ durationSeconds: 5, start: 1250, powerWatts: 500 }]);
  expect(ActivityUtilities.getPowerCoverage(a).observedWorkKilojoules).toBe(2.8);
});

it.each([{ rate: 4, burst: [800, 900, 950, 850], expected: 875 }, { rate: 4, burst: [800, 900], expected: 425 },
  { rate: 4, burst: [1000], expected: 0 }, { rate: 100, burst: Array(100).fill(800), expected: 800 }])('applies B to independent observations at $rate Hz', ({ rate, burst, expected }) => {
  const period = 1000 / rate;
  const values = [...Array(rate * 30).fill(0), ...burst, ...Array(rate * 30).fill(0)];
  const a = activity(values.length * period, values.map((value, index) => ({ time: index * period, value })));

  fileFunctionalThresholdPower.set(a, 250);
  const original = a.getStream(DataPower.type).toJSON();
  const work = ActivityUtilities.getPowerCoverage(a).observedWorkKilojoules;

  generate(a);
  expect(curve(a, [1])).toEqual([{ duration: 1, power: expected }]);
  expect(a.getStat(DataPowerMax.type)?.getValue()).toBe(Math.max(...burst));
  expect(a.getStat(DataPowerWork.type)?.getValue()).toBe(work);
  expect(a.getStat(DataPowerNormalized.type)?.getValue()).toBeGreaterThan(0);
  expect(a.getStream(DataPower.type).toJSON()).toEqual(original);
});

it('preserves a slower isolated measurement, while a tied or subdivided original spike is suppressed once', () => {
  const sparse = activity(6000, [0, 950, 0, 0].map((value, index) => ({ time: index * 2000, value })));
  const duplicate = activity(4000, [{ time: 0, value: 0 }, { time: 1000, value: 800 }, { time: 1000, value: 950 }, { time: 2000, value: 0 }, { time: 3000, value: 0 }]);

  const subdivided = activity(3000, [{ time: 0, value: 0, evidence: { interval: { direction: 'starting', durationMs: 1000 } } },
    { time: 1000, value: 950, evidence: { interval: { direction: 'starting', durationMs: 500 }, sourceRecordId: 1 } },
    { time: 1500, value: 950, evidence: { interval: { direction: 'starting', durationMs: 500 }, sourceRecordId: 1 } },
    { time: 2000, value: 0, evidence: { interval: { direction: 'starting', durationMs: 1000 } } }]);

  expect(curve(sparse, [1, 2])).toEqual([{ duration: 1, power: 950 }, { duration: 2, power: 950 }]);
  expect(curve(duplicate, [1])).toEqual([{ duration: 1, power: 0 }]);
  expect(curve(subdivided, [1])).toEqual([{ duration: 1, power: 0 }]);
});

it('does not suppress a positive observation beside an unsupported or timer boundary', () => {
  const a = activity(4000, [{ time: 0, value: 0 }, { time: 1000, value: 950 }, { time: 2000, value: 0 }, { time: 3000, value: 0 }, { time: 4000, value: 0 }]);

  a.addEvent(new DataStopEvent(1));
  a.addEvent(new DataStartEvent(1));
  expect(curve(a, [1])).toEqual([{ duration: 1, power: 950 }]);
});

it('preserves exact ties on a verified rational 6 Hz acquisition clock', () => {
  const burst = [800, 900, 950, 850, 900, 800];
  const values = [...Array(1).fill(0), ...burst, ...Array(7).fill(0), ...burst, ...Array(4).fill(0)];
  const samples = values.map((value, position) => ({ time: Math.round(position * 1000 / 6), value, evidence: { acquisitionPosition: position } }));
  const a = activity(4000, samples, { acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 6 }, timestampPrecisionMs: 1 });
  const result = nativeCurveEfforts(powerIntervals(a).timing, [1]);

  expect(result).toHaveLength(1);
  expect(result[0].start).toBe(1000 / 6);
  expect(result[0].powerWatts).toBe(burst.reduce((sum, value) => sum + value, 0) / 6);
});

it('matches an independent exhaustive integer-millisecond window reference', () => {
  let state = 42;

  const next = (maximum: number) => {
    state = (state * 16807) % 2147483647;

    return state % maximum;
  };

  for (let trial = 0; trial < 30; trial++) {
    const input = Array.from({ length: 10 }, () => ({ watts: 50 + next(600), durationMs: 200 + next(600) }));
    const samples = intervals(input);
    const durationMs = input.reduce((sum, interval) => sum + interval.durationMs, 0);
    const a = activity(durationMs, samples);

    const result = nativeCurveEfforts(powerIntervals(a).timing, [1, 2, 3]);

    for (const effort of result) {
      const span = effort.durationSeconds * 1000;
      let best = -Infinity, earliest = 0;

      for (let start = 0; start + span <= durationMs; start++) {
        let total = 0;

        for (const [index, sample] of samples.entries()) total += input[index].watts * Math.max(0, Math.min(start + span, sample.time + input[index].durationMs) - Math.max(start, sample.time));

        if (total > best) {
          best = total;
          earliest = start;
        }
      }

      expect(effort.start).toBe(earliest);
      expect(effort.powerWatts).toBeCloseTo(best / span, 10);
    }
  }
});

it('uses native complete 1200-second efforts for estimated FTP without creating an independent calibration', () => {
  const a = activity(1201000, intervals([{ watts: 100, durationMs: 500 }, { watts: 300, durationMs: 1200000 }, { watts: 100, durationMs: 500 }]));

  generate(a);
  expect(a.getStat(DataFTP.type)?.getValue()).toBe(285);
  expect(fileFunctionalThresholdPower.get(a)).toBeUndefined();
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(a).automatic.method).not.toBe('POWER');
  expect(curve(a, [0, -1, 1.5, NaN, 1, 1])).toEqual([{ duration: 1, power: 300 }, { duration: 1, power: 300 }]);
});


it('preserves fractional placement and curve watts under equivalent interval subdivision', () => {
  const values = [{ watts: 100, durationMs: 1250.125 }, { watts: 500.125, durationMs: 5000.25 }, { watts: 100, durationMs: 1749.625 }];
  const normal = activity(8000, intervals(values));
  const split = activity(8000, intervals(values.flatMap(value => [{ ...value, durationMs: value.durationMs / 2 }, { ...value, durationMs: value.durationMs / 2 }])));

  expect(nativeCurveEfforts(powerIntervals(normal).timing, [1, 5, 6])).toEqual(nativeCurveEfforts(powerIntervals(split).timing, [1, 5, 6]));
  expect(curve(normal, [5])).toEqual([{ duration: 5, power: 500.125 }]);
});

it('selects the stronger unrounded one-second effort even when the displayed value would tie', () => {
  const values = [0, 900, 900, 0, 0, 900.0001, 900.0001, 0];
  const a = activity(4000, values.map((value, index) => ({ time: index * 500, value })));

  expect(nativeCurveEfforts(powerIntervals(a).timing, [1])).toEqual([{ durationSeconds: 1, start: 2500, powerWatts: 900.0001 }]);
});


it('applies safeguard B after a gap that ends at the left recorded zero', () => {
  const values = [0, 0, 900, 0];
  const samples = [0, 2, 3, 4].map((position, index) => ({ time: position * 1000, value: values[index], evidence: { acquisitionPosition: position } }));
  const a = activity(5000, samples, { acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 1 } });

  expect(curve(a, [1])).toEqual([{ duration: 1, power: 0 }]);
  expect(ActivityUtilities.getPowerCoverage(a).observedWorkKilojoules).toBe(0.9);
});

it.each([undefined, 0.5])('retains the original slow acquisition period when explicit observations are subdivided (nominal=%s)', nominalFrequencyHz => {
  const original = activity(6000, [0, 900, 0].map((value, index) => ({ time: index * 2000, value,
    evidence: { sourceRecordId: index, interval: { direction: 'starting', durationMs: 2000 } } })), { nominalFrequencyHz });

  const split = activity(6000, [0, 0, 900, 900, 0, 0].map((value, index) => ({ time: index * 1000, value,
    evidence: { sourceRecordId: Math.floor(index / 2), interval: { direction: 'starting', durationMs: 1000 } } })), { nominalFrequencyHz });

  expect(curve(original, [1, 2, 3])).toEqual(curve(split, [1, 2, 3]));
  expect(curve(split, [1])).toEqual([{ duration: 1, power: 900 }]);
});

it('rounds estimated FTP from its exact 19 Hz winning integral', () => {
  const clock = { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 19 };

  const samples = Array.from({ length: 22800 }, (_, position) => ({ time: Math.round(position * 1000 / 19), value: position < 7200 ? 137 : 136,
    evidence: { acquisitionPosition: position } }));

  const a = activity(1200000, samples, { acquisitionClock: clock, timestampPrecisionMs: 1 });

  generate(a);
  expect(curve(a, [1200])).toEqual([{ duration: 1200, power: 2590 / 19 }]);
  expect(a.getStat(DataFTP.type)?.getValue()).toBe(130);
  a.removeStat(DataFTP.type);
  generate(a);
  expect(a.getStat(DataFTP.type)?.getValue()).toBe(130);
});


it('prefers a verified faster acquisition clock over the nominal source frequency for B', () => {
  const a = activity(3000, [0, 900, 0].map((value, position) => ({ time: position * 1000, value, evidence: { acquisitionPosition: position } })),
    { nominalFrequencyHz: 0.5, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 1 } });

  expect(curve(a, [1])).toEqual([{ duration: 1, power: 0 }]);
});


it.each([19, 30, 60, 90])('sums rational subdivisions of one original second exactly at %s Hz', rate => {
  const clock = { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: rate };

  const samples: NativeSampleInput[] = [{ time: 0, value: 0, evidence: { acquisitionPosition: 0, sourceRecordId: 0, interval: { direction: 'starting', durationMs: 1000 } } },
    ...Array.from({ length: rate }, (_, index) => ({ time: Math.round((rate + index) * 1000 / rate), value: 900,
      evidence: { acquisitionPosition: rate + index, sourceRecordId: 1, interval: { direction: 'starting' as const, durationMs: 1000 / rate } } })),
    { time: 2000, value: 0, evidence: { acquisitionPosition: rate * 2, sourceRecordId: 2, interval: { direction: 'starting', durationMs: 1000 } } }];

  const a = activity(3000, samples, { acquisitionClock: clock, timestampPrecisionMs: 1 });
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  expect(curve(a, [1])).toEqual([{ duration: 1, power: 0 }]);
  expect(ActivityUtilities.calculateMeanMaxPower(restored, [1]).toJSON().PowerCurve).toEqual([{ duration: 1, power: 0 }]);
  expect(ActivityUtilities.getPowerCoverage(a).observedWorkKilojoules).toBeCloseTo(0.9, 10);
});

it('retains the W/kg rounding of a large exact ratio at fractional placement', () => {
  const a = activity(6001, [{ time: 1 / 3, value: 202, evidence: { interval: { direction: 'starting', durationMs: 6000 } } }]);

  a.addStat(new DataWeight(80));
  expect(curve(a, [5])).toEqual([{ duration: 5, power: 202, wattsPerKg: 2.53 }]);
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  expect(ActivityUtilities.calculateMeanMaxPower(restored, [5]).toJSON().PowerCurve).toEqual([{ duration: 5, power: 202, wattsPerKg: 2.53 }]);
});

it('rounds a large rational once, including exact halfway cases', () => {
  const denominator = BigInt('50000000000000000000');
  const numerator = denominator * BigInt(202);

  expect(Number(numerator) / Number(denominator)).toBe(201.99999999999997);
  expect(exactRatioAsNumber(numerator, denominator)).toBe(202);
  expect(exactRatioAsNumber(BigInt('9007199254740993'), BigInt('9007199254740992'))).toBe(1);
  expect(exactRatioAsNumber(BigInt('9007199254740995'), BigInt('9007199254740992'))).toBe(1 + 2 * Number.EPSILON);
});
