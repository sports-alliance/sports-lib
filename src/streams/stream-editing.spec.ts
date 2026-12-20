import { Stream } from './stream';
import { IBIStream } from './ibi-stream';

const sample = (id: string, time: number, value: number) => ({ id, time, value });

it('edits independently identified ties, retaining source evidence and the frozen prior views', () => {
  const stream = Stream.fromSamples('Power', [sample('a', 100, 197), { ...sample('b', 100, 192), evidence: { sourceId: 'sensor', precisionMs: 1 } }, sample('c', 1700, 205)],
    { sourceId: 'source', discontinuities: [{ start: 1000, end: 1500 }] });

  const grid = stream.getData(), buckets = stream.getSampledData({ resolution: 500 });
  const clone = stream.clone();
  stream.updateSample('b', 0);
  expect(stream.getSamples()[1]).toMatchObject({ id: 'b', time: 100, value: 0, origin: 'edited', validity: 'valid', evidence: { sourceId: 'sensor', precisionMs: 1 } });
  const id = stream.insertSample({ time: 100, value: null, validity: 'invalid' });
  expect(stream.getSamples().map(({ id: key, value, validity }) => [key, value, validity])).toEqual([['a', 197, 'valid'], ['b', 0, 'valid'], [id, null, 'invalid'], ['c', 205, 'valid']]);
  stream.removeSample('a');
  expect(stream.getSamples().map(s => s.id)).toEqual(['b', id, 'c']);
  expect(stream.getRecordingRevision()).toBe(3);
  expect(grid).toEqual([192, null, 205]);
  expect(Object.isFrozen(grid)).toBe(true);
  expect(buckets).not.toBe(stream.getSampledData({ resolution: 500 }));
  expect(clone.getSamples().map(s => s.id)).toEqual(['a', 'b', 'c']);
  expect(stream.getNativeTimingEvidence()?.discontinuities).toEqual([{ start: 1000, end: 1500 }]);
});

it('validates an entire edit before committing its recording revision and cached grids', () => {
  const stream = Stream.fromSamples('Power', [sample('a', 0, 100), sample('b', 0, 200)]);
  const grid = stream.getData(), sampled = stream.getSampledData({ resolution: 100 });
  const before = stream.getSamples(), revision = stream.getRecordingRevision();

  for (const edit of [() => stream.updateSample('missing', 0), () => stream.removeSample('missing'),
    () => stream.insertSample(sample('a', 400, 0)), () => stream.insertSample({ time: Infinity, value: 2 }),
    () => stream.updateSample('a', null, 'valid'), () => stream.replaceSamples([sample('b', 200, 1), sample('a', 100, 2)]),
    () => stream.replaceSamples([sample('a', 0, 1), sample('a', 100, 2)])]) {
    expect(edit).toThrow();
    expect(stream.getSamples()).toEqual(before);
    expect(stream.getData()).toBe(grid);
    expect(stream.getSampledData({ resolution: 100 })).toBe(sampled);
    expect(stream.getRecordingRevision()).toBe(revision);
  }

  stream.replaceSamples([{ ...before[0], value: 7 }, before[1], { time: 300, value: null }]);
  expect(stream.getSamples().map(s => [s.id, s.value, s.origin, s.validity])).toEqual([['a', 7, 'edited', 'valid'], ['b', 200, 'recorded', 'valid'], [expect.any(String), null, 'edited', 'missing']]);
});

it('retains the legacy replacement contract and rejects ambiguous compatibility-index edits', () => {
  const stream = new Stream('Power', [100, null, 200]);
  stream.updateSample(2, 0);
  expect(stream.getSamples().map(s => [s.id, s.time, s.value])).toEqual([[0, 0, 100], [2, 2000, 0]]);
  expect(stream.getData()).toEqual([100, null, 0]);
  expect(() => stream.setDataAtIndex(0, 10)).toThrow();
  stream.setData([9, null, 0]);
  expect(stream.getNativeTimingEvidence()).toBeUndefined();
  expect(stream.getNativeSampling()).toEqual({ kind: 'regular', start: 0, interval: 1000 });
  stream.setDataAtIndex(0, 7);
  expect(stream.getData()).toEqual([7, null, 0]);
});

it('edits raw IBI at fixed beat ends, preserves raw values and rejects overlapping intervals atomically', () => {
  const ibi = new IBIStream([800, 900, null], [800, 1800, 1800], true, { activityBounds: { start: 0, end: 3500 }, discontinuities: [{ start: 2000, end: 2500 }] });
  const before = ibi.getData();
  ibi.updateSample(1, 850);
  expect(ibi.getData()).toEqual([800, 850, null]);
  expect(ibi.getSamples()[1]).toMatchObject({ id: 1, time: 1800, value: 850, origin: 'edited', evidence: { interval: { direction: 'ending', durationMs: 850 } } });
  expect(ibi.getSamples()[2].validity).toBe('invalid');
  const revision = ibi.getRecordingRevision(), stable = ibi.getData();
  expect(() => ibi.updateSample(1, 1100)).toThrow();
  expect(ibi.getData()).toBe(stable);
  expect(ibi.getRecordingRevision()).toBe(revision);
  const inserted = ibi.insertSample({ time: 3000, value: 500 });
  expect(ibi.getSampleTimes()).toEqual([800, 1800, 1800, 3000]);
  expect(ibi.getSamples()[3].id).toBe(inserted);
  expect(ibi.clone().getSamples()).toEqual(ibi.getSamples());
  expect(ibi.getNativeTimingEvidence()?.discontinuities).toEqual([{ start: 2000, end: 2500 }]);
  expect(before).toEqual([800, 900, null]);
  ibi.setData([700, 800]);
  expect(ibi.getSampleTimes()).toBeNull();
  expect(ibi.getSamples().map(s => s.time)).toEqual([700, 1500]);
});


it('retains explicit interval support for unchanged positions and valid edited values', () => {
  const stream = new Stream('Speed', [null, 2, 4], { direction: 'ending', durations: [null, 1, 1] });
  stream.updateSample(1, 3);
  expect(stream.getIntervalSupport()?.durations).toEqual([null, 1, 1]);
  expect(stream.getSamples()[0].evidence?.interval).toEqual({ direction: 'ending', durationMs: 1000 });
  stream.updateSample(2, null, 'invalid');
  expect(stream.getIntervalSupport()?.durations).toEqual([null, 1, null]);
  stream.setData([2, 3, 4]);
  expect(stream.getIntervalSupport()).toBeUndefined();
});
