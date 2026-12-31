import { ActivityTypes, ActivityTypesHelper } from '../../activities/activity.types';
import { isSparseAdjustmentDisplay } from '../../activities/activity-stream-data';
import { DynamicDataLoader } from '../../data/data.store';
import { DataSpeed } from '../../data/data.speed';
import { DataPace } from '../../data/data.pace';
import { DataSwimPace } from '../../data/data.swim-pace';
import { DataGradeAdjustedSpeed } from '../../data/data.grade-adjusted-speed';
import { DataGradeAdjustedPace } from '../../data/data.grade-adjusted-pace';
import { DataVerticalSpeed } from '../../data/data.vertical-speed';
import { validHorizontalSpeed } from '../../stats/speed-derived-stats';
import { Stream } from '../../streams/stream';
import type { StreamInterface } from '../../streams/stream.interface';
import { filteredGrid, isInternalStream, recordedGrid, unfilledGrid } from '../../streams/stream-views';
import { sameGrid } from '../../streams/stream-internal';
import { markGeneratedGrid, streamUnitConversionParent } from '../../streams/recording-edits';
import { convertSpeedToPace, convertSpeedToSwimPace, isNumber } from './helpers';

/** A conversion inherits only the actual recording grid and separately
 * projected closing points, using the same conversion for both. */
function convertedStream(source: StreamInterface, type: string, convert: (value: number) => number, read = filteredGrid, validOnly = true): Stream {
  const eligible = unitInputValidity(source.type);
  const project = (value: number) => validOnly && !eligible(value) ? null : convert(value);
  const converted = new Stream(type, read(source).map(value => isNumber(value) ? project(Number(value)) : null));

  if (isInternalStream(source)) source.convertClosingDisplayTo(converted, project);

  return converted;
}

type UnitProjection = (source: StreamInterface, type: string, convert: (value: number) => number, read?: typeof filteredGrid) => Stream;

// Used only to compare an earlier generated recording with its original input.
const historicalUnitProjection: UnitProjection = (source, type, convert, read) => convertedStream(source, type, convert, read, false);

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

interface CompetingUnitConversion {
  rate: string;
  base: string;
  toBase: (value: number) => number;
  toUnit: (value: number) => number;
}

const competingUnitConversions = new Map<string, CompetingUnitConversion>();
const derivedPaceBases = new Set<string>();

function unitInputValidity(type: string): (value: number) => boolean {
  if (rateBaseConversions.has(type)) return validHorizontalSpeed;

  return derivedPaceBases.has(type) ? value => value >= 0 : () => true;
}

for (const [rate, policy] of rateBaseConversions) for (const [base, toBase] of policy.conversions) {
  derivedPaceBases.add(base);
  const units = DynamicDataLoader.dataTypeUnitGroups[base] ?? {};

  for (const [type, toUnit] of Object.entries(units)) competingUnitConversions.set(type, { rate, base, toBase, toUnit: toUnit.bind(units) });
}

export interface UnitConversionAssociation { type: string; parent: string }

export function validUnitConversionParent(type: string, parent: string): boolean {
  const paths = competingUnitConversions.get(type);

  return !!paths && (paths.rate === parent || paths.base === parent);
}

export function competingUnitParents(type: string): readonly string[] {
  const paths = competingUnitConversions.get(type);

  return paths ? [paths.rate, paths.base] : [];
}

export function unitConversionParent(stream: StreamInterface): string | undefined {
  return isInternalStream(stream) ? stream[streamUnitConversionParent]?.parent : undefined;
}

export function awaitsUnitConversion(stream: StreamInterface): boolean {
  return isInternalStream(stream) && stream[streamUnitConversionParent]?.pending === true;
}

/** A retained local display-only conversion can outlive its declared pace parent. */
export function isDetachedSparseAdjustedPaceConversion(stream: StreamInterface, streams: readonly StreamInterface[]): boolean {
  return unitConversionParent(stream) === DataGradeAdjustedPace.type && isSparseAdjustmentDisplay(stream) && isInternalStream(stream) &&
    stream.isBoundaryDisplayOnly() && recordedGrid(stream).every(value => value == null) && unfilledGrid(stream).every(value => value == null) &&
    !streams.some(candidate => candidate.type === DataGradeAdjustedPace.type);
}

/** Replay one registered path using its actual recording parent. */
export function replayUnitFromParent(streams: readonly StreamInterface[], type: string, parent: string, read = filteredGrid): Stream | undefined {
  return projectUnitFromParent(streams, type, parent, read, convertedStream);
}

function projectUnitFromParent(streams: readonly StreamInterface[], type: string, parent: string, read: typeof filteredGrid, project: UnitProjection): Stream | undefined {
  const paths = competingUnitConversions.get(type), source = streams.find(stream => stream.type === parent);

  if (!paths || !source || !validUnitConversionParent(type, parent)) return undefined;
  const base = parent === paths.rate ? project(source, paths.base, paths.toBase, read) : source;
  const result = project(base, type, paths.toUnit, read);
  result[streamUnitConversionParent] = { parent };
  markGeneratedGrid(result);

  return result;
}

/** Replay retains the sport's original conversion precedence when both
 * parents exist, and can supply otherwise unselected missing intermediates. */
function rateBases(stream: StreamInterface, policy: RateBaseConversions, activityType: ActivityTypes, requested: readonly string[], existing: ReadonlySet<string>, replay: boolean, project: UnitProjection): StreamInterface[] {
  let selected = policy.defaults(activityType);

  if (replay) {
    const needed = (type: string) => requested.includes(type) || Object.keys(DynamicDataLoader.dataTypeUnitGroups[type] ?? {}).some(unit => requested.includes(unit));

    selected = selected.filter(needed);

    for (const type of [stream.type, ...policy.conversions.keys()]) {
      if (!selected.includes(type) && needed(type) && (type === stream.type || !existing.has(type))) selected.push(type);
    }
  }

  return selected.flatMap(type => {
    if (type === stream.type) return [stream];

    if (existing.has(type) && isInternalStream(stream) && stream.isBoundaryDisplayOnly() && isSparseAdjustmentDisplay(stream)) return [];
    const convert = policy.conversions.get(type);

    return convert ? [project(stream, type, convert)] : [];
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
  options: { includeDerivedTypes?: boolean; includeUnitVariants?: boolean }, activityType: ActivityTypes, replay = false, project: UnitProjection = convertedStream): StreamInterface[] {
  // @todo perhaps check input to be unitStreamTypesStrictly
  // TODO(sports-lib): make unit-stream generation canonical when both base and pre-existing unit streams
  // are present (or when multiple base streams map to the same unit variant), so downstream apps never
  // need dedupe heuristics for semantically-equivalent stream families.
  streams = streams.filter(stream => !isInternalStream(stream) || !stream.isBoundaryDisplayOnly?.() || isSparseAdjustmentDisplay(stream));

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
      baseUnitStreams = baseUnitStreams.concat(rateBases(stream, ratePolicy, activityType, unitStreamTypesToCreate, existingStreamTypes, replay, project));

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

        const converted = project(baseStream, unitBasedDataType, convert);
        const paths = competingUnitConversions.get(unitBasedDataType);

        if (paths && existingStreamTypes.has(paths.rate) && existingStreamTypes.has(paths.base)) {
          const direct = streams.find(stream => stream.type === paths.base)!;
          const rate = streams.find(stream => stream.type === paths.rate)!;

          if (!direct.hasFilter() && !rate.hasFilter()) converted[streamUnitConversionParent] = { parent: baseStream === direct ? paths.base : paths.rate };
        }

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

export function sameUnitRecordingProjection(stream: StreamInterface, replay: StreamInterface): boolean {
  return sameRecordedUnitProjection(stream, replay, sameGrid);
}

function sameRecordedUnitProjection(stream: StreamInterface, replay: StreamInterface, compareGrid: typeof sameGrid): boolean {
  return compareGrid(recordedGrid(stream), recordedGrid(replay)) && sameUnitClosingPoints(stream, replay);
}

function sameUnitClosingPoints(stream: StreamInterface, replay: StreamInterface): boolean {
  const points = isInternalStream(stream) ? stream.getClosingDisplayPoints() ?? [] : [];
  const replayPoints = isInternalStream(replay) ? replay.getClosingDisplayPoints() ?? [] : [];

  return points.length === replayPoints.length && points.every((point, position) => point.time === replayPoints[position].time && point.value === replayPoints[position].value);
}


export function sameUnitProjection(stream: StreamInterface, replay: StreamInterface): boolean {
  return sameUnitRecordingProjection(stream, replay) && sameGrid(stream.getData(), replay.getData());
}

/** JSON represents both signs of zero with the same numeric value. This
 * correspondence is only used to recognize an earlier saved conversion. */
function sameHistoricalUnitProjection(stream: StreamInterface, replay: StreamInterface): boolean {
  const compare: typeof sameGrid = (left, right) => sameGrid(left, right, (a, b) => Object.is(a, b) || a === 0 && b === 0);

  return sameRecordedUnitProjection(stream, replay, compare) && compare(stream.getData(), replay.getData());
}

/** Serialized ownership can be proved only from the retained unfiltered
 * projection, independently of any current filter or prepared display fill. */
export function matchesUnitConversionParent(unit: StreamInterface, parent: StreamInterface): boolean {
  const converted = replayUnitFromParent([parent], unit.type, parent.type, unfilledGrid);

  return !!converted && sameUnitRecordingProjection(unit, converted);
}

/** Compute only requested missing conversions from retained base streams. */
export function replayUnitConversions(streams: readonly StreamInterface[], activityType: ActivityTypes, types: readonly string[],
  associations: readonly UnitConversionAssociation[] = []): ReadonlyMap<string, StreamInterface> {
  return projectUnitConversions(streams, activityType, types, associations, convertedStream);
}

function projectUnitConversions(streams: readonly StreamInterface[], activityType: ActivityTypes, types: readonly string[],
  associations: readonly UnitConversionAssociation[], project: UnitProjection): ReadonlyMap<string, StreamInterface> {
  const excluded = new Set(types), originals = streams.filter(stream => !excluded.has(stream.type));
  const declared = new Map(associations.map(({ type, parent }) => [type, parent]));
  const defaults = types.filter(type => !declared.has(type));

  const replay = new Map((defaults.length ? generateUnitStreams(originals, defaults,
    { includeDerivedTypes: true, includeUnitVariants: true }, activityType, true, project) : []).map(stream => [stream.type, stream]));

  for (const [type, parent] of declared) if (excluded.has(type)) {
    const converted = projectUnitFromParent(originals, type, parent, filteredGrid, project) ?? projectUnitFromParent([...originals, ...replay.values()], type, parent, filteredGrid, project);

    if (converted) replay.set(type, converted);
  }

  return replay;
}

function matchingUnitProjections(streams: readonly StreamInterface[], originals: readonly StreamInterface[], activityType: ActivityTypes, candidates: readonly StreamInterface[],
  project: UnitProjection, matchesProjection = sameUnitProjection): Map<string, string | undefined> {
  const matches = new Map<string, string | undefined>();

  if (!candidates.length) return matches;
  const defaults: StreamInterface[] = [];

  for (const stream of candidates) {
    const parent = unitConversionParent(stream), possible = competingUnitParents(stream.type);

    if (parent) {
      const converted = projectUnitFromParent(streams, stream.type, parent, filteredGrid, project);

      if (converted && matchesProjection(stream, converted)) matches.set(stream.type, parent);
      continue;
    }

    if (possible.length && possible.every(type => originals.some(source => source.type === type))) {
      let witnessedParents = 0;

      const supported = possible.filter(type => {
        const converted = projectUnitFromParent(originals, stream.type, type, filteredGrid, project);

        if (converted && sameUnitClosingPoints(stream, converted)) witnessedParents++;

        return converted && matchesProjection(stream, converted);
      });

      if (supported.length === 1 && witnessedParents === 1) matches.set(stream.type, supported[0]);
      continue;
    }

    defaults.push(stream);
  }

  const replay = projectUnitConversions(originals, activityType, defaults.map(stream => stream.type), [], project);

  for (const stream of defaults) {
    const converted = replay.get(stream.type);

    if (converted && matchesProjection(stream, converted)) matches.set(stream.type, unitConversionParent(converted));
  }

  return matches;
}

/** Additional selections can conceal an independent competing parent.
 * A generated canonical pace is the rate's conversion, not a second original. */
function originalUnitSources(streams: readonly StreamInterface[], candidates: readonly StreamInterface[], generatedTypes: ReadonlySet<string>, selectedTypes?: ReadonlySet<string>) {
  const originals = streams.filter(stream => !generatedTypes.has(stream.type) || !isUnitConversion(stream.type));
  const originalTypes = new Set(originals.map(stream => stream.type));
  const withClosings = new Set(originals.flatMap(stream => isInternalStream(stream) && stream.getClosingDisplayPoints()?.length ? [stream.type] : []));

  const eligible = candidates.filter(stream => {
    const parents = competingUnitParents(stream.type);

    if (!parents.length || unitConversionParent(stream)) return true;

    if (selectedTypes && parents.some(type => (!originalTypes.has(type) || generatedTypes.has(type)) && !selectedTypes.has(type))) return false;

    // Independent filters and sport changes can make the grid coincide with
    // a different parent. Closing-point support is independent of filtering.
    return parents.some(type => !originalTypes.has(type)) || parents.some(type => withClosings.has(type));
  });

  return { originals, eligible };
}

/** Prove retained current conversions from original sources before pruning or
 * saving. Numeric coincidence alone cannot establish competing ownership. */
export function matchingOriginalUnitConversions(streams: readonly StreamInterface[], activityType: ActivityTypes,
  candidates: readonly StreamInterface[], generatedTypes: ReadonlySet<string>, selectedTypes?: ReadonlySet<string>): Map<string, string | undefined> {
  if (!candidates.length) return new Map();
  const { originals, eligible } = originalUnitSources(streams, candidates, generatedTypes, selectedTypes);

  return matchingUnitProjections(streams, originals, activityType, eligible, convertedStream);
}

/** Recover earlier generated horizontal conversions only when the entire
 * retained projection still proves its actual recording parent. The earlier
 * arithmetic is a comparison witness; the replacement uses current rules. */
export function historicalHorizontalUnitReplacements(streams: readonly StreamInterface[], activityType: ActivityTypes,
  candidates: readonly StreamInterface[], generatedTypes: ReadonlySet<string>, selectedTypes?: ReadonlySet<string>): { previous: StreamInterface; replacement: StreamInterface }[] {
  if (!candidates.length) return [];
  const { originals, eligible } = originalUnitSources(streams, candidates, generatedTypes, selectedTypes);

  if (!eligible.length) return [];
  const retained = new Set(eligible.map(stream => stream.type));
  const affected = new Set<string>();

  for (const stream of originals) {
    const rate = rateBaseConversions.get(stream.type);

    if (!rate && !derivedPaceBases.has(stream.type)) continue;
    const bases = [stream.type, ...rate?.conversions.keys() ?? []];
    const outputs: string[] = [];

    for (const base of bases) {
      if (base !== stream.type && retained.has(base)) outputs.push(base);

      for (const type of Object.keys(DynamicDataLoader.dataTypeUnitGroups[base] ?? {})) if (retained.has(type)) outputs.push(type);
    }

    if (!outputs.length) continue;
    const eligible = unitInputValidity(stream.type);
    const invalid = (value: number | null) => value != null && !Number.isNaN(value) && !eligible(value);

    if (filteredGrid(stream).some(invalid) || isInternalStream(stream) && stream.getClosingDisplayPoints()?.some(point => invalid(point.value)))
      outputs.forEach(type => affected.add(type));
  }

  if (!affected.size) return [];
  const possible = eligible.filter(stream => affected.has(stream.type));
  const matches = matchingUnitProjections(streams, originals, activityType, possible, historicalUnitProjection, sameHistoricalUnitProjection);

  if (!matches.size) return [];

  const parents = Array.from(matches).flatMap(([type, parent]) => parent ? [{ type, parent }] : []);

  const current = replayUnitConversions(originals, activityType, [...matches.keys()], parents);

  return possible.flatMap(previous => {
    const replacement = current.get(previous.type);

    return replacement && !sameUnitRecordingProjection(previous, replacement) ? [{ previous, replacement }] : [];
  });
}
