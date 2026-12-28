import { withCalculationPreparation } from '../activities/activity-editing';
import { recordStrokeRateSelectionOmissions, recordPowerBalanceSelectionOmission } from '../activities/activity-stream-metric-semantics';
import { recordIndependentMovementSources } from '../activities/activity-movement-ownership';
import { recordPaceSelectionOmissions } from '../activities/activity-rolling-evidence';
import { ActivityParsingOptions } from '../activities/activity-parsing-options';
import { ActivityInterface } from '../activities/activity.interface';
import { DynamicDataLoader } from '../data/data.store';
import { ParsingEventLibError } from '../errors/parsing-event-lib.error';
import { getDependencyTypesForResolution } from './stream.derivation.registry';
import { withImportedSensorFillTimes } from '../events/utilities/imported-sensor-fill-times';
import type { StreamJSONInterface } from './stream';
import type { NativeMeasurementTiming } from '../events/utilities/native-measurement-timing';

export interface StreamSelection {
  importAllowSet: Set<string>;
  outputAllowSet: Set<string>;
}

function normalizeRequestedTypes(requestedTypes: string[]) {
  const normalizedTypes = new Set<string>();
  const unknownTypes: string[] = [];

  requestedTypes.forEach(type => {
    const normalizedType = typeof type === 'string' ? type.trim() : String(type);

    try {
      const dataClass = DynamicDataLoader.getDataClassFromDataType(normalizedType);
      normalizedTypes.add(dataClass.type);
    } catch (_error) {
      unknownTypes.push(type);
      normalizedTypes.add(normalizedType);
    }
  });

  return { outputAllowSet: normalizedTypes, unknownTypes };
}

function getUnitDependencyTypes(dataType: string): string[] {
  return Object.entries(DynamicDataLoader.dataTypeUnitGroups).reduce((dependencies: string[], [baseDataType, group]) => {
    if (Object.keys(group).indexOf(dataType) !== -1) {
      dependencies.push(baseDataType);
    }
    return dependencies;
  }, []);
}

function getDependencyTypes(dataType: string): string[] {
  const explicitDependencies = getDependencyTypesForResolution(dataType);
  const unitDependencies = getUnitDependencyTypes(dataType);
  return Array.from(new Set([...explicitDependencies, ...unitDependencies]));
}

function expandToImportAllowSet(outputAllowSet: Set<string>): Set<string> {
  const importAllowSet = new Set<string>(outputAllowSet);
  const queue = [...outputAllowSet];

  while (queue.length) {
    const currentType = queue.shift();
    if (!currentType) {
      continue;
    }

    getDependencyTypes(currentType).forEach(dependencyType => {
      if (importAllowSet.has(dependencyType)) {
        return;
      }
      importAllowSet.add(dependencyType);
      queue.push(dependencyType);
    });
  }

  return importAllowSet;
}

function requestedSelection(options: ActivityParsingOptions) {
  const requestedTypes = options.streams?.includeTypes;
  if (!requestedTypes || requestedTypes.length === 0) {
    return null;
  }

  return normalizeRequestedTypes(requestedTypes);
}

/** A saved scope is documentary metadata; only an actual selection request
 * needs to reject unsupported types. */
export function getStreamSelectionOutputTypes(options: ActivityParsingOptions): Set<string> | null {
  return requestedSelection(options)?.outputAllowSet ?? null;
}

export function getStreamSelectionFromOptions(options: ActivityParsingOptions): StreamSelection | null {
  const requested = requestedSelection(options);

  if (!requested) return null;
  const { outputAllowSet, unknownTypes } = requested;

  if (unknownTypes.length) throw new ParsingEventLibError(`Unknown stream includeTypes: ${unknownTypes.join(', ')}`);

  const importAllowSet = expandToImportAllowSet(outputAllowSet);
  return { importAllowSet, outputAllowSet };
}

export function isStreamTypeAllowedForImport(dataType: string, streamSelection: StreamSelection | null): boolean {
  if (!streamSelection) {
    return true;
  }
  return streamSelection.importAllowSet.has(dataType);
}

export function pruneActivityStreamsBySelection(
  activity: ActivityInterface,
  streamSelection: StreamSelection | null,
  original?: readonly StreamJSONInterface[],
  preparedRateTimings?: ReadonlyMap<string, NativeMeasurementTiming>
): void {
  if (!streamSelection) {
    return;
  }

  // Selection is the final importer-owned preparation step. Preserve the clock
  // evidence and witness only the streams returned by the importer.
  withCalculationPreparation(activity, () => withImportedSensorFillTimes(activity, () => {
    const omitted = activity.getAllStreams().filter(stream => !streamSelection.outputAllowSet.has(stream.type));

    recordIndependentMovementSources(activity, omitted.map(stream => stream.type));
    recordPaceSelectionOmissions(activity, streamSelection.outputAllowSet, original);
    recordStrokeRateSelectionOmissions(activity, streamSelection.outputAllowSet, original, preparedRateTimings);
    recordPowerBalanceSelectionOmission(activity, streamSelection.outputAllowSet, original);
    omitted.forEach(stream => activity.removeStream(stream));
  }));
}
