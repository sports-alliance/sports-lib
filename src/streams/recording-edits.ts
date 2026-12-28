import type { ActivityInterface } from '../activities/activity.interface';
import type { DataInterface } from '../data/data.interface';
import type { StreamInterface } from './stream.interface';

/** Internal transaction callbacks shared across the two public module formats. */
export const streamSnapshot = Symbol.for('@sports-alliance/sports-lib/stream-edit-snapshot');
export const streamGeneratedGrid = Symbol.for('@sports-alliance/sports-lib/stream-generated-grid');
export const streamUnitConversionParent = Symbol.for('@sports-alliance/sports-lib/stream-unit-conversion-parent');

export interface UnitConversionParentEvidence { readonly parent: string; readonly pending?: true }

export const membershipSnapshot = Symbol.for('@sports-alliance/sports-lib/membership-edit-snapshot');
export const replaceStreamAttachment = Symbol.for('@sports-alliance/sports-lib/replace-stream-attachment');

export interface RecordingOwner {
  activity(): object | undefined;
  changed(type: string): void;
}

export interface EditJournal {
  readonly activity: object;
  readonly changes: Set<string>;
  readonly undo: (() => void)[];
  capture<T extends object>(value: T): void;
  recalculating: boolean;
  recordingChanged: boolean;
  timerSupportChanged?: true;
  refreshGeneratedSummaries?: true;
  clearedStreams?: boolean;
  checkedStrokeRateSource?: true;
  receivingMovementSupport?: { readonly changed: boolean; readonly movingTime?: DataInterface<unknown> };
}

interface EditingScope {
  owners: WeakMap<StreamInterface, RecordingOwner>;
  journal?: EditJournal;
}

const editKey = Symbol.for('@sports-alliance/sports-lib/recording-edits');
// SAFETY: Both package formats initialize this key with the same internal registry shape.

const scope = globalThis as typeof globalThis & { [editKey]?: EditingScope };
const shared = (scope[editKey] ??= { owners: new WeakMap() });

export function currentEdit(): EditJournal | undefined {
  return shared.journal;
}

/** Reject writes to another activity during its neighbor's coordinated transaction. */
export function assertActivityEditOwner(activity: ActivityInterface): void {
  const journal = currentEdit();

  if (journal && journal.activity !== activity) throw new Error('Cannot edit another activity inside a coordinated edit');
}

/** Restore explicitly captured library containers and scalar state in place. */
function makeJournal(activity: ActivityInterface): EditJournal {
  const undo: (() => void)[] = [];
  const seen = new WeakSet<object>();

  const capture = <T extends object>(target: T): void => {
    if (seen.has(target) || Object.isFrozen(target)) return;
    seen.add(target);

    if (streamSnapshot in target && target[streamSnapshot] instanceof Function) {
      undo.push(target[streamSnapshot]());

      return;
    }

    if (target instanceof WeakMap || target instanceof WeakSet || ArrayBuffer.isView(target)) return;

    if (target instanceof Map || target instanceof Set) {
      const entries = Array.from(target.entries());
      undo.push(() => {
        target.clear();

        for (const [key, value] of entries) {
          if (target instanceof Map) target.set(key, value);
          else target.add(key);
        }
      });

      return;
    }

    if (target instanceof Date) {
      const time = +target;
      undo.push(() => target.setTime(time));

      return;
    }

    const properties = Object.getOwnPropertyDescriptors(target);
    undo.push(() => {
      for (const key of Reflect.ownKeys(target)) if (!Object.prototype.hasOwnProperty.call(properties, key)) Reflect.deleteProperty(target, key);
      Object.defineProperties(target, properties);
    });
  };

  return { activity, changes: new Set(), undo, capture, recalculating: false, recordingChanged: false };
}

/** Own the synchronous journal lifetime, including failure during initial snapshots. */
export function runRecordingEdit<T>(activity: ActivityInterface, validate: () => void, work: (journal: EditJournal) => T): T {
  if (shared.journal) throw new Error('Nested coordinated edits are not supported');
  validate();
  const journal = makeJournal(activity);
  shared.journal = journal;

  try {
    return work(journal);
  } catch (error) {
    for (let index = journal.undo.length - 1; index >= 0; index--) journal.undo[index]();
    throw error;
  } finally {
    shared.journal = undefined;
  }
}

/** Save a weak association before a transaction changes it. */
export function journalWeakMap<K extends object, V>(map: WeakMap<K, V>, key: K): void {
  const journal = shared.journal;

  if (!journal) return;
  const previous = map.get(key), had = map.has(key);
  journal.undo.push(() => {
    if (had) map.set(key, previous!);
    else map.delete(key);
  });
}

export function watchRecording(stream: StreamInterface, owner?: RecordingOwner): void {
  journalWeakMap(shared.owners, stream);

  if (owner) shared.owners.set(stream, owner);
  else shared.owners.delete(stream);
}

/** Capture generated origin on the actual library recording, independently
 * of any later attachment or activity ownership decision. */
export function markGeneratedGrid(stream: StreamInterface): void {
  if (streamGeneratedGrid in stream && stream[streamGeneratedGrid] instanceof Function) stream[streamGeneratedGrid]();
}

/** Cross-activity mutations inside an activity transaction are rejected before writes. */
export function beforeRecordingEdit(stream: StreamInterface): boolean {
  const journal = shared.journal;

  if (!journal) return shared.owners.has(stream);
  const owner = shared.owners.get(stream)?.activity();

  if (owner && owner !== journal.activity) throw new Error('Cannot edit another activity inside a coordinated edit');
  journal.capture(stream);

  return true;
}

export function afterRecordingEdit(stream: StreamInterface): void {
  shared.owners.get(stream)?.changed(stream.type);
}

/** Cross-module weak cache for calculation evidence. */
export function sharedWeakMap<K extends object, V>(name: string): WeakMap<K, V> {
  const key = Symbol.for(`@sports-alliance/sports-lib/${name}`);
  // SAFETY: Each library-owned registered key has a single declared weak-map value type.
  const scope = globalThis as typeof globalThis & { [key: symbol]: WeakMap<K, V> | undefined };

  return (scope[key] ??= new WeakMap());
}
