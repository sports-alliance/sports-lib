import type { NativeStatMetadata } from '../stats/native-stat-metadata';
import { CreatorJSONInterface } from '../creators/creator.json.interface';
import { IntensityZonesJSONInterface } from '../intensity-zones/intensity-zones.json.interface';
import { LapJSONInterface } from '../laps/lap.json.interface';
import { DataJSONInterface } from '../data/data.json.interface';
import { StreamJSONInterface } from '../streams/stream';
import { ActivityTypes } from './activity.types';
import { SwimLengthJSONInterface } from '../swim-lengths/swim-length.json.interface';
import type { DiveSourceRecordsJSONInterface } from './dive-source-records';
import type { ActivityRecordingTimeline, AppliedRecordingWindow } from './activity-recording-timeline';
import type { RebuildableStreamJSON } from './activity-json-derived';
import type { NativePowerCapacityCurveAssociation } from './activity-calculation-evidence';
import type { ActivityCalculationStateJSON } from './activity-calculation-state-json';
import type { TimingReconstructionJSON } from '../events/utilities/tss/scoring-duration';
import type { ActivityParsingOptionsInput, ActivityParsingTssOptions } from './activity-parsing-options';

export type { TimingReconstructionJSON, LegacyTimingValue } from '../events/utilities/tss/scoring-duration';

export interface ActivityRecordingJSON extends NativeStatMetadata {
  timeline: ActivityRecordingTimeline;
  /** Original precise recording clock temporarily inactive after a Date edit. */
  retainedTimeline?: AppliedRecordingWindow;
  /** Calculation options without parser-only physiological calibration. */
  options: Pick<ActivityParsingOptionsInput, 'streams' | 'generateUnitStreams' | 'maxActivityDurationDays' | 'deviceInfoMode'> & { tss?: Pick<ActivityParsingTssOptions, 'enableHeuristicFallbacks'> };
  calculationVersion: 1;
  /** Calculation status for an owned generated HR or Power score. The optional
   * legacy algorithm tag is accepted on read; version 1 uses the estimate bit.
   * For a non-estimated power score, powerCoverage identifies its applied policy. */
  trainingStressScoreStatus?: { version: 1; score: number; method: 'HR' | 'POWER'; estimated: boolean; hrAlgorithm?: 'BANISTER' | 'THRESHOLD';
    powerCoverage?: 'supported-measurement' | 'reported-normalized-power' };
  calculationState?: ActivityCalculationStateJSON;
  rebuildStreams?: RebuildableStreamJSON[];
  /** Original parent when a generated unit has two competing conversion paths. */
  unitConversionParents?: { type: string; parent: string }[];
  powerCurveShared?: true;
  /** Independent exact short-power association for ratio-relevant generated native curves. */
  powerCapacityCurve?: NativePowerCapacityCurveAssociation;
  fileActiveDuration?: number | null;
  /** Current reconstructed clock or independent former-window timing summaries. */
  timingReconstruction?: TimingReconstructionJSON;
  /** Owned elapsed summaries derived directly from the applied millisecond Dates. */
  elapsedDateStatTypes?: string[];
  recordedPoolHeartRate?: true;
  preparedDisplay?: true;
}


export interface ActivityJSONInterface {
  schemaVersion?: 1;
  recording?: ActivityRecordingJSON;
  id?: string;
  name: string | null;
  startDate: number;
  endDate: number;
  type: ActivityTypes;
  powerMeter: boolean;
  trainer: boolean;
  powerCurve?: DataJSONInterface | null;
  stats: DataJSONInterface;
  streams: StreamJSONInterface[] | { [key: string]: (number | null)[] };
  laps: LapJSONInterface[];
  swimLengths?: SwimLengthJSONInterface[];
  creator: CreatorJSONInterface;
  intensityZones: IntensityZonesJSONInterface[];
  events: DataJSONInterface[];
  /** Structured FIT gas and tank records, when the activity includes them. */
  diveSourceRecords?: DiveSourceRecordsJSONInterface;
}
