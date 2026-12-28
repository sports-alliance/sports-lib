import type { NativeAggregationEvidence } from '../activities/activity-calculation-evidence';
import type { NativeStatMetadata } from '../stats/native-stat-metadata';
import { DataJSONInterface } from '../data/data.json.interface';
import { Privacy } from '../privacy/privacy.class.interface';
import { ActivityJSONInterface } from '../activities/activity.json.interface';
import { FileType } from './adapters/file-type.enum';

/** Compact evidence for one native event measurement or located total. Contributor
 * indices refer to the activities of the enclosing native event. A fingerprint
 * is present when the actual eligible readings contributed to reconciliation. */
export interface EventObservationOverlapJSON {
  family: string;
  /** Omitted for historical observation-count proofs. */
  weighting?: 'measurement-integral' | 'increment-total' | 'rolling-window-fourth-power';
  /** Retained contributor observation bounds and internal support gaps use that contributor’s local clock. */
  members: { activity: number; basis: string; fingerprint?: string; bounds?: { start: number; end: number }; gaps?: { start: number; end: number }[]; coversUnion?: true }[];
  /** Fingerprint of the aligned reconciled multiset, when all originals are available. */
  reconciledFingerprint?: string;
  /** Consistency fingerprint of the original reconciled result and contributor associations. */
  associationFingerprint?: string;
  /** Null represents a confirmed unresolved conflict. */
  result: { numerator: number; denominator: number; exact?: NonNullable<NativeAggregationEvidence['exact']> & { divisor?: string } } | null;
}

export interface EventJSONInterface extends NativeStatMetadata {
  schemaVersion?: 1;
  staleCalculations?: true;
  powerCurveShared?: true;
  /** Separate property mirrored from the contributing activity curve. */
  powerCurveGenerated?: true;
  /** Reconciled measurement components whose original measurements were omitted. */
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
