import { Activity } from './activity';
import { ActivityParsingOptions } from './activity-parsing-options';
import { ActivityTypes } from './activity.types';
import { appliedCalculationTiming, pendingRecordingChanges, trackActivityGeneration } from './activity-editing';
import { Creator } from '../creators/creator';
import { DataGradeAvg } from '../data/data.grade-avg';
import { ActivityUtilities } from '../events/utilities/activity.utilities';
import { retainHistoricalMeanEvidence } from '../events/utilities/measurement-aggregation';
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
  expect(appliedCalculationTiming(activity)).toEqual({ activeDurationMs: null, elapsedDurationMs: null, scoringDurationMs: null });
  const before = activity.toJSON();
  expect(before.recording?.calculationState).toBeUndefined();
  expect(states.has(activity)).toBe(false);

  let transient: ReadonlySet<string> | undefined;
  expect(() => activity.editAndRecalculate(() => {
    transient = pendingRecordingChanges(activity);
    expect(states.has(activity)).toBe(true);
    throw new Error('first owner failure');
  })).toThrow('first owner failure');

  expect(states.has(activity)).toBe(false);
  expect(activity.toJSON()).toEqual(before);
  const changes = pendingRecordingChanges(activity);
  expect(changes).not.toBe(transient);
  expect(activity.toJSON()).toEqual(before);
  activity.editAndRecalculate(() => activity.addStream(grade()));
  expect(pendingRecordingChanges(activity)).toBe(changes);
  expect(activity.getStat(DataGradeAvg.type)?.getValue()).toBe(-6);
});

it('restores a held owner and its live sets through late regeneration failure and retry', () => {
  const activity = leg(), recording = grade();
  activity.addStream(recording);
  activity.recalculate();
  recording.updateSample(0, -4);
  const owner = states.get(activity)!, changes = pendingRecordingChanges(activity), generated = owner.generatedStreams;
  const previous = [...changes], previousGenerated = [...generated], before = activity.toJSON();
  expect(changes.has(recording.type)).toBe(true);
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
    expect(pendingRecordingChanges(activity)).toBe(changes);
    expect(owner.generatedStreams).toBe(generated);
    expect([...changes]).toEqual(previous);
    expect([...generated]).toEqual(previousGenerated);
    expect(activity.getAllStreams()).not.toContain(extra);
    expect(activity.toJSON()).toEqual(before);
  } finally { failing.mockRestore(); }

  activity.recalculate();
  expect(pendingRecordingChanges(activity)).toBe(changes);
  expect(changes.size).toBe(0);
  expect(activity.getStat(DataGradeAvg.type)?.getValue()).toBe(-4);
});

it.each([false, true])('deferred retention sees a recording edit after preparing proof: %s', edited => {
  const activity = leg(), recording = grade();
  activity.addStream(recording);
  addGeneratedStat(activity, new DataGradeAvg(-6));
  const retain = retainHistoricalMeanEvidence(activity, new Set([recording.type]));
  expect(activity.getCalculationEvidence()).toBeUndefined();

  if (edited) {
    recording.updateSample(0, -6);
    // A regenerated equal value cannot prove the previously prepared recording.
    addGeneratedStat(activity, new DataGradeAvg(-6));
  }

  retain();
  const proof = activity.getCalculationEvidence()?.aggregations?.find(item => item.family === DataGradeAvg.type);
  expect(proof?.validity).toBe(edited ? 'unavailable' : 'valid');
  expect(proof?.numerator).toBe(edited ? null : -6000);
});
