import type { ActivityInterface } from './activity.interface';
import type { StreamInterface } from '../streams/stream.interface';
import { DynamicDataLoader } from '../data/data.store';
import { ActivityUtilities } from '../events/utilities/activity.utilities';
import { isInternalStream, hasNativeRecording, recordedGrid } from '../streams/stream-views';
import { sameGrid } from '../streams/stream-internal';
import { activityCalculationStateToJSON } from './activity-editing';
import { requireJSONArray, requireJSONIndex, requireJSONRecord } from '../streams/recording-json';

/** An omitted deterministic unit or pace conversion, retaining its original stream position. */
export interface RebuildableStreamJSON { type: string; index: number }

function isConversion(type: string): boolean {
  return DynamicDataLoader.isUnitDerivedDataType(type) || DynamicDataLoader.isSpeedDerivedDataType(type);
}

/** Only omit library-owned conversions when the existing generator proves exact replay from retained sources. */
export function rebuildableActivityStreams(activity: ActivityInterface, streams: readonly StreamInterface[]): RebuildableStreamJSON[] {
  const generated = new Set(activityCalculationStateToJSON(activity)?.generatedStreams);

  if (!generated.size || streams.some(stream => stream.hasFilter())) return [];

  const candidates = streams.filter(stream => generated.has(stream.type) && isConversion(stream.type) && isInternalStream(stream) &&
    !hasNativeRecording(stream) && stream.getRecordingRevision() === 0 && !stream.getUnfilteredIntervalSupport() && !stream.hasBoundaryDisplay());

  if (!candidates.length) return [];
  const types = candidates.map(stream => stream.type), excluded = new Set(types);

  const rebuilt = new Map(ActivityUtilities.createUnitStreamsFromStreams(streams.filter(stream => !excluded.has(stream.type)), activity.type, types,
    { includeDerivedTypes: true, includeUnitVariants: true }).map(stream => [stream.type, stream]));

  return streams.flatMap((stream, index) => {
    const replay = rebuilt.get(stream.type);

    if (!replay || !sameGrid(recordedGrid(stream), recordedGrid(replay)) || !sameGrid(stream.getData(), replay.getData())) return [];

    return [{ type: stream.type, index }];
  });
}

/** Return the previously declared members in original order; no unrequested conversions are exposed. */
export function restoreRebuildableStreams(activity: ActivityInterface, instructions: readonly RebuildableStreamJSON[]): StreamInterface[] {
  requireJSONArray(instructions, 1024);
  const existing = activity.getAllStreams(), length = existing.length + instructions.length;
  const types = new Set(existing.map(stream => stream.type)), indices = new Set<number>();

  for (const instruction of instructions) {
    requireJSONRecord(instruction);
    requireJSONIndex(instruction.index, length);

    if (!isConversion(instruction.type) || types.has(instruction.type) || indices.has(instruction.index)) throw new RangeError('Invalid native stream reconstruction instruction');
    types.add(instruction.type);
    indices.add(instruction.index);
  }

  const generated = ActivityUtilities.createUnitStreamsFromStreams(existing, activity.type, instructions.map(value => value.type),
    { includeDerivedTypes: true, includeUnitVariants: true });

  const byType = new Map(generated.map(stream => [stream.type, stream]));
  const order: StreamInterface[] = Array(length);

  for (const { type, index } of instructions) {
    const stream = byType.get(type);

    if (!stream) throw new RangeError('Unavailable native stream reconstruction input');
    order[index] = stream;
  }

  let originalIndex = 0;

  for (let index = 0; index < length; index++) if (!order[index]) order[index] = existing[originalIndex++];

  return order;
}
