import { StreamDataItem, StreamInterface, NativeStreamInterface } from './stream.interface';
import { isNumber } from '../events/utilities/helpers';
import { DynamicDataLoader } from '../data/data.store';
import { StreamFilterInterface } from './stream.filter.interface';

import {
  NativeObservations,
  NativeObservationColumns,
  NativeSample,
  NativeSampleInput,
  NativeSampleRange,
  NativeSampleVisitor,
  NativeSampling,
  NativeTimingEvidence,
  SampleId,
  SampleValidity,
  StreamSamplingOptions,
  sampleValidity,
  sameSampleEvidence,
  validateSampleRange
} from './native-stream';
import { matchesPoolLengthProjection } from './pool-length-projection';
import { acquisitionProjection, retainedSupportUsesAcquisitionClock } from './recording-clock';
import { reconcileCounterResets } from './counter-rebase';
import { DataDistance } from '../data/data.distance';
import { DataGNSSDistance } from '../data/data.gnss-distance';
import { sampleBuckets, samplingRequest } from './stream-sampling';
import { chartGradePair, compatibilityCell, copyGrid, nativeProjectionLength, matchesProjectedIntervalSupport, projectIntervalSupport, sameGrid, streamRead, StreamReadKind, validateIntervalSupport } from './stream-internal';
import type { ImportedFillTimesJSON } from '../events/utilities/imported-sensor-fill-times';
import type { ActivityCalculationEvidence, ConfirmedPaceExclusion } from '../activities/activity-calculation-evidence';
import type { AppliedRecordingWindow } from '../activities/activity-recording-timeline';
import type { SuuntoHeartRateSelectionJSON } from '../activities/activity-calculation-state-json';
import { afterRecordingEdit, beforeRecordingEdit, streamGeneratedGrid, streamSnapshot, streamUnitConversionParent, type UnitConversionParentEvidence } from './recording-edits';
import { decodeObservations, decodeProjectionValues, decodeRecordingValues, encodeObservations, encodeRecordingValues, MAX_JSON_STREAM_VALUES, NATIVE_JSON_VERSION, requireJSONIndex, requireJSONRecord, validateClosingDisplayJSON, StreamJSONOptions, StreamProjectionJSON, StreamRecordingJSON, validateRecordingJSON } from './recording-json';

/** The concrete built-in native factory result, including independently cloned recordings. */
export type NativeStream = { clone(type?: string): NativeStream } & NativeStreamInterface & Stream;

const uneditedCalculatedGrid: ReadonlySet<number> = new Set<number>();

export class Stream implements StreamInterface {
  public readonly type: string;
  protected data: (number | null)[] = [];
  /** @internal @hidden */
  protected native: NativeObservations | undefined = undefined;
  /** @internal @hidden */
  protected nextEditId?: number;
  /** @internal @hidden */
  protected issuedIds?: ReadonlySet<SampleId>;
  private intervalSupport?: StreamIntervalSupport;
  private calculatedGridEdits?: ReadonlySet<number>;
  /** @internal @hidden Evidence for a generated unit with competing conversion parents. */
  [streamUnitConversionParent]?: UnitConversionParentEvidence;
  private legacyIntervalProjection = false;
  private importedGridLength?: number;
  private importedProjectionDecimals?: number;
  private importedProjectionEnd?: number;
  private importedProjection?: (number | null)[];
  protected revision = 0;
  private compatibility: (number | null)[] | undefined = undefined;
  private compatibilityTransform: (number | null)[] | undefined = undefined;
  private compatibilityFill: (number | null)[] | undefined = undefined;
  private boundaryDisplay?: Readonly<{ index: number; value: number | null }>;
  // Keep the closing-point storage and derived display grid in the initial stream layout.
  private closingDisplayPoints?: readonly Readonly<{ time: number; value: number }>[] = undefined;
  private boundaryDisplayGrid?: (number | null)[] = undefined;
  private boundaryOwner?: symbol;
  private boundaryOnly = false;
  private heartRateZeroProjection = false;
  private defaultRead: (number | null)[] | undefined = undefined;
  private dataProtected = false;
  private customViews: Map<string, (number | null)[]> | undefined = undefined;
  protected filter: StreamFilterInterface | null = null;

  /** Legacy one-second input: ownership is copied and original measurement provenance is unknown. */
  constructor(type: string, data?: readonly (number | null)[], intervalSupport?: StreamIntervalSupport) {
    this.type = type;

    if (data) this.data = copyGrid(data);
    this.intervalSupport = validateIntervalSupport(this.data, intervalSupport);
  }

  /** Create a stream from ordered, activity-relative observations before any projection or filling. */
  static fromSamples(type: string, samples: readonly NativeSampleInput[], timing?: NativeTimingEvidence): NativeStream {
    const result = new Stream(type);
    result.native = new NativeObservations(samples, timing, undefined, type);

    // SAFETY: The factory constructs the built-in implementation, which supports the native overload.
    return result as NativeStream;
  }

  /** Retain activity bounds and, when needed, a source-specific legacy projection.
   * @internal
   * @hidden
   */
  static fromImportedSamples(type: string, samples: readonly NativeSampleInput[] | NativeObservationColumns, timing: NativeTimingEvidence,
    length: number, projection?: readonly (number | null)[], projectionDecimals?: number, projectionEnd?: number, intervalSupport?: StreamIntervalSupport): NativeStream {
    const stream = new Stream(type);
    stream.native = 'times' in samples ? new NativeObservations([], timing, samples, type) : new NativeObservations(samples, timing, undefined, type);
    // SAFETY: Both internal construction paths initialize the built-in native recording.
    const result = stream as NativeStream;
    result.importedGridLength = length;
    result.importedProjectionDecimals = projectionDecimals;
    result.importedProjectionEnd = projectionEnd;

    if (projection && !sameGrid(projection, result.getOriginalGrid())) {
      if (projection.length === result.getOriginalGrid().length && result.supportsSourceProjection(projection)) {
        result.importedProjection = copyGrid(projection);
        result.compatibility = undefined;
      } else result.setCompatibilityTransform(projection);
    }

    if (intervalSupport) stream.intervalSupport = validateIntervalSupport(result.getOriginalGrid(), intervalSupport);

    return result;
  }

  static {
    chartGradePair.create = (rawType, smoothType, raw, smooth, timing, length, end) => {
      const first = Stream.fromImportedSamples(rawType, raw, timing, length, undefined, undefined, end,
        projectIntervalSupport(raw, length, end));

      const weights = projectIntervalSupport(smooth, length, end);
      const second = new Stream(smoothType);
      second.native = new NativeObservations(smooth, timing, undefined, smoothType, { raw, source: first.native! });
      second.importedGridLength = length;
      second.importedProjectionEnd = end;

      // Keep editable streams independent even when their grid weights match.
      if (weights) second.intervalSupport = validateIntervalSupport(second.getOriginalGrid(), weights);

      return [first, second];
    };

    Object.freeze(chartGradePair);
  }

  /** The historical dense pool grid must be reproducible from the original length evidence. */
  private supportsSourceProjection(projection: readonly (number | null)[]): boolean {
    return matchesPoolLengthProjection(this.type, this.getSamples(), projection, this.native?.timing?.sourceId);
  }

  /** @internal @hidden Construct an independently rebased or clipped recording. */
  createLifecycleRecording(samples: readonly NativeSample[], timing: NativeTimingEvidence, length: number,
    projection?: readonly (number | null)[], intervalSupport?: StreamIntervalSupport, projectionEnd?: number, legacyIntervalProjection = false): NativeStream {
    const result = Stream.fromImportedSamples(this.type, samples, timing, length, projection, this.importedProjectionDecimals, projectionEnd);
    result.intervalSupport = validateIntervalSupport(result.getOriginalGrid(), intervalSupport);
    result.legacyIntervalProjection = legacyIntervalProjection;
    result.boundaryOnly = this.boundaryOnly && samples.length === 0;
    result.heartRateZeroProjection = this.heartRateZeroProjection;

    if (this[streamUnitConversionParent]) result[streamUnitConversionParent] = this[streamUnitConversionParent];
    result.copyLifecycleIdentity(this);

    return result;
  }

  /** A crop must not reissue an identity that referred to an excluded original observation. */
  protected copyLifecycleIdentity(source: Stream): void {
    const issued = new Set(source.issuedIds);
    source.forEachSample((_value, _time, id) => issued.add(id));
    this.issuedIds = issued;
    this.nextEditId = source.nextEditId;
    this.revision = source.revision + 1;
  }

  /** Independently owned original recording with the same sample identities and timing.
   * A custom display subclass must implement its own same-type clone. A renamed
   * recording is a plain stream suitable for deriving another metric. */
  clone(type = this.type): Stream {
    if (type === this.type && this.getData !== Stream.prototype.getData) throw new Error('Custom display requires clone()');

    const result = this.native ? new Stream(type) : this.hasNativeObservations()
      ? Stream.fromSamples(type, this.getSamples(), this.getNativeTimingEvidence())
      : new Stream(type, this.data, this.intervalSupport);

    // NativeObservations is immutable after construction. A recording replacement
    // assigns new storage to its owner, so clones can share original columns safely.
    result.native = this.native ?? result.native;
    result.calculatedGridEdits = this.calculatedGridEdits;

    if (this.native) result.intervalSupport = this.intervalSupport;
    result.legacyIntervalProjection = this.legacyIntervalProjection;
    result.revision = this.revision;
    result.nextEditId = this.nextEditId;
    result.issuedIds = this.issuedIds;
    result.importedGridLength = this.importedGridLength;
    result.importedProjectionDecimals = this.importedProjectionDecimals;
    result.importedProjectionEnd = this.importedProjectionEnd;

    if (this.importedProjection) result.importedProjection = copyGrid(this.importedProjection);

    if (this.compatibilityTransform) result.setCompatibilityTransform(this.compatibilityTransform);

    result.closingDisplayPoints = this.closingDisplayPoints;
    result.boundaryOnly = this.boundaryOnly;
    result.heartRateZeroProjection = type === this.type && this.heartRateZeroProjection;

    if (type === this.type) {
      if (this[streamUnitConversionParent]) result[streamUnitConversionParent] = this[streamUnitConversionParent];
      result.boundaryDisplay = this.boundaryDisplay;
      result.boundaryOwner = this.boundaryOwner;
    }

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

  /** Visit observations in nondecreasing timestamp order, retaining the order of ties, without constructing complete sample rows. */
  forEachSample(visitor: NativeSampleVisitor, range?: NativeSampleRange): void {
    validateSampleRange(range);

    if (this.native) {
      this.native.forEach(visitor, range);

      return;
    }

    const start = Math.max(0, Math.ceil((range?.start ?? 0) / 1000));
    const end = Math.min(this.data.length, Math.ceil((range?.end ?? this.data.length * 1000) / 1000));
    const calculated = !!this.calculatedGridEdits || !!this.intervalSupport;

    for (let index = start; index < end; index++) {
      const value = this.data[index];

      if (value == null) continue;
      const duration = this.intervalSupport?.durations[index];
      visitor(
        value,
        index * 1000,
        index,
        sampleValidity(value),
        this.calculatedGridEdits?.has(index) ? 'edited' : calculated ? 'calculated' : 'unknown',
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
    beforeRecordingEdit(this);
    this.filter = null;
    this.releaseCachedViews();

    return this;
  }

  useFilter(filter: StreamFilterInterface): this {
    beforeRecordingEdit(this);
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

  protected getOriginalGrid(): (number | null)[] {
    if (!this.native) return this.data;

    if (this.importedProjection) return this.importedProjection;

    if (!this.compatibility) {
      const layout = this.native.sampling;

      if (layout.kind === 'regular' && layout.start === 0 && layout.interval === 1000 && !this.native.hasInvalid && this.importedProjectionDecimals === undefined &&
          (this.importedGridLength === undefined || this.importedGridLength === this.native.values.length) &&
          (this.importedProjectionEnd === undefined || (this.native.lastTime() ?? 0) < this.importedProjectionEnd)) {
        this.compatibility = this.native.values;

        return this.compatibility;
      }

      this.compatibility = this.projectNativeGrid(this.native);
    }

    return this.compatibility;
  }

  /** A source-only projection keeps the same original clock and duplicate
   * ownership rule while omitting untouched calculated observations. */
  private projectNativeGrid(native: NativeObservations, sourceOnly = false): (number | null)[] {
    const length = nativeProjectionLength(native.lastTime(), this.importedGridLength, this.importedProjectionEnd);

    if (length > 10_000_000) throw new RangeError('Compatibility view is too large');
    const values: (number | null)[] = Array(length).fill(null);
    const scale = this.importedProjectionDecimals === undefined ? undefined : 10 ** this.importedProjectionDecimals;
    native.forEachValue((value, time, validity) => {
      const index = compatibilityCell(time, validity, this.importedProjectionEnd, this.importedGridLength !== undefined);

      if (index === undefined || index >= length) return;
      values[index] = validity === 'valid' ? scale === undefined ? value : Math.round(value! * scale) / scale : null;
    }, sourceOnly);

    return values;
  }

  private protect(values: (number | null)[]): (number | null)[] {
    if (values === this.data) this.dataProtected = true;

    if (!Object.isFrozen(values)) Object.freeze(values);

    return values;
  }

  /** @internal Read-only access for library calculations without a public snapshot. */
  private [streamRead](kind: StreamReadKind, honorOverride = true): readonly (number | null)[] {
    if (kind === 'recorded') return this.getOriginalGrid();

    if (kind === 'sensor-source') {
      if (this.native?.hasCalculated) return this.projectNativeGrid(this.native, true);

      if (this.calculatedGridEdits) {
        const values: (number | null)[] = Array(this.data.length).fill(null);

        for (const index of this.calculatedGridEdits) values[index] = this.data[index];

        return values;
      }

      return this.getOriginalGrid();
    }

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
    return this.protect(this.displayWithClosings(this.compatibilityTransform ?? this.getOriginalGrid()));
  }

  /** Unfiltered display compatibility grid, including a prepared activity fill. */
  getUnfilteredCompatibilityData(): readonly (number | null)[] {
    return this.protect(this.publicDisplayGrid());
  }

  /** @internal Preserve the historical HR-zero display marker using the same final cell owner as ordinary projection. */
  applyHeartRateZeroProjection(): void {
    if (!this.native) return;
    const projection = copyGrid(this.getOriginalGrid());

    this.native.forEachValue((value, time, validity) => {
      const index = compatibilityCell(time, validity, this.importedProjectionEnd);

      if (index !== undefined && index < projection.length) projection[index] = validity === 'valid' || value === 0 ? value : null;
    });
    this.heartRateZeroProjection = true;
    this.setCompatibilityTransform(projection);
  }

  /** @internal Replay an opted-in source projection after changing the recording clock. */
  reprojectHeartRateZero(): void {
    if (this.heartRateZeroProjection) this.applyHeartRateZeroProjection();
  }

  /** @internal Copy only prepared display fill between identical activity timelines. */
  copyPreparedDisplayTo(target: Stream): void {
    if (this.compatibilityFill) target.setCompatibilityFill(this.compatibilityFill);
  }

  /** @internal Whether public display includes an adjacent activity's point. */
  hasBoundaryDisplay(): boolean {
    return this.boundaryDisplay !== undefined;
  }

  /** @internal A display-only stream supplies no original measurement dependency. */
  isBoundaryDisplayOnly(): boolean {
    return this.boundaryOnly || !!this.closingDisplayPoints && (this.native ? this.native.values.length === 0 : !this.data.some(value => value != null));
  }

  /** @internal Retain a closing display cell on a subsequently derived recording. */
  transferBoundaryDisplay(target: Stream, index?: number): void {
    if (this.boundaryDisplay) target.setBoundaryDisplay(index ?? this.boundaryDisplay.index, this.boundaryDisplay.value);
  }

  /** @internal Adjacent display values belong to the importing activity, not independent attachments. */
  claimBoundaryOwner(owner: symbol): void {
    if (this.boundaryOwner && this.boundaryOwner !== owner) {
      this.boundaryDisplay = this.boundaryDisplayGrid = this.defaultRead = undefined;
    }

    this.boundaryOwner = owner;
  }

  /** @internal A shared point belongs to the adjacent recording; display it without supplying measurement support. */
  setBoundaryDisplay(index: number, value: number | null): void {
    if (!Number.isSafeInteger(index) || index < 0 || index >= this.getOriginalGrid().length)
      throw new RangeError('Invalid boundary display index');
    this.boundaryDisplay = Object.freeze({ index, value });
    this.boundaryOnly = this.native?.values.length === 0;
    this.boundaryDisplayGrid = this.defaultRead = undefined;
  }

  /** @internal Exact values retained separately from the measurement grid. */
  getClosingDisplayPoints(): readonly Readonly<{ time: number; value: number }>[] | undefined {
    return this.closingDisplayPoints;
  }

  /** @internal These points contribute to public display only, including after alignment. */
  setClosingDisplayPoints(points: readonly { time: number; value: number }[]): void {
    const length = this.getOriginalGrid().length;
    let previous = -Infinity;

    for (const { time, value } of points) {
      const index = compatibilityCell(time, 'valid', this.importedProjectionEnd);

      if (!Number.isFinite(time) || time < 0 || time < previous || index === undefined || index >= length || !Number.isFinite(value) && value !== Infinity && value !== -Infinity)
        throw new RangeError('Invalid native closing display point');
      previous = time;
    }

    this.closingDisplayPoints = points.length ? Object.freeze(points.map(point => Object.freeze({ ...point }))) : undefined;
    this.boundaryDisplayGrid = this.defaultRead = undefined;
  }

  /** @internal Unit conversions inherit the display point without making a measurement. */
  convertClosingDisplayTo(target: Stream, convert: (value: number) => number | null): void {
    if (!this.closingDisplayPoints) return;

    target.setClosingDisplayPoints(this.closingDisplayPoints.flatMap(({ time, value }) => {
      const converted = convert(value);

      return converted === null ? [] : [{ time, value: converted }];
    }));
  }

  private displayWithClosings(data: (number | null)[]): (number | null)[] {
    if (!this.closingDisplayPoints) return data;
    const display = copyGrid(data);

    for (const { time, value } of this.closingDisplayPoints) {
      const index = compatibilityCell(time, 'valid', this.importedProjectionEnd);

      if (index !== undefined && index < data.length && data[index] == null) display[index] = value;
    }

    return display;
  }

  private publicDisplayGrid(): (number | null)[] {
    const data = this.compatibilityFill ?? this.compatibilityTransform ?? this.getOriginalGrid();
    const boundary = this.boundaryDisplay;

    if (!boundary && !this.closingDisplayPoints) return data;

    if (!this.boundaryDisplayGrid) {
      const display = this.displayWithClosings(data);
      this.boundaryDisplayGrid = display === data ? copyGrid(data) : display;

      if (boundary) this.boundaryDisplayGrid[boundary.index] = boundary.value;
    }

    return this.boundaryDisplayGrid;
  }

  /** @internal Apply display shaping without replacing recording observations or timing. */
  setCompatibilityTransform(values: readonly (number | null)[]): void {
    this.compatibilityTransform = this.ownDisplay(values, this.getOriginalGrid());
    this.compatibilityFill = undefined;
    this.boundaryDisplayGrid = this.defaultRead = undefined;
  }

  /** @internal Discard activity-specific filling before attaching an independent recording. */
  clearCompatibilityFill(preservePadding = false): void {
    const length = preservePadding && this.native ? this.compatibilityFill?.length : undefined;
    this.compatibilityFill = undefined;
    this.boundaryDisplayGrid = this.defaultRead = undefined;

    if (length !== undefined) {
      const original = this.compatibilityTransform ?? this.getOriginalGrid();

      if (original.length < length) {
        const padded = copyGrid(original);
        padded.length = length;
        padded.fill(null, original.length);
        this.setCompatibilityFill(padded);
      }
    }
  }

  /** @internal Whether reopening must regenerate a prepared compatibility fill. */
  hasPreparedCompatibilityFill(): boolean {
    return this.compatibilityFill !== undefined;
  }

  /** @internal Apply activity-derived display filling independently of the recording. */
  setCompatibilityFill(values: readonly (number | null)[]): void {
    this.compatibilityFill = this.ownDisplay(values, this.compatibilityTransform ?? this.getOriginalGrid());
    this.boundaryDisplayGrid = this.defaultRead = undefined;
  }

  private ownDisplay(
    values: readonly (number | null)[],
    original: readonly (number | null)[]
  ): (number | null)[] | undefined {
    return sameGrid(values, original) ? undefined : copyGrid(values);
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
    const values = this.boundaryDisplay || this.closingDisplayPoints ? this.readCompatibility() : this[streamRead]('filtered', false);

    return values.filter(dataItem => !this.shouldDataBeFiltered(dataItem, onlyNumeric, filterInfinity));
  }

  private readCompatibility(): (number | null)[] {
    const original = this.publicDisplayGrid();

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
    this.clearViewCaches();
  }

  private clearViewCaches(): void {
    this.compatibility = undefined;
    this.boundaryDisplayGrid = this.defaultRead = undefined;
    this.customViews = undefined;
  }

  /** Update one original observation by identity; duplicate timestamps are independent. */
  updateSample(id: SampleId, value: number | null, validity = this.editedValidity(value)): this {
    const samples = Array.from(this.getSamples());
    const index = samples.findIndex(sample => sample.id === id);

    if (index < 0) throw new RangeError('Unknown sample identity');
    const prior = samples[index];

    const evidence = prior.evidence?.sourceValue === undefined && prior.evidence?.relativeCounterValue === undefined && prior.evidence?.movementCropRole !== 'non-owner' ? prior.evidence :
      { ...prior.evidence, sourceValue: undefined, relativeCounterValue: undefined, movementCropRole: prior.evidence?.movementCropRole === 'non-owner' ? undefined : prior.evidence?.movementCropRole };

    samples[index] = { ...prior, value, validity, origin: 'edited', evidence };
    this.commitSampleEdit(samples, this.nextEditId, false);

    return this;
  }

  /** Insert a new observation after existing ties, returning its stable identity. */
  insertSample(input: NativeSampleInput): SampleId {
    const samples = Array.from(this.getSamples());
    const ids = this.reserveIds(samples);
    let next = this.nextEditId ?? 0;
    let id = input.id;

    if (id === undefined) {
      do {
        if (next >= Number.MAX_SAFE_INTEGER - 1) throw new RangeError('Sample identity cursor exhausted');
        id = `edit:${next++}`;
      } while (ids.has(id));
    } else if ((String(id) !== id && !Number.isSafeInteger(id)) || ids.has(id)) throw new RangeError('Invalid or already issued sample identity');
    ids.add(id);

    const sample: NativeSample = { ...input, id, validity: input.validity ?? this.editedValidity(input.value), origin: 'edited',
      evidence: { ...input.evidence, timestampEdited: true } };

    const index = samples.findIndex(existing => existing.time > sample.time);
    samples.splice(index < 0 ? samples.length : index, 0, sample);
    this.commitSampleEdit(samples, next, true, ids);

    return id;
  }

  /** Remove a single observation by identity. Other sample identities are unchanged. */
  removeSample(id: SampleId): this {
    const samples = Array.from(this.getSamples());
    const index = samples.findIndex(sample => sample.id === id);

    if (index < 0) throw new RangeError('Unknown sample identity');
    const ids = this.reserveIds(samples);
    samples.splice(index, 1);
    this.commitSampleEdit(samples, this.nextEditId, true, ids);

    return this;
  }

  /** Replace the ordered native observations atomically. Unchanged identified samples retain their origin. */
  replaceSamples(inputs: readonly NativeSampleInput[]): this {
    const priorSamples = this.getSamples();
    const existing = new Map(priorSamples.map(sample => [sample.id, sample]));
    const supplied = Array.from(inputs, input => ({ ...input }));
    const ids = this.reserveIds(priorSamples);
    let next = this.nextEditId ?? 0;


    const samples = supplied.map((input): NativeSample => {
      let id = input.id;

      if (id === undefined) {
        do {
          if (next >= Number.MAX_SAFE_INTEGER - 1) throw new RangeError('Sample identity cursor exhausted');
          id = `edit:${next++}`;
        } while (ids.has(id));

        ids.add(id);
      }

      const prior = existing.get(id);

      if (input.id !== undefined && !prior) throw new RangeError('Unknown replacement sample identity');

      if (prior && input.evidence !== undefined && !sameSampleEvidence(input.evidence, prior.evidence))
        throw new RangeError('Existing sample source evidence cannot be replaced');

      const samePosition = prior?.time === input.time;
      const sameValue = samePosition && Object.is(prior?.value, input.value);
      const validity = input.validity ?? (sameValue ? prior!.validity : this.editedValidity(input.value));

      const evidence = samePosition ? prior?.evidence : { ...(prior?.evidence ?? input.evidence), interval: prior ? undefined : input.evidence?.interval, movementCropRole: undefined, timestampEdited: true as const };
      const changedValue = prior && (!Object.is(prior.value, input.value) || validity !== prior.validity);

      return { ...input, id, validity, origin: sameValue && validity === prior?.validity ? prior.origin : 'edited' as const,
        evidence: changedValue && (evidence?.sourceValue !== undefined || evidence?.relativeCounterValue !== undefined || evidence?.movementCropRole === 'non-owner') ?
          { ...evidence, sourceValue: undefined, relativeCounterValue: undefined, movementCropRole: evidence?.movementCropRole === 'non-owner' ? undefined : evidence?.movementCropRole } : evidence };
    });

    const changesClock = samples.length !== priorSamples.length || samples.some((sample, index) => sample.id !== priorSamples[index]?.id || sample.time !== priorSamples[index]?.time);

    if (!changesClock && samples.every((sample, index) => Object.is(sample.value, priorSamples[index].value) && sample.validity === priorSamples[index].validity)) return this;
    this.commitSampleEdit(samples, next, changesClock, ids);

    return this;
  }

  private reserveIds(samples: readonly NativeSample[]): Set<SampleId> {
    const ids = new Set(this.issuedIds);

    for (const sample of samples) ids.add(sample.id);

    return ids;
  }

  protected editedValidity(value: number | null): SampleValidity {
    return this.type === 'Heart Rate' && value !== null && value <= 0 ? 'invalid' : sampleValidity(value);
  }

  private validateEditedSample(value: number | null, validity: SampleValidity, origin: NativeSample['origin']): void {
    if (this.type === 'Heart Rate' && origin === 'edited' && validity === 'valid' && this.editedValidity(value) !== 'valid') throw new RangeError('Invalid heart rate measurement');
  }

  /** @internal @hidden */
  protected createEditedRecording(samples: readonly NativeSample[], timing: NativeTimingEvidence | undefined): NativeObservations {
    for (const sample of samples) this.validateEditedSample(sample.value, sample.validity, sample.origin);

    return new NativeObservations(samples, timing, undefined, this.type);
  }

  /** @internal @hidden */
  protected installEditedRecording(recording: NativeObservations): void {
    this.importedGridLength ??= this.native ? undefined : this.data.length;
    this.native = recording;
    this.data = [];
  }

  private commitSampleEdit(samples: readonly NativeSample[], next: number | undefined, changesClock: boolean, ids = this.issuedIds): void {
    const timing = this.getNativeTimingEvidence();

    if (this.type === DataDistance.type || this.type === DataGNSSDistance.type) samples = reconcileCounterResets(samples, this.getSamples(), timing, changesClock);
    const revokeClock = changesClock && timing?.acquisitionClock;
    const segments = revokeClock && timing.recordingSegments?.length ? new Map(timing.recordingSegments.map(segment => [segment.id, segment])) : undefined;

    const preserveSourceClock = !!revokeClock && samples.some(sample => {
      if (sample.evidence?.movementCropRole !== undefined || retainedSupportUsesAcquisitionClock(sample)) return true;

      if (sample.evidence?.timestampEdited || sample.evidence?.segmentId === undefined) return false;
      const segment = segments?.get(sample.evidence.segmentId);

      return !!segment && (sample.time < segment.start || sample.time > segment.end) && !!acquisitionProjection(sample, timing, true)?.agrees;
    });

    const retained = revokeClock ? samples.map(sample => sample.evidence?.acquisitionSourceTimeMs === undefined || preserveSourceClock && !sample.evidence.timestampEdited ? sample :
      { ...sample, evidence: { ...sample.evidence, acquisitionSourceTimeMs: undefined } }) : samples;

    const rebase = revokeClock && preserveSourceClock ? revokeClock.rebase ?? { startOffsetMs: revokeClock.startOffsetMs, shifts: [0] } : undefined;

    const recording = this.createEditedRecording(retained, revokeClock ? { ...timing, acquisitionClock: { ...revokeClock, verified: false, rebase } } : timing);

    const support = this.editIntervalSupport(samples);
    beforeRecordingEdit(this);
    const restore = this[streamSnapshot]();

    try {
      this.installEditedRecording(recording);
      this.calculatedGridEdits = undefined;
      this.nextEditId = next;
      this.issuedIds = ids;
      this.dataProtected = false;
      this.importedProjection = undefined;
      this.recordingChanged(support, this.type === 'Heart Rate' && samples.some(sample => sample.value === 0));
    } catch (error) {
      restore();
      throw error;
    }
  }

  /** @internal @hidden */
  protected editIntervalSupport(samples: readonly NativeSample[]): StreamIntervalSupport | undefined {
    const length = this.importedProjectionEnd === undefined
      ? Math.max(this.importedGridLength ?? this.data.length, Math.round((samples[samples.length - 1]?.time ?? -1000) / 1000) + 1)
      : this.importedGridLength!;

    return projectIntervalSupport(samples, length, this.importedProjectionEnd, this.intervalSupport?.direction);
  }

  /** Explicitly replace the recording with legacy one-second data. */
  setData(data: (number | null)[]): this {
    const owned = copyGrid(data);
    const coordinated = beforeRecordingEdit(this);
    const restore = coordinated || this.clearLegacyTiming !== Stream.prototype.clearLegacyTiming ? this[streamSnapshot]() : undefined;

    try {
      this.data = owned;
      this.dataProtected = false;
      this.native = undefined;
      this.calculatedGridEdits = undefined;
      this.nextEditId = undefined;
      this.issuedIds = undefined;
      this.importedGridLength = undefined;
      this.heartRateZeroProjection = false;
      this.importedProjectionDecimals = undefined;
      this.importedProjectionEnd = undefined;
      this.importedProjection = undefined;
      this.clearLegacyTiming();
      this.recordingChanged();
    } catch (error) {
      restore?.();
      throw error;
    }

    return this;
  }

  /** @internal @hidden Prepare specialized raw storage before notifying its activity. */
  protected clearLegacyTiming(): void {}

  /** Update a legacy grid position. Explicitly timestamped native observations require identity-based edits. */
  setDataAtIndex(index: number, value: number): this {
    if (this.native) throw new Error('Cannot edit native observations by compatibility index');

    if (!Number.isSafeInteger(index) || index < 0 || index >= 0xffffffff)
      throw new RangeError('Invalid compatibility grid index');

    // A public read may hold the old frozen array. Copy only on the first write after that read.
    const coordinating = beforeRecordingEdit(this);
    const restore = coordinating ? this[streamSnapshot]() : undefined;

    try {
      if (this.dataProtected || coordinating) {
        this.data = this.data.slice();
        this.dataProtected = false;
      }

      if (this.calculatedGridEdits) this.calculatedGridEdits = new Set([...this.calculatedGridEdits, index]);
      this.data[index] = value;
      this.recordingChanged();
    } catch (error) {
      restore?.();
      throw error;
    }

    return this;
  }

  private recordingChanged(support?: StreamIntervalSupport, restoreHRZero = false): void {
    this.legacyIntervalProjection = false;
    delete this[streamUnitConversionParent];
    this.revision++;
    this.intervalSupport = support;
    this.compatibilityTransform = undefined;
    this.compatibilityFill = undefined;
    this.boundaryDisplay = undefined;
    this.closingDisplayPoints = undefined;
    this.boundaryOnly = this.boundaryOnly && !(this.native?.values ?? this.data).some(Number.isFinite);
    this.clearViewCaches();

    if (restoreHRZero && this.native) this.applyHeartRateZeroProjection();

    afterRecordingEdit(this);
  }

  /** @internal Generated regular grids share an empty origin witness until edited. */
  [streamGeneratedGrid](): void {
    if (this.hasNativeObservations()) return;

    if (this.calculatedGridEdits?.size) throw new RangeError('Edited native calculated grid cannot be a generated stream');

    this.calculatedGridEdits ??= uneditedCalculatedGrid;
  }

  /** @internal Snapshot references independently of their subsequently prepared replacements. */
  [streamSnapshot](): () => void {
    const properties = Object.getOwnPropertyDescriptors(this);

    if (this.customViews) this.customViews = new Map(this.customViews);

    return () => {
      for (const key of Reflect.ownKeys(this)) if (!Object.prototype.hasOwnProperty.call(properties, key)) Reflect.deleteProperty(this, key);
      Object.defineProperties(this, properties);
    };
  }

  /** Duration represented by each calculated sample. Filters cannot reuse the original weights. */
  getIntervalSupport(): StreamIntervalSupport | undefined {
    return this.filter ? undefined : this.intervalSupport;
  }

  /** @internal Legacy cropping intentionally omits partially retained one-second weights. */
  hasLegacyIntervalProjection(): boolean {
    return this.legacyIntervalProjection;
  }

  /** Original interval evidence for explicit unfiltered compatibility transformations. */
  getUnfilteredIntervalSupport(): StreamIntervalSupport | undefined {
    return this.intervalSupport;
  }

  getStreamDataByTime(startDate: Date, onlyNumeric = false, filterInfinity = false): StreamDataItem[] {
    return (this.boundaryDisplay || this.closingDisplayPoints ? this.getData() : this[streamRead]('filtered')).reduce(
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
    return (this.boundaryDisplay || this.closingDisplayPoints ? this.getData() : this[streamRead]('filtered')).reduce(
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

  /** Standalone streams retain their historical one-second JSON unless native format is requested. */
  toJSON(options?: StreamJSONOptions): StreamJSONInterface {
    if (options?.format === 'native') return this.toNativeJSON();

    const json: StreamJSONInterface = { type: this.type, data: this.publicDisplayGrid().slice() };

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

  /** @internal Encode original data and source-specific projection instructions, never filters or fill caches. */
  protected toNativeJSON(): StreamJSONInterface {
    const { data, nonFinite, holes } = encodeRecordingValues(this.native?.values ?? this.data);

    const recording: StreamRecordingJSON = {
      schemaVersion: NATIVE_JSON_VERSION,
      kind: this.native ? 'observations' : 'grid',
      revision: this.revision
    };

    if (this.native) {
      recording.observations = encodeObservations(this.native);

      if (this.native.timing) recording.timing = this.native.timing;
    }

    if (nonFinite) recording.nonFinite = nonFinite;

    if (holes) recording.holes = holes;

    if (this.nextEditId !== undefined) recording.nextEditId = this.nextEditId;

    if (this.issuedIds?.size) recording.reservedIds = Array.from(this.issuedIds);

    if (this.calculatedGridEdits) recording.calculatedGridEdits = [...this.calculatedGridEdits].sort((a, b) => a - b);
    const projection: StreamProjectionJSON = {};

    if (this.importedGridLength !== undefined) projection.length = this.importedGridLength;

    if (this.importedProjectionDecimals !== undefined) projection.decimals = this.importedProjectionDecimals;

    if (this.importedProjectionEnd !== undefined) projection.end = this.importedProjectionEnd;

    if (this.importedProjection) projection.source = encodeRecordingValues(this.importedProjection);

    if (this.compatibilityTransform) projection.transform = encodeRecordingValues(this.compatibilityTransform);

    if (this.heartRateZeroProjection) projection.heartRateZero = true;

    if (this.legacyIntervalProjection) projection.legacyIntervalSupport = true;

    if (this.boundaryDisplay) projection.boundary = { ...this.boundaryDisplay };

    if (this.closingDisplayPoints) projection.closingPoints = this.closingDisplayPoints.map(({ time, value }) => ({ time,
      value: value === Infinity ? 'Infinity' : value === -Infinity ? '-Infinity' : value }));

    if (this.boundaryOnly) projection.boundaryOnly = true;

    if (Object.keys(projection).length) recording.projection = projection;
    const json: StreamJSONInterface = { type: this.type, data, recording };

    if (this.type === 'IBI') json.sampling = '1Hz';

    if (this.intervalSupport) json.intervalSupport = { direction: this.intervalSupport.direction, durations: this.intervalSupport.durations.slice() };

    return json;
  }

  /** @internal Reopen a validated, independently owned native stream recording. */
  static fromNativeJSON(json: StreamJSONInterface): Stream {
    const recording = json.recording!;
    validateRecordingJSON(recording);

    if (recording.kind === 'raw-ibi' || String(json.type) !== json.type || (json.type === 'IBI' ? json.sampling !== '1Hz' : json.sampling !== undefined) || json.sampleTimes !== undefined)
      throw new RangeError('Invalid native stream format');
    const values = decodeRecordingValues(json.data, recording.nonFinite, recording.holes);
    const stream = new Stream(json.type, recording.observations ? undefined : values);

    if (recording.observations) {
      stream.native = decodeObservations(values, recording.observations, recording.timing, json.type);
      stream.native.forEach((value, _time, _id, validity, origin) => stream.validateEditedSample(value, validity, origin));
    }
    else if (recording.timing !== undefined) throw new RangeError('Unexpected native timing on regular grid');
    stream.restoreNativeJSONState(recording, json.intervalSupport);

    return stream;
  }

  /** @internal Restore recording revision, reserved identities and applicable display instructions. */
  protected restoreNativeJSONState(recording: StreamRecordingJSON, intervalSupport?: StreamIntervalSupport): void {
    this.revision = recording.revision;
    this.nextEditId = recording.nextEditId;
    this.issuedIds = recording.reservedIds && new Set(recording.reservedIds);

    if (recording.calculatedGridEdits) {
      for (const index of recording.calculatedGridEdits) {
        requireJSONIndex(index, this.data.length);

        if (this.data[index] === null || this.data[index] === undefined) throw new RangeError('Invalid native calculated grid edit');
      }

      this.calculatedGridEdits = recording.calculatedGridEdits.length ? new Set(recording.calculatedGridEdits) : uneditedCalculatedGrid;
    }

    const projection = recording.projection;

    if (projection !== undefined) {
      requireJSONRecord(projection);

      if (projection.length !== undefined) requireJSONIndex(projection.length, MAX_JSON_STREAM_VALUES + 1);

      if (projection.decimals !== undefined) requireJSONIndex(projection.decimals, 16);

      if (projection.end !== undefined && (!Number.isFinite(projection.end) || projection.length === undefined)) throw new RangeError('Invalid native projection end');

      if (projection.heartRateZero !== undefined && (projection.heartRateZero !== true || this.type !== 'Heart Rate' || !this.native) ||
          projection.boundaryOnly !== undefined && (projection.boundaryOnly !== true || !this.native || this.native.values.length !== 0)) throw new RangeError('Invalid native display marker');
      this.importedGridLength = projection.length;
      this.importedProjectionDecimals = projection.decimals;
      this.importedProjectionEnd = projection.end;

      if (projection.source !== undefined) {
        const source = decodeProjectionValues(projection.source), expected = this.getOriginalGrid();

        if (source.length !== expected.length || !this.supportsSourceProjection(source)) throw new RangeError('Invalid native source projection');
        this.importedProjection = source;
        this.compatibility = undefined;
      }

      this.boundaryOnly = projection.boundaryOnly === true;
      this.heartRateZeroProjection = projection.heartRateZero === true;

      if (projection.legacyIntervalSupport !== undefined && (projection.legacyIntervalSupport !== true || !this.native)) throw new RangeError('Invalid native legacy interval marker');
      this.legacyIntervalProjection = projection.legacyIntervalSupport === true;

      if (projection.transform !== undefined) this.setCompatibilityTransform(decodeProjectionValues(projection.transform));
      else this.reprojectHeartRateZero();

      if (projection.boundary !== undefined) {
        requireJSONRecord(projection.boundary);

        if (projection.boundary.value !== null && !Number.isFinite(projection.boundary.value)) throw new RangeError('Invalid native boundary display');
        this.setBoundaryDisplay(projection.boundary.index, projection.boundary.value);
      }

      if (projection.closingPoints !== undefined) {
        validateClosingDisplayJSON(projection.closingPoints, { length: this.getOriginalGrid().length, end: projection.end });
        this.setClosingDisplayPoints(projection.closingPoints.map(({ time, value }) => ({ time, value: Number(value) })));
      }
    }

    if (recording.kind === 'observations' && this.importedProjectionEnd === undefined && Math.round((this.native?.lastTime() ?? -1000) / 1000) + 1 > MAX_JSON_STREAM_VALUES)
      throw new RangeError('Native compatibility projection is too large');

    if (intervalSupport !== undefined) {
      requireJSONRecord(intervalSupport);
      const support = validateIntervalSupport(this.getOriginalGrid(), intervalSupport);

      if (support && this.native && !matchesProjectedIntervalSupport(this.getSamples(), support, this.getOriginalGrid().length, this.importedProjectionEnd, this.legacyIntervalProjection))
        throw new RangeError('Native interval support conflicts with original observations');

      if (!support) throw new RangeError('Invalid native interval support');
      this.intervalSupport = support;
    } else if (recording.kind === 'observations' && this.native && recording.revision > 0) {
      const samples = this.getSamples(), length = this.getOriginalGrid().length;
      const expected = projectIntervalSupport(samples, length, this.importedProjectionEnd);

      if (expected?.durations.some(duration => duration !== null) && !matchesProjectedIntervalSupport(samples,
        { direction: expected.direction, durations: Array(length).fill(null) }, length, this.importedProjectionEnd, this.legacyIntervalProjection))
        throw new RangeError('Missing native interval support');
    }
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
  /** Present only in native JSON. Data then contains original recording values. */
  recording?: StreamRecordingJSON;
  /** Native activity-only entries do not become independent stream channels. */
  role?: 'source-evidence' | 'source-context';
  /** Original activity-wide occupancy and HR intent are kept within the streams payload. */
  sourceContext?: { fillTimes?: ImportedFillTimesJSON; suuntoHeartRate?: SuuntoHeartRateSelectionJSON; confirmedPaceExclusions?: readonly ConfirmedPaceExclusion[];
    /** Admitted clock for confirmed ranges extending past the current Date window. */
    confirmedPaceExclusionWindow?: AppliedRecordingWindow; calculationEvidence?: ActivityCalculationEvidence };
}

/** Nonoverlapping elapsed-clock intervals represented by generated rate samples.
 * `ending` places the rate at the right endpoint; `starting` places it at the left.
 * A null duration means no calculated interval at that index. No missing sensor values are filled.
 */
export interface StreamIntervalSupport {
  direction: 'starting' | 'ending';
  durations: (number | null)[];
}
