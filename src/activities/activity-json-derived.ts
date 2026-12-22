import type { ActivityInterface } from './activity.interface';
import type { StreamInterface } from '../streams/stream.interface';
import { createActivityUnitStreams, isUnitConversion, matchingUnitConversions } from '../events/utilities/activity-unit-streams';
import { isInternalStream, hasNativeRecording } from '../streams/stream-views';
import { isGeneratedActivityStream } from './activity-editing';
import { requireJSONArray, requireJSONIndex, requireJSONRecord } from '../streams/recording-json';

/** An omitted deterministic unit or pace conversion, retaining its original stream position. */
export interface RebuildableStreamJSON { type: string; index: number }

/** Only omit library-owned conversions when the existing generator proves exact replay from retained sources. */
export function rebuildableActivityStreams(activity: ActivityInterface, streams: readonly StreamInterface[]): RebuildableStreamJSON[] {
  if (streams.some(stream => stream.hasFilter())) return [];

  const candidates = streams.filter(stream => isGeneratedActivityStream(activity, stream.type) && isUnitConversion(stream.type) && isInternalStream(stream) &&
    !hasNativeRecording(stream) && stream.getRecordingRevision() === 0 && !stream.getUnfilteredIntervalSupport() && !stream.hasBoundaryDisplay());

  const rebuilt = new Set(matchingUnitConversions(streams, activity.type, candidates));

  return streams.flatMap((stream, index) => rebuilt.has(stream.type) ? [{ type: stream.type, index }] : []);
}

/** Validate the declared recording membership before allocating generated streams. */
export function nativeReconstructionOrder(types: readonly string[], instructions: readonly RebuildableStreamJSON[], generatedTypes: readonly string[]): string[] {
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

  let originalIndex = 0;

  for (let index = 0; index < length; index++) if (!order[index]) order[index] = types[originalIndex++];

  return order;
}

/** Return the selected declared members in original order without generating unrelated conversions. */
export function restoreRebuildableStreams(activity: ActivityInterface, order: readonly string[], requestedTypes?: ReadonlySet<string>): StreamInterface[] {
  const existing = activity.getAllStreams(), byType = new Map(existing.map(stream => [stream.type, stream]));
  const requested = order.filter(type => !requestedTypes || requestedTypes.has(type) || byType.has(type));
  const missing = requested.filter(type => !byType.has(type));

  const generated = createActivityUnitStreams(existing, activity.type, missing,
    { includeDerivedTypes: true, includeUnitVariants: true });

  for (const stream of generated) byType.set(stream.type, stream);

  return requested.map(type => {
    const stream = byType.get(type);

    if (!stream) throw new RangeError('Unavailable native stream reconstruction input');

    return stream;
  });
}
