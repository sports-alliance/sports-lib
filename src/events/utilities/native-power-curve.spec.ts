import { Activity } from '../../activities/activity';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import type { ActivityInterface } from '../../activities/activity.interface';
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
import { nativePowerCapacityCurve } from '../../activities/activity-power-capacity-evidence';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { exactRatioAsNumber } from '../../streams/exact-rational';
import { ActivityUtilities } from './activity.utilities';
import { corroboratedPowerWindow, nativeCurveEfforts } from './native-power-curve';
import { capacitySpikeAnchors, validPowerCapacityProof } from './power-capacity-proof';
import { buildPowerDurationEnvelope } from './three-dimensional-capacity';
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


it.each([3, 6, 19, 30, 60, 90].flatMap(rate => [1, 7].map(offset => ({ rate, offset }))))('uses the exact resolved zero of a shifted $rate Hz clock at position $offset', ({ rate, offset }) => {
  const a = activity(2000, Array.from({ length: 2 * rate }, (_, index) => ({ time: Math.round(index * 1000 / rate), value: index ? 200 : 300,
    evidence: { acquisitionPosition: index + offset } })), { timestampPrecisionMs: 1, acquisitionClock: { verified: true, startOffsetMs: -(offset * 1000 / rate), periodNumeratorMs: 1000, periodDenominator: rate } });

  const expected = [{ duration: 1, power: 200 + 100 / rate }, { duration: 2, power: 200 + 50 / rate }];

  expect(powerIntervals(a).coveredDurationMs).toBe(2000);
  expect(curve(a, [1, 2])).toEqual(expected);
  generate(a);
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  expect(ActivityUtilities.calculateMeanMaxPower(restored, [1, 2]).toJSON().PowerCurve).toEqual(expected);
});

it('takes the inclusive decimal dual trigger at both ratio boundaries', () => {
  expect(capacitySpikeAnchors(229.95, 127.75, 91.98)).toBe(true);
  expect(capacitySpikeAnchors(229.95, 127.750001, 91.98)).toBe(false);
  expect(capacitySpikeAnchors(229.95, 127.75, 91.980001)).toBe(false);
});

const genuine = [800, 900, 950, 850];
const spike = [2, 3494, 2, 2];

const burstActivity = (first: number[], second: number[] = [0, 0, 0, 0]) => activity(12000,
  [...Array(8).fill(0), ...first, ...Array(16).fill(0), ...second, ...Array(16).fill(0)].map((value, index) => ({ time: index * 250, value })));

it.each([false, true])('preserves ordinary provenance but finds the genuinely corroborated tied burst (reversed=%s)', reversed => {
  const a = burstActivity(reversed ? genuine : spike, reversed ? spike : genuine);
  const timing = powerIntervals(a).timing;
  const ordinary = nativeCurveEfforts(timing, [1, 2, 3]);

  expect(ordinary[0]).toEqual({ durationSeconds: 1, start: 2000, powerWatts: 875 });
  expect(corroboratedPowerWindow(timing)?.start).toBe(reversed ? 2000 : 7000);
  const raw = a.getStream(DataPower.type).toJSON();
  const work = ActivityUtilities.getPowerCoverage(a).observedWorkKilojoules;
  generate(a);
  const witness = a.getCalculationEvidence()?.powerCapacityWitness;

  expect(witness?.start).toBe(reversed ? 2000 : 7000);
  expect(validPowerCapacityProof(witness!)).toBe(true);
  expect(a.getStream(DataPower.type).toJSON()).toEqual(raw);
  expect(ActivityUtilities.getPowerCoverage(a).observedWorkKilojoules).toBe(work);
  const source = { sourceId: 'synthetic', activityType: ActivityTypes.Cycling, date: '1970-01-01', powerCurve: a.powerCurve!.getValue() };
  const options = { effectiveDate: '1970-01-02' };

  expect(buildPowerDurationEnvelope([source], options).rejectedShortPowerSpikePointCount).toBe(3);
  expect(buildPowerDurationEnvelope([{ ...source, activity: a }], options).rejectedShortPowerSpikePointCount).toBe(0);
  const detached = { ...source, powerCapacityWitness: witness };
  const unrelated = burstActivity(reversed ? genuine : spike, reversed ? spike : genuine);

  generate(unrelated);
  expect(buildPowerDurationEnvelope([detached], options).rejectedShortPowerSpikePointCount).toBe(3);
  expect(buildPowerDurationEnvelope([{ ...source, activity: unrelated }], options).rejectedShortPowerSpikePointCount).toBe(3);
  const json = JSON.parse(JSON.stringify(a.toJSON()));
  const restored = EventImporterJSON.getActivityFromJSON(json);
  const selected = EventImporterJSON.getActivityFromJSON(json, new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } }));

  expect(restored.getCalculationEvidence!()?.powerCapacityWitness).toEqual(witness);
  expect(selected.getCalculationEvidence!()?.powerCapacityWitness).toEqual(witness);
  expect(selected.getAllStreams().some(stream => stream.type === DataPower.type)).toBe(false);
  const summary = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(selected.toJSON())));

  expect(summary.getCalculationEvidence!()?.powerCapacityWitness).toEqual(witness);
  expect(buildPowerDurationEnvelope([{ ...source, powerCurve: summary.powerCurve!.getValue(), activity: summary }], options).rejectedShortPowerSpikePointCount).toBe(0);
  const transferred = new Activity(new Date(0), new Date(12000), ActivityTypes.Cycling, new Creator('Synthetic'));

  transferred.transferStreamsFrom(a);
  expect(transferred.getCalculationEvidence()?.powerCapacityWitness).toEqual(witness);
  expect(a.clone().getCalculationEvidence!()?.powerCapacityWitness).toEqual(witness);
  const cropped = a.clone();

  cropped.cropPrecise!({ start: 1000, end: 11000 });
  expect(cropped.getCalculationEvidence!()?.powerCapacityWitness?.start).toBe(witness!.start - 1000);
  const native = a.getStream(DataPower.type);
  const id = a.getCalculationEvidence()!.powerCapacityWitness!.contributions[0].id;

  native.updateSample!(id, 799);
  expect(a.getCalculationEvidence()?.powerCapacityWitness).toBeUndefined();
  expect(buildPowerDurationEnvelope([{ ...source, activity: a }], options).rejectedShortPowerSpikePointCount).toBe(3);
  a.recalculate();
  expect(curve(a, [1, 2, 3]).map(point => point.power)).toEqual(witness!.curve);
  expect(a.getCalculationEvidence()?.powerCapacityWitness).toBeUndefined();
  expect(restored.getCalculationEvidence!()?.powerCapacityWitness).toEqual(witness);
  expect(buildPowerDurationEnvelope([{ ...source, powerCurve: a.powerCurve!.getValue(), activity: a }], options).rejectedShortPowerSpikePointCount).toBe(3);
  const summaryCurve = summary.powerCurve!.getValue();

  summary.getAllEvents().push(new DataStopEvent(11.5));
  expect(summary.getCalculationEvidence!()?.powerCapacityWitness).toBeUndefined();
  expect(buildPowerDurationEnvelope([{ ...source, powerCurve: summaryCurve, activity: summary }], options).rejectedShortPowerSpikePointCount).toBe(3);
});

it('rejects a stronger spike, an apparent rounded tie, and a single dominant original', () => {
  const a = burstActivity(genuine, [2, 3494.000000000001, 2, 2]);
  const dominant = activity(1000, intervals([{ watts: 900, durationMs: 999 }, { watts: 800, durationMs: 1 }]));
  const spikeOnly = burstActivity(spike);

  expect(corroboratedPowerWindow(powerIntervals(a).timing)).toBeUndefined();
  expect(corroboratedPowerWindow(powerIntervals(dominant).timing)).toBeUndefined();
  generate(spikeOnly);
  expect(spikeOnly.getCalculationEvidence()?.powerCapacityWitness).toBeUndefined();
});

it('solves the exact interior of a flat winning range and aggregates subdivisions', () => {
  const a = activity(1600, intervals([{ watts: 900, durationMs: 800 }, { watts: 900, durationMs: 800 }]));
  const window = corroboratedPowerWindow(powerIntervals(a).timing);
  const same = activity(1600, intervals([{ watts: 900, durationMs: 800 }, { watts: 900, durationMs: 800 }]).map(sample => ({ ...sample, evidence: { ...sample.evidence, sourceRecordId: 7 } })));

  expect(window?.start).toBe(300);
  expect(window?.contributions.map(piece => [piece.start, piece.end])).toEqual([[300, 800], [800, 1300]]);
  expect(corroboratedPowerWindow(powerIntervals(same).timing)).toBeUndefined();
});

it('admits inclusive two-thirds work and neighbour boundaries, including a tied peak', () => {
  const a = activity(1000, intervals([{ watts: 900, durationMs: 1000 / 2 }, { watts: 600, durationMs: 1000 / 2 }]));
  const b = activity(1000, intervals([{ watts: 900, durationMs: 400 }, { watts: 900, durationMs: 400 }, { watts: 0, durationMs: 200 }]));
  const exact = activity(1000, intervals([{ watts: 1000, durationMs: 600 }, { watts: 750, durationMs: 400 }]));
  const below = activity(1000, intervals([{ watts: 900, durationMs: 500 }, { watts: 599.999, durationMs: 500 }]));

  expect(corroboratedPowerWindow(powerIntervals(a).timing)).toBeDefined();
  expect(corroboratedPowerWindow(powerIntervals(b).timing)).toBeDefined();
  expect(corroboratedPowerWindow(powerIntervals(exact).timing)).toBeDefined();
  expect(corroboratedPowerWindow(powerIntervals(below).timing)).toBeUndefined();
});


it('generates FTP from a full shifted rational clock', () => {
  const rate = 30, offset = 7;

  const a = activity(1200000, Array.from({ length: 1200 * rate }, (_, index) => ({ time: Math.round(index * 1000 / rate), value: index ? 200 : 300,
    evidence: { acquisitionPosition: index + offset } })), { timestampPrecisionMs: 1, acquisitionClock: { verified: true, startOffsetMs: -(offset * 1000 / rate), periodNumeratorMs: 1000, periodDenominator: rate } });

  generate(a);
  expect(a.getStat(DataFTP.type)?.getValue()).toBe(190);
  expect(powerIntervals(a).coveredDurationMs).toBe(1200000);
});

it('persists an interior-only winning witness on an independently supported short run', () => {
  const a = activity(6000, [...intervals([{ watts: 900, durationMs: 800 }, { watts: 900, durationMs: 800 }]),
    { time: 3000, value: 100, evidence: { interval: { direction: 'starting', durationMs: 3000 } } }]);

  generate(a);
  const witness = a.getCalculationEvidence()?.powerCapacityWitness;

  expect(witness?.curve).toEqual([900, 100, 100]);
  expect(witness?.start).toBe(300);
  const wire = JSON.parse(JSON.stringify(a.toJSON()));
  const restored = EventImporterJSON.getActivityFromJSON(wire);

  expect(restored.getCalculationEvidence!()?.powerCapacityWitness).toEqual(witness);
  const context = wire.streams.find((stream: { role?: string }) => stream.role === 'source-context');
  const proof = context.sourceContext.calculationEvidence.powerCapacityWitness;

  proof.contributions[0].observationIndex++;
  expect(() => EventImporterJSON.getActivityFromJSON(wire)).toThrow('Stale power-capacity witness association');
});

it('does not corroborate observations separated by invalid data or a timer stop', () => {
  const a = burstActivity(genuine, spike);
  const paused = a.clone();
  const missing = a.clone();

  paused.addEvent(new DataStopEvent(2.5));
  paused.addEvent(new DataStartEvent(2.75));
  missing.getStream(DataPower.type).updateSample!(10, null, 'invalid');
  expect(corroboratedPowerWindow(powerIntervals(paused).timing)).toBeUndefined();
  expect(corroboratedPowerWindow(powerIntervals(missing).timing)).toBeUndefined();
});


function rejectedAnchors(a: ActivityInterface, owned = true): number {
  const source = { sourceId: 'synthetic', activityType: a.type, date: '1970-01-01', powerCurve: a.powerCurve!.getValue(), activity: owned ? a : undefined };

  return buildPowerDurationEnvelope([source], { effectiveDate: '1970-01-02' }).rejectedShortPowerSpikePointCount;
}

it.each([3, 6, 9, 19, 30, 60, 90, 100])('retains the inclusive exact native dual trigger at %s Hz through selective summary reopening', rate => {
  const q = rate + 3;
  const energies = [45 * q, 5 * q, 4 * q];
  const values = energies.flatMap(total => [total - rate + 1, ...Array(rate - 1).fill(1)]);

  const a = activity(3000, values.map((value, acquisitionPosition) => ({ time: Math.round(acquisitionPosition * 1000 / rate), value, evidence: { acquisitionPosition } })),
    { timestampPrecisionMs: 1, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: rate } });

  generate(a);
  expect(a.getCalculationEvidence()?.powerCapacityWitness).toBeUndefined();
  expect(a.toJSON().recording?.powerCapacityCurve?.shortAnchors).toBeDefined();
  expect(rejectedAnchors(a)).toBe(3);
  const selected = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())), new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } }));
  const summary = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(selected.toJSON())));

  expect(selected.getAllStreams().some(stream => stream.type === DataPower.type)).toBe(false);
  expect(rejectedAnchors(selected)).toBe(3);
  expect(rejectedAnchors(summary)).toBe(3);
});

it('retains exact native anchors just below the trigger even when the displayed curve rounds to both thresholds', () => {
  const a = activity(3000, intervals([{ watts: 900, durationMs: 500 }, { watts: 900, durationMs: 500 },
    { watts: 100.00000000000001, durationMs: 1000 }, { watts: 80, durationMs: 1000 }]));

  generate(a);
  expect(a.powerCurve?.getValue().slice(0, 3).map(point => point.power.getValue())).toEqual([900, 500, 360]);
  expect(a.getCalculationEvidence()?.powerCapacityWitness).toBeUndefined();
  expect(rejectedAnchors(a, false)).toBe(3);
  expect(rejectedAnchors(a)).toBe(0);
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  expect(rejectedAnchors(restored)).toBe(0);
});

it('uses the same rational terminal projection for native support and a fractional witness', () => {
  const a = activity(0.2 + 16000 / 3, Array.from({ length: 16 }, (_, acquisitionPosition) => ({ time: Math.round(0.2 + acquisitionPosition * 1000 / 3),
    value: acquisitionPosition >= 13 ? 800 : 0, evidence: { acquisitionPosition } })),
  { timestampPrecisionMs: 1, acquisitionClock: { verified: true, startOffsetMs: 0.2, periodNumeratorMs: 1000, periodDenominator: 3 } });

  generate(a);
  const witness = a.getCalculationEvidence()?.powerCapacityWitness;

  expect(witness).toBeDefined();
  expect(witness!.contributions[witness!.contributions.length - 1].end).toBeLessThanOrEqual(a.getRecordingTimeline().end);
  expect(EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON()))).getCalculationEvidence!()?.powerCapacityWitness).toEqual(witness);
});

it('rejects a conflicting acquisition identity while accepting distinct verified positions on rounded tied timestamps', () => {
  const conflicting = activity(6000, Array.from({ length: 12 }, (_, index) => ({ time: index * 500, value: index === 4 || index === 5 ? 900 : 0,
    evidence: { acquisitionPosition: index === 5 ? 4 : index } })), { timestampPrecisionMs: 1,
    acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 2 } });

  const genuineTies = activity(6000, Array.from({ length: 24 }, (_, index) => ({ time: Math.round(index / 4) * 1000, value: index >= 8 && index < 12 ? genuine[index - 8] : 0,
    evidence: { acquisitionPosition: index } })), { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 4 } });

  expect(corroboratedPowerWindow(powerIntervals(conflicting).timing)).toBeUndefined();
  generate(conflicting);
  generate(genuineTies);
  expect(conflicting.getCalculationEvidence()?.powerCapacityWitness).toBeUndefined();
  expect(genuineTies.getCalculationEvidence()?.powerCapacityWitness?.contributions).toHaveLength(4);
  expect(rejectedAnchors(genuineTies)).toBe(0);
});

it('rejects contradictory summary-only proof chronology and segment membership', () => {
  const a = burstActivity(genuine, spike);

  generate(a);
  const witness = a.getCalculationEvidence()!.powerCapacityWitness!, exact = nativePowerCapacityCurve(a)!.shortAnchors;
  const summary = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())), new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } }));
  const reversed = { ...witness, contributions: witness.contributions.map((piece, index) => ({ ...piece, observationIndex: witness.contributions[witness.contributions.length - 1 - index].observationIndex })) };
  const segments = { ...witness, contributions: witness.contributions.map((piece, index) => ({ ...piece, segmentId: index })) };

  expect(validPowerCapacityProof(reversed, exact)).toBe(false);
  expect(validPowerCapacityProof(segments, exact)).toBe(false);

  for (const proof of [reversed, segments]) {
    const wire = JSON.parse(JSON.stringify(summary.toJSON()));

    wire.streams.find((stream: { role?: string }) => stream.role === 'source-context').sourceContext.calculationEvidence.powerCapacityWitness = proof;
    expect(() => EventImporterJSON.getActivityFromJSON(wire)).toThrow('Stale power-capacity witness association');
  }
});

it('cannot attach an earlier qualifying witness to a recalculated summary with the same short-curve values', () => {
  const a = burstActivity(genuine, spike);
  const select = (source: ActivityInterface) => EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(source.toJSON())), new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } }));

  generate(a);
  const earlier = select(a), witness = earlier.getCalculationEvidence!()!.powerCapacityWitness!;

  a.getStream(DataPower.type).updateSample!(witness.contributions[0].id, 799);
  a.recalculate();
  const later = select(a);

  expect(later.powerCurve?.getValue().slice(0, 3).map(point => point.power.getValue())).toEqual(witness.curve);
  expect(rejectedAnchors(later)).toBe(3);
  expect(() => later.setCalculationEvidence!(earlier.getCalculationEvidence!())).toThrow('Stale power-capacity witness association');
  later.transferStreamsFrom!(earlier);
  expect(later.getCalculationEvidence!()?.powerCapacityWitness).toBeUndefined();
  expect(rejectedAnchors(later)).toBe(3);
  expect(rejectedAnchors(EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(later.toJSON()))))).toBe(3);
  expect(rejectedAnchors(earlier.clone!())).toBe(0);
});

it('requires the current shared generated curve even when the replacement has the same short anchors', () => {
  const a = burstActivity(genuine, spike), replacement = burstActivity(spike);

  generate(a);
  generate(replacement);
  expect(rejectedAnchors(a)).toBe(0);
  expect(replacement.powerCurve?.getValue().slice(0, 3).map(point => point.power.getValue())).toEqual(a.getCalculationEvidence()?.powerCapacityWitness?.curve);
  a.powerCurve = replacement.powerCurve;
  expect(rejectedAnchors(a)).toBe(3);
  expect(a.getCalculationEvidence()?.powerCapacityWitness).toBeUndefined();
  expect(rejectedAnchors(EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON()))))).toBe(3);
  a.addStat(a.powerCurve!);
  expect(rejectedAnchors(a)).toBe(3);
});


it('retains the destination proof across an unchanged summary-only transfer and native reopen', () => {
  const a = burstActivity(genuine, spike);

  generate(a);
  const summary = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())), new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } }));
  const clone = summary.clone!();
  const witness = clone.getCalculationEvidence!()?.powerCapacityWitness;

  expect(witness).toBeDefined();
  clone.transferStreamsFrom!(summary);
  expect(clone.getCalculationEvidence!()?.powerCapacityWitness).toEqual(witness);
  expect(rejectedAnchors(clone)).toBe(0);
  expect(rejectedAnchors(EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(clone.toJSON()))))).toBe(0);
});

it('rejects altered exact short-anchor energies in a summary without a qualifying witness', () => {
  const a = activity(3000, intervals([{ watts: 1700.0000000000002, durationMs: 500 }, { watts: 99.9999999999998, durationMs: 500 },
    { watts: 100, durationMs: 1000 }, { watts: 80, durationMs: 1000 }]));

  generate(a);
  expect(a.getCalculationEvidence()?.powerCapacityWitness).toBeUndefined();
  expect(rejectedAnchors(a)).toBe(3);
  const summary = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())), new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } }));
  const wire = JSON.parse(JSON.stringify(summary.toJSON()));
  const energies = wire.recording.powerCapacityCurve.shortAnchors.energies;

  energies[1] = (BigInt(energies[1]) + BigInt(1)).toString();
  expect(() => EventImporterJSON.getActivityFromJSON(wire)).toThrow('Invalid native power-capacity curve association');
});

it('keeps the original proof and compact association independent of the number of located pauses', () => {
  const a = burstActivity(genuine, spike);
  const events = Array.from({ length: 500 }, (_, index) => [new DataStopEvent(9 + index * 0.004), new DataStartEvent(9.001 + index * 0.004)]).flat();

  a.setAllEvents(events);
  generate(a);
  const witness = a.getCalculationEvidence()?.powerCapacityWitness, association = a.toJSON().recording?.powerCapacityCurve;

  expect(witness).toBeDefined();
  expect(association).toBeDefined();
  expect(JSON.stringify({ association, witness }).length).toBeLessThan(1500);
  const selected = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())), new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } }));
  const summary = JSON.parse(JSON.stringify(selected.toJSON()));

  expect(rejectedAnchors(selected)).toBe(0);
  summary.events.push({ [DataStopEvent.type]: 11.5 });
  expect(() => EventImporterJSON.getActivityFromJSON(summary)).toThrow('Invalid native power-capacity curve association');
});


it.each([false, true])('preserves current native ratio decisions through unrelated aligned transfer and whole-range crop (genuine=%s)', qualifies => {
  const values = [178, 1, 1, 7, 7, 6, 6, 5, 5, ...Array(27).fill(0)];

  const a = qualifies ? burstActivity(genuine, spike) : activity(12000, values.map((value, acquisitionPosition) => ({ time: Math.round(acquisitionPosition * 1000 / 3), value, evidence: { acquisitionPosition } })),
    { timestampPrecisionMs: 1, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 3 } });

  generate(a);
  const selected = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())), new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } }));
  const association = nativePowerCapacityCurve(selected), witness = selected.getCalculationEvidence!()?.powerCapacityWitness;
  const count = qualifies ? 0 : 3;
  const unrelated = new Activity(new Date(0), new Date(11000), ActivityTypes.Cycling, new Creator('Synthetic'));

  unrelated.addStream(new Stream('Heart Rate', Array(12).fill(120)));
  expect(association).toBeDefined();
  expect(!!witness).toBe(qualifies);
  expect(rejectedAnchors(selected)).toBe(count);
  const transferred = selected.clone!(), cropped = selected.clone!();

  transferred.transferStreamsFrom!(unrelated, { alignment: 'relative' });
  cropped.cropPrecise!({ start: 0, end: 12000 });

  for (const candidate of [transferred, cropped]) {
    expect(nativePowerCapacityCurve(candidate)).toEqual(association);
    expect(candidate.getCalculationEvidence!()?.powerCapacityWitness).toEqual(witness);
    expect(rejectedAnchors(candidate)).toBe(count);
    const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(candidate.toJSON())));

    expect(nativePowerCapacityCurve(restored)).toEqual(association);
    expect(rejectedAnchors(restored)).toBe(count);
  }

  transferred.addEvent(new DataStopEvent(9));
  expect(nativePowerCapacityCurve(transferred)).toBeUndefined();
});
