import { StreamDataItem, StreamInterface, NativeStreamInterface } from './stream.interface';
import { isNumber } from '../events/utilities/helpers';
import { DynamicDataLoader } from '../data/data.store';
import { StreamFilterInterface } from './stream.filter.interface';

import {
  NativeObservations,
  NativeSample,
  NativeSampleInput,
  NativeSampleRange,
  NativeSampleVisitor,
  NativeSampling,
  NativeTimingEvidence,
  StreamSamplingOptions,
  sampleValidity,
  validateSampleRange
} from './native-stream';
import { sampleBuckets, samplingRequest } from './stream-sampling';
import { streamRead, StreamReadKind } from './stream-internal';

export class Stream implements StreamInterface {
  public readonly type: string;
  protected data: (number | null)[] = [];
  private native: NativeObservations | undefined = undefined;
  private intervalSupport?: StreamIntervalSupport;
  protected revision = 0;
  private compatibility: (number | null)[] | undefined = undefined;
  private compatibilityTransform: (number | null)[] | undefined = undefined;
  private compatibilityFill: (number | null)[] | undefined = undefined;
  private defaultRead: (number | null)[] | undefined = undefined;
  private dataProtected = false;
  private customViews: Map<string, (number | null)[]> | undefined = undefined;
  protected filter: StreamFilterInterface | null = null;

  /** Legacy one-second input: ownership is copied and original measurement provenance is unknown. */
  constructor(type: string, data?: (number | null)[], intervalSupport?: StreamIntervalSupport) {
    this.type = type;

    if (data) this.data = copyGrid(data);
    this.intervalSupport = validateIntervalSupport(this.data, intervalSupport);
  }

  /** Create a stream from ordered, activity-relative observations before any projection or filling. */
  static fromSamples(type: string, samples: readonly NativeSampleInput[], timing?: NativeTimingEvidence): NativeStreamInterface & Stream {
    const result = new Stream(type);
    result.native = new NativeObservations(samples, timing);

    // SAFETY: The factory constructs the built-in implementation, which supports the native overload.
    return result as NativeStreamInterface & Stream;
  }

  /** Independently owned original recording with the same sample identities and timing.
   * A custom display subclass must implement its own same-type clone. A renamed
   * recording is a plain stream suitable for deriving another metric. */
  clone(type = this.type): Stream {
    if (type === this.type && this.getData !== Stream.prototype.getData) throw new Error('Custom display requires clone()');

    const result = this.hasNativeObservations()
      ? Stream.fromSamples(type, this.getSamples(), this.getNativeTimingEvidence())
      : new Stream(type, this.data, this.intervalSupport);

    result.revision = this.revision;

    if (this.compatibilityTransform) result.setCompatibilityTransform(this.compatibilityTransform);

    return result;
  }

  /** Revision of the current original recording. View creation and filter changes do not change it. */
  getRecordingRevision(): number {
    return this.revision;
  }

  /** Physical timestamp storage layout. Acquisition timing is exposed separately. */
  getNativeSampling(): NativeSampling {
    return this.native?.sampling ?? { kind: 'regular', start: 0, interval: 1000 };
  }

  getNativeTimingEvidence(): NativeTimingEvidence | undefined {
    return this.native?.timing;
  }

  /** Original positions, including exact duplicate ordering. Legacy missing slots are omitted. */
  getSamples(range?: NativeSampleRange): readonly NativeSample[] {
    const result: NativeSample[] = [];
    this.forEachSample((value, time, id, validity, origin, evidence) => {
      result.push({ value, time, id, validity, origin, evidence });
    }, range);

    return result;
  }

  /** Visit native observations in source order without allocating per-sample objects. */
  forEachSample(visitor: NativeSampleVisitor, range?: NativeSampleRange): void {
    validateSampleRange(range);

    if (this.native) {
      this.native.forEach(visitor, range);

      return;
    }

    const start = Math.max(0, Math.ceil((range?.start ?? 0) / 1000));
    const end = Math.min(this.data.length, Math.ceil((range?.end ?? this.data.length * 1000) / 1000));

    for (let index = start; index < end; index++) {
      const value = this.data[index];

      if (value == null) continue;
      const duration = this.intervalSupport?.durations[index];
      visitor(
        value,
        index * 1000,
        index,
        sampleValidity(value),
        this.intervalSupport ? 'calculated' : 'unknown',
        duration != null
          ? { interval: { direction: this.intervalSupport!.direction, durationMs: duration * 1000 } }
          : undefined
      );
    }
  }

  protected lastNativeTime(): number | undefined {
    if (this.native) return this.native.lastTime();

    return this.data.length ? (this.data.length - 1) * 1000 : undefined;
  }

  clearFilters(): this {
    this.filter = null;
    this.releaseCachedViews();

    return this;
  }

  useFilter(filter: StreamFilterInterface): this {
    this.filter = filter;
    this.releaseCachedViews();

    return this;
  }

  hasFilter(): boolean {
    return !!this.filter;
  }

  /** Cached unfiltered legacy projection. Consumers must treat the returned array as immutable. */
  getUnfilteredData(): readonly (number | null)[] {
    return this.protect(this.getOriginalGrid());
  }

  private getOriginalGrid(): (number | null)[] {
    if (!this.native) return this.data;

    if (!this.compatibility) {
      const layout = this.native.sampling;

      if (layout.kind === 'regular' && layout.start === 0 && layout.interval === 1000 && !this.native.hasInvalid) {
        this.compatibility = this.native.values;

        return this.compatibility;
      }

      const length = Math.max(0, Math.round((this.native.lastTime() ?? -1000) / 1000) + 1);

      if (length > 10_000_000) throw new RangeError('Compatibility view is too large');
      const values: (number | null)[] = Array(length).fill(null);
      this.native.forEach((value, time, _id, validity) => {
        const index = Math.round(time / 1000);

        if (index >= 0 && validity === 'valid') values[index] = value;
      });
      this.compatibility = values;
    }

    return this.compatibility;
  }

  private protect(values: (number | null)[]): (number | null)[] {
    if (values === this.data) this.dataProtected = true;

    if (!Object.isFrozen(values)) Object.freeze(values);

    return values;
  }

  /** @internal Read-only access for library calculations without a public snapshot. */
  private [streamRead](kind: StreamReadKind, honorOverride = true): readonly (number | null)[] {
    if (kind === 'recorded') return this.getOriginalGrid();
    const unfilled = this.compatibilityTransform ?? this.getOriginalGrid();

    if (kind === 'unfilled') return unfilled;
    const display = this.compatibilityFill ?? unfilled;

    if (kind === 'filtered' && honorOverride && this.getData !== Stream.prototype.getData) return this.getData();

    return kind === 'filtered' && this.filter ? this.filter.filterData(display.slice()) : display;
  }

  /** Whether this stream holds explicitly timestamped observations. */
  hasNativeObservations(): boolean {
    return this.native !== undefined;
  }

  /** Unfilled compatibility grid after a deliberate display-only shape. */
  getUnfilledCompatibilityData(): readonly (number | null)[] {
    return this.protect(this.compatibilityTransform ?? this.getOriginalGrid());
  }

  /** Unfiltered display compatibility grid, including a prepared activity fill. */
  getUnfilteredCompatibilityData(): readonly (number | null)[] {
    return this.protect(this.compatibilityFill ?? this.compatibilityTransform ?? this.getOriginalGrid());
  }

  /** @internal Apply display shaping without replacing recording observations or timing. */
  setCompatibilityTransform(values: readonly (number | null)[]): void {
    this.compatibilityTransform = this.ownDisplay(values, this.getOriginalGrid());
    this.compatibilityFill = undefined;
    this.defaultRead = undefined;
  }

  /** @internal Discard activity-specific filling before attaching an independent recording. */
  clearCompatibilityFill(): void {
    this.compatibilityFill = undefined;
    this.defaultRead = undefined;
  }

  /** @internal Apply activity-derived display filling independently of the recording. */
  setCompatibilityFill(values: readonly (number | null)[]): void {
    this.compatibilityFill = this.ownDisplay(values, this.compatibilityTransform ?? this.getOriginalGrid());
    this.defaultRead = undefined;
  }

  private ownDisplay(
    values: readonly (number | null)[],
    original: readonly (number | null)[]
  ): (number | null)[] | undefined {
    if (values.length === original.length) {
      let equal = true;

      for (let index = 0; index < values.length; index++) {
        const value = values[index];

        if (
          !Object.is(value, original[index]) ||
          (value === undefined &&
            Object.prototype.hasOwnProperty.call(values, index) !==
              Object.prototype.hasOwnProperty.call(original, index))
        ) {
          equal = false;
          break;
        }
      }

      if (equal) return undefined;
    }

    return copyGrid(values);
  }

  /** Legacy overridable one-second read. Native factory streams also expose the sampling overload. */
  getData(onlyNumeric?: boolean, filterInfinity?: boolean): (number | null)[];
  getData(onlyNumeric?: boolean | StreamSamplingOptions, filterInfinity?: boolean): readonly (number | null)[] {
    if (arguments.length === 0 || !onlyNumeric && !filterInfinity) return this.defaultRead ?? this.readCompatibility();

    return this.readData(onlyNumeric ?? false, filterInfinity ?? false);
  }

  private readData(onlyNumeric: boolean | StreamSamplingOptions, filterInfinity: boolean): readonly (number | null)[] {
    if (onlyNumeric !== true && onlyNumeric !== false) {
      if (this.getData !== Stream.prototype.getData) throw new TypeError('Use getSampledData()');

      return this.getSampledData(onlyNumeric);
    }

    // A subclass can delegate its boolean overload to super without reentering its override.
    const values = this[streamRead]('filtered', false);

    return values.filter(dataItem => !this.shouldDataBeFiltered(dataItem, onlyNumeric, filterInfinity));
  }

  private readCompatibility(): (number | null)[] {
    const original = this.compatibilityFill ?? this.compatibilityTransform ?? this.getOriginalGrid();

    // Consumer filters receive detached data and may change between calls.
    if (this.filter) return this.filter.filterData(original.slice());
    this.defaultRead = this.protect(original);

    return this.defaultRead;
  }

  /** Read frozen native buckets independently of subclass display overrides and historical filters. */
  getSampledData(options: StreamSamplingOptions): readonly (number | null)[] {
    const request = samplingRequest(options, this.lastNativeTime());
    const key = JSON.stringify(request);
    const cached = this.customViews?.get(key);

    if (cached) return cached;

    const view = sampleBuckets(
      request,
      (visitor, range) => this.forEachSample(visitor, range),
      this.getNativeTimingEvidence()
    );

    Object.freeze(view);

    // At most four 50k-slot views are retained. Larger requests are served without caching.
    if (view.length <= 50_000) {
      const cache = (this.customViews ??= new Map());

      if (cache.size >= 4) cache.delete(cache.keys().next().value!);
      cache.set(key, view);
    }

    return view;
  }

  /** Release derived compatibility and custom views without altering native observations. */
  releaseCachedViews(): void {
    this.compatibility = undefined;
    this.defaultRead = undefined;
    this.customViews = undefined;
  }

  /** Explicitly replace the recording with legacy one-second data. */
  setData(data: (number | null)[]): this {
    this.data = copyGrid(data);
    this.dataProtected = false;
    this.native = undefined;
    this.recordingChanged();

    return this;
  }

  /** Update a legacy grid position. Native observations require identity-based edits (milestone 2). */
  setDataAtIndex(index: number, value: number): this {
    if (this.native) throw new Error('Cannot edit native observations by compatibility index');

    if (!Number.isSafeInteger(index) || index < 0 || index >= 0xffffffff)
      throw new RangeError('Invalid compatibility grid index');

    // A public read may hold the old frozen array. Copy only on the first write after that read.
    if (this.dataProtected) {
      this.data = this.data.slice();
      this.dataProtected = false;
    }

    this.data[index] = value;
    this.recordingChanged();

    return this;
  }

  private recordingChanged(): void {
    this.revision++;
    this.intervalSupport = undefined;
    this.compatibilityTransform = undefined;
    this.compatibilityFill = undefined;
    this.releaseCachedViews();
  }

  /** Duration represented by each calculated sample. Filters cannot reuse the original weights. */
  getIntervalSupport(): StreamIntervalSupport | undefined {
    return this.filter ? undefined : this.intervalSupport;
  }

  /** Original interval evidence for explicit unfiltered compatibility transformations. */
  getUnfilteredIntervalSupport(): StreamIntervalSupport | undefined {
    return this.intervalSupport;
  }

  getStreamDataByTime(startDate: Date, onlyNumeric = false, filterInfinity = false): StreamDataItem[] {
    return this[streamRead]('filtered').reduce(
      (accu, dataItem, index) => {
        if (this.shouldDataBeFiltered(dataItem, onlyNumeric, filterInfinity)) {
          return accu;
        }

        accu.push({
          time: startDate.getTime() + index * 1000,
          value: dataItem
        });

        return accu;
      },
      <StreamDataItem[]>[]
    );
  }

  getStreamDataByDuration(offset = 0, onlyNumeric = false, filterInfinity = false): StreamDataItem[] {
    return this[streamRead]('filtered').reduce(
      (accu, dataItem, index) => {
        if (this.shouldDataBeFiltered(dataItem, onlyNumeric, filterInfinity)) {
          return accu;
        }

        accu.push({
          time: index * 1000 + (offset || 0),
          value: dataItem
        });

        return accu;
      },
      <StreamDataItem[]>[]
    );
  }

  isExportable(): boolean {
    return (
      !DynamicDataLoader.isUnitDerivedDataType(this.type) &&
      !DynamicDataLoader.isSpeedDerivedDataType(this.type) &&
      !DynamicDataLoader.isBlackListedStream(this.type)
    );
  }

  /** Export the unfiltered legacy projection until the native JSON lifecycle is introduced. */
  toJSON(): StreamJSONInterface {
    const json: StreamJSONInterface = { type: this.type, data: this[streamRead]('display').slice() };

    if (this.type === 'IBI') json.sampling = '1Hz';

    const support = this.intervalSupport;

    if (support) {
      json.intervalSupport = {
        direction: support.direction,
        durations: this.compatibilityTransform
          ? json.data.map((value, index) => Number.isFinite(value) ? support.durations[index] ?? null : null)
          : support.durations.slice()
      };
    }

    return json;
  }

  private shouldDataBeFiltered(data: any, onlyNumeric: boolean, filterInfinity: boolean): boolean {
    return (onlyNumeric && !isNumber(data)) || (filterInfinity && (data === Infinity || data === -Infinity));
  }
}

export interface StreamJSONInterface {
  /** IBI only: a one-second chart stream, ineligible for beat analysis. Omitted on raw/legacy beat arrays. */
  sampling?: '1Hz';
  /** IBI only: interval end times in milliseconds relative to activity start. */
  sampleTimes?: number[];
  type: string;
  data: (number | null)[];
  /** Optional calculation evidence; retain it when persisting generated streams. */
  intervalSupport?: StreamIntervalSupport;
}

/** Nonoverlapping elapsed-clock intervals represented by generated rate samples.
 * `ending` places the rate at the right endpoint; `starting` places it at the left.
 * A null duration means no calculated interval at that index. No missing sensor values are filled.
 */
export interface StreamIntervalSupport {
  direction: 'starting' | 'ending';
  durations: (number | null)[];
}

/** Copy externally supplied grids without invoking caller-controlled array species or filling holes. */
function copyGrid(values: readonly (number | null)[]): (number | null)[] {
  const copy: (number | null)[] = new Array(values.length);

  for (let index = 0; index < values.length; index++) {
    if (index in values) copy[index] = values[index];
  }

  return copy;
}

function validateIntervalSupport(
  data: (number | null)[],
  evidence?: StreamIntervalSupport
): StreamIntervalSupport | undefined {
  if (
    !evidence ||
    !['starting', 'ending'].includes(evidence.direction) ||
    !Array.isArray(evidence.durations) ||
    evidence.durations.length !== data.length
  )
    return undefined;
  let previousEnd = 0;

  for (let i = 0; i < data.length; i++) {
    const duration = evidence.durations[i];

    if (duration === null) continue;

    if (
      typeof duration !== 'number' ||
      !Number.isInteger(duration) ||
      duration <= 0 ||
      typeof data[i] !== 'number' ||
      !Number.isFinite(data[i])
    )
      return undefined;
    const start = evidence.direction === 'starting' ? i : i - duration;
    const end = start + duration;

    if (start < previousEnd || end >= data.length) return undefined;
    previousEnd = end;
  }

  const durations = copyGrid(evidence.durations);
  Object.freeze(durations);

  return Object.freeze({ direction: evidence.direction, durations });
}
