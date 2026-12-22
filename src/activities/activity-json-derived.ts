import type { ActivityInterface } from './activity.interface';
import type { StreamInterface } from '../streams/stream.interface';
import { DynamicDataLoader } from '../data/data.store';
import { ActivityUtilities } from '../events/utilities/activity.utilities';
import { isInternalStream, hasNativeRecording, recordedGrid } from '../streams/stream-views';
import { sameGrid } from '../streams/stream-internal';
import { isGeneratedActivityStream } from './activity-editing';
import { requireJSONArray, requireJSONIndex, requireJSONRecord } from '../streams/recording-json';

/** An omitted deterministic unit or pace conversion, retaining its original stream position. */
export interface RebuildableStreamJSON { type: string; index: number }

function isConversion(type: string): boolean {
  return DynamicDataLoader.isUnitDerivedDataType(type) || DynamicDataLoader.isSpeedDerivedDataType(type);
}

/** Only omit library-owned conversions when the existing generator proves exact replay from retained sources. */
export function rebuildableActivityStreams(activity: ActivityInterface, streams: readonly StreamInterface[]): RebuildableStreamJSON[] {
  if (streams.some(stream => stream.hasFilter())) return [];

  const candidates = streams.filter(stream => isGeneratedActivityStream(activity, stream.type) && isConversion(stream.type) && isInternalStream(stream) &&
    !hasNativeRecording(stream) && stream.getRecordingRevision() === 0 && !stream.getUnfilteredIntervalSupport() && !stream.hasBoundaryDisplay());

  if (!candidates.length) return [];
  const types = candidates.map(stream => stream.type), excluded = new Set(types);

  const rebuilt = new Map(ActivityUtilities.createUnitStreamsFromStreams(streams.filter(stream => !excluded.has(stream.type)), activity.type, types,
    { includeDerivedTypes: true, includeUnitVariants: true }).map(stream => [stream.type, stream]));

  return streams.flatMap((stream, index) => {
    const replay = rebuilt.get(stream.type);

    if (!replay || !sameGrid(recordedGrid(stream), recordedGrid(replay)) || !sameGrid(stream.getData(), replay.getData())) return [];
    const points = isInternalStream(stream) ? stream.getClosingDisplayPoints() ?? [] : [];
    const replayPoints = isInternalStream(replay) ? replay.getClosingDisplayPoints() ?? [] : [];

    if (points.length !== replayPoints.length || points.some((point, position) => point.time !== replayPoints[position].time || point.value !== replayPoints[position].value)) return [];

    return [{ type: stream.type, index }];
  });
}

/** Validate the declared recording membership before allocating generated streams. */
export function nativeReconstructionOrder(types: readonly string[], instructions: readonly RebuildableStreamJSON[], generatedTypes: readonly string[]): string[] {
  requireJSONArray(instructions, 1024);
  const length = types.length + instructions.length, names = new Set(types), generated = new Set(generatedTypes);
  const order: string[] = Array(length);

  for (const instruction of instructions) {
    requireJSONRecord(instruction);
    requireJSONIndex(instruction.index, length);

    if (!isConversion(instruction.type) || !generated.has(instruction.type) || names.has(instruction.type) || order[instruction.index]) throw new RangeError('Invalid native stream reconstruction instruction');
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

  const generated = ActivityUtilities.createUnitStreamsFromStreams(existing, activity.type, missing,
    { includeDerivedTypes: true, includeUnitVariants: true });

  for (const stream of generated) byType.set(stream.type, stream);

  return requested.map(type => {
    const stream = byType.get(type);

    if (!stream) throw new RangeError('Unavailable native stream reconstruction input');

    return stream;
  });
}
