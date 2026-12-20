import { collectRRIntervals, isRRIntervalInBounds } from './rr-timing';

describe('R-R batch timing', () => {
  it('keeps a running cursor for repeated and older batch timestamps', () => {
    expect(
      collectRRIntervals([
        { time: 0, intervals: [800, 900] },
        { time: 0, intervals: [1000] },
        { time: 1000, intervals: [850] }
      ]).map(sample => sample.time)
    ).toEqual([800, 1700, 2700, 3550]);
  });
  it('orders disjoint reversed groups while keeping untimed continuations attached', () => {
    const earlier = [{ time: 0, intervals: [800] }, { time: null, intervals: [900] }];
    const later = [{ time: 5000, intervals: [1000] }, { time: null, intervals: [850] }];
    const expected = [800, 1700, 6000, 6850];
    expect(collectRRIntervals([...earlier, ...later]).map(sample => sample.time)).toEqual(expected);
    expect(collectRRIntervals([...later, ...earlier]).map(sample => sample.time)).toEqual(expected);
  });

  it('orders precisely touching reversed groups without a rounding-induced overlap', () => {
    const a = { time: 0.003, intervals: [771, 771] };
    const b = { time: 1542.003, intervals: Array(9).fill(771) };
    expect(collectRRIntervals([b, a])).toEqual(collectRRIntervals([a, b]));
    expect(collectRRIntervals([b, a]).length).toBe(11);
  });

  it.each([[1000.008,2542.008],[2345.000125,3887.000125],[0.001,1542.001]])('distinguishes touching, adjacent and genuinely overlapping fractional anchors (%s, %s)', (start, end) => {
    const earlier = { time: start, intervals: [771, 771] };

    for (const laterTime of [end, end + 0.000001]) {
      const later = { time: laterTime, intervals: [771] };
      expect(collectRRIntervals([later, earlier])).toEqual(collectRRIntervals([earlier, later]));
    }

    const overlapping = { time: end - 0.000001, intervals: [771] };
    expect(collectRRIntervals([overlapping, earlier])[0].time).toBe(overlapping.time + 771);
  });

  it('uses the supplied decimal clock to distinguish overlaps below numeric anchor precision', () => {
    const first = { time: 1000.008, sourceClock: { milliseconds: 1000, fractionDigits: '008000000000001' }, intervals: [771, 771] };
    const touching = { time: 2542.008, sourceClock: { milliseconds: 2542, fractionDigits: '008000000000001' }, intervals: [771] };
    const overlapping = { ...touching, sourceClock: { ...touching.sourceClock, fractionDigits: '008000000000000' } };
    expect(collectRRIntervals([touching, first])).toEqual(collectRRIntervals([first, touching]));
    expect(collectRRIntervals([overlapping, first])[0].time).toBe(overlapping.time + 771);
  });

  it('leaves reversed overlaps and repeated anchors on the existing source cursor', () => {
    expect(collectRRIntervals([{ time: 1000, intervals: [800] }, { time: 0, intervals: [1200] }]).map(sample => sample.time)).toEqual([1800, 3000]);
    expect(collectRRIntervals([{ time: 5000, intervals: [800] }, { time: 0, intervals: [800] }, { time: 0, intervals: [1000] }]).map(sample => sample.time)).toEqual([5800, 6600, 7600]);
    expect(collectRRIntervals([{ time: null, intervals: [800] }, { time: 5000, intervals: [900] }, { time: 0, intervals: [800] }], 1000).map(sample => sample.time)).toEqual([1800, 5900, 6700]);
  });

  it('retains an explicit timestamp advance and continues untimed subsequent batches', () => {
    expect(
      collectRRIntervals([
        { time: 0, intervals: [800] },
        { time: 5000, intervals: [900] },
        { time: null, intervals: [800] }
      ]).map(sample => sample.time)
    ).toEqual([800, 5900, 6700]);
  });
  it('does not invent a clock before any timestamp and retains invalid observations after anchoring', () => {
    const samples = collectRRIntervals([
      { time: null, intervals: [800] },
      { time: 1000, intervals: [0, null, 800] }
    ]);
    expect(samples.map(sample => sample.time)).toEqual([1000, 1000, 1800]);
    expect(samples[0].interval).toBe(0);
    expect(samples[1].interval).toBeNaN();
  });

  it('uses a caller-provided clock only when the first batch has no timestamp', () => {
    expect(collectRRIntervals([{ time: null, intervals: [800] }], 1000)).toEqual([{ time: 1800, interval: 800 }]);
    expect(collectRRIntervals([{ time: 0, intervals: [800] }], 1000)).toEqual([{ time: 800, interval: 800 }]);
  });

  it('retains only intersecting positive intervals and in-bounds invalid observations', () => {
    expect(isRRIntervalInBounds({ time: 2300, interval: 800 }, 100, 2000)).toBe(true);
    expect(isRRIntervalInBounds({ time: 2800, interval: 800 }, 100, 2000)).toBe(false);
    expect(isRRIntervalInBounds({ time: 100, interval: 800 }, 100, 2000)).toBe(false);
    expect(isRRIntervalInBounds({ time: 100, interval: NaN }, 100, 2000)).toBe(true);
    expect(isRRIntervalInBounds({ time: 2001, interval: NaN }, 100, 2000)).toBe(false);
  });
});
