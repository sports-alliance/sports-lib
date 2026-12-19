import type { ActivityInterface } from '../../../activities/activity.interface';
import type { StreamInterface } from '../../../streams/stream.interface';
import { DataHeartRate } from '../../../data/data.heart-rate';
import { Stream } from '../../../streams/stream';
import { recordedGrid, displayGrid } from '../../../streams/stream-views';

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
const coverage = new WeakMap<ActivityInterface, Coverage>();

export function captureHeartRateCoverageBeforeFill(activity: ActivityInterface): void {
  if (!activity.hasStreamData(DataHeartRate.type)) return;
  const stream = activity.getStream(DataHeartRate.type), data = recordedGrid(stream);
  const prior = coverage.get(activity);

  const revision = stream instanceof Stream ? stream.getRecordingRevision() : undefined;

  if (revision !== undefined && prior?.stream === stream && prior.revision === revision) return;
  let first = Infinity, last = -1;
  const invalid = new Set<number>();
  data.forEach((value, index) => {
    if (typeof value !== 'number') return;
    first = Math.min(first, index); last = index;
    if (!Number.isFinite(value) || value <= 0) invalid.add(index);
  });

  if (stream instanceof Stream && stream.hasNativeObservations()) {
    stream.forEachSample((_value, time, _id, validity) => {
      const index = Math.round(time / 1000);

      if (validity === 'invalid' && index >= 0 && data[index] == null) invalid.add(index);
    });
  }

  coverage.set(activity, { stream, revision, first, last, invalid });
}

export function retainHeartRateCoverageAfterFill(activity: ActivityInterface): void {
  const entry = coverage.get(activity);
  if (entry && activity.hasStreamData(DataHeartRate.type) && activity.getStream(DataHeartRate.type) === entry.stream) {
    entry.revision = entry.stream instanceof Stream ? entry.stream.getRecordingRevision() : undefined;
  }
}

export function getHeartRateSamplesWithCoverage(activity: ActivityInterface): Array<{ duration: number; value: number }> {
  if (!activity.hasStreamData(DataHeartRate.type)) return [];
  const stream = activity.getStream(DataHeartRate.type), data = displayGrid(stream);
  const candidate = coverage.get(activity);
  const bounds = candidate?.stream === stream && candidate.revision === (stream instanceof Stream ? stream.getRecordingRevision() : undefined) ? candidate : undefined;

  return data.flatMap((value, duration) => {
    if (typeof value !== 'number' || bounds && (duration < bounds.first || duration > bounds.last)) return [];
    return [{ duration, value: bounds?.invalid.has(duration) ? NaN : value }];
  });
}
