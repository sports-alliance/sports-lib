import type { ActivityInterface } from './activity.interface';
import type { EvidenceRecordingRevision } from './activity-calculation-evidence';
import type { RecordingWindow } from '../streams/recording-transform';
import { canonicalRecordingType } from '../streams/activity-stream-json';
import { requireJSONRecord } from '../streams/recording-json';
import { isNativeStream } from '../streams/stream-views';

export function validRange(range: RecordingWindow, clock: RecordingWindow): boolean {
  return Number.isFinite(range.start) && Number.isFinite(range.end) && range.end > range.start && range.start >= clock.start && range.end <= clock.end;
}

export function validRevision(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

export function requireRecordingRevision(activity: ActivityInterface, source: EvidenceRecordingRevision): void {
  requireJSONRecord(source);

  if (String(source.type) !== source.type || !source.type.length || !validRevision(source.revision)) throw new RangeError('Invalid calculation recording association');
  const type = canonicalRecordingType(source.type);
  const streams = activity.getAllStreams().filter(value => canonicalRecordingType(value.type) === type);

  if (streams.length > 1) throw new RangeError('Ambiguous calculation recording association');
  const stream = streams[0];

  if (stream && (!isNativeStream(stream) || stream.getRecordingRevision() !== source.revision)) throw new RangeError('Stale calculation recording association');
}
