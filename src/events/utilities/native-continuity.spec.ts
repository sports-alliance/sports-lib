import { Stream } from '../../streams/stream';
import { adjacentPeriod, deliveryBlock, environmentalPairWeight, guardedPeriod, initialPeriod, periodCount, recordingPeriodCount, recoveredSupport, repeatedSnapshots } from './native-continuity';

function recording(times: readonly number[]) {
  return Stream.fromSamples('Power', times.map((time, index) => ({ time, value: index === 10 ? 900 : 150 })));
}

const timesOf = (stream: ReturnType<typeof recording>) => stream.getSamples().map(sample => sample.time);
const sequence = (count: number, period: number, start = 0) => Array.from({ length: count }, (_, index) => start + index * period);

it('seeds from adjacent medians and excludes four-step spans that include probable losses', () => {
  const samples = recording([0, 1000, 2000, 3000, 4000, 6000, 7000, 8000, 9000, 10000]);
  const times = timesOf(samples);

  expect(guardedPeriod(times, 0, times.length - 1)?.periodMs).toBe(1000);
  expect(guardedPeriod([0, 250, 500], 0, 2)?.periodMs).toBe(250);
  expect(guardedPeriod([0, 250, 501], 0, 2)).toBeUndefined();
  expect(guardedPeriod([0.003, 1000.003, 2000.003], 0, 2)).toEqual({ periodMs: 1000, intervals: 2 });
  expect(initialPeriod([0.003, 1000.003, 2000.003])?.periodMs).toBe(1000);
  expect(guardedPeriod([0.003, 1000.003, 2000.004], 0, 2)).toBeUndefined();
  expect(guardedPeriod([0, 250], 0, 1)).toBeUndefined();
  expect(initialPeriod([0, 250, 500, 750, 1750, 2750, 3750])?.periodMs).toBe(250);
});

it('compares exact signed half-period boundaries before rounding the period count', () => {
  for (const scale of [1000, 1000000]) {
    for (const ticks of [1000 * scale, 2000 * scale + 16, 3000 * scale + 46]) {
      const period = ticks / scale;

      for (const lower of [-5, -2, -1, 0, 1, 2, 15]) {
        for (const difference of [-1, 0, 1]) {
          const elapsed = (ticks * lower + ticks / 2 + difference) / scale;
          const count = lower + Number(difference >= 0);

          const expected = count === 0 && elapsed < 0 ? -0 : count;
          expect(periodCount(elapsed, period)).toBe(expected);

          for (const phase of [0, 1, 3456000001]) {
            const start = phase / scale, end = (phase + ticks * lower + ticks / 2 + difference) / scale;

            expect(recordingPeriodCount(start, end, period)).toBe(expected);
          }
        }
      }
    }
  }
});

it('compares the original operands before rounding fractional elapsed time at a large offset', () => {
  const start = 4400000032.000192, period = 1.000006;

  for (const [end, forward, backward] of [[4400000033.5002, 1, -1], [4400000033.500201, 2, -1], [4400000033.500202, 2, -2]]) {
    expect(recordingPeriodCount(start, end, period)).toBe(forward);
    expect(recordingPeriodCount(end, start, period)).toBe(backward);
  }
});

it('estimates the actual decimal period from settled endpoints and guards both sides of the half-period gap', () => {
  const times = [4399999.999999995, 4401800.000000001, 4403600.000000007, 4405400.000000013, 4407200.000000019];
  const period = 1800.000000006, start = times[4];

  expect(guardedPeriod(times, 0, 4)?.periodMs).toBe(period);
  expect(initialPeriod(times.slice(0, 3))?.periodMs).toBe(period);
  expect(adjacentPeriod(times, 4, -1)).toBe(period);
  expect(adjacentPeriod(times, 0, 1)).toBe(period);

  for (const [end, weight, forward, backward] of [[4409900.000000027, 2700.000000008, 1, -1], [4409900.000000028, period, 2, -1], [4409900.000000029, period, 2, -2]]) {
    expect(recordingPeriodCount(start, end, period)).toBe(forward);
    expect(recordingPeriodCount(end, start, period)).toBe(backward);
    expect(environmentalPairWeight([...times, end], 5)).toBe(weight);
    expect(environmentalPairWeight([...times, end], 5, period)).toBe(weight);
    const numerator = 5400.000000018;

    expect(recordingPeriodCount(start, end, numerator, 3)).toBe(forward);
    expect(environmentalPairWeight([...times, end], 5, numerator, 3)).toBe(forward === 1 ? weight : numerator / 3);
  }
});

it('projects an even median only after combining the original fractional spans', () => {
  const times = [1.53e-10, 100000.00000000097, 200000.0000000018, 300000.0000000027, 400000.0000000035, 500000.0000000043];
  const period = 100000.00000000083;

  expect(guardedPeriod(times, 0, 5)?.periodMs).toBe(period);
  expect(guardedPeriod(times.slice().reverse().map(time => -time), 0, 5)?.periodMs).toBe(period);
});

it('retains the exact even median of independently supported fractional periods', () => {
  for (const [period, delta] of [[1800010000, 20000], [1800000002, 4]]) {
    for (const phase of [0, 1, 3456000001]) {
      const times = Array.from({ length: 42 }, (_, index) =>
        (phase + index * period + (index >= 16 ? period / 2 : 0) - (index <= 7 ? index : index < 16 ? 15 - index : 0) * delta) / 1000000);

      expect(initialPeriod(times)?.periodMs).toBe(period / 1000000);
    }
  }
});

it('classifies representative delivery phase at the exact half-period and both immediate sides', () => {
  const anchor = 11;

  for (const scale of [1000, 1000000]) for (const period of [scale + 2, 100 * scale + 16, 2000 * scale + 46]) {
    for (const phase of [0, 1, 3456000001]) for (const delta of [-1, 0, 1]) {
      const times = Array.from({ length: 32 }, (_, index) => (phase + index * period + (index <= anchor ? 0 :
        index === anchor + 1 ? Math.round(0.6 * period) : index <= anchor + 3 ? Math.round(0.4 * period) : period / 2 + delta)) / scale);

      expect(deliveryBlock(times, anchor, period / scale)).toEqual({ end: anchor + (delta < 0 ? 3 : 1), recovered: delta < 0, missingCount: delta < 0 ? 0 : 1 });
    }
  }
});

it.each([1000, 250, 100, 10])('reconciles an independently settled missing period at %s ms', period => {
  const times = timesOf(recording(sequence(40, period).filter((_, index) => index !== 10)));

  expect(deliveryBlock(times, 9, period)).toEqual({ end: 10, recovered: false, missingCount: 1 });
});

it('allocates R2 equally from the last stable reading up to the next settled observation', () => {
  const stream = recording([...sequence(11, 1000), 13100, 13101, 13102, ...sequence(12, 1000, 14000)]);
  const original = stream.getSamples();
  const times = timesOf(stream);
  const block = deliveryBlock(times, 10, 1000);

  expect(block).toEqual({ end: 14, recovered: true, missingCount: 0 });
  expect(recoveredSupport(times, 10, block.end)).toEqual([
    { start: 10000, end: 11000 }, { start: 11000, end: 12000 }, { start: 12000, end: 13000 }, { start: 13000, end: 14000 }
  ]);
  expect(stream.getSamples()).toEqual(original);
});

it.each([1000, 250, 10])('recovers long delivery bursts at %s ms only with adaptive surrounding context', period => {
  const previous = sequence(80, period);
  const i = previous.length - 1, start = previous[i];
  const delayed = Array.from({ length: 12 }, (_, index) => start + 12.1 * period + index * period / 1000);
  const following = sequence(65, period, start + 13 * period);
  const times = timesOf(recording([...previous, ...delayed, ...following]));
  const recovered = deliveryBlock(times, i, period);

  expect(recovered).toEqual({ recovered: true, end: i + 13, missingCount: 0 });
  const intervals = recoveredSupport(times, i, recovered.end);

  expect(intervals[intervals.length - 1].end).toBe(start + 13 * period);
  const removed = times.filter((_, index) => index !== i + 3);

  expect(deliveryBlock(removed, i, period)).toMatchObject({ recovered: false, missingCount: 1 });
  expect(deliveryBlock(times.slice(65), i - 65, period).recovered).toBe(false);
});

it('reconciles neighbouring irregular intervals once without inventing a recovered block', () => {
  const times = timesOf(recording([...sequence(11, 1000), 12000, 13999, 14002, ...sequence(12, 1000, 15000)]));

  expect(deliveryBlock(times, 10, 1000)).toEqual({ end: 13, recovered: false, missingCount: 1 });
});

it('requires a closing settled observation and corroboration on both sides of recovery', () => {
  const times = timesOf(recording([...sequence(11, 1000), 13100, 13101, 13102]));

  expect(deliveryBlock(times, 10, 1000).recovered).toBe(false);
  expect(deliveryBlock([10000, 13100, 13101, 13102, ...sequence(12, 1000, 14000)], 0, 1000).recovered).toBe(false);
});

it('identifies repeated complete Suunto snapshots from distinct original record identities', () => {
  const stream = Stream.fromSamples('Power', [
    { time: 10000, value: 900, evidence: { sourceRecordId: 10, sourceSnapshotId: 10 } },
    { time: 13100, value: 150, evidence: { sourceRecordId: 11, sourceSnapshotId: 11 } },
    { time: 13101, value: 150, evidence: { sourceRecordId: 12, sourceSnapshotId: 11 } },
    { time: 13102, value: 150, evidence: { sourceRecordId: 13, sourceSnapshotId: 11 } },
    { time: 14000, value: 150 }, { time: 15000, value: 150 }
  ]);

  const original = stream.getSamples();

  expect(repeatedSnapshots(original, 0, original.length)).toEqual([{ first: 1, end: 4, count: 3 }]);
  expect(stream.getSamples()).toEqual(original);
});


it('tests agreement over the entire recovered neighbourhood, including the surrounding clock phase', () => {
  const lost = timesOf(recording([...sequence(10, 1000), 10260, 12260, 12740, 13740, ...sequence(20, 1000, 15000)]));
  const delayed = timesOf(recording([...sequence(10, 1000), 9740, 11260, 12260, ...sequence(20, 1000, 13000)]));

  expect(deliveryBlock(lost, 10, 1000)).toEqual({ end: 12, recovered: false, missingCount: 1 });
  const recovery = deliveryBlock(delayed, 10, 1000);

  expect(recovery).toEqual({ end: 14, recovered: true, missingCount: 0 });
  expect(recoveredSupport(delayed, 10, recovery.end).map(interval => interval.end)).toEqual([10805, 11870, 12935, 14000]);
});

it('finds a gradually recovered endpoint after ordinary-looking neighbouring intervals', () => {
  const times = timesOf(recording([...sequence(11, 1000), 11750, 12375, ...sequence(20, 1000, 13000)]));
  const block = deliveryBlock(times, 10, 1000);

  expect(block).toEqual({ end: 13, recovered: true, missingCount: 0 });
  expect(recoveredSupport(times, 10, block.end)).toEqual([
    { start: 10000, end: 11000 }, { start: 11000, end: 12000 }, { start: 12000, end: 13000 }
  ]);
});

it.each([1000, 250, 100, 50, 20, 10])('keeps recovery and paired deletion distinct over short and long bursts at %s ms', period => {
  for (const count of [2, 3, 4, 12, 40, 100, 300]) {
    const context = count + 40;
    const previous = sequence(context, period);
    const index = previous.length - 1, start = previous[index];
    const burst = Array.from({ length: count }, (_, position) => start + (count + 0.1) * period + position * period / 1000);
    const following = sequence(context, period, start + (count + 1) * period);
    const times = timesOf(recording([...previous, ...burst, ...following]));
    const recovered = deliveryBlock(times, index, period);

    expect(recovered).toEqual({ end: index + count + 1, recovered: true, missingCount: 0 });
    const removed = times.filter((_, position) => position !== index + 1);

    expect(deliveryBlock(removed, index, period)).toMatchObject({ recovered: false, missingCount: 1 });
  }
});


it.each([1000, 250, 100, 50, 20, 10])('uses representative surrounding phase despite displaced context endpoints at %s ms', period => {
  for (const sign of [-1, 1]) {
    const times = timesOf(recording(sequence(40, period).map((time, index) => time +
      (index === 3 ? sign * 0.26 * period : index === 19 ? -sign * 0.26 * period : 0)).filter((_, index) => index !== 11)));

    expect(deliveryBlock(times, 10, period)).toEqual({ end: 11, recovered: false, missingCount: 1 });
  }
});

it('separates a settled genuine loss from a later independently recovered delivery', () => {
  const times = timesOf(recording([...sequence(11, 1000), ...sequence(9, 1000, 12000), 23100, 23101, 23102, ...sequence(20, 1000, 24000)]));
  const loss = deliveryBlock(times, 10, 1000);
  const recovery = deliveryBlock(times, 19, 1000);

  expect(loss).toEqual({ end: 11, recovered: false, missingCount: 1 });
  expect(recovery).toEqual({ end: 23, recovered: true, missingCount: 0 });
});


it.each([1000, 250, 10])('closes longer genuine loss independently of long-recovery context at %s ms', period => {
  for (const gap of [4, 8, 32]) {
    for (const count of [9, 41]) {
      const before = sequence(count, period);
      const lossStart = before.length - 1;
      const between = sequence(9, period, before[lossStart] + gap * period);
      const resumeStart = lossStart + between.length;
      const anchor = between[between.length - 1];

      const times = timesOf(recording([...before, ...between, anchor + 3.1 * period, anchor + 3.101 * period, anchor + 3.102 * period,
        ...sequence(20, period, anchor + 4 * period)]));

      expect(deliveryBlock(times, lossStart, period)).toEqual({ end: lossStart + 1, recovered: false, missingCount: gap - 1 });
      expect(deliveryBlock(times, resumeStart, period)).toEqual({ end: resumeStart + 4, recovered: true, missingCount: 0 });
    }
  }
});
