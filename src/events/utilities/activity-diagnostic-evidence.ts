import type { NativeSample } from '../../streams/native-stream';
import type { NativeMeasurementTiming, NativeMeasurementInterval } from './native-measurement-timing';
import type { RecordingWindow } from '../../streams/recording-transform';
import { firstOverlappingSegment } from './native-measurement-support';

export function clippedIntervals(intervals: readonly NativeMeasurementInterval[], range: RecordingWindow): NativeMeasurementInterval[] {
  const result: NativeMeasurementInterval[] = [];

  for (let index = firstOverlappingSegment(intervals, range.start); index < intervals.length && intervals[index].start < range.end; index++) {
    const interval = intervals[index], start = Math.max(interval.start, range.start), end = Math.min(interval.end, range.end);

    if (end > start) result.push({ ...interval, start, end });
  }

  return result;
}

export function originalObservation(sample: NativeSample): boolean {
  return (sample.origin === 'recorded' || sample.origin === 'edited' || sample.origin === 'unknown') && !sample.evidence?.timestampEdited;
}

export function observationKey(sample: NativeSample): string {
  return sample.evidence?.sourceRecordId === undefined ? JSON.stringify(['id', sample.id]) : JSON.stringify(['record', sample.evidence.sourceId, sample.evidence.segmentId, sample.evidence.sourceRecordId]);
}

export interface MeasurementIdentity {
  source?: string;
  sensor?: string;
}

export function measurementIdentity(sample: NativeSample, timing: NativeMeasurementTiming): MeasurementIdentity {
  return { source: sample.evidence?.sourceId ?? timing.sourceTiming?.sourceId, sensor: sample.evidence?.sensorId ?? timing.sourceTiming?.sensorId };
}

/** Importer field paths and their normalized roots identify file locations.
 * An explicit sensor association can establish independence even within a file. */
function independentSourceId(source?: string): boolean {
  return !!source && !/^(fit|gpx|tcx|suunto)(?::|$)/.test(source);
}

export function independentlyIdentified(left: readonly MeasurementIdentity[], right: readonly MeasurementIdentity[]): boolean {
  const sensors = new Set(right.map(identity => identity.sensor));

  if (left.some(identity => identity.sensor && sensors.has(identity.sensor))) return false;

  if (left.every(identity => !!identity.sensor) && right.every(identity => !!identity.sensor)) return true;
  const sources = new Set(right.map(identity => identity.source));

  return right.every(identity => independentSourceId(identity.source)) &&
    left.every(identity => independentSourceId(identity.source) && !sources.has(identity.source));
}
