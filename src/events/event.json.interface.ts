import type { NativeStatMetadata } from '../stats/native-stat-metadata';
import { DataJSONInterface } from '../data/data.json.interface';
import { Privacy } from '../privacy/privacy.class.interface';
import { ActivityJSONInterface } from '../activities/activity.json.interface';
import { FileType } from './adapters/file-type.enum';

/** Compact evidence for one native event observation-count mean. Contributor
 * indices refer to the activities of the enclosing native event. A fingerprint
 * is present when the actual eligible readings contributed to reconciliation. */
export interface EventObservationOverlapJSON {
  family: string;
  /** A separately retained individual can include its eligible observation bounds on its local clock. */
  members: { activity: number; basis: string; fingerprint?: string; bounds?: { start: number; end: number } }[];
  /** Fingerprint of the aligned reconciled multiset, when all originals are available. */
  reconciledFingerprint?: string;
  /** Null represents a confirmed unresolved conflict. */
  result: { numerator: number; denominator: number } | null;
}

export interface EventJSONInterface extends NativeStatMetadata {
  schemaVersion?: 1;
  staleCalculations?: true;
  powerCurveShared?: true;
  /** Separate property mirrored from the contributing activity curve. */
  powerCurveGenerated?: true;
  /** Reconciled observation components whose original measurements were omitted. */
  observationOverlaps?: EventObservationOverlapJSON[];
  id?: string;
  name: string;
  srcFileType: FileType;
  description: string | null;
  isMerge: boolean;
  privacy: Privacy;
  powerCurve?: DataJSONInterface | null;
  startDate: number;
  endDate: number;
  stats: DataJSONInterface;
  activities: ActivityJSONInterface[];
}
