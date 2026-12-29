import { strict as assert } from 'node:assert';
import {
  ActivityParsingOptions,
  ActivityTypes,
  ActivityUtilities,
  DataCadence,
  DataGradeSmooth,
  DataLatitudeDegrees,
  DataLongitudeDegrees,
  DataPower,
  DataPowerWork,
  DataSpeed,
  DataTimerTime,
  DataTrainingStressScore,
  FileType,
  Privacy,
  SportsLib,
  Stream,
  getCalculationDiagnostics,
  type ActivityInterface,
  type ConfirmedPaceExclusion
} from '@sports-alliance/sports-lib';

function createActivity(
  type: ActivityTypes,
  seconds: number,
  options = new ActivityParsingOptions({ generateUnitStreams: false })
) {
  const endDate = seconds * 1000;

  const activity = SportsLib.importFromJSON(
    {
      name: 'Synthetic recording',
      description: null,
      srcFileType: FileType.GPX,
      isMerge: false,
      privacy: Privacy.Private,
      startDate: 0,
      endDate,
      stats: {},
      activities: [
        {
          name: 'Synthetic recording',
          type,
          startDate: 0,
          endDate,
          powerMeter: false,
          trainer: false,
          creator: { name: 'Synthetic', devices: [] },
          stats: {},
          streams: [],
          laps: [],
          intensityZones: [],
          events: []
        }
      ]
    },
    options
  ).getFirstActivity();

  activity.setTimer(new DataTimerTime(seconds));

  return activity;
}

function oneSecondStream(type: string, values: readonly (number | null)[], sensorId: string) {
  return Stream.fromSamples(
    type,
    values.map((value, i) => ({
      time: i * 1000,
      value,
      evidence: { interval: { direction: 'starting', durationMs: 1000 } }
    })),
    { sensorId }
  );
}

function powerActivity(values: readonly (number | null)[]) {
  const activity = createActivity(ActivityTypes.Cycling, 4);

  activity.addStream(oneSecondStream(DataPower.type, values, 'synthetic-power'));

  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

  return activity;
}

const partial = powerActivity([200, 0, null, 100]);
const complete = powerActivity([200, 0, 0, 100]);
const partialBefore = partial.toJSON();
const partialCoverage = ActivityUtilities.getPowerCoverage(partial);
const completeCoverage = ActivityUtilities.getPowerCoverage(complete);

assert.deepEqual(partialCoverage, {
  durationSeconds: 4,
  coveredDurationSeconds: 3,
  coverageRatio: 0.75,
  observedAveragePowerWatts: 100,
  observedWorkKilojoules: 0.3
});

assert.deepEqual(completeCoverage, {
  durationSeconds: 4,
  coveredDurationSeconds: 4,
  coverageRatio: 1,
  observedAveragePowerWatts: 75,
  observedWorkKilojoules: 0.3
});

assert.equal(partial.getStat(DataPowerWork.type), undefined);

assert.equal(complete.getStat(DataPowerWork.type)?.getValue(), 0.3);

assert.deepEqual(partial.toJSON(), partialBefore);

const fast = (second: number) => second >= 40 && second < 70;
const seconds = Array.from({ length: 120 }, (_, i) => i);
const coordinateSeconds = Array.from({ length: 121 }, (_, i) => i);
const distanceAt = (second: number) => 3.5 * second + 12.5 * Math.max(0, Math.min(second - 40, 30));

function createRun(suppliedScore?: number) {
  const run = createActivity(
    ActivityTypes.Running,
    120,
    new ActivityParsingOptions({
      generateUnitStreams: false,
      tss: { enableHeuristicFallbacks: false, overrides: { functionalThresholdPace: 3.5 } }
    })
  );

  run.addStreams([
    oneSecondStream(
      DataSpeed.type,
      seconds.map(i => (fast(i) ? 16 : 3.5)),
      'synthetic-speed'
    ),
    oneSecondStream(
      DataCadence.type,
      seconds.map(i => (fast(i) ? 0 : 80)),
      'synthetic-cadence'
    ),
    oneSecondStream(
      DataGradeSmooth.type,
      seconds.map(() => 0),
      'synthetic-terrain'
    ),
    Stream.fromSamples(
      DataLatitudeDegrees.type,
      coordinateSeconds.map(i => ({ time: i * 1000, value: 0 })),
      { sensorId: 'synthetic-gps' }
    ),
    Stream.fromSamples(
      DataLongitudeDegrees.type,
      coordinateSeconds.map(i => ({ time: i * 1000, value: (distanceAt(i) * 180) / (6378137 * Math.PI) })),
      { sensorId: 'synthetic-gps' }
    )
  ]);

  if (suppliedScore !== undefined) run.addStat(new DataTrainingStressScore(suppliedScore));

  ActivityUtilities.generateMissingStreamsAndStatsForActivity(run);

  return run;
}

function movement(activity: ActivityInterface) {
  return {
    type: activity.type,
    distance: activity.getDistance()?.getValue(),
    route: activity.getPositionData(),
    samples: [DataSpeed.type, DataLatitudeDegrees.type, DataLongitudeDegrees.type].map(type => {
      const stream = activity.getStream(type);

      assert.ok(stream instanceof Stream);

      return stream.getSamples();
    })
  };
}

const run = createRun();
const savedScore = run.getStat(DataTrainingStressScore.type)?.getValue();
const runBefore = run.toJSON();
const movementBefore = movement(run);
const inspection = getCalculationDiagnostics(run, { sportConsistency: true, scoring: true });
const candidate = inspection.sportConsistency?.candidates[0];
const scoreAfterInspection = run.getStat(DataTrainingStressScore.type)?.getValue();

assert.equal(savedScore, 28.7);

assert.equal(scoreAfterInspection, savedScore);

assert.deepEqual(run.toJSON(), runBefore);

assert.equal(inspection.scoring?.applied.provenance, 'calculated');

assert.equal(inspection.sportConsistency?.candidates.length, 1);

assert.ok(candidate);

assert.equal(candidate.start, 40000);

assert.equal(candidate.end, 70000);

assert.equal(candidate.classification, 'strong');

assert.equal(candidate.confirmation, 'unconfirmed');

assert.equal(candidate.distanceMeters, 480);

assert.equal(candidate.cadence.zero.durationMs, 30000);

assert.equal(candidate.cadence.positiveElsewhere.durationMs, 90000);

assert.equal(candidate.coordinates.independence, 'independent');

assert.equal(candidate.coordinates.coverageRatio, 1);

const eligibleCoverage = {
  representedDurationMs: 120000,
  activeDurationMs: 120000,
  scoringDurationSeconds: 120,
  meetsMinimum: true
};

const excludedCoverage = { ...eligibleCoverage, representedDurationMs: 90000, meetsMinimum: false };

assert.deepEqual(candidate.hypotheticalRunningPace.current, {
  score: 28.7,
  method: 'PACE',
  reason: null,
  coverage: eligibleCoverage
});

assert.deepEqual(candidate.hypotheticalRunningPace.excluded, {
  score: null,
  method: null,
  reason: 'calculation-unavailable',
  coverage: excludedCoverage
});

function confirmPaceRange(activity: ActivityInterface, approved: ConfirmedPaceExclusion) {
  if (!activity.editAndRecalculate || !activity.setConfirmedPaceExclusions) {
    throw new Error('Confirmed pace exclusions require activity editing support');
  }

  activity.editAndRecalculate(() => activity.setConfirmedPaceExclusions!([approved]));
}

const approved = { start: 40000, end: 70000 };

confirmPaceRange(run, approved);

const confirmed = getCalculationDiagnostics(run, { sportConsistency: true, scoring: true });
const after = confirmed.sportConsistency?.candidates[0];

assert.equal(confirmed.scoring?.evaluations.runningPace?.score, null);

assert.equal(confirmed.scoring?.evaluations.automatic.score, null);

assert.equal(run.getStat(DataTrainingStressScore.type), undefined);

assert.equal(after?.confirmation, 'confirmed');

assert.deepEqual(after?.hypotheticalRunningPace.current.coverage, excludedCoverage);

assert.deepEqual(run.getConfirmedPaceExclusions?.(), [approved]);

assert.equal(movementBefore.distance, 795);

assert.equal(run.getTimer()?.getValue(), 120);

assert.deepEqual(movement(run), movementBefore);

const withImportedScore = createRun(42);
const importedMovement = movement(withImportedScore);

confirmPaceRange(withImportedScore, approved);

const imported = getCalculationDiagnostics(withImportedScore, { sportConsistency: true, scoring: true });

assert.equal(withImportedScore.getStat(DataTrainingStressScore.type)?.getValue(), 42);

assert.equal(imported.scoring?.applied.method, 'IMPORTED');

assert.equal(imported.scoring?.applied.provenance, 'imported');

assert.equal(imported.scoring?.applied.score, 42);

assert.deepEqual(imported.sportConsistency?.candidates[0]?.hypotheticalRunningPace.current.coverage, excludedCoverage);

assert.deepEqual(movement(withImportedScore), importedMovement);
