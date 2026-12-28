import { Activity } from './activity';
import { ActivityParsingOptions } from './activity-parsing-options';
import { ActivityTypes } from './activity.types';
import { hasPendingScoringDuration, trackActivityGeneration } from './activity-editing';
import { appliedCalculationTiming, hasPendingTimerSupport, pendingEventRecordingWindow, pendingAggregationSupport } from './activity-calculation-timing';
import { ensureActivityState, hasPendingRecordingChange, isGeneratedActivityStream } from './activity-calculation-state';
import { hasCalculatedState, staleCalculationState, recordRetainedEvidenceSupport } from './activity-calculation-status';
import { hasCompetingStrokeRateInputs, omittedStrokeRateInputs, currentPowerBalanceSource, omittedPowerBalanceInput } from './activity-stream-metric-semantics';
import { currentScoreAttachment, pendingPaceCalibration, pendingPacePolicy, hasPendingScoringEvaluation, hasPendingStoredScore } from './activity-calculation-scoring';
import { counterMovementSource, geographicCalculationProvenance, retainedMovementOutputs } from './activity-movement-ownership';
import { currentRollingEvidence, omittedPaceInputs } from './activity-rolling-evidence';
import { Creator } from '../creators/creator';
import { DataGradeAvg } from '../data/data.grade-avg';
import { DataPowerAvg } from '../data/data.power-avg';
import { ActivityUtilities, inspectTrainingStressScore } from '../events/utilities/activity.utilities';
import { retainHistoricalMeanEvidence } from '../events/utilities/measurement-aggregation';
import { retainHistoricalPowerEvidence } from '../events/utilities/power-aggregation';
import { addGeneratedStat } from '../stats/generated-stat-ownership';
import { sharedWeakMap } from '../streams/recording-edits';
import { Stream } from '../streams/stream';

// Observe the shared CJS/ESM association without introducing a production test hook.
const states = sharedWeakMap<Activity, { changed: Set<string>; generatedStreams: Set<string> }>('activity-calculation-state');

function leg() {
  return new Activity(new Date(0), new Date(2000), ActivityTypes.Running, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));
}

function grade() {
  return Stream.fromSamples('Grade', [{ time: 0, value: -6, evidence: { interval: { direction: 'starting', durationMs: 1000 } } }]);
}

it('keeps dormant reads and native saves empty and removes a first owner created by a failed edit', () => {
  const activity = leg();
  expect(activity.hasStaleCalculations()).toBe(false);
  expect(hasCalculatedState(activity)).toBe(false);
  expect(staleCalculationState(activity, undefined)).toBe(false);
  expect(hasCompetingStrokeRateInputs(activity)).toBe(false);
  expect(omittedStrokeRateInputs(activity)).toEqual([]);
  expect(currentPowerBalanceSource(activity)).toBeUndefined();
  expect(omittedPowerBalanceInput(activity)).toBeUndefined();
  recordRetainedEvidenceSupport(activity);
  expect(hasPendingRecordingChange(activity, 'Grade')).toBe(false);
  expect(isGeneratedActivityStream(activity, 'Speed')).toBe(false);
  expect(counterMovementSource(activity)).toBeUndefined();
  expect(geographicCalculationProvenance(activity)).toEqual({ policy: null, outputs: [] });
  expect(retainedMovementOutputs(activity).size).toBe(0);
  expect(currentRollingEvidence(activity, 'power')).toBeUndefined();
  expect(omittedPaceInputs(activity)).toEqual([]);
  expect(appliedCalculationTiming(activity)).toEqual({ activeDurationMs: null, elapsedDurationMs: null, scoringDurationMs: null });
  expect(hasPendingTimerSupport(activity)).toBe(false);
  expect(pendingEventRecordingWindow(activity)).toBeUndefined();
  expect(pendingAggregationSupport(activity)).toEqual({ clock: false, mean: false, normalized: false, heartRate: false, observations: false, points: false, priorTimer: undefined, priorBounds: undefined });
  expect(currentScoreAttachment(activity)).toBeUndefined();
  expect(pendingPaceCalibration(activity)).toBe(false);
  expect(pendingPacePolicy(activity)).toBe(false);
  expect(hasPendingScoringDuration(activity)).toBe(false);
  expect(hasPendingScoringEvaluation(activity)).toBe(false);
  expect(hasPendingStoredScore(activity)).toBe(false);
  const before = activity.toJSON();
  expect(before.recording?.calculationState).toBeUndefined();
  expect(states.has(activity)).toBe(false);

  const recording = grade();
  let transient: ReturnType<typeof states.get>;
  expect(() => activity.editAndRecalculate(() => {
    activity.addStream(recording);
    transient = states.get(activity);
    expect(transient).toBeDefined();
    throw new Error('first owner failure');
  })).toThrow('first owner failure');

  expect(states.has(activity)).toBe(false);
  expect(hasPendingRecordingChange(activity, recording.type)).toBe(false);
  expect(activity.toJSON()).toEqual(before);
  expect(states.has(activity)).toBe(false);

  const dormant = ensureActivityState(activity), changes = dormant.changed;
  expect(dormant).not.toBe(transient);
  expect(changes).not.toBe(transient?.changed);
  expect(hasCalculatedState(activity, dormant)).toBe(false);
  expect(staleCalculationState(activity, dormant)).toBe(false);
  expect(activity.toJSON()).toEqual(before);
  activity.editAndRecalculate(() => activity.addStream(recording));
  expect(states.get(activity)).toBe(dormant);
  expect(states.get(activity)?.changed).toBe(changes);
  expect(hasCalculatedState(activity, dormant)).toBe(true);
  expect(staleCalculationState(activity, dormant)).toBe(false);
  expect(activity.getStat(DataGradeAvg.type)?.getValue()).toBe(-6);
});

it('restores a held owner and its live sets through late regeneration failure and retry', () => {
  const activity = leg(), recording = grade();
  activity.addStream(recording);
  activity.recalculate();
  recording.updateSample(0, -4);
  const owner = states.get(activity)!, changes = owner.changed, generated = owner.generatedStreams;
  const previous = [...changes], previousGenerated = [...generated], before = activity.toJSON();
  expect(hasPendingRecordingChange(activity, recording.type)).toBe(true);
  const generate = ActivityUtilities.generateMissingStreamsAndStatsForActivity;
  const extra = new Stream('Temperature', [20, 20]);
  expect(generated.has(extra.type)).toBe(false);

  const failing = jest.spyOn(ActivityUtilities, 'generateMissingStreamsAndStatsForActivity').mockImplementation(value => {
    generate.call(ActivityUtilities, value);
    expect(changes.size).toBe(0);
    trackActivityGeneration(value, () => value.addStream(extra));
    expect(generated.has(extra.type)).toBe(true);
    throw new Error('after generation');
  });

  try {
    expect(() => activity.recalculate()).toThrow('after generation');
    expect(states.get(activity)).toBe(owner);
    expect(states.get(activity)?.changed).toBe(changes);
    expect(owner.generatedStreams).toBe(generated);
    expect([...changes]).toEqual(previous);
    expect([...generated]).toEqual(previousGenerated);
    expect(activity.getAllStreams()).not.toContain(extra);
    expect(activity.toJSON()).toEqual(before);
  } finally { failing.mockRestore(); }

  activity.recalculate();
  expect(states.get(activity)?.changed).toBe(changes);
  expect(changes.size).toBe(0);
  expect(hasPendingRecordingChange(activity, recording.type)).toBe(false);
  expect(activity.getStat(DataGradeAvg.type)?.getValue()).toBe(-4);
});

it.each([false, true])('deferred retention sees a recording edit after preparing proof: %s', edited => {
  const activity = leg(), recording = grade();
  activity.addStream(recording);
  addGeneratedStat(activity, new DataGradeAvg(-6));
  expect(states.has(activity)).toBe(false);
  const retain = retainHistoricalMeanEvidence(activity, new Set([recording.type]));
  expect(activity.getCalculationEvidence()).toBeUndefined();
  expect(states.has(activity)).toBe(false);

  if (edited) {
    recording.updateSample(0, -6);
    expect(hasPendingRecordingChange(activity, recording.type)).toBe(true);
    // A regenerated equal value cannot prove the previously prepared recording.
    addGeneratedStat(activity, new DataGradeAvg(-6));
  }

  retain();
  const proof = activity.getCalculationEvidence()?.aggregations?.find(item => item.family === DataGradeAvg.type);
  expect(proof?.validity).toBe(edited ? 'unavailable' : 'valid');
  expect(proof?.numerator).toBe(edited ? null : -6000);
  expect(states.has(activity)).toBe(edited);
});

it('retains a historical power mean without creating a calculation owner', () => {
  const activity = leg(), power = Stream.fromSamples('Power', [{ time: 0, value: 200, evidence: { interval: { direction: 'starting', durationMs: 1000 } } }]);
  activity.addStream(power);
  addGeneratedStat(activity, new DataPowerAvg(200));
  expect(states.has(activity)).toBe(false);

  retainHistoricalPowerEvidence(activity, new Set());
  const proof = activity.getCalculationEvidence()?.aggregations?.find(item => item.family === DataPowerAvg.type);
  expect(proof).toMatchObject({ validity: 'valid', numerator: 200000, denominator: 1000 });
  expect(states.has(activity)).toBe(false);
});

it('does not populate owner state on diagnostic inspection but preserves the ordinary score cache', () => {
  const activity = leg();
  const inspected = inspectTrainingStressScore(activity);
  expect(inspected.source).toBe('current');
  expect(states.has(activity)).toBe(false);

  const evaluation = ActivityUtilities.getTrainingStressScoreEvaluations(activity);
  expect(evaluation).toEqual(inspected.evaluations);
  expect(states.has(activity)).toBe(true);
  expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity)).toBe(evaluation);
});
