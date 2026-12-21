import type { ActivityInterface } from '../../activities/activity.interface';
import { DataDistance } from '../../data/data.distance';
import { DataLatitudeDegrees } from '../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../data/data.longitude-degrees';
import { hasNativeRecording, isNativeStream } from '../../streams/stream-views';
import { CapacityFingerprint } from './capacity-fingerprint';

export type CounterMovementSource = 'counter' | 'counter-speed' | 'geographic';

export interface CounterMovementState {
  kind: CounterMovementSource;
  /** Original evidence was assessed before the retained window was changed. */
  retained?: true;
}

export interface CounterMovementAssociation extends CounterMovementState {
  inputs: { type: string; fingerprint: string }[];
  fingerprint: string;
}

const sourceTypes = [DataDistance.type, DataLatitudeDegrees.type, DataLongitudeDegrees.type];

/** Fingerprint native observations only at the serialization boundary. The
 * original counter decision is independent of timers and selected chart data. */
function sourceFingerprints(activity: ActivityInterface, generated: ReadonlySet<string>, state: CounterMovementState): CounterMovementAssociation['inputs'] {
  const inputs: CounterMovementAssociation['inputs'] = [];

  for (const type of sourceTypes) {
    const stream = activity.getAllStreams().find(item => item.type === type);

    if (!stream || generated.has(type) || !isNativeStream(stream) || !hasNativeRecording(stream)) continue;
    const hash = new CapacityFingerprint();
    const timing = stream.getNativeTimingEvidence();

    hash.add('clock', JSON.stringify([timing?.sourceId, timing?.sensorId, timing?.timestampPrecisionMs, timing?.acquisitionClock,
      timing?.activityBounds, timing?.recordingSegments, timing?.discontinuities]));
    // Complete ordinary originals are independently reassessed on admission.
    // Only an exceptional or retained verdict needs the per-observation proof.

    if (state.kind === 'geographic' || state.retained) stream.forEachSample((value, time, id, validity, origin, evidence) => {
      hash.add('sample', JSON.stringify([time, String(value), id, validity, origin, evidence?.sourceId, evidence?.sensorId, evidence?.segmentId,
        evidence?.sourceRecordId, evidence?.acquisitionPosition, evidence?.acquisitionSourceTimeMs, evidence?.timestampEdited, evidence?.precisionMs,
        evidence?.discontinuityBefore, evidence?.cropBoundary, evidence?.sourceValue, evidence?.coordinateQuality?.fix]));
    });
    inputs.push({ type, fingerprint: hash.digest('native-counter-source') });
  }

  return inputs;
}

function associationFingerprint(state: CounterMovementState, inputs: CounterMovementAssociation['inputs']): string {
  const hash = new CapacityFingerprint();

  hash.add('kind', state.kind);
  hash.add('retained', state.retained ? 1 : 0);

  for (const source of inputs) hash.add(source.type, source.fingerprint);

  return hash.digest('native-counter-association');
}

export function counterMovementAssociation(activity: ActivityInterface, state: CounterMovementState, generated: ReadonlySet<string>): CounterMovementAssociation {
  const inputs = sourceFingerprints(activity, generated, state);

  return { ...state, inputs, fingerprint: associationFingerprint(state, inputs) };
}

/** Selective native reopening can verify the retained sources without requiring
 * any excluded original columns. The decision remains bound to its fingerprint. */
export function validateCounterMovementAssociation(activity: ActivityInterface, association: CounterMovementAssociation, generated: ReadonlySet<string>, selective: boolean): CounterMovementState {
  const { kind, retained, inputs, fingerprint } = association;
  const actual = sourceFingerprints(activity, generated, association);

  if (!['counter', 'counter-speed', 'geographic'].includes(kind) || retained !== undefined && retained !== true || inputs.length > sourceTypes.length ||
    inputs.some((source, index) => !sourceTypes.includes(source.type) || inputs.slice(0, index).some(previous => previous.type === source.type) ||
      String(source.fingerprint) !== source.fingerprint || !/^native-counter-source:[0-9a-f]{16}$/.test(source.fingerprint)) || fingerprint !== associationFingerprint(association, inputs) ||
    !selective && actual.length !== inputs.length || actual.some(source => !inputs.some(original => original.type === source.type && original.fingerprint === source.fingerprint)))
    throw new RangeError('Invalid native counter movement association');

  return { kind, retained };
}
