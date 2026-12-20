import type { ActivityInterface } from '../../../activities/activity.interface';
import type { StreamInterface } from '../../../streams/stream.interface';
import { currentEdit, journalWeakMap, sharedWeakMap } from '../../../streams/recording-edits';
import { DataHeartRate } from '../../../data/data.heart-rate';
import { recordedGrid, displayGrid, isNativeStream, hasNativeRecording } from '../../../streams/stream-views';

interface Coverage {
  stream: StreamInterface;
  revision?: number;
  first: number;
  last: number;
  invalid: Set<number>;
}
// Display backfill remains compatible, but must not extend observed HR coverage.
// Interior smart-recording gaps keep their existing fill policy; explicit invalid
// readings still break integration even if display filling replaces them.

const coverage = sharedWeakMap<ActivityInterface, Coverage>('heart-rate-coverage');

export function snapshotHeartRateCoverage(activity: ActivityInterface): void {
  journalWeakMap(coverage, activity);
  const entry = coverage.get(activity);

  if (entry) currentEdit()?.capture(entry);
}

export function captureHeartRateCoverageBeforeFill(activity: ActivityInterface): void {
  if (!activity.hasStreamData(DataHeartRate.type)) return;
  const stream = activity.getStream(DataHeartRate.type), data = recordedGrid(stream);
  const prior = coverage.get(activity);

  const revision = isNativeStream(stream) ? stream.getRecordingRevision() : undefined;

  if (revision !== undefined && prior?.stream === stream && prior.revision === revision) return;
  let first = Infinity, last = -1;
  const invalid = new Set<number>();
  data.forEach((value, index) => {
    if (typeof value !== 'number') return;
    first = Math.min(first, index); last = index;
    if (!Number.isFinite(value) || value <= 0) invalid.add(index);
  });

  if (isNativeStream(stream) && hasNativeRecording(stream)) {
    const tcxEnd = stream.getNativeTimingEvidence()?.sourceId?.startsWith('tcx:') ? +activity.endDate - +activity.startDate + 1 : undefined;
    stream.forEachSample((value, time, _id, validity) => {
      if (tcxEnd !== undefined && (time < 0 || time >= tcxEnd)) return;
      const index = Math.round(time / 1000);

      if (validity === 'invalid' && index >= 0) invalid.add(index);

      if (validity === 'valid' && Number.isFinite(value)) {
        first = Math.min(first, index); last = Math.max(last, index);
      }
    });
  }

  coverage.set(activity, { stream, revision, first, last, invalid });
}

export function retainHeartRateCoverageAfterFill(activity: ActivityInterface): void {
  const entry = coverage.get(activity);
  if (entry && activity.hasStreamData(DataHeartRate.type) && activity.getStream(DataHeartRate.type) === entry.stream) {
    entry.revision = isNativeStream(entry.stream) ? entry.stream.getRecordingRevision() : undefined;
  }
}

export function getHeartRateSamplesWithCoverage(activity: ActivityInterface): Array<{ duration: number; value: number }> {
  if (!activity.hasStreamData(DataHeartRate.type)) return [];
  const stream = activity.getStream(DataHeartRate.type), data = displayGrid(stream);
  const candidate = coverage.get(activity);
  const revision = isNativeStream(stream) ? stream.getRecordingRevision() : undefined;

  if (revision === undefined || candidate?.stream !== stream || candidate.revision !== revision) captureHeartRateCoverageBeforeFill(activity);

  const bounds = coverage.get(activity);

  return data.flatMap((value, duration) => {
    if (bounds && (duration < bounds.first || duration > bounds.last)) return [];

    if (bounds?.invalid.has(duration)) return [{ duration, value: NaN }];

    return value == null ? [] : [{ duration, value }];
  });
}
