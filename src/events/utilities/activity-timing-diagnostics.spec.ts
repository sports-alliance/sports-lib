import type { ActivityInterface } from '../../activities/activity.interface';
import { isNativeStream } from '../../streams/stream-views';
import { Activity } from '../../activities/activity';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { ActivityTypes } from '../../activities/activity.types';
import { Creator } from '../../creators/creator';
import { DataPowerAvg } from '../../data/data.power-avg';
import { DataHeartRateAvg } from '../../data/data.heart-rate-avg';
import { DataTimerTime } from '../../data/data.timer-time';
import { DataDuration } from '../../data/data.duration';
import { DataStartEvent } from '../../data/data.start-event';
import { DataStopEvent } from '../../data/data.stop-event';
import { Stream } from '../../streams/stream';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { getCalculationDiagnostics, type CalculationDiagnostics } from './activity-calculation-diagnostics';
import type { ActivityTimingDiagnostics } from './activity-timing-diagnostics';
import { generatedStatOwnership } from '../../stats/generated-stat-ownership';
import { trainingStressScoreEvaluations } from './tss/tss-evaluation';

function activity(duration: number, type = ActivityTypes.Cycling): Activity {
  return new Activity(new Date(0), new Date(duration), type, new Creator('synthetic'),
    new ActivityParsingOptions({ generateUnitStreams: false }));
}

function power(duration: number): Activity {
  const result = activity(duration);
  result.addStream(Stream.fromSamples('Power', Array.from({ length: Math.floor(duration / 1000) }, (_, index) =>
    ({ time: index * 1000, value: 200, evidence: { interval: { direction: 'starting', durationMs: 1000 } } }))));

  return result;
}

function timing(target: ActivityInterface): ActivityTimingDiagnostics {
  const result = getCalculationDiagnostics(target, { timing: true }).timing;

  if (!result) throw new Error('Expected enabled timing diagnostics');

  return result;
}

function streamTiming(target: ActivityInterface, type: string) {
  return timing(target).streams.find(stream => stream.type === type);
}

function deeplyFrozen(snapshot: CalculationDiagnostics | ActivityTimingDiagnostics): boolean {
  const values: object[] = [snapshot], visited = new Set<object>();

  for (const value of values) {
    if (visited.has(value)) continue;

    if (!Object.isFrozen(value)) return false;
    visited.add(value);

    for (const child of Object.values(value)) if (Object(child) === child) values.push(child);
  }

  return true;
}

it('keeps elapsed, actual measurement, eligible weight and rolling coverage separate', () => {
  const target = power(67500);
  target.setAllEvents([new DataStopEvent(30), new DataStartEvent(45)]);
  const recording = target.getStream('Power');

  if (!isNativeStream(recording) || !recording.updateSample) throw new Error('Expected native power');
  recording.updateSample(recording.getSamples()[10].id, null);
  const result = timing(target);

  expect(result).toMatchObject({ elapsedDurationMs: 67500, activeDurationMs: 52500, explicitPauses: [{ start: 30000, end: 45000 }] });
  expect(result.streams.find(stream => stream.type === 'Power')).toMatchObject({
    observedSpanMs: 66000, observationCount: 67, supportedDurationMs: 51000, unsupportedDurationMs: 1500,
    eligibleDenominator: { unit: 'milliseconds', value: 51000 },
    rolling: { windowCount: 0, representativeDurationMs: 0, coverageRatio: 0 }
  });
  const complete = streamTiming(power(67500), 'Power');

  expect(complete).toMatchObject({ supportedDurationMs: 67000, coverageDenominatorMs: 67500,
    rolling: { windowCount: 38, representativeDurationMs: 67000 } });
});

it('exposes verified and nominal clocks without identifying the recording or sensor', () => {
  const target = activity(10000);
  target.addStream(Stream.fromSamples('Power', [0, 4, 9].map(position => ({
    time: position * 1000, value: 100, evidence: { acquisitionPosition: position, sourceCounter: position + 20 }
  })), { sourceId: 'private-source', sensorId: 'private-sensor', nominalFrequencyHz: 1, timestampPrecisionMs: 1,
    acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 1 },
    counterObservations: [{ time: 1000, value: 500 }] }));
  const result = timing(target), measured = result.streams[0];

  expect(measured).toMatchObject({ observedSpanMs: 9000, supportedDurationMs: 3000, nominalFrequencyHz: 1, timestampPrecisionMs: 1,
    acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 1 },
    counters: { acquisitionPositions: 3, sampleCounters: 3, separateCounters: 1, compressedPowerCounters: 0 } });
  expect(measured.issues).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'missing', missingEvidence: 'confirmed', missingCount: 3 })]));
  expect(JSON.stringify(result)).not.toMatch(/private-source|private-sensor|sourceId|sensorId|sourceCounter/);
});

it('retains the difference between point observations and guarded pair weights', () => {
  const target = activity(4000);
  target.addStreams([Stream.fromSamples('Altitude', [{ time: 0, value: 0 }, { time: 1000, value: 20 }, { time: 2000, value: null }]),
    Stream.fromSamples('Temperature', [{ time: 0, value: 0 }, { time: 1536, value: 0 }]),
    Stream.fromSamples('Heart Rate', [{ time: 0, value: 120 }, { time: 1536, value: 140 }])]);

  expect(streamTiming(target, 'Altitude')).toMatchObject({ observedSpanMs: 2000, observationCount: 3, validObservationCount: 2,
    missingObservationCount: 1, supportedDurationMs: null, unsupportedDurationMs: null,
    eligibleDenominator: { unit: 'observations', value: 2 }, coverageDenominatorMs: null, coverageRatio: null });
  expect(streamTiming(target, 'Temperature')).toMatchObject({ supportedDurationMs: 1536, eligibleDenominator: { unit: 'milliseconds', value: 1000 } });
  expect(streamTiming(target, 'Heart Rate')).toMatchObject({ supportedDurationMs: 1536, eligibleDenominator: { unit: 'milliseconds', value: 1000 } });
});

it('keeps omitted applied support separate from the current observations and edited clock', () => {
  const target = power(60000);
  target.recalculate();
  const selected = EventImporterJSON.getActivityFromJSON(target.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } }));
  const original = timing(target);
  const retained = timing(selected);

  expect(retained.appliedActiveDurationMs).toBe(original.appliedActiveDurationMs);
  expect(retained.streams.find(stream => stream.type === 'Power')).toMatchObject({ availability: 'retained', observedSpanMs: null,
    observationCount: null, supportedDurationMs: 60000, rolling: { windowCount: 31, representativeDurationMs: 60000 } });
  selected.endDate = new Date(50000);
  const pending = timing(selected);

  expect(pending).toMatchObject({ stale: true, pendingTiming: true, activeDurationMs: 50000, appliedActiveDurationMs: 60000 });
  expect(pending.streams.find(stream => stream.type === 'Power')).toMatchObject({ availability: 'stale', supportedDurationMs: null, rolling: null });
});

it('leaves default and sport-only shape unchanged and freezes the combined snapshot during a pending edit', () => {
  const target = activity(60000, ActivityTypes.Running);
  target.addStream(Stream.fromSamples('Speed', Array.from({ length: 60 }, (_, index) => ({ time: index * 1000, value: 16 }))));
  target.recalculate();
  const before = target.toJSON(), ownership = generatedStatOwnership(target), cache = trainingStressScoreEvaluations.get(target);
  const sport = getCalculationDiagnostics(target, { sportConsistency: true });
  const combined = getCalculationDiagnostics(target, { timing: true, sportConsistency: true });

  expect(combined.sportConsistency).toEqual(sport.sportConsistency);
  expect(deeplyFrozen(combined)).toBe(true);
  expect(getCalculationDiagnostics(target)).toEqual({ version: 1 });
  expect(target.toJSON()).toEqual(before);
  expect(generatedStatOwnership(target)).toBe(ownership);
  expect(trainingStressScoreEvaluations.get(target)).toBe(cache);

  target.editAndRecalculate(() => {
    target.endDate = new Date(61000);
    const readStats = () => [...target.getStats()].map(([key, stat]) => [key, stat.getValue()]);
    const prior = readStats(), streams = target.getAllStreams(), state = generatedStatOwnership(target);
    const snapshot = timing(target);

    expect(snapshot).toMatchObject({ pendingEdit: true, elapsedDurationMs: 61000, appliedElapsedDurationMs: 60000 });
    expect(deeplyFrozen(snapshot)).toBe(true);
    expect(readStats()).toEqual(prior);
    expect(target.getAllStreams()).toEqual(streams);
    expect(generatedStatOwnership(target)).toBe(state);
  });
  expect(combined.timing?.elapsedDurationMs).toBe(60000);
  expect(combined.timing?.streams.find(item => item.type === 'Speed')?.rolling).toMatchObject({ kind: 'graded-running-pace', windowCount: 31, representativeDurationMs: 60000 });
});

it('does not turn stationary cadence into an unsupported recording gap', () => {
  const target = activity(4000);
  target.addStream(Stream.fromSamples('Cadence', [80, 0, 0, 100].map((value, index) =>
    ({ time: index * 1000, value, evidence: { interval: { direction: 'starting', durationMs: 1000 } } }))));

  expect(streamTiming(target, 'Cadence')).toMatchObject({ supportedDurationMs: 4000, unsupportedDurationMs: 0,
    eligibleDenominator: { unit: 'milliseconds', value: 2000 }, coverageRatio: 1 });
});

it('identifies inferred loss while retaining explicit recording boundaries', () => {
  const target = activity(60000);
  target.addStream(Stream.fromSamples('Power', Array.from({ length: 60 }, (_, index) => ({ time: index * 1000, value: 100 }))
    .filter(row => row.time !== 10000 && row.time !== 11000), { discontinuities: [{ start: 31000, end: 33000 }] }));
  const measured = streamTiming(target, 'Power');

  expect(measured?.issues).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'missing', missingEvidence: 'inferred' })]));
  expect(measured?.sourceBreaks).toEqual([{ start: 31000, end: 33000, kind: 'recording-discontinuity' }]);
});

it.each(['sample', 'segment', 'both'] as const)('reports the resolved structural boundary for %s evidence once', mode => {
  const target = activity(60000);
  target.addStream(Stream.fromSamples('Power', Array.from({ length: 60 }, (_, index) => ({ time: index * 1000, value: 100,
    evidence: { interval: { direction: 'starting', durationMs: 1000 },
      ...(mode !== 'segment' && index === 30 && { discontinuityBefore: true }),
      ...(mode === 'segment' && { segmentId: index < 30 ? 1 : 2 }) } })),
  mode === 'both' ? { discontinuities: [{ start: 30000, end: 30000 }] } : undefined));

  for (const candidate of [target, EventImporterJSON.getActivityFromJSON(target.toJSON())]) {
    const measured = streamTiming(candidate, 'Power');

    expect(measured?.sourceBreaks).toEqual([{ start: 30000, end: 30000, kind: 'recording-discontinuity' }]);
    expect(measured?.rolling?.windowCount).toBe(2);
  }
});

it('reports pending scoring duration independently of the located timer support', () => {
  const target = power(60000);
  target.parseOptions = new ActivityParsingOptions({ generateUnitStreams: false, tss: { overrides: { functionalThresholdPower: 250 } } });
  target.recalculate();
  target.addStat(new DataTimerTime(70));
  const selected = EventImporterJSON.getActivityFromJSON(target.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } }));

  for (const candidate of [target, selected, EventImporterJSON.getActivityFromJSON(selected.toJSON())]) {
    const current = timing(candidate);

    expect(current).toMatchObject({ activeDurationMs: 60000, scoringDurationMs: 70000, appliedScoringDurationMs: 60000, pendingTiming: true, stale: true });
    expect(current.streams.find(item => item.type === 'Power')).toMatchObject({ supportedDurationMs: 60000,
      eligibleDenominator: { unit: 'milliseconds', value: 60000 }, coverageDenominatorMs: 70000 });
    expect(current.aggregations.find(item => item.family === DataPowerAvg.type)).toMatchObject({ eligibleDenominator: null, recordedDenominator: 60000 });
    candidate.addStat(new DataTimerTime(60));
    expect(timing(candidate)).toMatchObject({ scoringDurationMs: 60000, appliedScoringDurationMs: 60000, pendingTiming: false });
  }
});

it.each([[DataPowerAvg, -10], [DataHeartRateAvg, -2], [DataHeartRateAvg, 0], [DataPowerAvg, 0]] as const)('keeps the actual reported eligibility for %s at %s', (Stat, value) => {
  const target = activity(120000);
  target.addStat(new DataTimerTime(120));
  target.addStat(new DataDuration(120));
  target.addStat(new Stat(value));
  const eligible = Stat === DataPowerAvg && value === 0;
  const results = timing(target).aggregations.filter(item => item.family === Stat.type && item.eligibleDenominator);

  expect(results.map(item => item.eligibleDenominator)).toEqual(eligible ? [{ unit: 'milliseconds', value: 120000 }] : []);
});

it('does not let independent prior evidence mask a current reported estimate or generated power support', () => {
  const reported = activity(120000), generated = power(120000);

  reported.addStat(new DataDuration(120));
  reported.addStat(new DataTimerTime(120));
  reported.addStat(new DataPowerAvg(100));
  generated.removeStream('Power');
  generated.addStream(Stream.fromSamples('Power', [{ time: 0, value: 100, evidence: { interval: { direction: 'starting', durationMs: 30000 } } }]));
  generated.recalculate();

  for (const target of [reported, generated]) {
    target.setCalculationEvidence({ aggregations: [{ family: DataPowerAvg.type, provenance: 'device', evidenceVersion: 1, calculationVersion: 1,
      validity: 'valid', weighting: 'active-timer-estimate', numerator: 12000, denominator: 120, recordings: [] }] });

    if (target === reported) target.addStat(new DataTimerTime(60));
    const selected = EventImporterJSON.getActivityFromJSON(target.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } }));

    for (const candidate of [target, selected, EventImporterJSON.getActivityFromJSON(selected.toJSON())]) {
      const weights = timing(candidate).aggregations.filter(item => item.family === DataPowerAvg.type);

      expect(weights.find(item => item.provenance === 'device')).toMatchObject({ eligibleDenominator: null, recordedDenominator: 120 });
      expect(weights.filter(item => item.eligibleDenominator).map(item => item.eligibleDenominator))
        .toEqual([{ unit: 'milliseconds', value: target === reported ? 60000 : 30000 }]);
    }
  }
});
