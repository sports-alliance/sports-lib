import { ActivityTypes, ActivityTypesHelper } from '../../activities/activity.types';
import { DynamicDataLoader } from '../../data/data.store';
import { DataSpeed } from '../../data/data.speed';
import { DataPace } from '../../data/data.pace';
import { DataSwimPace } from '../../data/data.swim-pace';
import { DataGradeAdjustedSpeed } from '../../data/data.grade-adjusted-speed';
import { DataGradeAdjustedPace } from '../../data/data.grade-adjusted-pace';
import { DataVerticalSpeed } from '../../data/data.vertical-speed';
import { Stream } from '../../streams/stream';
import type { StreamInterface } from '../../streams/stream.interface';
import { filteredGrid, isInternalStream, recordedGrid } from '../../streams/stream-views';
import { sameGrid } from '../../streams/stream-internal';
import { markGeneratedGrid } from '../../streams/recording-edits';
import { convertSpeedToPace, convertSpeedToSwimPace, isNumber } from './helpers';

/** A conversion inherits only the actual recording grid and separately
 * projected closing points, using the same conversion for both. */
function convertedStream(source: StreamInterface, type: string, convert: (value: number) => number): Stream {
  const converted = new Stream(type, filteredGrid(source).map(value => isNumber(value) ? convert(Number(value)) : null));

  if (isInternalStream(source)) source.convertClosingDisplayTo(converted, convert);

  return converted;
}

interface RateBaseConversions {
  defaults(activityType: ActivityTypes): string[];
  conversions: ReadonlyMap<string, (value: number) => number>;
}

const rateBaseConversions = new Map<string, RateBaseConversions>([
  [DataSpeed.type, { defaults: ActivityTypesHelper.speedDerivedDataTypesToUseForActivityType,
    conversions: new Map([[DataPace.type, convertSpeedToPace], [DataSwimPace.type, convertSpeedToSwimPace]]) }],
  [DataGradeAdjustedSpeed.type, { defaults: ActivityTypesHelper.altiDistanceSpeedDerivedDataTypesToUseForActivityType,
    conversions: new Map([[DataGradeAdjustedPace.type, convertSpeedToPace]]) }]
]);

/** Replay retains the sport's original conversion precedence when both
 * parents exist, and can supply otherwise unselected missing intermediates. */
function rateBases(stream: StreamInterface, policy: RateBaseConversions, activityType: ActivityTypes, requested: readonly string[], existing: ReadonlySet<string>, replay: boolean): StreamInterface[] {
  const selected = policy.defaults(activityType);

  if (replay) {
    const needed = (type: string) => requested.includes(type) || Object.keys(DynamicDataLoader.dataTypeUnitGroups[type] ?? {}).some(unit => requested.includes(unit));

    for (const type of [stream.type, ...policy.conversions.keys()]) {
      if (!selected.includes(type) && needed(type) && (type === stream.type || !existing.has(type))) selected.push(type);
    }
  }

  return selected.flatMap(type => {
    if (type === stream.type) return [stream];
    const convert = policy.conversions.get(type);

    return convert ? [convertedStream(stream, type, convert)] : [];
  });
}

/** Generate requested derived streams and registered unit variants. */
export function createActivityUnitStreams(
  streams: StreamInterface[],
  activityType: ActivityTypes,
  unitStreamTypes?: string[],
  options: { includeDerivedTypes?: boolean; includeUnitVariants?: boolean } = {
    includeDerivedTypes: true,
    includeUnitVariants: true
  }
): StreamInterface[] {
  return generateUnitStreams(streams, unitStreamTypes, options, activityType);
}

function generateUnitStreams(streams: StreamInterface[], unitStreamTypes: string[] | undefined,
  options: { includeDerivedTypes?: boolean; includeUnitVariants?: boolean }, activityType: ActivityTypes, replay = false): StreamInterface[] {
  // @todo perhaps check input to be unitStreamTypesStrictly
  // TODO(sports-lib): make unit-stream generation canonical when both base and pre-existing unit streams
  // are present (or when multiple base streams map to the same unit variant), so downstream apps never
  // need dedupe heuristics for semantically-equivalent stream families.
  streams = streams.filter(stream => !isInternalStream(stream) || !stream.isBoundaryDisplayOnly?.());

  const unitStreamTypesToCreate = unitStreamTypes || [
    ...DynamicDataLoader.allUnitDerivedDataTypes,
    ...DynamicDataLoader.speedDerivedDataTypes
  ];

  const existingStreamTypes = new Set(streams.map(stream => stream.type));
  const generatedStreamsByType = new Map<string, StreamInterface>();

  let baseUnitStreams: StreamInterface[] = [];

  // Iterate over all possible base types that can have unit variants
  // This allows us to dynamically include ALL base streams (like Distance, Power, etc.) that need unit conversion
  Object.keys(DynamicDataLoader.dataTypeUnitGroups).forEach(baseDataType => {
    const stream = streams.find(s => s.type === baseDataType);

    if (!stream) {
      return;
    }

    const ratePolicy = rateBaseConversions.get(baseDataType);

    if (ratePolicy && options.includeDerivedTypes) {
      baseUnitStreams = baseUnitStreams.concat(rateBases(stream, ratePolicy, activityType, unitStreamTypesToCreate, existingStreamTypes, replay));

      return;
    }

    if (baseDataType === DataVerticalSpeed.type) {
      // Vertical speed handling
      if (replay || ActivityTypesHelper.verticalSpeedDerivedDataTypesToUseForActivityType(activityType).length) {
        baseUnitStreams.push(stream);
      }

      return;
    }

    // For everything else (like Distance), just add the base stream so it can be used for unit generation
    baseUnitStreams.push(stream);
  });

  const startWith = baseUnitStreams.filter(
    baseUnitStream => unitStreamTypesToCreate.indexOf(baseUnitStream.type) !== -1
  );

  startWith.forEach(stream => {
    if (existingStreamTypes.has(stream.type) || generatedStreamsByType.has(stream.type)) {
      return;
    }

    markGeneratedGrid(stream);
    generatedStreamsByType.set(stream.type, stream);
  });

  if (options.includeUnitVariants === false) {
    return Array.from(generatedStreamsByType.values());
  }

  Object.keys(DynamicDataLoader.dataTypeUnitGroups).forEach(baseDataType => {
    const baseStream = baseUnitStreams.find(stream => stream.type === baseDataType);

    if (!baseStream) {
      return;
    }

    Object.keys(DynamicDataLoader.dataTypeUnitGroups[baseDataType])
      .filter(unitBasedDataType => unitStreamTypesToCreate.indexOf(unitBasedDataType) !== -1) // @todo perhaps dont filter
      .forEach(unitBasedDataType => {
        if (existingStreamTypes.has(unitBasedDataType) || generatedStreamsByType.has(unitBasedDataType)) {
          return;
        }

        const unitGroup = DynamicDataLoader.dataTypeUnitGroups[baseDataType];
        const convert = unitGroup[unitBasedDataType].bind(unitGroup);

        const converted = convertedStream(baseStream, unitBasedDataType, convert);

        markGeneratedGrid(converted);
        generatedStreamsByType.set(unitBasedDataType, converted);
      });
  });

  return Array.from(generatedStreamsByType.values());
}


/** Both JSON replay and alignment use the registered conversion membership. */
export function isUnitConversion(type: string): boolean {
  return DynamicDataLoader.isUnitDerivedDataType(type) || DynamicDataLoader.isSpeedDerivedDataType(type);
}

export function sameUnitProjection(stream: StreamInterface, replay: StreamInterface): boolean {
  if (!sameGrid(recordedGrid(stream), recordedGrid(replay)) || !sameGrid(stream.getData(), replay.getData())) return false;
  const points = isInternalStream(stream) ? stream.getClosingDisplayPoints() ?? [] : [];
  const replayPoints = isInternalStream(replay) ? replay.getClosingDisplayPoints() ?? [] : [];

  return points.length === replayPoints.length && points.every((point, position) => point.time === replayPoints[position].time && point.value === replayPoints[position].value);
}


/** Compute only requested missing conversions from retained base streams. */
export function replayUnitConversions(streams: readonly StreamInterface[], activityType: ActivityTypes, types: readonly string[]): ReadonlyMap<string, StreamInterface> {
  const excluded = new Set(types);

  return new Map(generateUnitStreams(streams.filter(stream => !excluded.has(stream.type)), [...types],
    { includeDerivedTypes: true, includeUnitVariants: true }, activityType, true).map(stream => [stream.type, stream]));
}

/** The current recording projection must actually reproduce the candidate,
 * including exact closing display evidence, before replacing its representation. */
export function matchingUnitConversions(streams: readonly StreamInterface[], activityType: ActivityTypes, candidates: readonly StreamInterface[]): string[] {
  if (!candidates.length) return [];
  const replay = replayUnitConversions(streams, activityType, candidates.map(stream => stream.type));

  return candidates.flatMap(stream => {
    const candidate = replay.get(stream.type);

    return candidate && sameUnitProjection(stream, candidate) ? [stream.type] : [];
  });
}
