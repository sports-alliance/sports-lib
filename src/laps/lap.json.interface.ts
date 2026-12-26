import type { NativeStatMetadata } from '../stats/native-stat-metadata';
import type { RecordingWindow } from '../streams/recording-transform';
import { TimingValidity } from '../duration/timing-validity';
import { DataJSONInterface } from '../data/data.json.interface';

export interface LapJSONInterface extends NativeStatMetadata {
  /** Exact activity-relative row bounds in schema version 1. */
  recordingBounds?: RecordingWindow;
  /** Former exact row and Date association while generated results await recalculation. */
  pendingRecordingBounds?: RecordingWindow & { readonly dateStart: number; readonly dateEnd: number; readonly activityDateStart: number; readonly originFractionMs: number };
  /** Original row endpoints relative to their own integral Date bounds; present on a retained fractional source row. */
  sourceDateOffsets?: RecordingWindow;
  sourceLap?: Readonly<LapJSONInterface>;
  /** Rejected source timing, retained independently of usable values. */
  timingValidity?: TimingValidity;
  /** Source identifier, preserved by native JSON hydration when a nonnegative safe integer; not a row ordinal. */
  lapId: number;
  startDate: number;
  endDate: number;
  startIndex: number | null;
  endIndex: number | null;
  type: string;
  stats: DataJSONInterface;
}
