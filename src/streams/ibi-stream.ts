import { rrIntervalStart } from '../events/utilities/rr-order';
import { Stream, StreamJSONInterface } from './stream';
import { decodeObservations, decodeRecordingValues, requireJSONArray, StreamJSONOptions, validateRecordingJSON } from './recording-json';
import { StreamDataItem } from './stream.interface';
import {
  NativeObservations,
  NativeSample,
  NativeSampleRange,
  NativeSampleVisitor,
  SampleValidity,
  NativeSampling,
  NativeTimingEvidence,
  protectTiming,
  sampleValidity,
  validateSampleRange
} from './native-stream';

/** Irregular intervals in milliseconds, optionally retaining explicit elapsed end timestamps. */
export class IBIStream extends Stream {
  private sampleTimes?: number[];
  private timing?: NativeTimingEvidence;

  /** Legacy arrays use cumulative timing. Explicit timestamps preserve gaps and activity offsets.
   * Importers may mark supplied null beat values as explicitly invalid and retain protected source timing. */
  constructor(data?: (number | null)[], sampleTimes?: readonly number[], private nullIsInvalid = false, timing?: NativeTimingEvidence) {
    super('IBI', data);
    this.timing = protectTiming(timing);

    if (sampleTimes) {
      const times = Array.from(sampleTimes);

      if (
        times.length !== this.data.length ||
        times.some((time, i) => !Number.isFinite(time) || (i > 0 && time < times[i - 1]))
      ) {
        throw new RangeError('IBI sample times must be finite, ordered and aligned with intervals');
      }

      this.sampleTimes = times;
    }
  }

  /** Replacing data invalidates previous explicit timing. */
  override setData(data: (number | null)[]): this {
    return super.setData(data);
  }

  /** @internal @hidden */
  protected override clearLegacyTiming(): void {
    this.sampleTimes = undefined;
    this.nullIsInvalid = false;
    this.timing = undefined;
  }

  override clone(type = this.type): Stream {
    if (type !== this.type) return super.clone(type);

    if (this.getData !== Stream.prototype.getData) throw new Error('Custom display requires clone()');

    const result = new IBIStream(this.data, this.sampleTimes, this.nullIsInvalid, this.timing);
    result.revision = this.revision;
    result.native = this.native;
    result.nextEditId = this.nextEditId;
    result.issuedIds = this.issuedIds;

    return result;
  }

  /** @internal @hidden Source beat endings and overlaps retain their original identities. */
  static fromRetainedBeats(source: Stream, samples: readonly NativeSample[], timing: NativeTimingEvidence): IBIStream {
    const result = new IBIStream();
    result.installEditedRecording(new NativeObservations(samples, timing));
    result.copyLifecycleIdentity(source);

    return result;
  }

  override getNativeTimingEvidence(): NativeTimingEvidence | undefined {
    return this.native?.timing ?? this.timing;
  }

  override getNativeSampling(): NativeSampling {
    return { kind: 'irregular' };
  }

  override setDataAtIndex(_index: number, _value: number): this {
    throw new Error('Cannot edit raw IBI observations by compatibility index');
  }

  override hasNativeObservations(): boolean {
    return true;
  }

  /** Original beat-ending positions, with inferred cumulative timing only for legacy beat arrays. */
  override forEachSample(visitor: NativeSampleVisitor, range?: NativeSampleRange): void {
    if (this.native) return super.forEachSample(visitor, range);
    validateSampleRange(range);
    let cumulative = 0;
    this.data.forEach((value, index) => {
      const valid = value !== null && Number.isFinite(value) && value > 0;

      if (valid) cumulative += value!;
      const time = this.sampleTimes?.[index] ?? cumulative;

      if (!Number.isFinite(time)) throw new RangeError('Invalid native beat clock');

      if (time < (range?.start ?? -Infinity) || time >= (range?.end ?? Infinity)) return;
      visitor(
        value,
        time,
        index,
        valid ? 'valid' : value === null && !this.nullIsInvalid ? sampleValidity(value) : 'invalid',
        this.sampleTimes ? 'recorded' : 'unknown',
        valid ? { interval: { direction: 'ending', durationMs: value! } } : undefined
      );
    });
  }

  protected override editedValidity(value: number | null): SampleValidity {
    return value !== null && Number.isFinite(value) && value <= 0 ? 'invalid' : sampleValidity(value);
  }

  /** @internal @hidden */
  protected override createEditedRecording(samples: readonly NativeSample[], timing?: NativeTimingEvidence): NativeObservations {
    let lastEnd: number | null = null;

    const beats = samples.map(sample => {
      const valid = sample.validity === 'valid';
      const { value, time } = sample;

      if (valid) {
        if (value === null || !Number.isFinite(value) || value <= 0) throw new RangeError('Invalid edited R-R interval');
        rrIntervalStart(time, value, lastEnd);
        lastEnd = time;
      }

      const original = sample.evidence?.interval;
      const interval = valid && value !== null ? original?.direction === 'ending' && original.durationMs === value ? original : { direction: 'ending' as const, durationMs: value } : undefined;
      const evidence = { ...sample.evidence, interval };

      return { ...sample, evidence };
    });

    return new NativeObservations(beats, timing);
  }

  /** @internal @hidden */
  protected override editIntervalSupport(_samples: readonly NativeSample[]): undefined {
    return undefined;
  }

  /** @internal @hidden */
  protected override installEditedRecording(recording: NativeObservations): void {
    const times: number[] = [];
    recording.forEach((_value, time) => times.push(time));
    this.native = recording;
    this.data = recording.values;
    this.sampleTimes = times;
  }

  /** Raw IBI compatibility data is the beat array, never a one-second chart. */
  protected override getOriginalGrid(): (number | null)[] {
    return this.data;
  }

  protected override lastNativeTime(): number | undefined {
    if (this.sampleTimes) return this.sampleTimes[this.sampleTimes.length - 1];

    if (!this.data.length) return undefined;

    return this.data.reduce<number>(
      (total, value) => total + (value !== null && Number.isFinite(value) && value > 0 ? value : 0),
      0
    );
  }

  /** Copy of explicit elapsed end timestamps, or null for cumulative arrays. */
  getSampleTimes(): number[] | null {
    return this.sampleTimes ? [...this.sampleTimes] : null;
  }

  override getStreamDataByTime(startDate: Date, onlyNumeric = false, filterInfinity = false): StreamDataItem[] {
    return this.getStreamDataByDuration(startDate.getTime(), onlyNumeric, filterInfinity);
  }

  override getStreamDataByDuration(offset = 0, onlyNumeric = false, filterInfinity = false): StreamDataItem[] {
    if (this.sampleTimes && this.sampleTimes.length !== this.data.length)
      throw new RangeError('IBI data and sample times are no longer aligned');
    let cumulative = 0;

    return this.data.reduce<StreamDataItem[]>((result, value, index) => {
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) cumulative += value;
      const time = (this.sampleTimes?.[index] ?? cumulative) + offset;

      if (onlyNumeric && (value === null || !Number.isFinite(value))) return result;

      if (filterInfinity && (value === Infinity || value === -Infinity)) return result;
      result.push({ time, value });

      return result;
    }, []);
  }

  /** Preserve raw/legacy beat-array JSON and optional elapsed end times, without a regular-sampling label. */
  override toJSON(options?: StreamJSONOptions): StreamJSONInterface {
    if (options?.format === 'native') return this.toNativeJSON();
    const json: StreamJSONInterface = { type: this.type, data: this.data.slice() };

    if (this.sampleTimes) json.sampleTimes = [...this.sampleTimes];

    return json;
  }

  protected override toNativeJSON(): StreamJSONInterface {
    this.validateOriginalBeatOrder();
    const json = super.toNativeJSON();
    delete json.sampling;
    json.recording!.kind = 'raw-ibi';
    json.recording!.timing = this.getNativeTimingEvidence();

    if (this.nullIsInvalid) json.recording!.nullBeatIsInvalid = true;

    if (!this.native && this.sampleTimes) json.sampleTimes = [...this.sampleTimes];

    return json;
  }

  /** @internal Retain legacy cumulative timing or independently timed beat-ending observations. */
  static override fromNativeJSON(json: StreamJSONInterface): IBIStream {
    const recording = json.recording!;
    validateRecordingJSON(recording);

    if (json.type !== 'IBI' || recording.kind !== 'raw-ibi' || json.sampling !== undefined || json.intervalSupport !== undefined || (recording.projection && (recording.projection.source !== undefined || recording.projection.length !== undefined || recording.projection.end !== undefined || recording.projection.decimals !== undefined || recording.projection.boundary !== undefined || recording.projection.boundaryOnly !== undefined || recording.projection.heartRateZero !== undefined || recording.projection.legacyIntervalSupport !== undefined)) || recording.observations && json.sampleTimes !== undefined)
      throw new RangeError('Invalid native raw IBI format');
    const values = decodeRecordingValues(json.data, recording.nonFinite, recording.holes);

    if (json.sampleTimes !== undefined) requireJSONArray(json.sampleTimes, values.length);
    const stream = new IBIStream(recording.observations ? undefined : values, json.sampleTimes, recording.nullBeatIsInvalid === true, recording.timing);

    if (recording.observations) {
      const native = decodeObservations(values, recording.observations, recording.timing);
      native.forEach((value, _time, _id, validity, _origin, evidence) => {
        if (validity === 'valid' && (value === null || value <= 0 || evidence?.interval?.direction !== 'ending' || evidence.interval.durationMs !== value))
          throw new RangeError('Invalid native beat-ending evidence');
      });
      stream.installEditedRecording(native);
    }

    stream.validateOriginalBeatOrder();
    stream.restoreNativeJSONState(recording);

    return stream;
  }

  private validateOriginalBeatOrder(): void {
    let lastEnd: number | null = null;
    this.forEachSample((value, time, _id, validity) => {
      if (!Number.isFinite(time)) throw new RangeError('Invalid native beat clock');

      if (validity === 'valid' && value !== null) {
        rrIntervalStart(time, value, lastEnd);
        lastEnd = time;
      }
    });
  }
}
