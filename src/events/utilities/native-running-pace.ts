import type { StreamInterface } from '../../streams/stream.interface';
import type { ActivityInterface } from '../../activities/activity.interface';
import { activeRecordingSegments, inheritedTimerStops } from '../../activities/active-recording-timeline';
import { recordingTimeline } from '../../activities/activity-recording-timeline';
import { DataGrade } from '../../data/data.grade';
import { DataGradeSmooth } from '../../data/data.grade-smooth';
import { DataSpeed } from '../../data/data.speed';
import { DataVerticalSpeed } from '../../data/data.vertical-speed';
import type { NativeMeasurementInterval, NativeMeasurementTiming } from './native-measurement-timing';
import { terrainMeasurementTiming, visitTerrainOverlap } from './native-terrain-overlap';

const terrainTypes = [DataGradeSmooth.type, DataGrade.type, DataVerticalSpeed.type];
export const runningPaceInputTypes = [DataSpeed.type, ...terrainTypes];

interface RunningPaceInterval extends NativeMeasurementInterval {
  /** Rise divided by horizontal distance, before the running-cost clamp. */
  grade: number;
}

/** Resolve actual grade support on the horizontal-speed clock. A subdivision
 * retains the speed observation's identity and period for rolling eligibility. */
export function runningPaceSupport(activity: ActivityInterface, speedTiming?: NativeMeasurementTiming, streams: readonly StreamInterface[] = activity.getAllStreams(),
  allowFlat = activity.parseOptions?.tss?.enableHeuristicFallbacks ?? true) {
  const speed = streams.find(stream => stream.type === DataSpeed.type);

  if (!speed) return null;
  const active = activeRecordingSegments(activity), bounds = recordingTimeline(activity);
  const timing = speedTiming ?? terrainMeasurementTiming(activity, speed, active);

  const layers = terrainTypes.map(type => {
    const stream = streams.find(candidate => candidate.type === type);

    return stream ? terrainMeasurementTiming(activity, stream, active) : undefined;
  });

  const intervals: RunningPaceInterval[] = [], usedLayers = new Set<number>();
  let previous: NativeMeasurementInterval | undefined, previousSpeedRun: number | undefined;
  let previousLayer: number | undefined, previousTerrainRun: number | undefined, run = -1;

  visitTerrainOverlap(timing.intervals, layers.map(layer => layer?.intervals ?? []), (rate, start, end, terrain, layer) => {
    const speedValue = rate.sample.value!;
    const usedLayer = speedValue === 0 ? undefined : layer;
    const grade = speedValue === 0 ? 0 : terrain ? terrain.sample.value! / (layer !== undefined && terrainTypes[layer] === DataVerticalSpeed.type ? speedValue : 100) : allowFlat ? 0 : undefined;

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

  return { timing, intervals, inputs, inheritedStops: [...inherited].sort((a, b) => a - b) };
}
