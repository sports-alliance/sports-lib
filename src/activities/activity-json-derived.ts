import type { ActivityInterface } from './activity.interface';
import type { StreamInterface } from '../streams/stream.interface';
import { isUnitConversion, matchingUnitConversions, replayUnitConversions, replayUnitFromParent, sameUnitRecordingProjection, unitConversionParent, type UnitConversionAssociation } from '../events/utilities/activity-unit-streams';
import { Stream, type StreamJSONInterface } from '../streams/stream';
import { streamUnitConversionParent } from '../streams/recording-edits';
import { isInternalStream, hasNativeRecording } from '../streams/stream-views';
import { isGeneratedActivityStream } from './activity-editing';
import { requireJSONArray, requireJSONIndex, requireJSONRecord } from '../streams/recording-json';

/** An omitted deterministic unit or pace conversion, retaining its original stream position. */
export interface RebuildableStreamJSON { type: string; index: number }

interface ActivityUnitReconstruction { rebuild: RebuildableStreamJSON[]; parents: UnitConversionAssociation[] }

/** Only omit library-owned conversions when the existing generator proves exact replay from retained sources. */
export function activityUnitReconstruction(activity: ActivityInterface, streams: readonly StreamInterface[]): ActivityUnitReconstruction {
  const filtered = streams.some(stream => stream.hasFilter());
  const generated = streams.filter(stream => isGeneratedActivityStream(activity, stream.type) && isUnitConversion(stream.type));

  const candidates = filtered ? [] : generated.filter(stream => isInternalStream(stream) && !hasNativeRecording(stream) &&
    stream.getRecordingRevision() === 0 && !stream.getUnfilteredIntervalSupport() && !stream.hasBoundaryDisplay());

  const rebuilt = matchingUnitConversions(streams, activity.type, candidates);
  const parents: UnitConversionAssociation[] = [];

  for (const stream of generated) {
    const parent = rebuilt.get(stream.type) ?? unitConversionParent(stream);

    if (!parent) continue;
    const source = streams.find(item => item.type === parent);

    if (rebuilt.has(stream.type) || !source || filtered) parents.push({ type: stream.type, parent });
    else {
      const converted = replayUnitFromParent(streams, stream.type, parent);

      if (converted && sameUnitRecordingProjection(stream, converted)) parents.push({ type: stream.type, parent });
    }
  }

  return { rebuild: streams.flatMap((stream, index) => rebuilt.has(stream.type) ? [{ type: stream.type, index }] : []), parents };
}

/** Validate the declared recording membership before allocating generated streams. */
export function nativeReconstructionOrder(types: readonly string[], instructions: readonly RebuildableStreamJSON[], generatedTypes: readonly string[], associations: readonly UnitConversionAssociation[] = []): string[] {
  requireJSONArray(instructions, 1024);
  const length = types.length + instructions.length, names = new Set(types), generated = new Set(generatedTypes);
  const order: string[] = Array(length);

  for (const instruction of instructions) {
    requireJSONRecord(instruction);
    requireJSONIndex(instruction.index, length);

    if (!isUnitConversion(instruction.type) || !generated.has(instruction.type) || names.has(instruction.type) || order[instruction.index]) throw new RangeError('Invalid native stream reconstruction instruction');
    names.add(instruction.type);
    order[instruction.index] = instruction.type;
  }

  for (const { type, parent } of associations) {
    if (!names.has(type) || instructions.some(instruction => instruction.type === type) && !names.has(parent)) throw new RangeError('Invalid native unit conversion parent');
  }

  let originalIndex = 0;

  for (let index = 0; index < length; index++) if (!order[index]) order[index] = types[originalIndex++];

  return order;
}

/** Return the selected declared members in original order without generating unrelated conversions. */
export function restoreRebuildableStreams(activity: ActivityInterface, order: readonly string[], requestedTypes?: ReadonlySet<string>, associations: readonly UnitConversionAssociation[] = [], original?: readonly StreamJSONInterface[]): StreamInterface[] {
  const existing = activity.getAllStreams(), byType = new Map(existing.map(stream => [stream.type, stream]));
  const needed = new Set(associations.flatMap(({ type, parent }) => (!requestedTypes || requestedTypes.has(type)) && !byType.has(type) ? [parent] : []));

  for (const parent of needed) if (!byType.has(parent)) {
    const raw = original?.find(stream => stream.type === parent && stream.role === undefined);

    if (raw) byType.set(parent, Stream.fromNativeJSON(raw));
  }

  const requested = order.filter(type => !requestedTypes || requestedTypes.has(type) || byType.has(type) || needed.has(type));
  const missing = requested.filter(type => !byType.has(type));
  const generated = replayUnitConversions([...byType.values()], activity.type, missing, associations);

  for (const [type, stream] of generated) byType.set(type, stream);

  return requested.map(type => {
    const stream = byType.get(type);

    if (!stream) throw new RangeError('Unavailable native stream reconstruction input');

    return stream;
  });
}


/** A declaration survives selection, but an available recording must agree
 * with the registered parent. Detached results do not acquire a new source. */
export function restoreUnitConversionParents(activity: ActivityInterface, associations: readonly UnitConversionAssociation[], original: readonly StreamJSONInterface[]): void {
  for (const { type, parent } of associations) {
    const retained = activity.getAllStreams().find(stream => stream.type === type);
    const rawUnit = original.find(stream => stream.type === type && stream.role === undefined);
    const rawParent = original.find(stream => stream.type === parent && stream.role === undefined);
    const unit = retained ?? (rawUnit && Stream.fromNativeJSON(rawUnit));
    const input = activity.getAllStreams().find(stream => stream.type === parent) ?? (rawParent && Stream.fromNativeJSON(rawParent));

    if (unit && input) {
      const converted = replayUnitFromParent([input], type, parent);

      if (!converted || !sameUnitRecordingProjection(unit, converted)) throw new RangeError('Invalid native unit conversion parent');
    }

    if (retained && isInternalStream(retained)) retained[streamUnitConversionParent] = parent;
  }
}
