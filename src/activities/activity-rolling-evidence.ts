import type { ActivityInterface } from './activity.interface';
import { readActivityState, ensureActivityState, type ActivityState } from './activity-calculation-state';
import { DataSpeed } from '../data/data.speed';
import type { StreamJSONInterface } from '../streams/stream';
import type { DataInterface } from '../data/data.interface';
import { DataPower } from '../data/data.power';
import { DataPowerNormalized } from '../data/data.power-normalized';
import { DataTrainingStressScore } from '../data/data.training-stress-score';
import { DataTrainingStressScoreMethod, TrainingStressScoreMethod } from '../data/data.training-stress-score-method';
import { isGeneratedStat } from '../stats/generated-stat-ownership';
import { inheritedTimerStops } from './active-recording-timeline';
import type { RecordingWindow } from '../streams/recording-transform';
import type { PowerIntervals } from '../events/utilities/power-intervals';
import { rollingTailsWithinMeasurementSupport, rollingTailWindows, type RollingTailWindow } from '../events/utilities/normalized-intervals';
import { excludeRunningPaceSupport, hasUnresolvedPaceInputs, validPaceRollingTails, runningPaceInputTypes, type RunningPaceSupport } from '../events/utilities/native-running-pace';

export type RollingMetric = 'power' | 'pace';

export interface RollingTailEvidence {
  stat: DataInterface<unknown>;
  windows?: readonly RollingTailWindow[];
  inputs?: readonly string[];
}

const rollingStatTypes = { power: DataPowerNormalized.type, pace: DataTrainingStressScore.type };

export function ownsRollingStat(activity: ActivityInterface, metric: RollingMetric): boolean {
  return isGeneratedStat(activity, rollingStatTypes[metric]) && (metric === 'power' ||
    activity.getStat(DataTrainingStressScoreMethod.type)?.getValue() === TrainingStressScoreMethod.PACE);
}

/** A rolling witness is valid only for the precise generated stat that established it. */
function readRollingEvidence(activity: ActivityInterface, metric: RollingMetric, witness?: RollingTailEvidence): RollingTailEvidence | undefined {
  return witness && activity.getStat(rollingStatTypes[metric]) === witness.stat && ownsRollingStat(activity, metric) ? witness : undefined;
}

function createRollingEvidence(activity: ActivityInterface, metric: RollingMetric, windows?: readonly RollingTailWindow[],
  inputs?: readonly string[]): RollingTailEvidence | undefined {
  const stat = activity.getStat(rollingStatTypes[metric]);

  return stat && ownsRollingStat(activity, metric) ? {
    stat, windows: windows && Object.freeze(windows.map(window => Object.freeze({ ...window }))),
    inputs: inputs && Object.freeze(inputs.slice())
  } : undefined;
}

const rollingTailFields = { power: 'powerRollingTails', pace: 'paceRollingTails' } as const;

export function currentRollingEvidence(activity: ActivityInterface, metric: RollingMetric, owner: Pick<ActivityState, 'powerRollingTails' | 'paceRollingTails'> | undefined = readActivityState(activity)): RollingTailEvidence | undefined {
  return readRollingEvidence(activity, metric, owner?.[rollingTailFields[metric]]);
}

/** Known terminal-window evidence for the current generated normalized power. */
export function currentPowerRollingTails(activity: ActivityInterface): readonly RollingTailWindow[] | undefined {
  return currentRollingEvidence(activity, 'power')?.windows;
}

/** A computed rolling result owns its actual eligible terminal windows and
 * the pace inputs supporting them. Independent replacements retire the evidence. */
export function recordRollingTails(activity: ActivityInterface, metric: RollingMetric, windows?: readonly RollingTailWindow[], inputs?: readonly string[]): void {
  const owner = ensureActivityState(activity);
  owner[rollingTailFields[metric]] = createRollingEvidence(activity, metric, windows, inputs);
}

export function missingPaceInputs(activity: ActivityInterface, inputs: readonly string[]): string[] {
  const streams = activity.getAllStreams();

  return inputs.filter(type => !streams.some(stream => stream.type === type));
}

/** Original pace inputs omitted from a selection, independent of the saved
 * Automatic method. Actual recording edits can supply or retire these inputs. */
export function omittedPaceInputs(activity: ActivityInterface): string[] {
  const owner = readActivityState(activity), rolling = currentRollingEvidence(activity, 'pace', owner);
  const inputs = runningPaceInputTypes.filter(type => owner?.paceOmittedInputs?.includes(type) || rolling?.inputs?.includes(type));

  return inputs.length ? missingPaceInputs(activity, inputs) : [];
}

export function rememberPaceOmissions(owner: Pick<ActivityState, 'paceOmittedInputs'>, types: readonly string[]): void {
  const omitted = runningPaceInputTypes.filter(type => types.includes(type));
  owner.paceOmittedInputs = omitted.length ? Object.freeze(omitted) : undefined;
}

/** Remember omitted recording identities even when a higher-priority terrain
 * layer covers them now. Later edits can expose their support again. */
export function recordPaceSelectionOmissions(activity: ActivityInterface, retained: ReadonlySet<string>, original?: readonly Pick<StreamJSONInterface, 'type' | 'role' | 'data'>[]): void {
  const previous = omittedPaceInputs(activity);

  const attached = activity.getAllStreams();

  const present = runningPaceInputTypes.filter(type => attached.some(stream => stream.type === type) ||
    original?.some(stream => stream.role === undefined && stream.type === type));

  const removed = present.filter(type => {
    if (retained.has(type)) return false;
    const source = original?.find(stream => stream.type === type && stream.role === undefined);

    return type === DataSpeed.type || !source || source.data.some(Number.isFinite);
  });

  if (!removed.length || !present.includes(DataSpeed.type) && !previous.includes(DataSpeed.type)) return;

  rememberPaceOmissions(ensureActivityState(activity), [...previous, ...removed]);
}

/** The caller decides when previously retained support has been clipped. */
export function clearRollingTails(owner: Pick<ActivityState, 'powerRollingTails' | 'paceRollingTails'>, metric: RollingMetric): void {
  owner[rollingTailFields[metric]] = undefined;
}

/** Retire witnesses whose generated statistic was replaced during generation. */
export function retireObsoleteRollingTails(activity: ActivityInterface, owner: Pick<ActivityState, 'powerRollingTails' | 'paceRollingTails'>): void {
  for (const metric of ['power', 'pace'] as const) if (owner[rollingTailFields[metric]] && !currentRollingEvidence(activity, metric, owner))
    owner[rollingTailFields[metric]] = undefined;
}

/** Full power recordings omit an empty marker; detached power and pace retain known empty evidence. */
export function rollingTailsToJSON(activity: ActivityInterface, metric: RollingMetric, windows?: readonly RollingTailWindow[]): RollingTailWindow[] | undefined {
  if (windows && (metric === 'pace' || windows.length || !activity.getAllStreams().some(stream => stream.type === DataPower.type)))
    return windows.map(window => ({ ...window }));
}

/** When original support is reproducible, require an exact ordered match.
 * Undefined support leaves a detached declaration unaltered. */
function verifiedRollingTails(metric: RollingMetric, declared?: readonly RollingTailWindow[], actual?: readonly RollingTailWindow[]): readonly RollingTailWindow[] | undefined {
  if (declared && actual && (actual.length !== declared.length || actual.some((tail, index) => {
    const expected = declared[index];

    return tail.start !== expected.start || tail.end !== expected.end || tail.scheduledEnd !== expected.scheduledEnd;
  }))) throw new RangeError(`Invalid native rolling ${metric} evidence`);

  return declared ?? actual;
}

export function verifyPowerRollingTails(declared?: readonly RollingTailWindow[], power?: PowerIntervals): readonly RollingTailWindow[] | undefined {
  if (!power) return declared;
  const inherited = inheritedTimerStops(power.timing.sourceTiming, power.bounds).sort((a, b) => a - b);

  return verifiedRollingTails('power', declared, rollingTailWindows(power.timing.intervals, inherited));
}

/** Known timer and exclusion boundaries apply even when pace recordings were omitted. */
export function verifyPaceRollingBounds(activity: ActivityInterface, declared?: readonly RollingTailWindow[],
  applied?: { active: readonly RecordingWindow[]; bounds: RecordingWindow }): void {
  if (declared?.length && !validPaceRollingTails(activity, declared, applied)) throw new RangeError('Invalid native rolling pace evidence');
}

/** Complete pace inputs establish exact tails. Partial inputs can only disprove
 * tails outside the known speed support, without guessing the missing terrain. */
export function verifyPaceRollingSupport(prepared: RunningPaceSupport | null, missing: readonly string[], declared?: readonly RollingTailWindow[]) {
  if (prepared && !hasUnresolvedPaceInputs(prepared, missing)) {
    const pace = excludeRunningPaceSupport(prepared);
    const actual = rollingTailWindows(pace.intervals, pace.inheritedStops);

    return { windows: verifiedRollingTails('pace', declared, actual), inputs: pace.inputs };
  }

  if (prepared && declared?.length && !rollingTailsWithinMeasurementSupport(declared, prepared.timing.intervals,
    inheritedTimerStops(prepared.timing.sourceTiming, prepared.bounds).sort((a, b) => a - b))) throw new RangeError('Invalid native rolling pace evidence');

  return { windows: declared };
}
