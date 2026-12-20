import type { RecordingWindow } from '../streams/recording-transform';
import { TimingValidity } from '../duration/timing-validity';
export interface SwimLengthJSONInterface {
  /** Exact activity-relative row bounds in schema version 1. */
  recordingBounds?: RecordingWindow;
  /** Original row endpoints relative to their own integral Date bounds; present on a retained fractional source row. */
  sourceDateOffsets?: RecordingWindow;
  sourceLength?: Readonly<SwimLengthJSONInterface>;
  /** Rejected source timing, retained independently of usable values. */
  timingValidity?: TimingValidity;
  index: number;
  lapIndex: number | null;
  startDate: number;
  endDate: number;
  type: string;
  stroke: string | null;
  strokes: number | null;
  elapsedTime: number | null;
  timerTime: number | null;
  distance: number | null;
  poolLength: number | null;
  avgSpeed: number | null;
  /** Average stroke rate in spm. The key is retained for stored JSON compatibility. */
  avgCadence: number | null;
  avgHeartRate: number | null;
  maxHeartRate: number | null;
  swolf: number | null;
  calories: number | null;
}
