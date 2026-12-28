import type { ActivityInterface } from '../../../activities/activity.interface';
import type { StreamInterface } from '../../../streams/stream.interface';
import { currentEdit, journalWeakMap, sharedWeakMap } from '../../../streams/recording-edits';
import { getHeartRateSamplesWithoutPauses } from './hr-tss-samples';
import { nativeHeartRateStream } from '../native-heart-rate';
import { DataHeartRate } from '../../../data/data.heart-rate';
import { recordedGrid, displayGrid, isNativeStream } from '../../../streams/stream-views';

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

function resolveHeartRateCoverage(activity: ActivityInterface, stream: StreamInterface, inspect: boolean): Coverage | undefined {
  if (nativeHeartRateStream(activity)) {
    if (!inspect) coverage.delete(activity);

    return;
  }

  const data = recordedGrid(stream, false, inspect), prior = coverage.get(activity);
  const revision = isNativeStream(stream) ? stream.getRecordingRevision() : undefined;

  if (revision !== undefined && prior?.stream === stream && prior.revision === revision) return prior;
  let first = Infinity, last = -1;
  const invalid = new Set<number>();
  data.forEach((value, index) => {
    if (typeof value !== 'number') return;
    first = Math.min(first, index); last = index;
    if (!Number.isFinite(value) || value <= 0) invalid.add(index);
  });

  const result = { stream, revision, first, last, invalid };

  if (!inspect) coverage.set(activity, result);

  return result;
}

export function captureHeartRateCoverageBeforeFill(activity: ActivityInterface): void {
  if (activity.hasStreamData(DataHeartRate.type)) resolveHeartRateCoverage(activity, activity.getStream(DataHeartRate.type), false);
}

export function retainHeartRateCoverageAfterFill(activity: ActivityInterface): void {
  const entry = coverage.get(activity);
  if (entry && activity.hasStreamData(DataHeartRate.type) && activity.getStream(DataHeartRate.type) === entry.stream) {
    entry.revision = isNativeStream(entry.stream) ? entry.stream.getRecordingRevision() : undefined;
  }
}

export function getLegacyHeartRateSamplesWithCoverage(activity: ActivityInterface, inspect = false): Array<{ duration: number; value: number }> {
  const stream = inspect ? activity.getAllStreams().find(item => item.type === DataHeartRate.type) :
    activity.hasStreamData(DataHeartRate.type) ? activity.getStream(DataHeartRate.type) : undefined;

  if (!stream) return [];
  const data = displayGrid(stream), candidate = coverage.get(activity);
  const revision = isNativeStream(stream) ? stream.getRecordingRevision() : undefined;
  let bounds = candidate;

  if (revision === undefined || candidate?.stream !== stream || candidate.revision !== revision) {
    if (inspect) bounds = resolveHeartRateCoverage(activity, stream, true);
    else {
      captureHeartRateCoverageBeforeFill(activity);
      bounds = coverage.get(activity);
    }
  }

  return data.flatMap((value, duration) => {
    if (bounds && (duration < bounds.first || duration > bounds.last)) return [];

    if (bounds?.invalid.has(duration)) return [{ duration, value: NaN }];

    return value == null ? [] : [{ duration, value }];
  });
}

/** Historical grids can retain original occupancy and bounded previous-value
 * fill, but a display value from a paused reading must never seed that fill. */
export function legacyHeartRateScoringSamples(activity: ActivityInterface, inspect = false): Array<{ duration: number; hr: number }> {
  const observations = getLegacyHeartRateSamplesWithCoverage(activity, inspect);

  if (!observations.length) return [];
  const stream = activity.getStream(DataHeartRate.type);

  const raw = recordedGrid(stream, false, inspect);

  const eligible = getHeartRateSamplesWithoutPauses(observations.map(sample => ({ ...sample,
    original: raw[sample.duration] != null || !Number.isFinite(sample.value), value: !Number.isFinite(sample.value) ? sample.value : raw[sample.duration] ?? sample.value
  })), activity.getAllEvents());

  const samples: Array<{ duration: number; hr: number }> = [];
  let previous: typeof samples[number] | undefined, omitted: number | undefined;

  for (const point of eligible) {
    if (!point.original) {
      if (previous) omitted = point.duration;

      continue;
    }

    if (!Number.isFinite(point.value) || point.value <= 0) {
      samples.push({ duration: point.duration, hr: NaN });
      previous = undefined;
    } else {
      if (previous && omitted !== undefined && omitted > previous.duration) samples.push({ duration: omitted, hr: previous.hr });
      previous = { duration: point.duration, hr: point.value };
      samples.push(previous);
    }

    omitted = undefined;
  }

  return samples;
}
