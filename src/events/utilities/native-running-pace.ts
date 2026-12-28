import type { StreamInterface } from '../../streams/stream.interface';
import type { ActivityInterface } from '../../activities/activity.interface';
import { confirmedPaceExclusions } from '../../activities/activity-calculation-evidence';
import type { RecordingWindow } from '../../streams/recording-transform';
import { activeRecordingSegments, inheritedTimerStops } from '../../activities/active-recording-timeline';
import { recordingTimeline } from '../../activities/activity-recording-timeline';
import { DataGrade } from '../../data/data.grade';
import { DataGradeSmooth } from '../../data/data.grade-smooth';
import { DataSpeed } from '../../data/data.speed';
import { DataVerticalSpeed } from '../../data/data.vertical-speed';
import { visitMeasurementOverlap, type NativeMeasurementInterval, type NativeMeasurementTiming } from './native-measurement-timing';
import { streamMeasurementTiming } from './native-terrain-overlap';
import { clipMeasurementWindow, mergeRecordingWindows, rangesWithinRecordingSupport } from './native-measurement-support';
import { unblockedRollingTails, type RollingTailWindow } from './normalized-intervals';

const terrainTypes = [DataGradeSmooth.type, DataGrade.type, DataVerticalSpeed.type];
export const runningPaceInputTypes = [DataSpeed.type, ...terrainTypes];

interface RunningPaceInterval extends NativeMeasurementInterval {
  /** Rise divided by horizontal distance, before the running-cost clamp. */
  grade: number;
}

export interface RunningPaceSupport {
  timing: NativeMeasurementTiming;
  intervals: RunningPaceInterval[];
  inputs: string[];
  eligible: boolean;
  unpairedPositiveSpeed: boolean;
  inheritedStops: number[];
  bounds: RecordingWindow;
  confirmed: readonly RecordingWindow[];
}

/** The calculation-only complement of excluded time. Clip already resolved
 * intervals so exclusions cannot change acquisition timing or sample ownership. */
function includedWindows(bounds: RecordingWindow, exclusions: readonly RecordingWindow[]): RecordingWindow[] {
  const included: RecordingWindow[] = [];
  let start = bounds.start;

  for (const range of exclusions) {
    const end = Math.min(range.start, bounds.end);

    if (end > start) included.push({ start, end });
    start = Math.max(start, range.end);
  }

  if (bounds.end > start) included.push({ start, end: bounds.end });

  return included;
}

/** Use only the admitted portion of confirmed instructions on the selected clock. */
export function paceExclusionsWithin(activity: ActivityInterface, bounds: RecordingWindow): RecordingWindow[] {
  return confirmedPaceExclusions(activity).flatMap(range => clipMeasurementWindow(range, [bounds]));
}

/** Even a detached rolling-tail witness cannot cross known inactive time or
 * a confirmed exclusion, including an exclusion that blocks its shifted end. */
export function validPaceRollingTails(activity: ActivityInterface, tails: readonly RollingTailWindow[],
  applied?: { active: readonly RecordingWindow[]; bounds: RecordingWindow }): boolean {
  const active = applied?.active ?? activeRecordingSegments(activity);

  if (!rangesWithinRecordingSupport(tails, active)) return false;
  const bounds = applied?.bounds ?? recordingTimeline(activity);
  const exclusions = paceExclusionsWithin(activity, bounds);

  return !exclusions.length || rangesWithinRecordingSupport(tails, includedWindows(bounds, exclusions)) &&
    unblockedRollingTails(tails, exclusions.map(range => range.start)).length === tails.length;
}

/** Resolve actual grade support on the horizontal-speed clock. A subdivision
 * retains the speed observation's identity and period for rolling eligibility. */
export function prepareRunningPaceSupport(activity: ActivityInterface, speedTiming?: NativeMeasurementTiming, options?: {
  streams?: readonly StreamInterface[];
  allowFlat?: boolean;
  applied?: { active: readonly RecordingWindow[]; bounds: RecordingWindow };
  readOnly?: boolean;
}): RunningPaceSupport | null {
  const streams = options?.streams ?? activity.getAllStreams();
  const allowFlat = options?.allowFlat ?? activity.parseOptions?.tss?.enableHeuristicFallbacks ?? true;
  const applied = options?.applied;
  const speed = streams.find(stream => stream.type === DataSpeed.type);

  if (!speed) return null;
  const active = applied?.active ?? activeRecordingSegments(activity), bounds = applied?.bounds ?? recordingTimeline(activity);
  const inspection = options?.readOnly ? { readOnly: true } : undefined;
  const timing = speedTiming ?? streamMeasurementTiming(activity, speed, active, 'forward', inspection);

  const layers = terrainTypes.map(type => {
    const stream = streams.find(candidate => candidate.type === type);

    return stream ? streamMeasurementTiming(activity, stream, active, 'forward', inspection) : undefined;
  });

  const intervals: RunningPaceInterval[] = [], usedLayers = new Set<number>();
  let previous: NativeMeasurementInterval | undefined, previousSpeedRun: number | undefined;
  let previousLayer: number | undefined, previousTerrainRun: number | undefined, run = -1;
  let unpairedPositiveSpeed = false;

  visitMeasurementOverlap(timing.intervals, layers.map(layer => layer?.intervals ?? []), (rate, start, end, terrain, layer) => {
    const speedValue = rate.sample.value!;
    const usedLayer = speedValue === 0 ? undefined : layer;
    const grade = speedValue === 0 ? 0 : terrain ? terrain.sample.value! / (layer !== undefined && terrainTypes[layer] === DataVerticalSpeed.type ? speedValue : 100) : allowFlat ? 0 : undefined;

    if (speedValue > 0 && usedLayer === undefined) unpairedPositiveSpeed = true;

    if (grade === undefined) return;

    if (!previous || previous.end !== start || previousSpeedRun !== rate.run ||
      usedLayer !== undefined && previousLayer === usedLayer && previousTerrainRun !== terrain?.run) run++;
    const interval = { ...rate, start, end, run, grade };
    intervals.push(interval);
    previous = interval;
    previousSpeedRun = rate.run;
    previousLayer = usedLayer;
    previousTerrainRun = usedLayer === undefined ? undefined : terrain?.run;

    if (usedLayer !== undefined) usedLayers.add(usedLayer);
  });

  const inherited = new Set(inheritedTimerStops(timing.sourceTiming, bounds));

  for (const layer of usedLayers) for (const time of inheritedTimerStops(layers[layer]?.sourceTiming, bounds)) inherited.add(time);

  const inputs = [DataSpeed.type, ...terrainTypes.filter((_, layer) => usedLayers.has(layer))];

  return { timing, intervals, inputs, eligible: intervals.length > 0, unpairedPositiveSpeed, inheritedStops: [...inherited].sort((a, b) => a - b),
    bounds, confirmed: paceExclusionsWithin(activity, bounds) };
}

/** An omitted terrain layer can still contribute wherever positive speed is
 * not entirely covered by the available higher-priority layers. */
export function hasUnresolvedPaceInputs(support: RunningPaceSupport | null, omitted: readonly string[]): boolean {
  if (!omitted.length) return false;

  if (!support || omitted.includes(DataSpeed.type)) return true;
  const priority = terrainTypes.findIndex(type => omitted.includes(type));

  return priority >= 0 && (support.unpairedPositiveSpeed || terrainTypes.slice(priority).some(type => support.inputs.includes(type)));
}

/** Apply exclusions to resolved support. Each alternative retains the exact
 * same original observation identities, values and full-duration denominator. */
export function excludeRunningPaceSupport(support: RunningPaceSupport, additionalExclusions: readonly RecordingWindow[] = []) {
  const { bounds, confirmed, intervals } = support;
  const exclusions = additionalExclusions.length ? mergeRecordingWindows([...confirmed, ...additionalExclusions.flatMap(range => clipMeasurementWindow(range, [bounds]))]) : confirmed;

  if (!exclusions.length) return support;
  const included = includedWindows(bounds, exclusions);

  // An intentional exclusion is a fixed rolling boundary, including the
  // final-window shortfall rule. Each gap restarts the one-second cadence.
  const inheritedStops = [...new Set([...support.inheritedStops, ...exclusions.map(range => range.start)])].sort((a, b) => a - b);

  return { ...support, intervals: intervals.flatMap(interval => clipMeasurementWindow(interval, included).map(window => ({ ...interval, ...window }))), inheritedStops };
}

export function runningPaceSupport(activity: ActivityInterface, speedTiming?: NativeMeasurementTiming, streams?: readonly StreamInterface[],
  allowFlat?: boolean, additionalExclusions: readonly RecordingWindow[] = []) {
  const support = prepareRunningPaceSupport(activity, speedTiming, { streams, allowFlat });

  return support ? excludeRunningPaceSupport(support, additionalExclusions) : null;
}
