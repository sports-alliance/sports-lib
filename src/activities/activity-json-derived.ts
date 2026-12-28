import type { ActivityInterface } from './activity.interface';
import type { StreamInterface } from '../streams/stream.interface';
import { awaitsUnitConversion, competingUnitParents, historicalHorizontalUnitReplacements, isUnitConversion, matchingOriginalUnitConversions, matchesUnitConversionParent, replayUnitConversions, unitConversionParent, type UnitConversionAssociation } from '../events/utilities/activity-unit-streams';
import { Stream, type StreamJSONInterface } from '../streams/stream';
import { streamUnitConversionParent } from '../streams/recording-edits';
import { isInternalStream, hasNativeRecording } from '../streams/stream-views';
import type { ActivityCalculationStateJSON } from './activity-calculation-state-json';
import { isGeneratedActivityStream } from './activity-calculation-state';
import { affectedStreamAndStatTypes } from './activity-edit-dependencies';
import { requireJSONArray, requireJSONIndex, requireJSONRecord } from '../streams/recording-json';
import { getStreamSelectionOutputTypes } from '../streams/stream.selection';

/** An omitted deterministic unit or pace conversion, retaining its original stream position. */
export interface RebuildableStreamJSON { type: string; index: number }

interface ActivityUnitReconstruction { rebuild: RebuildableStreamJSON[]; parents: UnitConversionAssociation[] }

function replayableUnitGrid(stream: StreamInterface): boolean {
  return !awaitsUnitConversion(stream) && isInternalStream(stream) && !hasNativeRecording(stream) &&
    stream.getRecordingRevision() === 0 && !stream.getUnfilteredIntervalSupport() && !stream.hasBoundaryDisplay();
}

function previousUnitSelection(activity: ActivityInterface): ReadonlySet<string> | undefined {
  return activity.parseOptions && (getStreamSelectionOutputTypes(activity.parseOptions) ?? undefined);
}

/** Only omit library-owned conversions when the existing generator proves exact replay from retained sources. */
export function activityUnitReconstruction(activity: ActivityInterface, streams: readonly StreamInterface[]): ActivityUnitReconstruction {
  const filtered = streams.some(stream => stream.hasFilter());
  const generatedTypes = new Set(streams.flatMap(stream => isGeneratedActivityStream(activity, stream.type) ? [stream.type] : []));
  const generated = streams.filter(stream => generatedTypes.has(stream.type) && isUnitConversion(stream.type));

  const candidates = filtered ? [] : generated.filter(replayableUnitGrid);

  const rebuilt = matchingOriginalUnitConversions(streams, activity.type, candidates, generatedTypes, previousUnitSelection(activity));
  const parents: UnitConversionAssociation[] = [];

  for (const stream of generated) {
    const parent = rebuilt.get(stream.type) ?? unitConversionParent(stream);

    if (!parent) continue;
    const source = streams.find(item => item.type === parent);

    if (awaitsUnitConversion(stream) || !source || matchesUnitConversionParent(stream, source)) parents.push({ type: stream.type, parent });
    else rebuilt.delete(stream.type);
  }

  return { rebuild: streams.flatMap((stream, index) => rebuilt.has(stream.type) ? [{ type: stream.type, index }] : []), parents };
}

/** Earlier retained unit grids have no competing-parent declaration. Only a
 * settled, unchanged generated grid can prove an older conversion. */
export function restoreHistoricalHorizontalUnits(activity: ActivityInterface, calculation?: ActivityCalculationStateJSON,
  instructions: readonly RebuildableStreamJSON[] = [], associations: readonly UnitConversionAssociation[] = []) {
  if (!calculation?.generatedStreams.length || calculation.stale) return [];
  const generated = new Set(calculation.generatedStreams);

  if (!generated.size) return [];
  const reconstructed = new Set([...instructions, ...associations].map(item => item.type));
  const retained = new Set([...generated].filter(type => isUnitConversion(type) && !reconstructed.has(type)));

  if (!retained.size) return [];
  const streams = activity.getAllStreams();
  const candidates = streams.filter(stream => retained.has(stream.type) && replayableUnitGrid(stream));

  return historicalHorizontalUnitReplacements(streams, activity.type, candidates, generated, previousUnitSelection(activity));
}

/** Prove an undeclared current parent while the original inputs are still
 * present, before the next selection can detach them. */
export function retainUnitConversionParents(activity: ActivityInterface, selected: ReadonlySet<string>): void {
  const streams = activity.getAllStreams();
  const generated = new Set(streams.flatMap(stream => isGeneratedActivityStream(activity, stream.type) ? [stream.type] : []));

  const candidates = streams.filter(stream => generated.has(stream.type) && selected.has(stream.type) && !unitConversionParent(stream) &&
    competingUnitParents(stream.type).some(type => !selected.has(type)) && replayableUnitGrid(stream));

  if (!candidates.length) return;

  const proven = matchingOriginalUnitConversions(streams, activity.type, candidates, generated, previousUnitSelection(activity));

  for (const stream of candidates) {
    const parent = proven.get(stream.type), source = streams.find(item => item.type === parent);

    if (parent && source && isInternalStream(stream) && matchesUnitConversionParent(stream, source)) stream[streamUnitConversionParent] = { parent };
  }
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
  const declared = new Set(associations.map(association => association.type));

  for (const [type, stream] of generated) {
    // An older rebuild instruction proves the current value, while only a
    // declared or independently established parent proves its ownership.
    if (!declared.has(type) && isInternalStream(stream) && unitConversionParent(stream)) stream[streamUnitConversionParent] = undefined;

    byType.set(type, stream);
  }

  return requested.map(type => {
    const stream = byType.get(type);

    if (!stream) throw new RangeError('Unavailable native stream reconstruction input');

    return stream;
  });
}


/** A rebuild instruction owns a current result, independently of any
 * optional competing-parent declaration carried by the reconstructed unit. */
export function settleRebuiltUnitChanges(calculation: ActivityCalculationStateJSON | undefined, instructions: readonly RebuildableStreamJSON[] = []): ActivityCalculationStateJSON | undefined {
  if (!calculation?.changed.length || !instructions.length) return calculation;
  const rebuilt = new Set(instructions.flatMap(({ type }) => isUnitConversion(type) && calculation.generatedStreams.includes(type) ? [type] : []));
  const changed = calculation.changed.filter(type => !rebuilt.has(type));

  return changed.length === calculation.changed.length ? calculation : { ...calculation, changed };
}

/** A declaration survives selection, but an available recording must agree
 * with the registered parent. Detached results do not acquire a new source. */
export function restoreUnitConversionParents(activity: ActivityInterface, associations: readonly UnitConversionAssociation[], original: readonly StreamJSONInterface[], calculation?: ActivityCalculationStateJSON): void {
  const changed = new Set(calculation?.stale ? calculation.changed : []);
  const affected = changed.size ? affectedStreamAndStatTypes(changed).types : changed;

  for (const { type, parent } of associations) {
    const retained = activity.getAllStreams().find(stream => stream.type === type);
    const rawUnit = original.find(stream => stream.type === type && stream.role === undefined);
    const rawParent = original.find(stream => stream.type === parent && stream.role === undefined);
    const unit = retained ?? (rawUnit && Stream.fromNativeJSON(rawUnit));
    const input = activity.getAllStreams().find(stream => stream.type === parent) ?? (rawParent && Stream.fromNativeJSON(rawParent));
    const pending = changed.has(type);

    if (pending) {
      // A pending conversion must follow an affected parent. An independent
      // input needs its own edit even when the previous projections coincided.
      const parentChanged = changed.has(parent) || affected.has(parent) && (!input || calculation?.generatedStreams.includes(parent));

      if (!parentChanged) throw new RangeError('Invalid native unit conversion parent');

      if (original.length && !rawUnit) throw new RangeError('Pending native unit conversion requires its retained recording');
    } else if (unit && input && !matchesUnitConversionParent(unit, input)) throw new RangeError('Invalid native unit conversion parent');

    if (retained && isInternalStream(retained)) retained[streamUnitConversionParent] = pending ? { parent, pending: true } : { parent };
  }
}
