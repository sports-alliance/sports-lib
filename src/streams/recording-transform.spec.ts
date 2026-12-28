import { Stream } from './stream';
import { IBIStream } from './ibi-stream';
import { acquisitionProjection, addExact, calculatedMeasurementInterval, exactDecimal, exactRecordingDifference, explicitMeasurementBounds, shiftRecordingTime } from './recording-clock';
import { EventImporterJSON } from '../events/adapters/importers/json/importer.json';
import { transformRecording } from './recording-transform';
import { isNativeStream } from './stream-views';

it('retains original interval endpoints and clips support across repeated fractional crops', () => {
  const source = Stream.fromSamples('Speed', [{ id: 'excluded', time: 0, value: 1 },
    { id: 'rate', time: 4000, value: 3, origin: 'calculated', evidence: { interval: { direction: 'ending', durationMs: 4000 } } }],
    { acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 1 }, discontinuities: [{ start: 1500, end: 2500 }] });

  const first = transformRecording(source, { window: { start: 1000.125, end: 3500.25 }, shift: -1000.125 }, 4, 2500.126);

  if (!isNativeStream(first)) throw new Error('Expected native recording');
  const twice = transformRecording(first, { window: { start: 500.125, end: 2000.125 }, shift: -500.125 }, 3, 1500.001);

  if (!isNativeStream(twice)) throw new Error('Expected native recording');
  expect(twice.getSamples()).toEqual([expect.objectContaining({ id: 'rate', time: 2499.75, value: 3, origin: 'calculated',
    evidence: expect.objectContaining({ interval: { direction: 'ending', durationMs: 4000, support: { startOffsetMs: -2499.75, endOffsetMs: -999.75 } } }) })]);
  expect(twice.getNativeTimingEvidence()?.discontinuities).toEqual([{ start: 0, end: 999.75, originalBounds: { start: -.25, end: 999.75 } }]);
  expect(twice.getNativeTimingEvidence()?.acquisitionClock?.startOffsetMs).toBe(-1500.25);
  expect(Object.isFrozen(twice.getSamples()[0].evidence?.interval?.support)).toBe(true);
  expect(twice.getData()).toEqual([null, null, null]);
  expect(() => twice.insertSample?.({ id: 'excluded', time: 100, value: 3 })).toThrow();
  expect(source.getSamples()[1].evidence?.interval).toEqual({ direction: 'ending', durationMs: 4000 });
});


it.each(['starting', 'ending'] as const)('retains original %s point anchors with zero supported duration across fractional lifecycle transforms', direction => {
  const start = 1000.125, end = 3500.125, anchor = direction === 'starting' ? end : start;
  const interval = { direction, durationMs: 555.125 };

  const source = Stream.fromSamples('Stamina', [
    { id: 'recorded', time: anchor, value: 90, origin: 'recorded', evidence: { interval } },
    { id: 'unknown', time: anchor, value: 0, origin: 'unknown', evidence: { interval } },
    { id: 'edited', time: anchor, value: 65, origin: 'edited', evidence: { interval } },
    { id: 'invalid', time: anchor, value: 91, origin: 'recorded', validity: 'invalid', evidence: { interval } },
    { id: 'missing', time: anchor, value: null, origin: 'recorded', validity: 'missing', evidence: { interval } },
    { id: 'calculated', time: anchor, value: 70, origin: 'calculated', evidence: { interval } }
  ]);

  const original = source.getSamples();
  const cropped = transformRecording(source, { window: { start, end }, shift: -start }, 4, 2500.001);

  if (!isNativeStream(cropped)) throw new Error('Expected native measurement');
  const aligned = transformRecording(cropped, { shift: 1250.125, targetBounds: { start: 0, end: 6000 } }, 7, 6000.001);
  const reopened = EventImporterJSON.getStreamFromJSON(aligned.toJSON({ format: 'native' }));
  const twice = transformRecording(reopened, { window: { start: 1250.125, end: 3750.125 }, shift: -1250.125 }, 4, 2500.001);

  if (!isNativeStream(twice)) throw new Error('Expected native measurement');
  const retained = twice.getSamples();
  const expected = { ...interval, support: { startOffsetMs: 0, endOffsetMs: 0 } };
  expect(retained.map(sample => [sample.id, sample.time, sample.value, sample.origin, sample.validity, sample.evidence?.interval])).toEqual(
    original.slice(0, 5).map(sample => [sample.id, anchor - start, sample.value, sample.origin, sample.validity, expected]));
  expect(retained.every(sample => explicitMeasurementBounds(sample)?.start === explicitMeasurementBounds(sample)?.end)).toBe(true);
  twice.updateSample?.('recorded', 85);
  expect(twice.getSamples()[0]).toMatchObject({ id: 'recorded', value: 85, origin: 'edited', evidence: { interval: expected } });
  expect(source.getSamples()).toEqual(original);
});

it('keeps interval-only beat and length-derived measurements subject to retained duration', () => {
  const interval = { direction: 'ending' as const, durationMs: 1000 };
  const length = Stream.fromSamples('Stroke Rate', [{ time: 1000, value: 40, origin: 'edited', evidence: { sourceId: 'fit:length', interval } }]);
  const beat = new IBIStream([1000, 1000], [1000, 2000]);
  const transform = { window: { start: 1000, end: 2000 }, shift: -1000 };
  const clipped = transformRecording(length, transform, 2, 1000.001);
  const beats = transformRecording(beat, transform, 2, 1000.001);

  if (!isNativeStream(clipped) || !isNativeStream(beats)) throw new Error('Expected native duration measurements');
  expect(clipped.getSamples()).toEqual([]);
  expect(beats.getSamples().map(sample => [sample.id, sample.time])).toEqual([[1, 1000]]);
});

it('keeps the existing distinction between legacy point grids and calculated interval grids', () => {
  const observed = new Stream('Stamina', [10, 20, 90, null]);
  const calculated = new Stream('Stamina', [10, 20, 90, null], { direction: 'starting', durations: [null, null, 1, null] });
  const transform = { window: { start: 0, end: 2000 }, shift: 0 };
  const first = transformRecording(observed, transform, 3, 2000.001), second = transformRecording(calculated, transform, 3, 2000.001);

  if (!isNativeStream(first) || !isNativeStream(second)) throw new Error('Expected native recordings');
  expect(first.getSamples().map(sample => [sample.value, sample.origin])).toEqual([[10, 'unknown'], [20, 'unknown'], [90, 'unknown']]);
  expect(second.getSamples().map(sample => [sample.value, sample.origin])).toEqual([[10, 'calculated'], [20, 'calculated']]);
});

it('retains a verified original anchor without widening its fractional acquisition-clock interval', () => {
  const clock = { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 6 };
  const time = 1000 / 6;

  const source = Stream.fromSamples('Altitude', [{ id: 7, time: 167, value: 90, evidence: { acquisitionPosition: 1, precisionMs: 1,
    interval: { direction: 'starting', durationMs: 125 } } }], { acquisitionClock: clock, timestampPrecisionMs: 1 });

  const cropped = transformRecording(source, { window: { start: 0, end: time }, shift: 0 }, 1, time + 1);
  const moved = transformRecording(cropped, { shift: 2000.375, targetBounds: { start: 0, end: 4000 } }, 5, 4000.001);
  const reopened = EventImporterJSON.getStreamFromJSON(moved.toJSON({ format: 'native' }));

  if (!isNativeStream(reopened)) throw new Error('Expected native measurement');
  const retained = reopened.getSamples()[0];
  expect(retained).toMatchObject({ id: 7, value: 90, evidence: { interval: { direction: 'starting', durationMs: 125 } } });
  const bound = shiftRecordingTime(time, 2000.375);
  expect(explicitMeasurementBounds(retained)).toEqual({ start: bound, end: bound });
});

it('retains inherited timer provenance through clipping, reopening and a coincident structural break', () => {
  const pause = { start: 1500, end: 2500, inheritedTimerPause: true as const };

  const source = Stream.fromSamples('Distance', [{ time: 0, value: 0 }, { time: 3000, value: 3 }], {
    discontinuities: [pause], inheritedTimerStopsMs: [1500]
  });

  const clipped = transformRecording(source, { window: { start: 2000, end: 3000 }, shift: -2000 }, 2, 1000.001);

  if (!isNativeStream(clipped)) throw new Error('Expected native recording');
  const reopened = EventImporterJSON.getStreamFromJSON(clipped.toJSON({ format: 'native' }));

  if (!isNativeStream(reopened)) throw new Error('Expected native recording');
  expect(reopened.getNativeTimingEvidence()?.discontinuities).toEqual([{ start: 0, end: 500, originalBounds: { start: -500, end: 500 }, inheritedTimerPause: true }]);
  const structural = { start: 1500, end: 2500 };
  const original = Stream.fromSamples('Distance', source.getSamples(), { discontinuities: [structural] });

  expect(() => Stream.fromSamples('Distance', [], { discontinuities: [{ start: 0, end: 0, inheritedTimerPause: true }] })).toThrow('Invalid inherited timer pause');

  for (const [stream, gap] of [[source, structural], [original, pause]] as const) {
    const retained = transformRecording(stream, { shift: 0, sourceBounds: { start: 0, end: 3000 }, targetBounds: { start: 0, end: 3000 },
      sourceDiscontinuities: [gap] }, 4, 3000.001);

    if (!isNativeStream(retained)) throw new Error('Expected native recording');
    expect(retained.getNativeTimingEvidence()?.discontinuities).toEqual([structural]);
  }
});

it('retains beat-ending identities, validity and overlapping boundary intervals without fabricating beats', () => {
  const source = new IBIStream([800, null, 800], [800, 900, 1800], true, { activityBounds: { start: 0, end: 2200 } });
  const cropped = transformRecording(source, { window: { start: 500.25, end: 1500.5 }, shift: -500.25 }, 3, 1000.251);

  if (!isNativeStream(cropped)) throw new Error('Expected raw native IBI');
  expect(cropped.getSamples().map(({ id, time, value, validity }) => [id, time, value, validity])).toEqual([[0, 299.75, 800, 'valid'],
    [1, 399.75, null, 'invalid'], [2, 1299.75, 800, 'valid']]);
  expect(cropped.getData()).toEqual([800, null, 800]);
  expect(cropped.getSamples()[2].evidence?.interval?.support).toEqual({ startOffsetMs: -800, endOffsetMs: -299.5 });
  expect(cropped.getNativeTimingEvidence()?.activityBounds).toEqual({ start: 0, end: 1000.25 });
});

it('does not donate an interval weight to a different projected cell owner', () => {
  const source = Stream.fromSamples('Speed', [{ time: 1000, value: 10, evidence: { interval: { direction: 'ending', durationMs: 1000 } } },
    { time: 1100, value: 90 }, { time: 4000, value: 20, evidence: { interval: { direction: 'ending', durationMs: 2000 } } }]);

  const cropped = transformRecording(source, { window: { start: 0, end: 5000 }, shift: 0 }, 6, 5000.001);
  const aligned = transformRecording(source, { shift: 1000 }, 7, 6000.001);

  for (const item of [cropped, aligned]) {
    expect(item.getIntervalSupport?.()).toBeUndefined();
    expect(item.getData(true)).toEqual([90, 20]);
    const sample = isNativeStream(item) ? item.getSamples()[0] : undefined;

    if (!sample) throw new Error('Expected native support');
    item.updateSample?.(sample.id, sample.value);
    expect(item.getIntervalSupport?.()).toBeUndefined();
    expect(item.getData(true)).toEqual([90, 20]);
  }
});

it('normalizes inserted beat intervals to ending orientation before clipping', () => {
  const source = new IBIStream([800], [800]);
  const id = source.insertSample({ time: 1550, value: 750, evidence: { interval: { direction: 'starting', durationMs: 750 } } });
  expect(source.getSamples()[1].evidence?.interval).toEqual({ direction: 'ending', durationMs: 750 });
  const cropped = transformRecording(source, { window: { start: 900, end: 1400 }, shift: -900 }, 2, 500.001);

  if (!isNativeStream(cropped)) throw new Error('Expected native beat');
  expect(cropped.getSamples()).toEqual([expect.objectContaining({ id, time: 650, value: 750, evidence: expect.objectContaining({
    interval: { direction: 'ending', durationMs: 750, support: { startOffsetMs: -650, endOffsetMs: -150 } }
  }) })]);
});

it('rebases adjacent representable times in either direction on the same numeric clock', () => {
  const positive = [1000.2999999999998, 1000.3, 1000.3000000000001];
  const negative = positive.map(time => -time).reverse();
  expect(positive.map(time => shiftRecordingTime(shiftRecordingTime(time, -0.1), -0.2))).toEqual(positive.map(time => 1000 + (time - 1000.3)));
  expect(negative.map(time => shiftRecordingTime(shiftRecordingTime(time, 0.1), 0.2))).toEqual(negative.map(time => -1000 + (time + 1000.3)));
  expect(shiftRecordingTime(12_000_000.123, -11_999_000.3)).toBe(999.823);
  expect(shiftRecordingTime(2000, -1000)).toBe(1000);
});

it('retains represented exact decimal operands for safe integers, signed zero and unsafe numbers', () => {
  const examples = [
    [0, '0', 0], [-0, '0', 0],
    [Number.MAX_SAFE_INTEGER, '9007199254740991', 0], [Number.MIN_SAFE_INTEGER, '-9007199254740991', 0],
    [1_000_000_000_000_000_100, '1000000000000000100', 0], [1e21, '1', -21], [-1.25e-7, '-125', 9]
  ] as const;

  for (const [value, coefficient, scale] of examples) expect(exactDecimal(value)).toEqual({ coefficient: BigInt(coefficient), scale });
});

it('retains exact decimal scales through equal and unequal scale addition', () => {
  expect(addExact({ coefficient: BigInt(123), scale: 250 }, { coefficient: BigInt(-123), scale: 250 })).toEqual({ coefficient: BigInt(0), scale: 250 });
  expect(addExact({ coefficient: BigInt(123), scale: -7 }, { coefficient: BigInt(456), scale: -7 })).toEqual({ coefficient: BigInt(579), scale: -7 });
  expect(addExact({ coefficient: BigInt(1), scale: -3 }, { coefficient: BigInt(125), scale: 2 })).toEqual({ coefficient: BigInt(100125), scale: 2 });
  expect(addExact({ coefficient: BigInt(125), scale: 2 }, { coefficient: BigInt(1), scale: -3 })).toEqual({ coefficient: BigInt(100125), scale: 2 });
  expect(Object.is(addExact({ coefficient: BigInt(0), scale: -0 }, { coefficient: BigInt(0), scale: 0 }).scale, 0)).toBe(true);
});

it('retains exact recording spans for safe and unsafe integer arithmetic and fractional boundaries', () => {
  expect(exactRecordingDifference(-100, 150)).toEqual({ coefficient: BigInt(250), scale: 0 });
  expect(exactRecordingDifference(0, -0)).toEqual({ coefficient: BigInt(0), scale: 0 });
  expect(exactRecordingDifference(-Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER - 1)).toEqual({ coefficient: BigInt('18014398509481981'), scale: 0 });
  expect(exactRecordingDifference(1_000_000_000_000_000_100, 1_000_000_000_000_000_000)).toEqual({ coefficient: BigInt(-100), scale: 0 });
  expect(exactRecordingDifference(12_000_000.123, 12_000_001.234)).toEqual({ coefficient: BigInt(1111), scale: 3 });
});

it.each([0.9999999999999999, 1000.2999999999998, 1000.3000000000001, -1000.3000000000001])('preserves exact cancellation and symmetry for a represented decimal offset (%s)', time => {
  expect(shiftRecordingTime(time, -time)).toBe(0);
  expect(shiftRecordingTime(-time, time)).toBe(0);
  expect(shiftRecordingTime(time, -0.1)).toBe(shiftRecordingTime(-0.1, time));
  const nominal = Number(time.toPrecision(15));
  expect(shiftRecordingTime(time, -nominal)).toBe(time - nominal);
});

it.each(['Power', 'Heart Rate', 'Distance'])('keeps exact verified agreement and contrary clock evidence after fractional alignment (%s)', type => {
  const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 6 } };

  const source = Stream.fromSamples(type, [{ time: 1000, value: 100, evidence: { acquisitionPosition: 3 } },
    { time: 1000.0000000000001, value: 200, evidence: { acquisitionPosition: 3 } }], timing);

  const first = transformRecording(source, { shift: -1000 / 6 }, 2, 2000);
  const twice = transformRecording(first, { shift: -0.05 }, 2, 2000);
  const wire = EventImporterJSON.getStreamFromJSON(JSON.parse(JSON.stringify(twice.toJSON({ format: 'native' }))));

  for (const stream of [source, first, twice, wire]) {
    if (!isNativeStream(stream)) throw new Error('Expected native clock');
    const decisions = stream.getSamples().map(sample => acquisitionProjection(sample, stream.getNativeTimingEvidence())?.agrees);

    expect(decisions).toEqual([true, false]);
  }
});

it('rejects forged clock rebasing and revokes source-clock carries when timestamps are explicitly edited', () => {
  const clock = { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 6 };
  const source = Stream.fromSamples('Power', [{ time: 1000, value: 100, evidence: { acquisitionPosition: 3 } }], { timestampPrecisionMs: 1000, acquisitionClock: clock });
  const shifted = transformRecording(source, { shift: -1000 / 6 }, 2, 2000);

  if (!isNativeStream(shifted)) throw new Error('Expected native clock');
  const timing = shifted.getNativeTimingEvidence()!;
  const sample = shifted.getSamples()[0];

  expect(sample.evidence?.acquisitionSourceTimeMs).toBe(1000);
  expect(() => Stream.fromSamples('Power', [{ ...sample, evidence: { ...sample.evidence, acquisitionSourceTimeMs: 5000 } }], timing)).toThrow('acquisition association');
  expect(() => Stream.fromSamples('Power', [sample], { ...timing, acquisitionClock: { ...clock, verified: false } })).toThrow('acquisition association');
  expect(() => Stream.fromSamples('Power', [sample], { ...timing, acquisitionClock: { ...timing.acquisitionClock!, rebase: { startOffsetMs: 5000, shifts: [-1000 / 6] } } })).toThrow('acquisition rebasing');
  shifted.insertSample?.({ time: 1500, value: 200 });
  expect(shifted.getNativeTimingEvidence()?.acquisitionClock?.verified).toBe(false);
  expect(shifted.getNativeTimingEvidence()?.acquisitionClock?.rebase).toBeUndefined();
  expect(shifted.getSamples()[0].evidence?.acquisitionSourceTimeMs).toBeUndefined();
});

it.each([
  [1.0000000000000002, 1.0500000000000003, .1, false],
  [.10000000000000002, .15000000000000002, .1, true],
  [.49999999999999994, 1, 1, false],
  [.5, 1, 1, true]
] as const)('compares exact original decimal timestamp precision (%s, %s, %s)', (time, expected, precision, agrees) => {
  const timing = { timestampPrecisionMs: precision, acquisitionClock: { verified: true, startOffsetMs: expected, periodNumeratorMs: 1000, periodDenominator: 1 } };
  const sample = Stream.fromSamples('Power', [{ time, value: 250, evidence: { acquisitionPosition: 0 } }], timing).getSamples()[0];

  expect(acquisitionProjection(sample, timing)?.agrees).toBe(agrees);
});

it('rejects original acquisition rebasing shifts beyond supported recording offsets', () => {
  const clock = { verified: true, startOffsetMs: 0, periodNumeratorMs: 1040, periodDenominator: 1 };
  const sample = { time: 1000, value: 250, evidence: { acquisitionPosition: 1 } };
  const a = Stream.fromSamples('Power', [sample], { timestampPrecisionMs: 100, acquisitionClock: clock });
  const wire = JSON.parse(JSON.stringify(a.toJSON({ format: 'native' })));

  wire.recording.timing.acquisitionClock.rebase = { startOffsetMs: 0, shifts: [1e19, -1e19] };
  expect(() => EventImporterJSON.getStreamFromJSON(wire)).toThrow('acquisition rebasing');
  wire.recording.timing.acquisitionClock.rebase = { startOffsetMs: 0, shifts: [1e12, -1e12] };
  expect(() => EventImporterJSON.getStreamFromJSON(wire)).toThrow('acquisition rebasing');
  expect(() => Stream.fromSamples('Power', [sample], { timestampPrecisionMs: 100, acquisitionClock: { ...clock, rebase: { startOffsetMs: 0, shifts: [1e19, -1e19] } } })).toThrow('acquisition rebasing');
  expect(() => Stream.fromSamples('Power', [sample], { timestampPrecisionMs: 100, acquisitionClock: { ...clock, rebase: { startOffsetMs: 0, shifts: [1e12, -1e12] } } })).toThrow('acquisition rebasing');
});

it.each(['non-owner', 'clock-conflict'] as const)('retains and validates the detached movement role %s through native storage and edits', role => {
  const timing = { activityBounds: { start: 0, end: 1000 }, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 500, periodDenominator: 1 } };
  const input = [{ id: 'alternative', time: 500, value: 2, origin: role === 'non-owner' ? 'repaired' as const : 'recorded' as const, evidence: { sensorId: 'synthetic', movementCropRole: role } }, { id: 'other', time: 1000, value: 3 }];
  const a = Stream.fromSamples('Distance', input, timing);
  const wire = JSON.parse(JSON.stringify(a.toJSON({ format: 'native' })));
  const restored = EventImporterJSON.getStreamFromJSON(wire);

  if (!isNativeStream(restored)) throw new Error('Expected native stream');
  expect(restored.getSamples()[0].evidence?.movementCropRole).toBe(role);
  restored.replaceSamples?.(restored.getSamples());
  expect(restored.getSamples()[0].evidence?.movementCropRole).toBe(role);
  restored.removeSample?.('other');
  expect(restored.getNativeTimingEvidence()?.acquisitionClock?.verified).toBe(false);
  expect(restored.getSamples()[0].evidence?.movementCropRole).toBe(role);
  const reopened = EventImporterJSON.getStreamFromJSON(JSON.parse(JSON.stringify(restored.toJSON({ format: 'native' }))));

  if (!isNativeStream(reopened)) throw new Error('Expected native stream');
  reopened.updateSample?.('alternative', 4);
  expect(reopened.getSamples()[0].evidence?.movementCropRole).toBe(role === 'non-owner' ? undefined : role);
  reopened.replaceSamples?.([{ id: 'alternative', time: 600, value: 4 }]);
  expect(reopened.getSamples()[0].evidence?.movementCropRole).toBeUndefined();
  expect(() => Stream.fromSamples('Distance', input)).toThrow('retained movement ownership');
  wire.recording.observations.overrides[0].evidence.movementCropRole = 'other';
  expect(() => EventImporterJSON.getStreamFromJSON(wire)).toThrow('retained movement ownership');
});

it('validates clipped verified support outside the ordinary raw interval orientation', () => {
  const timing = { activityBounds: { start: 0, end: 1000 }, timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 500, periodDenominator: 1 } };
  const source = Stream.fromSamples('Power', [{ time: 1000, value: 250, evidence: { acquisitionPosition: 1, interval: { direction: 'starting', durationMs: 500 } } }], timing);
  const result = transformRecording(source, { window: { start: 600, end: 900 }, shift: -600 }, 1, 300.001);

  if (!isNativeStream(result)) throw new Error('Expected native recording');
  expect(result.getSamples()[0].evidence?.interval?.support).toEqual({ startOffsetMs: -400, endOffsetMs: -100 });
  const wire = JSON.parse(JSON.stringify(result.toJSON({ format: 'native' })));
  const restored = EventImporterJSON.getStreamFromJSON(wire);

  if (!isNativeStream(restored)) throw new Error('Expected native recording');
  expect(restored.getSamples()).toEqual(result.getSamples());
  wire.recording.observations.overrides[0].evidence.interval.support.startOffsetMs = -500.0001;
  expect(() => EventImporterJSON.getStreamFromJSON(wire)).toThrow('retained interval support');
  wire.recording.observations.overrides[0].evidence.interval.support.preciseBounds = { start: -100.0001, end: 300 };
  expect(() => EventImporterJSON.getStreamFromJSON(wire)).toThrow('retained interval support');
  delete wire.recording.timing.acquisitionClock;
  expect(() => EventImporterJSON.getStreamFromJSON(wire)).toThrow('retained interval support');
});

it('rejects invented non-owner roles for original supplied scalar fields', () => {
  const timing = { activityBounds: { start: 0, end: 2000 }, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 1 } };
  const source = Stream.fromSamples('Distance', [{ time: 0, value: 0 }, { time: 1000, value: null, validity: 'invalid' }, { time: 2000, value: 4 }], timing);
  const wire = JSON.parse(JSON.stringify(source.toJSON({ format: 'native' })));

  wire.recording.observations.overrides[0].evidence = { movementCropRole: 'non-owner' };
  expect(() => EventImporterJSON.getStreamFromJSON(wire)).toThrow('retained movement ownership');
  expect(() => Stream.fromSamples('Distance', [{ time: 1000, value: 2, evidence: { movementCropRole: 'non-owner' } }], timing)).toThrow('retained movement ownership');
  expect(() => Stream.fromSamples('Longitude', [{ time: 1000, value: 2, evidence: { movementCropRole: 'non-owner' } }], timing)).not.toThrow();
});

it('drops empty gap intersections without dropping declared point breaks', () => {
  const source = Stream.fromSamples('Speed', [{ time: 2000.375, value: 2 }, { time: 6000.375, value: 2 }], { discontinuities: [
    { start: 0, end: 2000.375 }, { start: 3000.375, end: 3000.375 }, { start: 6000.375, end: 10000 }
  ] });

  const cropped = transformRecording(source, { window: { start: 2000.375, end: 6000.375 }, shift: -2000.375, sourceDiscontinuities: [
    { start: 1000, end: 2000.375 }, { start: 4000.375, end: 4000.375 }, { start: 6000.375, end: 7000 }
  ] }, 5, 4000.001);

  if (!isNativeStream(cropped)) throw new Error('Expected native speed');

  expect(cropped.getNativeTimingEvidence()?.discontinuities).toEqual([{ start: 1000, end: 1000 }, { start: 2000, end: 2000 }]);
});


it.each(['starting', 'ending'] as const)('retains a clipped %s interval independently of a missing measurement and its outside anchor', direction => {
  const source = Stream.fromSamples('Power', [{ id: 'interval', time: direction === 'starting' ? 0 : 1000, value: null,
    evidence: { interval: { direction, durationMs: 1000 } } }]);

  const cropped = transformRecording(source, { window: { start: 250, end: 750 }, shift: -250 }, 2, 500.001);

  if (!isNativeStream(cropped)) throw new Error('Expected native measurement');
  const sample = cropped.getSamples()[0];

  expect(sample).toMatchObject({ id: 'interval', value: null, validity: 'missing', evidence: { interval: { direction, durationMs: 1000,
    support: { startOffsetMs: direction === 'starting' ? 250 : -750, endOffsetMs: direction === 'starting' ? 750 : -250 } } } });
  const reopened = EventImporterJSON.getStreamFromJSON(JSON.parse(JSON.stringify(cropped.toJSON({ format: 'native' }))));

  if (!isNativeStream(reopened)) throw new Error('Expected native measurement');
  reopened.updateSample?.('interval', 250);
  expect(reopened.getSamples()[0].evidence?.interval).toEqual(sample.evidence?.interval);
});

it('rejects relative counter evidence outside an actual edited counter recording', () => {
  const timing = { activityBounds: { start: 0, end: 1000 } };
  const sample = { time: 0, value: -2, origin: 'edited' as const, evidence: { relativeCounterValue: 3 } };

  expect(() => Stream.fromSamples('Power', [sample], timing)).toThrow('relative counter measurement');
  expect(() => Stream.fromSamples('Distance', [sample])).toThrow('relative counter measurement');
  expect(() => Stream.fromSamples('Distance', [{ ...sample, origin: 'recorded' }], timing)).toThrow('relative counter measurement');
  expect(() => Stream.fromSamples('Distance', [{ ...sample, evidence: { ...sample.evidence, sourceValue: 103 } }], timing)).toThrow('relative counter measurement');
});

it('validates original gap bounds without treating an unobserved pause endpoint as a measured position', () => {
  const source = Stream.fromSamples('Heart Rate', [{ time: 0, value: 190 }, { time: 2000, value: 125 }], {
    discontinuities: [{ start: 0, end: 1000, originalBounds: { start: null, end: 1000 } }]
  });

  const wire = JSON.parse(JSON.stringify(source.toJSON({ format: 'native' })));
  const reopened = EventImporterJSON.getStreamFromJSON(wire);

  if (!isNativeStream(reopened)) throw new Error('Expected native measurement');
  expect(reopened.getNativeTimingEvidence()?.discontinuities).toEqual([{ start: 0, end: 1000, originalBounds: { start: null, end: 1000 } }]);
  wire.recording.timing.discontinuities[0].originalBounds.start = .1;
  expect(() => EventImporterJSON.getStreamFromJSON(wire)).toThrow('Invalid original discontinuity bounds');
});

it('preserves a shared timer endpoint through a shifted recording and native reopening', () => {
  const source = Stream.fromSamples('Distance', [{ time: 0, value: 0 }, { time: 1000, value: 2 }, { time: 2000, value: 4 }],
    { discontinuities: [{ start: 1000, end: 1000, sharedEndpoint: true }], inheritedTimerStopsMs: [1000, 2000] });

  const shifted = transformRecording(source, { shift: 2000.125, sourceBounds: { start: 0, end: 2000 }, targetBounds: { start: 0, end: 6000 } }, 7, 6000.001);
  const retained = transformRecording(shifted, { window: { start: 2000.125, end: 4000.125 }, shift: -2000.125 }, 3, 2000.001);
  const reopened = EventImporterJSON.getStreamFromJSON(retained.toJSON({ format: 'native' }));

  if (!isNativeStream(reopened)) throw new Error('Expected native recording');
  expect(reopened.getNativeTimingEvidence()?.discontinuities).toEqual([{ start: 1000, end: 1000, sharedEndpoint: true }]);
  expect(reopened.getNativeTimingEvidence()?.inheritedTimerStopsMs).toEqual([1000, 2000]);
  expect(() => Stream.fromSamples('Distance', [], { discontinuities: [{ start: 0, end: 1, sharedEndpoint: true }] })).toThrow('Invalid shared timer endpoint');
  const malformed = JSON.parse(JSON.stringify(source.toJSON({ format: 'native' })));
  malformed.recording.timing.discontinuities[0].sharedEndpoint = 'true';

  expect(() => EventImporterJSON.getStreamFromJSON(malformed)).toThrow('Invalid shared timer endpoint');
  malformed.recording.timing.discontinuities[0].sharedEndpoint = true;
  malformed.recording.timing.inheritedTimerStopsMs = [2000, 1000];

  expect(() => EventImporterJSON.getStreamFromJSON(malformed)).toThrow('Invalid inherited timer stops');
});

it.each(['starting', 'ending'] as const)('retains the two exact calculated %s interval positions through alignment and reopening', direction => {
  const start = 0.30000000000000004, end = 1000.3;
  const interval = calculatedMeasurementInterval({ start, end }, direction);

  const source = Stream.fromSamples('Grade Adjusted Speed', [{ time: direction === 'starting' ? start : end,
    origin: 'calculated', value: 4, evidence: { interval } }]);

  const first = transformRecording(source, { shift: 2000 }, 5, 4000);
  const second = transformRecording(first, { shift: 0.125 }, 5, 4000);
  const reopened = EventImporterJSON.getStreamFromJSON(JSON.parse(JSON.stringify(second.toJSON({ format: 'native' }))));

  for (const [stream, offsets] of [[source, []], [first, [2000]], [second, [2000, 0.125]], [reopened, [2000, 0.125]]] as const) {
    if (!isNativeStream(stream)) throw new Error('Expected native recording');
    const expected = { start: offsets.reduce(shiftRecordingTime, start), end: offsets.reduce(shiftRecordingTime, end) };

    expect(explicitMeasurementBounds(stream.getSamples()[0])).toEqual(expected);
  }
});

it.each([{ direction: 'starting' as const, time: 2000 }, { direction: 'ending' as const, time: 1000 / 3 }])(
  'proves aligned raw $direction support without changing the supplied duration, including after a value edit', ({ direction, time }) => {
    const durationMs = 1000 / 3;
    const source = Stream.fromSamples('Grade Smooth', [{ id: 'grade', time, value: 10, evidence: { interval: { direction, durationMs } } }]);
    const original = explicitMeasurementBounds(source.getSamples()[0])!;
    const aligned = transformRecording(source, { shift: 2000 }, 8, 8000);

    if (!isNativeStream(aligned)) throw new Error('Expected native measurement');
    const expected = { start: shiftRecordingTime(original.start, 2000), end: shiftRecordingTime(original.end, 2000) };
    const sample = aligned.getSamples()[0];

    expect(sample.evidence?.interval?.durationMs).toBe(durationMs);
    expect(sample.evidence?.interval?.support?.rebase).toEqual({ sourceTimeMs: time, shifts: [2000] });
    expect(explicitMeasurementBounds(sample)).toEqual(expected);
    const wire = JSON.parse(JSON.stringify(aligned.toJSON({ format: 'native' })));
    const restored = EventImporterJSON.getStreamFromJSON(wire);

    if (!isNativeStream(restored)) throw new Error('Expected native measurement');
    restored.updateSample?.('grade', 12);
    const again = transformRecording(restored, { shift: 2000.125 }, 10, 10000);

    if (!isNativeStream(again)) throw new Error('Expected native measurement');
    const edited = again.getSamples()[0];

    expect(edited.origin).toBe('edited');
    expect(edited.value).toBe(12);
    expect(edited.evidence?.interval?.durationMs).toBe(durationMs);
    expect(explicitMeasurementBounds(edited)).toEqual({ start: shiftRecordingTime(expected.start, 2000.125), end: shiftRecordingTime(expected.end, 2000.125) });
    const forged = wire.recording.observations.overrides[0].evidence.interval.support;

    if (direction === 'starting') {
      forged.preciseBounds.end += 0.001;
      forged.endOffsetMs = shiftRecordingTime(forged.preciseBounds.end, -sample.time);
    } else {
      forged.preciseBounds.start -= 0.001;
      forged.startOffsetMs = shiftRecordingTime(forged.preciseBounds.start, -sample.time);
    }

    expect(() => EventImporterJSON.getStreamFromJSON(wire)).toThrow('retained interval support');
    forged.rebase.shifts = [1e12, -1e12];
    expect(() => EventImporterJSON.getStreamFromJSON(wire)).toThrow('retained interval rebasing');
  });

it('admits exactly proved earlier v1 acquisition support and retains it on onward alignment', () => {
  const time = 2167, durationMs = 125, start = 2041.6666666666665, end = 2136;

  const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 2000, periodNumeratorMs: 1000,
    periodDenominator: 6, rebase: { startOffsetMs: 0, shifts: [2000] } } };

  const sample = { time, value: 250, id: 'legacy', evidence: { acquisitionPosition: 1, interval: { direction: 'ending' as const, durationMs,
    support: { startOffsetMs: shiftRecordingTime(start, -time), endOffsetMs: shiftRecordingTime(end, -time), preciseBounds: { start, end } } } } };

  const source = Stream.fromSamples('Power', [sample], timing);
  const wire = JSON.parse(JSON.stringify(source.toJSON({ format: 'native' })));
  const reopened = EventImporterJSON.getStreamFromJSON(wire);

  if (!isNativeStream(reopened)) throw new Error('Expected native interval');
  expect(reopened.getSamples()).toEqual(source.getSamples());
  reopened.updateSample?.('legacy', 251);
  const offset = 301.125;
  const aligned = transformRecording(reopened, { shift: offset }, 5, 5000);

  if (!isNativeStream(aligned)) throw new Error('Expected native interval');
  const bounds = { start: shiftRecordingTime(start, offset), end: shiftRecordingTime(end, offset) };
  expect(explicitMeasurementBounds(aligned.getSamples()[0])).toEqual(bounds);
  const cropped = transformRecording(aligned, { window: { start: bounds.start, end: bounds.end - 0.125 }, shift: -bounds.start }, 2, 1000);
  const final = EventImporterJSON.getStreamFromJSON(JSON.parse(JSON.stringify(cropped.toJSON({ format: 'native' }))));

  if (!isNativeStream(final)) throw new Error('Expected native interval');
  expect(final.getSamples()[0].evidence?.interval?.durationMs).toBe(durationMs);
  expect(final.getSamples()[0].value).toBe(251);
  expect(explicitMeasurementBounds(final.getSamples()[0])).toEqual({ start: 0, end: shiftRecordingTime(bounds.end - 0.125, -bounds.start) });
  const support = wire.recording.observations.overrides[0].evidence.interval.support;
  support.preciseBounds.start = start - 0.001;
  support.startOffsetMs = shiftRecordingTime(support.preciseBounds.start, -time);
  expect(() => EventImporterJSON.getStreamFromJSON(wire)).toThrow('retained interval support');
});
