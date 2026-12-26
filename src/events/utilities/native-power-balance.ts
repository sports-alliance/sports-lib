import type { ActivityInterface } from '../../activities/activity.interface';
import { powerBalanceSummaryTypes } from '../../streams/stream.derivation.registry';
import { isGeneratedStat } from '../../stats/generated-stat-ownership';
import { activeRecordingSegments } from '../../activities/active-recording-timeline';
import { compatibilityGridLength, recordingTimeline } from '../../activities/activity-recording-timeline';
import type { NativeRecordingBreak, NativeSample } from '../../streams/native-stream';
import type { StreamInterface } from '../../streams/stream.interface';
import type { RecordingWindow } from '../../streams/recording-transform';
import { Stream } from '../../streams/stream';
import { calculatedMeasurementInterval } from '../../streams/recording-clock';
import { compatibilityCell, projectIntervalSupport } from '../../streams/stream-internal';
import { eligibleOriginalValue, eligibleSummaryObservation, nativeMeasurementTiming, retainedObservationDependency, visitMeasurementOverlap, type NativeMeasurementTiming } from './native-measurement-timing';
import { ordinaryDurationOwners } from './native-measurement-support';
import { measurementSource } from './native-terrain-overlap';

const eligiblePower = (value: number) => value >= 0;
const sideWatts = (power: number, balance: number) => power * (balance / 100);

/** With a supplied percentage, its generated complement depends on that
 * independent summary rather than on either original recording. */
export function hasIndependentPowerBalanceSummary(activity: ActivityInterface): boolean {
  return powerBalanceSummaryTypes.some(type => !!activity.getStat(type) && !isGeneratedStat(activity, type));
}

export function generatedPowerBalanceSummaryTypes(activity: ActivityInterface): string[] {
  return hasIndependentPowerBalanceSummary(activity) ? [] : powerBalanceSummaryTypes.filter(type => isGeneratedStat(activity, type));
}

export function powerBalanceTiming(activity: ActivityInterface, stream: StreamInterface, active: readonly RecordingWindow[], power = false) {
  return nativeMeasurementTiming(activity, measurementSource(stream), active, power ? eligiblePower : undefined, 'forward', true);
}

/** Balance percentages are an independent observation mean. A reading does
 * not acquire extra weight from the associated power or elapsed time. */
export function powerBalanceAverage(activity: ActivityInterface, stream: StreamInterface): number | undefined {
  const active = activeRecordingSegments(activity);
  const timing = powerBalanceTiming(activity, stream, active);
  const bounds = recordingTimeline(activity);
  // An explicit measurement whose anchor lies outside a crop still counts
  // once when part of its original interval survives inside the window.
  const explicit = new Set(timing.intervals.flatMap(interval => interval.sample.evidence?.interval ? [interval.sample] : []));
  let sum = 0, count = 0;

  for (const point of timing.observations) {
    if (!eligibleSummaryObservation(timing, point, bounds) && (!explicit.has(point.sample) || !eligibleOriginalValue(point.sample))) continue;
    sum += point.sample.value!;
    count++;
  }

  return count && Number.isFinite(sum) ? sum / count : undefined;
}

/** Bounds of original observations that could qualify under a changed timer.
 * These contain no omitted values or fabricated interval support. */
export function potentialBalanceBounds(activity: ActivityInterface, stream: StreamInterface): RecordingWindow | undefined {
  const bounds = recordingTimeline(activity);
  const timing = powerBalanceTiming(activity, stream, [bounds]);
  let start = Infinity, end = -Infinity;

  for (const point of timing.observations) {
    if (!eligibleSummaryObservation(timing, point, bounds)) continue;
    start = Math.min(start, point.time);
    end = Math.max(end, point.time);
  }

  for (const interval of timing.intervals) {
    if (!interval.sample.evidence?.interval || !eligibleOriginalValue(interval.sample)) continue;
    start = Math.min(start, interval.start);
    end = Math.max(end, interval.end);
  }

  return end >= start ? { start, end } : undefined;
}

/** Balance families use the first eligible recording in left-to-right order. */
export function firstBalanceReading(types: readonly string[], readAverage: (type: string) => number | undefined) {
  for (const type of types) {
    const average = readAverage(type);

    if (average !== undefined) return { type, average };
  }

  return undefined;
}

/** Exact coincident measured points can retain a compatibility value even
 * when there is no paired duration, including genuine closing observations. */
function pairedDisplayPoints(power: NativeMeasurementTiming, balance: NativeMeasurementTiming, bounds: RecordingWindow,
  starts: ReadonlySet<number>, length: number, projectionEnd: number) {
  const watts = ordinaryDurationOwners(power.observations, point => point.sample.validity);
  const fractions = ordinaryDurationOwners(balance.observations, point => point.sample.validity);
  const points: { time: number; value: number }[] = [];
  let left = 0, right = 0;

  while (left < watts.length && right < fractions.length) {
    const p = watts[left], b = fractions[right];

    if (p.time < b.time) { left++; continue; }

    if (b.time < p.time) { right++; continue; }

    left++;
    right++;
    const index = compatibilityCell(p.time, 'valid', projectionEnd);

    if (index === undefined || index >= length || starts.has(p.time) || p.sample.evidence?.interval || b.sample.evidence?.interval) continue;

    if (eligibleSummaryObservation(power, p, bounds, eligiblePower) && eligibleSummaryObservation(balance, b, bounds)) {
      const value = sideWatts(p.sample.value!, b.sample.value!);

      if (Number.isFinite(value)) points.push({ time: p.time, value });
    }
  }

  return points;
}

/** Retained terminal point changes only matter if both source recordings
 * can supply the same exact observation without duration. */
export function pairedPowerEndpointAffected(power: StreamInterface, balance: StreamInterface, active: readonly RecordingWindow[],
  bounds: RecordingWindow, points: readonly number[]): boolean {
  const endpoint = retainedObservationDependency(measurementSource(power), active, bounds, points);

  return endpoint !== undefined && retainedObservationDependency(measurementSource(balance), active, bounds, [endpoint]) !== undefined;
}

/** Both inputs establish independent native support. Only the exact common
 * pieces carry derived watts, including supported zero power or balance. */
export function powerSideStream(activity: ActivityInterface, type: string, power: NativeMeasurementTiming, balanceStream: StreamInterface,
  active = activeRecordingSegments(activity)) {
  const balance = powerBalanceTiming(activity, balanceStream, active);
  const bounds = recordingTimeline(activity), length = compatibilityGridLength(activity.startDate, activity.endDate);
  const projectionEnd = Math.max(bounds.end + 1, +activity.endDate - +activity.startDate + 1);
  const samples: NativeSample[] = [], discontinuities: NativeRecordingBreak[] = [];
  let previousEnd = -Infinity, previousPowerRun: number | undefined, previousBalanceRun: number | undefined;

  visitMeasurementOverlap(power.intervals, [balance.intervals], (watts, start, end, fraction) => {
    if (!fraction) return;
    const value = sideWatts(watts.sample.value!, fraction.sample.value!);

    if (!Number.isFinite(value)) return;

    if (start === previousEnd && (watts.run !== previousPowerRun || fraction.run !== previousBalanceRun))
      discontinuities.push({ start, end: start });

    samples.push({ id: samples.length, time: start, value, origin: 'calculated', validity: 'valid',
      evidence: { interval: calculatedMeasurementInterval({ start, end }, 'starting') } });
    previousEnd = end;
    previousPowerRun = watts.run;
    previousBalanceRun = fraction.run;
  });

  const stream = Stream.fromImportedSamples(type, samples, { activityBounds: bounds, discontinuities: discontinuities.length ? discontinuities : undefined },
    length, undefined, undefined, projectionEnd, projectIntervalSupport(samples, length, projectionEnd));

  const display = pairedDisplayPoints(power, balance, bounds, new Set(samples.map(sample => sample.time)), length, projectionEnd);

  if (display.length) stream.setClosingDisplayPoints(display);

  return stream;
}
