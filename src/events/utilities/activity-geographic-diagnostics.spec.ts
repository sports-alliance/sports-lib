import { Activity } from '../../activities/activity';
import type { ActivityInterface } from '../../activities/activity.interface';
import { ActivityParsingOptions, type GeographicSmoothing } from '../../activities/activity-parsing-options';
import { ActivityTypes } from '../../activities/activity.types';
import { Creator } from '../../creators/creator';
import { DataDistance } from '../../data/data.distance';
import { DataTimerTime } from '../../data/data.timer-time';
import { DataStartEvent } from '../../data/data.start-event';
import { DataStopEvent } from '../../data/data.stop-event';
import { generatedStatOwnership } from '../../stats/generated-stat-ownership';
import { Stream } from '../../streams/stream';
import type { NativeSampleInput, NativeTimingEvidence, SampleEvidence } from '../../streams/native-stream';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { trainingStressScoreEvaluations } from './tss/tss-evaluation';
import { getCalculationDiagnostics } from './activity-calculation-diagnostics';
import { nativeGeographicDistance } from './native-movement';

const degrees = (meters: number) => meters * 180 / (6378137 * Math.PI);

function activity(duration: number, policy: GeographicSmoothing = 'raw'): Activity {
  const result = new Activity(new Date(0), new Date(duration), ActivityTypes.Running, new Creator('Synthetic'),
    new ActivityParsingOptions({ generateUnitStreams: false, streams: { smooth: { geographicSmoothing: policy } } }));

  result.addStat(new DataTimerTime(duration / 1000));

  return result;
}

function coordinates(target: Activity, meters: readonly number[], interval = 1000, timing: NativeTimingEvidence = { sensorId: 'private-gps' },
  evidence?: (index: number) => SampleEvidence, latitude = (index: number) => 0) {
  const rows = (kind: 'latitude' | 'longitude') => meters.map((value, index): NativeSampleInput => ({ time: index * interval,
    value: kind === 'latitude' ? latitude(index) : degrees(value), evidence: evidence?.(index) }));

  target.addStreams([Stream.fromSamples('Latitude', rows('latitude'), timing), Stream.fromSamples('Longitude', rows('longitude'), timing)]);
}

function inspect(target: ActivityInterface) {
  const result = getCalculationDiagnostics(target, { geography: true }).geography;

  if (!result) throw new Error('Expected enabled geographic diagnostics');

  return result;
}

function snapshot(target: ActivityInterface) {
  return { wire: target.toJSON(), owner: generatedStatOwnership(target), cache: trainingStressScoreEvaluations.get(target),
    hasCache: trainingStressScoreEvaluations.has(target), streams: target.getAllStreams().slice() };
}

function expectUnchanged(target: ActivityInterface, before: ReturnType<typeof snapshot>): void {
  expect(target.toJSON()).toEqual(before.wire);
  expect(generatedStatOwnership(target)).toBe(before.owner);
  expect(trainingStressScoreEvaluations.get(target)).toBe(before.cache);
  expect(trainingStressScoreEvaluations.has(target)).toBe(before.hasCache);
  expect(target.getAllStreams()).toEqual(before.streams);
}

it('reports actual original coordinate quality, rejected fixes and timing without returning locations or identities', () => {
  const target = activity(5000);

  const timing = { sensorId: 'private-coordinate-sensor', sourceId: 'private-source', timestampPrecisionMs: 0.125, nominalFrequencyHz: 1,
    coordinateAccuracy: [{ time: 1000, value: 7 }] };

  const lat = [0, 95, 0, 0, 0, 0].map((value, index) => ({ time: index * 1000, value, evidence: { precisionMs: .25, sourceRecordId: index,
    coordinateQuality: { horizontalAccuracy: 2 + index, verticalAccuracy: 3, hdop: .8, vdop: 1.2, pdop: 1.5, satellites: 8, fix: index === 2 ? 'none' : index === 3 ? 'private-fix-label' : '3d' } } }));

  const lon = lat.map((row, index) => ({ ...row, value: index === 3 ? null : degrees(index * 3.5) }));
  target.addStreams([Stream.fromSamples('Latitude', lat, timing), Stream.fromSamples('Longitude', lon, timing)]);
  const before = snapshot(target), result = getCalculationDiagnostics(target, { geography: true });
  const geo = result.geography!;

  expect(geo.coordinates).toMatchObject({ availability: 'native', eligiblePairs: 3, ineligiblePairs: 3, supportedDurationMs: 1000,
    unsupportedActiveDurationMs: 4000, latitude: { validObservations: 4, invalidObservations: 2, timestampPrecisionMs: .125,
      sampleTimestampPrecisionMs: { count: 6, minimum: .25, maximum: .25 }, nominalFrequencyHz: 1,
      quality: { horizontalAccuracyMeters: { count: 6, minimum: 2, maximum: 7 }, verticalAccuracyMeters: { count: 6, minimum: 3, maximum: 3 },
        hdop: { count: 6, minimum: .8 }, vdop: { count: 6, minimum: 1.2 }, pdop: { count: 6, minimum: 1.5 }, satellites: { count: 6, minimum: 8 },
        standaloneHorizontalAccuracyMeters: { count: 1, minimum: 7 }, fixes: { none: 1, threeDimensional: 4, other: 1 } } },
    longitude: { missingObservations: 1 } });
  expect(geo.coordinates.rawDistanceMeters).toBeCloseTo(nativeGeographicDistance(target)!, 12);
  expect(JSON.stringify(geo)).not.toMatch(/private-coordinate-sensor|private-source|private-fix-label|latitudeDegrees|longitudeDegrees|sourceRecordId|sensorId/);
  expect(Object.isFrozen(geo.coordinates.latitude.quality?.horizontalAccuracyMeters)).toBe(true);
  expectUnchanged(target, before);
});

it.each([0, 3, 8])('identifies an unresolved local geographic jump with supporting independent speed and counter evidence (step %s)', index => {
  const target = activity(9000);
  const meters = Array.from({ length: 10 }, (_, step) => step * 3.5 + (step > index ? 1000 : 0));
  coordinates(target, meters, 1000, { sensorId: 'private-gps', timestampPrecisionMs: .125 });
  target.addStream(Stream.fromSamples('Speed', Array.from({ length: 9 }, (_, i) => ({ time: i * 1000, value: 3.5,
    evidence: { interval: { direction: 'starting', durationMs: 1000 } } })), { sensorId: 'private-wheel' }));
  target.addStream(Stream.fromSamples('Distance', Array.from({ length: 10 }, (_, i) => ({ time: i * 1000, value: i * 3.5 })), { sensorId: 'private-counter' }));
  const before = snapshot(target), geo = inspect(target);
  const jumps = geo.suspectedJumps!;

  expect(jumps).toHaveLength(1);
  expect(jumps[0]).toMatchObject({ start: index * 1000, end: (index + 1) * 1000, durationMs: 1000, maximumKnownTimestampPrecisionMs: .125,
    recordedSpeed: { independence: 'independent', supportedDurationMs: 1000, distanceMeters: 3.5 }, status: 'unresolved',
    counters: expect.arrayContaining([expect.objectContaining({ type: 'Distance', independence: 'independent', supportedDurationMs: 1000, distanceMeters: 3.5 })]) });
  expect(jumps[0].displacementMeters).toBeCloseTo(1003.5, 9);
  expect(jumps[0].referenceMetersPerSecond).toBeCloseTo(3.5, 9);
  expect(jumps[0].ratio).toBeGreaterThan(30);
  expect(geo.coordinates.rawDistanceMeters).toBeCloseTo(1031.5, 9);
  expectUnchanged(target, before);
  target.recalculate();
  expect(inspect(target).suspectedJumps).toEqual([{ ...jumps[0], counters: [jumps[0].counters[0],
    { type: 'GNSS Distance', independence: 'dependent', supportedDurationMs: 1000, distanceMeters: expect.any(Number) }] }]);
  expect(inspect(target).suspectedJumps?.[0].counters[1].distanceMeters).toBeCloseTo(jumps[0].displacementMeters, 9);
  expect(target.getStat(DataDistance.type)?.getValue()).toBe(31.5);
});

it.each(['pause', 'source-break', 'source-gap'] as const)('does not compare or bridge a %s across a large displacement', kind => {
  const target = activity(9000);
  const meters = Array.from({ length: 10 }, (_, index) => index * 3.5 + (index >= 4 ? 1000 : 0));
  coordinates(target, meters, 1000, { sensorId: 'gps', ...(kind === 'source-gap' && { discontinuities: [{ start: 3000, end: 4000 }] }) },
    index => kind === 'source-break' && index === 4 ? { discontinuityBefore: true } : {});

  if (kind === 'pause') target.setAllEvents([new DataStopEvent(3), new DataStartEvent(4)]);
  const geo = inspect(target);

  expect(geo.suspectedJumps).toEqual([]);
  expect(geo.coordinates.rawDistanceMeters).toBeCloseTo(28, 8);
  expect(geo.coordinates.supportedDurationMs).toBe(8000);
  expect(kind === 'pause' ? geo.explicitPauses : geo.coordinates.discontinuities).toEqual(expect.arrayContaining([expect.objectContaining({ start: kind === 'source-break' ? 4000 : 3000 })]));
});

it.each([1, 4, 100])('preserves actual stationary holds and dense genuine movement at %s Hz without classifying an unusual refresh peak', hz => {
  const target = activity(10000), rows = Array.from({ length: 10 * hz + 1 }, (_, index) => Math.floor(index / hz) * 3.5);
  coordinates(target, rows, 1000 / hz);
  target.addStream(Stream.fromSamples('Speed', Array.from({ length: 10 }, (_, index) => ({ time: index * 1000, value: 3.5,
    evidence: { interval: { direction: 'starting', durationMs: 1000 } } })), { sensorId: 'wheel' }));
  const geo = inspect(target);

  expect(geo.coordinates.rawDistanceMeters).toBeCloseTo(35, 10);
  expect(geo.coordinates.repeatedPositions).toMatchObject({ intervalCount: 10 * (hz - 1), durationMs: 10000 - 10000 / hz,
    verifiedAcquisitions: 0, unresolved: 10 * (hz - 1), corroboratedMovementDurationMs: 10000 - 10000 / hz });
  expect(geo.suspectedJumps).toEqual([]);
});

it('distinguishes verified repeated acquisitions and repeated complete source snapshots with separate corroboration', () => {
  const target = activity(4000);
  coordinates(target, [0, 0, 0, 0, 0], 1000, { sensorId: 'gps', acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 1 } },
    index => ({ acquisitionPosition: index, sourceRecordId: index, sourceSnapshotId: index < 2 ? 0 : index }));
  target.addStream(Stream.fromSamples('Speed', [{ time: 0, value: 2, evidence: { interval: { direction: 'starting', durationMs: 4000 } } }], { sensorId: 'wheel' }));
  expect(inspect(target).coordinates.repeatedPositions).toMatchObject({ intervalCount: 4, durationMs: 4000, repeatedSnapshots: 1, verifiedAcquisitions: 3,
    unresolved: 0, corroboratedMovementDurationMs: 4000 });
  target.removeStream(target.getStream('Speed'));
  target.addStream(Stream.fromSamples('Speed', [{ time: 0, value: 2, evidence: { interval: { direction: 'starting', durationMs: 4000 } } }], { sensorId: 'gps' }));
  expect(inspect(target).coordinates.repeatedPositions?.corroboratedMovementDurationMs).toBe(0);
});

it.each(['complete', 'Latitude', 'Longitude', 'partial', 'contradictory'] as const)('requires both original coordinate fields for snapshot equality (%s)', kind => {
  const target = activity(3000);

  for (const axis of ['Latitude', 'Longitude']) {
    const rows = Array.from({ length: 4 }, (_, index): NativeSampleInput => ({ time: index * 1000, value: 0,
      evidence: { sourceRecordId: index, sourceSnapshotId: axis === 'Longitude' && kind === 'partial' ? undefined : axis === 'Longitude' && kind === 'contradictory' ? 2 : 1,
        sourceClockTimeMs: index * 1000 } }));

    const stream = Stream.fromSamples(axis, rows, { sensorId: 'gps' });

    if (kind === axis) {
      const sample = stream.getSamples()[1];
      stream.updateSample(sample.id, .001);
      stream.updateSample(sample.id, 0);
    }

    target.addStream(stream);
  }

  const options = new ActivityParsingOptions({ streams: { includeTypes: ['Latitude', 'Longitude'] } });
  const expected = kind === 'complete' ? 3 : kind === 'Latitude' || kind === 'Longitude' ? 1 : 0;

  for (const candidate of [target, EventImporterJSON.getActivityFromJSON(target.toJSON()), EventImporterJSON.getActivityFromJSON(target.toJSON(), options)]) {
    const before = snapshot(candidate);

    expect(inspect(candidate).coordinates.repeatedPositions).toMatchObject({ intervalCount: 3, repeatedSnapshots: expected, separatelyTimed: 3 - expected });
    expectUnchanged(candidate, before);
  }
});

it.each([false, true])('counts independently identified speed within a mixed repeated-position interval (reverse %s)', reverse => {
  const target = activity(1000);
  coordinates(target, [0, 0], 1000, { sourceId: 'same-file', sensorId: 'gps' });
  target.addStream(Stream.fromSamples('Speed', [0, 1].map(index => ({ time: index * 500, value: 3, evidence: { sensorId: (index === 0) !== reverse ? 'wheel' : 'gps',
    interval: { direction: 'starting', durationMs: 500 } } })), { sourceId: 'same-file' }));
  const options = new ActivityParsingOptions({ streams: { includeTypes: ['Latitude', 'Longitude', 'Speed'] } });
  const selected = EventImporterJSON.getActivityFromJSON(target.toJSON(), options);

  for (const candidate of [target, selected, EventImporterJSON.getActivityFromJSON(selected.toJSON(), options)]) {
    const before = snapshot(candidate), result = inspect(candidate);

    expect(result.coordinates.repeatedPositions).toMatchObject({ intervalCount: 1, durationMs: 1000, corroboratedMovementDurationMs: 500 });
    expect(result.recordedSpeed.matchedGeography).toEqual({ independence: 'potentially-dependent', supportedDurationMs: 1000, distanceMeters: 3 });
    expectUnchanged(candidate, before);
  }
});

it('clips independent movement corroboration to original supported coordinate and timer sections', () => {
  const target = activity(1000);
  coordinates(target, [0, 0, 0, 0, 0], 250, { sensorId: 'gps' });
  target.setAllEvents([new DataStopEvent(.25), new DataStartEvent(.75)]);
  target.addStream(Stream.fromSamples('Speed', [{ time: 0, value: 3, evidence: { interval: { direction: 'starting', durationMs: 500 }, sensorId: 'wheel' } },
    { time: 500, value: 3, evidence: { interval: { direction: 'starting', durationMs: 500 }, sensorId: 'gps' } }]));
  const result = inspect(target);

  expect(result.coordinates.repeatedPositions).toMatchObject({ durationMs: 500, corroboratedMovementDurationMs: 250 });
  expect(result.recordedSpeed.matchedGeography).toMatchObject({ independence: 'potentially-dependent', supportedDurationMs: 500, distanceMeters: 1.5 });
});

it.each(['fit', 'gpx', 'tcx', 'suunto', 'suunto-device'])('uses explicit sensor identity for jump, counter and repeated-position corroboration (%s)', source => {
  const options = new ActivityParsingOptions({ streams: { includeTypes: ['Latitude', 'Longitude', 'Speed', 'Distance'] } });

  for (const [otherSensor, gpsSensor] of [[undefined, undefined], ['gps', 'gps'], ['other', 'gps']] as const) {
    const target = activity(9000);
    const meters = [0, 0, 3.5, 7, 10.5, 1014, 1017.5, 1021, 1024.5, 1028];
    coordinates(target, meters, 1000, { sourceId: source, sensorId: gpsSensor });
    target.addStream(Stream.fromSamples('Speed', [{ time: 0, value: 3.5, evidence: { interval: { direction: 'starting', durationMs: 9000 } } }],
      { sourceId: 'wheel', sensorId: otherSensor }));
    target.addStream(Stream.fromSamples('Distance', Array.from({ length: 10 }, (_, index) => ({ time: index * 1000, value: index * 3.5 })),
      { sourceId: 'counter', sensorId: otherSensor }));
    const independent = otherSensor && gpsSensor ? otherSensor !== gpsSensor : source === 'suunto-device';
    const independence = independent ? 'independent' : 'potentially-dependent';
    const narrowed = EventImporterJSON.getActivityFromJSON(target.toJSON(), options);

    for (const candidate of [target, EventImporterJSON.getActivityFromJSON(target.toJSON()), narrowed, EventImporterJSON.getActivityFromJSON(narrowed.toJSON(), options)]) {
      const before = snapshot(candidate), result = inspect(candidate);

      expect(result.coordinates.repeatedPositions?.corroboratedMovementDurationMs).toBe(independent ? 1000 : 0);
      expect(result.recordedSpeed.matchedGeography?.independence).toBe(independence);
      expect(result.suspectedJumps).toEqual([expect.objectContaining({ recordedSpeed: expect.objectContaining({ independence }),
        counters: expect.arrayContaining([expect.objectContaining({ type: 'Distance', independence })]) })]);
      expectUnchanged(candidate, before);
    }
  }
});

it.each(['raw', .05, .1] as const)('reports the actual selected smoothing result across the date line (%s)', policy => {
  const target = activity(10000, policy);

  const positions = Array.from({ length: 41 }, (_, index) => {
    const longitude = 179.9999 + degrees(index);

    return { time: index * 250, longitude: longitude > 180 ? longitude - 360 : longitude, latitude: degrees(index % 2 ? .18 : -.18) };
  });

  target.addStreams([Stream.fromSamples('Latitude', positions.map(row => ({ time: row.time, value: row.latitude }))),
    Stream.fromSamples('Longitude', positions.map(row => ({ time: row.time, value: row.longitude })))]);
  const before = snapshot(target), cold = inspect(target);

  expect(cold.policy).toMatchObject({ selected: policy, applied: null, changedCoordinateCount: policy === .05 ? expect.any(Number) : 0 });
  expect(cold.coordinates.selectedDistanceMeters).toBe(nativeGeographicDistance(target));

  if (policy === .05) {
    expect(cold.policy.changedCoordinateCount).toBeGreaterThan(0);
    expect(cold.coordinates.selectedDistanceMeters).toBeLessThan(cold.coordinates.rawDistanceMeters!);
  } else expect(cold.coordinates.selectedDistanceMeters).toBe(cold.coordinates.rawDistanceMeters);

  expectUnchanged(target, before);
  target.recalculate();
  const applied = inspect(target);
  expect(applied.policy).toMatchObject({ selected: policy, applied: policy, appliedOutputs: expect.arrayContaining(['Distance', 'GNSS Distance']) });
  expect(applied.coordinates.selectedDistanceMeters).toBe(cold.coordinates.selectedDistanceMeters);
  expect(applied.suspectedJumps).toEqual([]);
  const selected = EventImporterJSON.getActivityFromJSON(target.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } }));
  expect(inspect(selected)).toMatchObject({ coordinates: { availability: 'retained', rawDistanceMeters: null, selectedDistanceMeters: null },
    policy: { applied: policy, changedCoordinateCount: null }, suspectedJumps: null });
});

it.each([false, true])('reports a front-loaded counter and its actual assessment without changing the reported distance (%s independent geography)', corroborated => {
  const target = activity(120000);
  const points = [{ time: 0, value: 0 }, { time: 276, value: 10790 }, ...Array.from({ length: 120 }, (_, index) => ({ time: (index + 1) * 1000, value: 10790 }))];
  target.addStream(Stream.fromSamples('Distance', points));
  target.addStat(new DataDistance(10790));

  if (corroborated) coordinates(target, Array.from({ length: 121 }, (_, index) => index * 10790.3 / 120));
  const before = snapshot(target), cold = inspect(target), counter = cold.counters.find(item => item.type === 'Distance');

  expect(counter?.frontLoadedPlateau).toEqual({ start: 0, end: 120000, jumpEnd: 276, totalMeters: 10790 });
  expect(cold.counterAssessment).toBe(corroborated ? 'geographic' : 'unassessed');
  expectUnchanged(target, before);
  target.recalculate();
  expect(target.getStat(DataDistance.type)?.getValue()).toBe(10790);
  expect(inspect(target).counterAssessment).toBe(corroborated ? 'geographic' : 'counter-speed');
});

it('keeps snapshots detached through pending edits, repeated inspection and a combined diagnostic request', () => {
  const target = activity(10000);
  coordinates(target, Array.from({ length: 11 }, (_, index) => index * 3.5));
  target.recalculate();
  const before = snapshot(target), old = inspect(target), combined = getCalculationDiagnostics(target, { geography: true, timing: true, scoring: true, sportConsistency: true });

  expect(combined.geography).toEqual(old);
  expect(Object.isFrozen(combined.geography?.coordinates.repeatedPositions)).toBe(true);
  expect(getCalculationDiagnostics(target)).toEqual({ version: 1 });
  expectUnchanged(target, before);

  target.editAndRecalculate(() => {
    target.endDate = new Date(8000);
    const stats = [...target.getStats()], cache = trainingStressScoreEvaluations.get(target), result = inspect(target);

    expect(result).toMatchObject({ pendingEdit: true, coordinates: { supportedDurationMs: 8000 } });
    expect([...target.getStats()]).toEqual(stats);
    expect(trainingStressScoreEvaluations.get(target)).toBe(cache);
  });
  expect(old.coordinates.supportedDurationMs).toBe(10000);
});

it('distinguishes known unsupported coordinates, absent positions, invalid speed and valid stationary observations', () => {
  const target = activity(4000);
  target.addStreams([Stream.fromSamples('Latitude', [{ time: 0, value: 95 }, { time: 4000, value: 95 }]),
    Stream.fromSamples('Longitude', [{ time: 0, value: 0 }, { time: 4000, value: 0 }]),
    Stream.fromSamples('Speed', [{ time: 0, value: -1 }, { time: 4000, value: 0 }])]);
  const result = inspect(target);

  expect(result.coordinates).toMatchObject({ availability: 'native', eligiblePairs: 0, ineligiblePairs: 2, rawDistanceMeters: null, supportedDurationMs: 0, unsupportedActiveDurationMs: 4000 });
  expect(result.recordedSpeed).toMatchObject({ invalidObservationCount: 1, eligibleObservationCount: 1, originalSupportedDurationMs: 0,
    maximumMetersPerSecond: 0, minimumMetersPerSecond: 0, averageMetersPerSecond: null });
  const missing = inspect(activity(4000));
  expect(missing.coordinates).toMatchObject({ availability: 'unavailable', supportedDurationMs: null, unsupportedActiveDurationMs: null });
  expect(missing.suspectedJumps).toBeNull();
});

it('reports an unresolved backward counter change separately from a declared reset or recorded discontinuity', () => {
  const target = activity(5000);
  target.addStream(Stream.fromSamples('Distance', [0, 10, 4, 8, 2, 6].map((value, index) => ({ time: index * 1000, value,
    evidence: index === 4 ? { counterResetBefore: true } : undefined })), { activityBounds: { start: 0, end: 5000 } }));
  const result = inspect(target).counters.find(counter => counter.type === 'Distance');

  expect(result).toMatchObject({ invalidObservationCount: 0, declaredResetCount: 1, backwardChanges: [{ start: 1000, end: 2000, decreaseMeters: 6 }],
    sectionStarts: [2000, 4000], supportedDurationMs: 3000, eligibleDistanceMeters: 18 });
});

it('reports the original conflicting coordinate acquisition without assigning a new timing interval', () => {
  const target = activity(4000);
  const timing = { timestampPrecisionMs: 1000, acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 1 } };
  const positions = [0, 1, 1, 2, 3, 4], values = [0, 1, 2, 4, 6, 8];
  const rows = [0, 1100, 1300, 2000, 3000, 4000].map((time, index) => ({ time, value: degrees(values[index]), evidence: { acquisitionPosition: positions[index] } }));
  target.addStreams([Stream.fromSamples('Latitude', rows.map(row => ({ ...row, value: 0 })), timing), Stream.fromSamples('Longitude', rows, timing)]);
  const result = inspect(target);

  expect(result.coordinates.clockIssues).toEqual(expect.arrayContaining([
    { start: 1100, end: 1300, kind: 'source-conflict', component: 'latitude' },
    { start: 1100, end: 1300, kind: 'source-conflict', component: 'longitude' }
  ]));
  expect(result.coordinates.rawDistanceMeters).toBeCloseTo(4, 10);
  expect(result.coordinates.supportedDurationMs).toBe(2000);
  expect(result.suspectedJumps).toEqual([]);
});

it.each([29, 31])('applies the 1 m/s local reference floor to the observed jump speed (%s m/s)', displacement => {
  const target = activity(7000);
  coordinates(target, Array.from({ length: 8 }, (_, index) => index / 10 + (index >= 4 ? displacement - .1 : 0)));
  const result = inspect(target);

  if (displacement < 30) expect(result.suspectedJumps).toEqual([]);
  else expect(result.suspectedJumps).toEqual([expect.objectContaining({ start: 3000, end: 4000, referenceMetersPerSecond: 1, status: 'unresolved' })]);
});
