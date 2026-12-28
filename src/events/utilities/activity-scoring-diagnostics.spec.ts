import { Activity } from '../../activities/activity';
import type { ActivityInterface } from '../../activities/activity.interface';
import { ActivityParsingOptions, type ActivityParsingTssOverridesOptions } from '../../activities/activity-parsing-options';
import { ActivityTypes } from '../../activities/activity.types';
import { Creator } from '../../creators/creator';
import { DataPowerNormalized } from '../../data/data.power-normalized';
import { DataPowerIntensityFactor } from '../../data/data.power-intensity-factor';
import { DataTrainingStressScore } from '../../data/data.training-stress-score';
import { DataTrainingStressScoreMethod } from '../../data/data.training-stress-score-method';
import { DataTimerTime } from '../../data/data.timer-time';
import { DataDuration } from '../../data/data.duration';
import { addGeneratedStat, generatedStatOwnership } from '../../stats/generated-stat-ownership';
import { sharedWeakMap } from '../../streams/recording-edits';
import { Stream } from '../../streams/stream';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { ActivityUtilities } from './activity.utilities';
import { getCalculationDiagnostics } from './activity-calculation-diagnostics';
import { trainingStressScoreEvaluations } from './tss/tss-evaluation';

const ftp = 238.4417, thresholdHR = 167.811;
const selection = new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } });

function recording(sport = ActivityTypes.Cycling, overrides: ActivityParsingTssOverridesOptions = { functionalThresholdPower: ftp }): Activity {
  const activity = new Activity(new Date(0), new Date(90000), sport, new Creator('synthetic'),
    new ActivityParsingOptions({ generateUnitStreams: false, tss: { overrides } }));

  activity.addStat(new DataTimerTime(90));
  activity.addStat(new DataDuration(90));

  return activity;
}

function signal(type: string, value: number, seconds = 90): Stream {
  return Stream.fromSamples(type, Array.from({ length: seconds }, (_, index) => ({ time: index * 1000, value,
    evidence: { interval: { direction: 'starting', durationMs: 1000 } } })));
}

function scoring(activity: ActivityInterface) {
  const result = getCalculationDiagnostics(activity, { scoring: true }).scoring;

  if (!result) throw new Error('Expected scoring diagnostics');

  return result;
}

function snapshot(activity: ActivityInterface) {
  return { wire: activity.toJSON(), owner: generatedStatOwnership(activity), cache: trainingStressScoreEvaluations.get(activity),
    hasCache: trainingStressScoreEvaluations.has(activity), streams: activity.getAllStreams().slice(), stats: [...activity.getStats().values()] };
}

function expectUnchanged(activity: ActivityInterface, before: ReturnType<typeof snapshot>): void {
  expect(activity.toJSON()).toEqual(before.wire);
  expect(generatedStatOwnership(activity)).toBe(before.owner);
  expect(trainingStressScoreEvaluations.get(activity)).toBe(before.cache);
  expect(trainingStressScoreEvaluations.has(activity)).toBe(before.hasCache);
  expect(activity.getAllStreams()).toEqual(before.streams);
  expect([...activity.getStats().values()]).toEqual(before.stats);
}

it.each([0, 170])('inspects cold native power without starting NP, IF, compatibility or scoring caches (%s W)', watts => {
  const activity = recording(), reference = recording();
  const stream = signal('Power', watts);
  activity.addStream(stream);
  reference.addStream(signal('Power', watts));
  const before = snapshot(activity);
  const compatibility = Object.getOwnPropertyDescriptor(stream, 'compatibility')?.value;
  const defaultRead = Object.getOwnPropertyDescriptor(stream, 'defaultRead')?.value;
  const expected = ActivityUtilities.getTrainingStressScoreEvaluations(reference);
  const diagnostic = scoring(activity);

  expect(diagnostic).toMatchObject({ source: 'current', calibration: { powerThreshold: true },
    coveragePolicies: { power: { kind: 'supported-measurement', minimumPercent: 80 } },
    applied: { score: null, provenance: null }, evaluations: expected, scoringDurationMs: 90000 });
  expect(diagnostic.evaluations.automatic).toMatchObject({ method: 'POWER', score: watts ? expect.any(Number) : 0 });
  expect(Object.isFrozen(diagnostic.evaluations.automatic.reasons)).toBe(true);
  expect(Object.getOwnPropertyDescriptor(stream, 'compatibility')?.value).toBe(compatibility);
  expect(Object.getOwnPropertyDescriptor(stream, 'defaultRead')?.value).toBe(defaultRead);
  expect(activity.getStat(DataPowerNormalized.type)).toBeUndefined();
  expect(activity.getStat(DataPowerIntensityFactor.type)).toBeUndefined();
  expectUnchanged(activity, before);
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity)).toEqual(expected);
  expect(activity.toJSON()).toEqual(reference.toJSON());
});

it('separates reported positive normalized power from computed coverage and fallback', () => {
  const activity = recording();
  activity.addStream(signal('Power', 200, 30));
  expect(scoring(activity)).toMatchObject({ source: 'current', coveragePolicies: { power: { kind: 'supported-measurement', minimumPercent: 80 } },
    evaluations: { automatic: { score: null, reasons: expect.arrayContaining(['calculation-unavailable']) } } });
  activity.addStat(new DataPowerNormalized(190));
  expect(scoring(activity)).toMatchObject({ coveragePolicies: { power: { kind: 'reported-normalized-power', minimumPercent: null } },
    evaluations: { automatic: { method: 'POWER', estimated: false }, hr: { method: 'POWER' } }, fallbackPreferences: expect.arrayContaining(['HR']) });
});

it.each([false, true])('uses the original HR scoring decisions without populating legacy coverage (complete calibration %s)', complete => {
  const create = () => {
    const activity = recording(ActivityTypes.Cycling, { functionalThresholdPower: ftp, lactateThresholdHR: thresholdHR,
      ...(complete && { maxHeartRate: 193.771, restingHeartRate: 46.142 }) });

    activity.addStream(new Stream('Heart Rate', [null, 140, ...Array(84).fill(150), -1, 150, null]));

    return activity;
  };

  const activity = create(), reference = create();
  const legacyCoverage = sharedWeakMap<ActivityInterface, unknown>('heart-rate-coverage');
  const before = snapshot(activity);
  expect(legacyCoverage.has(activity)).toBe(false);
  const expected = ActivityUtilities.getTrainingStressScoreEvaluations(reference);
  const diagnostic = scoring(activity);

  expect(diagnostic.evaluations).toEqual(expected);
  expect(diagnostic.calibration).toMatchObject({ thresholdHeartRate: true, banisterHeartRate: complete, heartRateReason: null });
  expect(diagnostic.evaluations.automatic).toMatchObject({ method: 'HR', hrAlgorithm: complete ? 'BANISTER' : 'THRESHOLD', estimated: !complete });
  expect(legacyCoverage.has(activity)).toBe(false);
  expectUnchanged(activity, before);
  expect(JSON.stringify(diagnostic)).not.toContain(String(thresholdHR));
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity)).toEqual(expected);
  expect(legacyCoverage.has(activity)).toBe(true);
});

it('keeps cached and applied scores distinct during timer changes, selection and a failed atomic edit', () => {
  const original = recording();
  original.addStream(signal('Power', 170));
  original.recalculate();
  const applied = original.getStat(DataTrainingStressScore.type)?.getValue();
  const cached = trainingStressScoreEvaluations.get(original)!;
  const stable = scoring(original);

  expect(stable).toMatchObject({ source: 'cached', applied: { score: applied, method: 'POWER', provenance: 'calculated', estimateStatus: 'calculated',
    coveragePolicy: 'supported-measurement', scoringDurationMs: 90000 } });
  expect(stable.evaluations.automatic.reasons).not.toBe(cached.automatic.reasons);
  expect(Object.isFrozen(cached.automatic.reasons)).toBe(false);
  const narrowed = EventImporterJSON.getActivityFromJSON(original.toJSON(), selection);
  const retained = scoring(narrowed);
  expect(retained.applied).toEqual(stable.applied);
  expect(retained.evaluations.automatic.score).toBe(applied);
  narrowed.addStat(new DataTimerTime(96.625));
  const prior = snapshot(narrowed);
  const pending = scoring(narrowed);
  expect(pending).toMatchObject({ pendingTiming: true, stale: true, scoringDurationMs: 96625, applied: { score: applied, scoringDurationMs: 90000 } });
  expect(pending.evaluations.automatic.score).toBeNull();
  expectUnchanged(narrowed, prior);
  expect(scoring(EventImporterJSON.getActivityFromJSON(narrowed.toJSON(), selection))).toEqual(pending);
  const old = snapshot(original);

  expect(() => original.editAndRecalculate(() => {
    original.addStat(new DataTimerTime(96.625));
    const stats = [...original.getStats()], streams = original.getAllStreams().slice();
    const ownership = generatedStatOwnership(original), cache = trainingStressScoreEvaluations.get(original);

    expect(scoring(original).pendingEdit).toBe(true);
    expect([...original.getStats()]).toEqual(stats);
    expect(original.getAllStreams()).toEqual(streams);
    expect(generatedStatOwnership(original)).toBe(ownership);
    expect(trainingStressScoreEvaluations.get(original)).toBe(cache);
    throw new Error('rollback');
  })).toThrow('rollback');
  expectUnchanged(original, old);
  expect(scoring(original)).toEqual(stable);
});

it('preserves imported zero and historical unknown estimate status without inventing calibration', () => {
  const imported = recording();
  imported.addStat(new DataTrainingStressScore(0));
  expect(scoring(imported)).toMatchObject({ source: 'imported', applied: { score: 0, method: 'IMPORTED', provenance: 'imported', estimateStatus: 'imported', scoringDurationMs: null },
    evaluations: { automatic: { score: 0, method: 'IMPORTED' } }, fallbackPreferences: [] });
  expect(trainingStressScoreEvaluations.has(imported)).toBe(false);
  const historical = recording(ActivityTypes.Cycling, { functionalThresholdPower: ftp });
  addGeneratedStat(historical, new DataTrainingStressScore(22));
  addGeneratedStat(historical, new DataTrainingStressScoreMethod('HR'));
  const snapshot = scoring(historical);

  expect(snapshot.applied).toMatchObject({ score: 22, method: 'HR', provenance: 'calculated', estimateStatus: 'historical-unknown', hrAlgorithm: null });
  expect(snapshot.calibration).toMatchObject({ thresholdHeartRate: false, banisterHeartRate: false });
});

it('keeps confirmed pace exclusions and sport previews detached from automatic scoring', () => {
  const target = new Activity(new Date(0), new Date(120000), ActivityTypes.Running, new Creator('Synthetic'),
    new ActivityParsingOptions({ tss: { overrides: { functionalThresholdPace: 4, functionalThresholdPower: ftp } } }));

  const speed = Stream.fromSamples('Speed', Array.from({ length: 120 }, (_, index) => ({ time: index * 1000,
    value: index >= 40 && index < 70 ? 16 : 3.5, evidence: { interval: { direction: 'starting', durationMs: 1000 } } })));

  target.addStreams([speed, signal('Cadence', 80, 120), signal('Power', 170, 120)]);
  target.setConfirmedPaceExclusions([{ start: 41000.125, end: 43000 }]);
  target.recalculate();
  const before = snapshot(target);
  const separate = getCalculationDiagnostics(target, { sportConsistency: true });
  const combined = getCalculationDiagnostics(target, { scoring: true, timing: true, sportConsistency: true });

  expect(combined.scoring).toMatchObject({ confirmedPaceExclusions: [{ start: 41000.125, end: 43000 }], calibration: { runningThreshold: true },
    coveragePolicies: { runningPace: { kind: 'representative-rolling', minimumPercent: 90 } }, evaluations: { automatic: { method: 'POWER' } } });
  expect(combined.sportConsistency).toEqual(separate.sportConsistency);
  expect(Object.isFrozen(combined.scoring?.confirmedPaceExclusions[0])).toBe(true);
  expect(Object.isFrozen(combined.sportConsistency?.candidates[0])).toBe(true);
  expectUnchanged(target, before);
  expect(getCalculationDiagnostics(target)).toEqual({ version: 1 });
});

it('copies only declared evaluation fields and preserves optional presence without freezing caller-owned data', () => {
  const target = recording();
  target.addStream(signal('Power', 170));
  const cached = ActivityUtilities.getTrainingStressScoreEvaluations(target);
  const extension = { privateLabel: 'caller-only-data', nested: { value: 55 } };
  Object.defineProperty(cached, 'applicationPrivate', { value: extension, enumerable: true });
  Object.defineProperty(cached.automatic, 'applicationPrivate', { value: extension, enumerable: true });
  Object.defineProperty(cached.hr, 'unexpectedGetter', { enumerable: true, get() { throw new Error('Unrelated caller data must not be read'); } });
  Object.defineProperty(cached.automatic.reasons, cached.automatic.reasons.length, { value: extension, configurable: true, enumerable: true, writable: true });
  cached.automatic.hrAlgorithm = undefined;
  cached.swimPace = undefined;
  delete cached.runningPace;
  const result = getCalculationDiagnostics(target, { scoring: true, timing: true, sportConsistency: true });
  const evaluations = result.scoring?.evaluations;

  expect(evaluations?.automatic).toEqual({ preference: 'AUTOMATIC', score: cached.automatic.score, method: 'POWER', estimated: false,
    provenance: 'calculated', reasons: [], hrAlgorithm: undefined });
  expect(Object.prototype.hasOwnProperty.call(evaluations, 'swimPace')).toBe(true);
  expect(Object.prototype.hasOwnProperty.call(evaluations, 'runningPace')).toBe(false);
  expect(Object.prototype.hasOwnProperty.call(evaluations?.automatic, 'hrAlgorithm')).toBe(true);
  expect(JSON.stringify(result)).not.toContain('caller-only-data');
  expect(Object.isFrozen(extension)).toBe(false);
  expect(Object.isFrozen(extension.nested)).toBe(false);
  expect(Object.isFrozen(cached.automatic.reasons)).toBe(false);
  expect(Object.isFrozen(evaluations?.automatic.reasons)).toBe(true);
  expect(trainingStressScoreEvaluations.get(target)).toBe(cached);
});

it.each([false, true])('binds the applied power coverage to the successful original candidate through independent NP edits (%s reported)', reported => {
  const kind = reported ? 'reported-normalized-power' : 'supported-measurement';
  const source = recording();
  source.addStream(signal('Power', 170));

  if (reported) source.addStat(new DataPowerNormalized(170));
  source.recalculate();
  const status = source.toJSON().recording?.trainingStressScoreStatus;
  const applied = scoring(source).applied;
  expect(status?.powerCoverage).toBe(kind);
  expect(applied).toMatchObject({ method: 'POWER', coveragePolicy: kind, estimateStatus: 'calculated' });

  for (const edit of ['replace', 'equal', 'zero', 'delete', 'timer'] as const) {
    const target = source.clone();

    if (edit === 'delete') target.removeStat(DataPowerNormalized.type);
    else if (edit === 'timer') target.addStat(new DataTimerTime(96.625));
    else target.addStat(new DataPowerNormalized(edit === 'zero' ? 0 : edit === 'equal' ? 170 : 190));
    const full = EventImporterJSON.getActivityFromJSON(target.toJSON());
    const selected = EventImporterJSON.getActivityFromJSON(target.toJSON(), selection);
    const nested = EventImporterJSON.getActivityFromJSON(selected.toJSON(), selection);
    const currentKind = edit === 'timer' ? kind : edit === 'zero' || edit === 'delete' ? 'supported-measurement' : 'reported-normalized-power';

    for (const candidate of [target, full, selected, nested]) {
      const before = snapshot(candidate), diagnostic = scoring(candidate);

      expect(diagnostic.applied).toEqual(applied);
      expect(diagnostic.coveragePolicies.power?.kind).toBe(currentKind);
      expect(candidate.toJSON().recording?.trainingStressScoreStatus).toEqual(status);
      expectUnchanged(candidate, before);
    }
  }

  const rollback = snapshot(source);
  expect(() => source.editAndRecalculate(() => {
    source.addStat(new DataPowerNormalized(190));
    expect(scoring(source).applied.coveragePolicy).toBe(kind);
    throw new Error('rollback');
  })).toThrow('rollback');
  expectUnchanged(source, rollback);
  const transferSource = EventImporterJSON.getActivityFromJSON(source.toJSON(), selection);

  if (!(transferSource instanceof Activity)) throw new Error('Expected native activity');
  const receiver = transferSource.clone();
  expect(scoring(receiver).applied.coveragePolicy).toBe(kind);
  receiver.transferStreamsFrom(transferSource.clone());

  // A selected reported NP has no persisted independent FTP for a fresh score.
  // Whole transfer preserves the existing recalculation policy in that case.
  expect(scoring(receiver).applied.coveragePolicy).toBe(reported ? null : kind);
  const complete = source.clone();
  complete.transferStreamsFrom(source.clone());
  expect(scoring(complete).applied).toEqual(applied);
  receiver.addStat(new DataTrainingStressScore(0));
  expect(receiver.toJSON().recording?.trainingStressScoreStatus).toBeUndefined();
  expect(scoring(receiver).applied).toMatchObject({ score: 0, provenance: 'imported', coveragePolicy: null });
});

it('keeps old unmarked full power policy unknown and infers proven supported coverage from an estimated score', () => {
  const full = recording(), partial = recording();
  full.addStream(signal('Power', 170));
  partial.addStream(signal('Power', 170, 89));
  full.recalculate();
  partial.recalculate();
  const older = full.toJSON(), partialWire = partial.toJSON();

  expect(partialWire.recording?.trainingStressScoreStatus).toMatchObject({ method: 'POWER', estimated: true });
  expect(partialWire.recording?.trainingStressScoreStatus?.powerCoverage).toBeUndefined();
  delete older.recording!.trainingStressScoreStatus!.powerCoverage;
  const unknown = EventImporterJSON.getActivityFromJSON(older, selection), estimated = EventImporterJSON.getActivityFromJSON(partialWire, selection);

  for (const [candidate, expected] of [[unknown, 'historical-unknown'], [estimated, 'supported-measurement']] as const) {
    candidate.addStat(new DataPowerNormalized(190));
    const reopened = EventImporterJSON.getActivityFromJSON(candidate.toJSON(), selection);

    expect(scoring(candidate).applied.coveragePolicy).toBe(expected);
    expect(scoring(reopened).applied.coveragePolicy).toBe(expected);
    expect(reopened.toJSON().recording?.trainingStressScoreStatus?.powerCoverage).toBeUndefined();
  }

  const invalid = partial.toJSON();
  invalid.recording!.trainingStressScoreStatus!.powerCoverage = 'reported-normalized-power';
  expect(() => EventImporterJSON.getActivityFromJSON(invalid)).toThrow('Invalid native training stress score status');
  const redundant = partial.toJSON();
  redundant.recording!.trainingStressScoreStatus!.powerCoverage = 'supported-measurement';
  expect(EventImporterJSON.getActivityFromJSON(redundant).toJSON().recording?.trainingStressScoreStatus?.powerCoverage).toBeUndefined();
  const unknownValue = full.toJSON();
  Object.assign(unknownValue.recording!.trainingStressScoreStatus!, { powerCoverage: 'invalid' });
  expect(() => EventImporterJSON.getActivityFromJSON(unknownValue)).toThrow('Invalid native training stress score status');
  const hr = recording(ActivityTypes.Cycling, { lactateThresholdHR: thresholdHR });
  hr.addStream(signal('Heart Rate', 150));
  hr.recalculate();
  const invalidHr = hr.toJSON();
  invalidHr.recording!.trainingStressScoreStatus!.powerCoverage = 'supported-measurement';
  expect(() => EventImporterJSON.getActivityFromJSON(invalidHr)).toThrow('Invalid native training stress score status');
});
