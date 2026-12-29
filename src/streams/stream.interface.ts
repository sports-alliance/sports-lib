import { SerializableClassInterface } from '../serializable/serializable.class.interface';
import { StreamIntervalSupport, StreamJSONInterface } from './stream';
import type { StreamJSONOptions } from './recording-json';
import { StreamFilterInterface } from './stream.filter.interface';
import {
  NativeSample,
  NativeSampleInput,
  SampleId,
  SampleValidity,
  NativeSampleRange,
  NativeSampleVisitor,
  NativeSampling,
  NativeTimingEvidence,
  StreamSamplingOptions
} from './native-stream';

/** Native timestamped observations with historical one-second compatibility reads. */
export interface StreamInterface extends SerializableClassInterface {
  /** Type of the stream. Use a canonical `Data*.type` string such as `Distance` or `Heart Rate`. */
  type: string;

  /**
   * Instructs the stream to use a specific filter when asking for data
   * @param filter
   */
  useFilter(filter: StreamFilterInterface): this;

  /**
   * Removes any filter that is used on the Streamm
   */
  clearFilters(): this;

  /**
   * Checks if a stream has a filter
   */
  hasFilter(): boolean;

  /**
   * Get's back the streams data as an array
   * @param onlyNumeric
   * @param filterInfinity
   */
  getData(onlyNumeric?: boolean, filterInfinity?: boolean): (number | null)[];

  /**
   * Sets the data for this stream
   * @param data
   */
  setData(data: (number | null)[]): this;

  /** Built-in streams support explicit identity-based edits. Structural providers may opt in. */
  updateSample?(id: SampleId, value: number | null, validity?: SampleValidity): this;
  insertSample?(sample: NativeSampleInput): SampleId;
  removeSample?(id: SampleId): this;
  replaceSamples?(samples: readonly NativeSampleInput[]): this;

  /** Optional unfiltered interval evidence for calculated rates. Library preparation retains available validated weights and observes subsequent published corrections. Filtered reads cannot use these weights. */
  getIntervalSupport?(): StreamIntervalSupport | undefined;

  /**
   * Gets the data based / offset on a startDate
   * @param startDate
   * @param onlyNumeric
   * @param filterInfinity
   */
  getStreamDataByTime(startDate: Date, onlyNumeric?: boolean, filterInfinity?: boolean): StreamDataItem[];

  /**
   * Gets the data offset on a time
   * @param offset
   * @param onlyNumeric
   * @param filterInfinity
   */
  getStreamDataByDuration(offset?: number, onlyNumeric?: boolean, filterInfinity?: boolean): StreamDataItem[];

  /**
   * Checks if the speed is exportable
   * - It should not be speed derived stream
   * - It should not be unit derived stream
   * - It should not be GNSS distance and other types on blacklist
   */
  isExportable(): boolean;

  toJSON(options?: StreamJSONOptions): StreamJSONInterface;
}

/** Native-capable stream contract. Existing structural StreamInterface implementations remain valid. */
export interface NativeStreamInterface extends StreamInterface {
  getData(onlyNumeric?: boolean, filterInfinity?: boolean): (number | null)[];
  getData(options: StreamSamplingOptions): readonly (number | null)[];
  /** Original eligible compatibility grid, independent of filters and display transforms. */
  getUnfilteredData(): readonly (number | null)[];
  /** Optional display-only capabilities for activity preparation. Preserve recording and revision. */
  getUnfilledCompatibilityData?(): readonly (number | null)[];
  getUnfilteredCompatibilityData?(): readonly (number | null)[];
  setCompatibilityTransform?(values: readonly (number | null)[]): void;
  setCompatibilityFill?(values: readonly (number | null)[]): void;
  /** Original observations in nondecreasing timestamp order, preserving the order and identity of ties. */
  getSamples(range?: NativeSampleRange): readonly NativeSample[];
  forEachSample(visitor: NativeSampleVisitor, range?: NativeSampleRange): void;
  getNativeSampling(): NativeSampling;
  getNativeTimingEvidence(): NativeTimingEvidence | undefined;
  getRecordingRevision(): number;
  releaseCachedViews(): void;
  clone(type?: string): NativeStreamInterface;
  setDataAtIndex(index: number, value: number): this;
}

// Perhaps convert due to https://www.amcharts.com/docs/v4/concepts/performance/
export interface StreamDataItem {
  /**
   * The time of the value
   * Can be time as of date or just time in ms
   */
  time: number;

  value: number | null;
}
