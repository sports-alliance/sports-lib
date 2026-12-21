import type { StreamJSONInterface } from '../../streams/stream';
import type { StreamRecordingJSON } from '../../streams/recording-json';
import { DataDistance } from '../../data/data.distance';
import { DataLatitudeDegrees } from '../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../data/data.longitude-degrees';
import { DataGNSSDistance } from '../../data/data.gnss-distance';
import { DataSpeed } from '../../data/data.speed';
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

const sourceTypes = [DataDistance.type, DataLatitudeDegrees.type, DataLongitudeDegrees.type, DataGNSSDistance.type, DataSpeed.type];

/** Use the original encoded columns, excluding display projections. Sort object
 * fields so equivalent metadata survives serializers with different key order. */
function compactMetadata(recording: StreamRecordingJSON): string {
  const observations = recording.observations;

  return JSON.stringify([observations?.sampling, observations?.origin, observations?.overrides, recording.nonFinite, recording.holes, recording.timing],
    (_key, item) => Object.prototype.toString.call(item) === '[object Object]' ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
}

function sourceFingerprints(streams: readonly StreamJSONInterface[], generated: ReadonlySet<string>, state: CounterMovementState): CounterMovementAssociation['inputs'] {
  const inputs: CounterMovementAssociation['inputs'] = [];

  for (const type of sourceTypes) {
    const stream = streams.find(item => item.type === type && item.role === undefined);
    const recording = stream?.recording;
    const fallback = type === DataSpeed.type || type === DataGNSSDistance.type;

    if (!stream || recording?.kind !== 'observations' || fallback !== generated.has(type)) continue;

    if (fallback && state.kind !== 'geographic' && (state.kind !== 'counter-speed' || type !== DataSpeed.type)) continue;
    const hash = new CapacityFingerprint();
    const observations = recording.observations;

    hash.add('values', JSON.stringify(stream.data));
    hash.add('timestamps', JSON.stringify(observations?.timestamps));
    hash.add('metadata', compactMetadata(recording));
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

export function counterMovementAssociation(streams: readonly StreamJSONInterface[], state: CounterMovementState, generated: ReadonlySet<string>): CounterMovementAssociation {
  const inputs = sourceFingerprints(streams, generated, state);

  return { ...state, inputs, fingerprint: associationFingerprint(state, inputs) };
}

/** Validate the wire columns before discarded channels can affect the decision.
 * Selectively saved recordings bind only their retained independent and generated inputs. */
export function validateCounterMovementAssociation(streams: readonly StreamJSONInterface[], association: CounterMovementAssociation, generated: ReadonlySet<string>): CounterMovementState {
  const { kind, retained, inputs, fingerprint } = association;
  const actual = sourceFingerprints(streams, generated, association);

  if (!['counter', 'counter-speed', 'geographic'].includes(kind) || retained !== undefined && retained !== true || inputs.length > sourceTypes.length ||
    inputs.some((source, index) => !sourceTypes.includes(source.type) || inputs.slice(0, index).some(previous => previous.type === source.type) ||
      String(source.fingerprint) !== source.fingerprint || !/^native-counter-source:[0-9a-f]{16}$/.test(source.fingerprint)) || fingerprint !== associationFingerprint(association, inputs) ||
    actual.length !== inputs.length || actual.some(source => !inputs.some(original => original.type === source.type && original.fingerprint === source.fingerprint)))
    throw new RangeError('Invalid native counter movement association');

  return { kind, retained };
}
