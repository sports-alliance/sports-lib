import type { ActivityInterface } from '../../activities/activity.interface';
import { activeRecordingSegments, inheritedTimerStops } from '../../activities/active-recording-timeline';
import { recordingTimeline } from '../../activities/activity-recording-timeline';
import { DataGrade } from '../../data/data.grade';
import { DataGradeSmooth } from '../../data/data.grade-smooth';
import { DataSpeed } from '../../data/data.speed';
import { DataVerticalSpeed } from '../../data/data.vertical-speed';
import type { NativeMeasurementInterval, NativeMeasurementTiming } from './native-measurement-timing';
import { terrainMeasurementTiming, visitTerrainOverlap } from './native-terrain-overlap';

interface RunningPaceInterval extends NativeMeasurementInterval {
  /** Rise divided by horizontal distance, before the running-cost clamp. */
  grade: number;
}

/** Resolve actual grade support on the horizontal-speed clock. A subdivision
 * retains the speed observation's identity and period for rolling eligibility. */
export function runningPaceSupport(activity: ActivityInterface, speedTiming?: NativeMeasurementTiming) {
  const streams = activity.getAllStreams(), speed = streams.find(stream => stream.type === DataSpeed.type);

  if (!speed) return null;
  const active = activeRecordingSegments(activity), bounds = recordingTimeline(activity);
  const timing = speedTiming ?? terrainMeasurementTiming(activity, speed, active);
  const types = [DataGradeSmooth.type, DataGrade.type, DataVerticalSpeed.type];

  const layers = types.map(type => {
    const stream = streams.find(candidate => candidate.type === type);

    return stream ? terrainMeasurementTiming(activity, stream, active) : undefined;
  });

  const allowFlat = activity.parseOptions?.tss?.enableHeuristicFallbacks ?? true;
  const intervals: RunningPaceInterval[] = [], usedLayers = new Set<number>();
  let previous: NativeMeasurementInterval | undefined, previousSpeedRun: number | undefined;
  let previousLayer: number | undefined, previousTerrainRun: number | undefined, run = -1;

  visitTerrainOverlap(timing.intervals, layers.map(layer => layer?.intervals ?? []), (rate, start, end, terrain, layer) => {
    const speedValue = rate.sample.value!;
    const grade = speedValue === 0 ? 0 : terrain ? terrain.sample.value! / (layer === 2 ? speedValue : 100) : allowFlat ? 0 : undefined;

    if (grade === undefined) return;

    if (!previous || previous.end !== start || previousSpeedRun !== rate.run ||
      layer !== undefined && previousLayer === layer && previousTerrainRun !== terrain?.run) run++;
    const interval = { ...rate, start, end, run, grade };
    intervals.push(interval);
    previous = interval;
    previousSpeedRun = rate.run;
    previousLayer = layer;
    previousTerrainRun = terrain?.run;

    if (layer !== undefined) usedLayers.add(layer);
  });

  const inherited = new Set(inheritedTimerStops(timing.sourceTiming, bounds));

  for (const layer of usedLayers) for (const time of inheritedTimerStops(layers[layer]?.sourceTiming, bounds)) inherited.add(time);

  return { timing, intervals, inheritedStops: [...inherited] };
}
