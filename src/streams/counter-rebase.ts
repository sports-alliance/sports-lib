import { acquisitionProjection, addExact, exactDecimal, type ExactDecimal } from './recording-clock';
import { cumulativeContinuity, cumulativeSampleOwner, eligibleCumulativeSample, type NativeSample, type NativeTimingEvidence, type SampleId } from './native-stream';

interface CounterSource {
  sourceId?: string;
  sensorId?: string;
}

function sameCounterSource(a: NativeSample, b: NativeSample, source: CounterSource): boolean {
  return a.evidence?.segmentId === b.evidence?.segmentId &&
    (a.evidence?.sourceId ?? source.sourceId) === (b.evidence?.sourceId ?? source.sourceId) &&
    (a.evidence?.sensorId ?? source.sensorId) === (b.evidence?.sensorId ?? source.sensorId);
}

/** Resolve tied fields once, respecting explicit source breaks. An inferred
 * numeric reset does not split a source row or decide which field owns it. */
function* counterGroups(ordered: readonly NativeSample[], source: CounterSource, position: (sample: NativeSample) => number) {
  for (let first = 0; first < ordered.length;) {
    let next = first + 1, owner = cumulativeSampleOwner(undefined, ordered[first]);
    let resetCarrier = ordered[first].evidence?.counterResetBefore ? ordered[first] : undefined;

    while (next < ordered.length && position(ordered[next]) === position(ordered[first]) && sameCounterSource(ordered[first], ordered[next], source) && !ordered[next].evidence?.discontinuityBefore) {
      const sample = ordered[next++];

      owner = cumulativeSampleOwner(owner, sample);

      if (!resetCarrier && sample.evidence?.counterResetBefore) resetCarrier = sample;
    }

    yield { first, next, owner, resetCarrier };
    first = next;
  }
}

function counterGroupBasis(ordered: readonly NativeSample[], first: number, next: number, owner: NativeSample | undefined,
  eligible = eligibleCumulativeSample): NativeSample & { value: number } | undefined {
  if (eligible(owner)) return owner;
  let basis: NativeSample & { value: number } | undefined;

  for (let index = first; index < next; index++) {
    const sample = ordered[index];

    if (eligible(sample)) basis = sample;
  }

  return basis;
}

interface RecoveredCounterBasis {
  offset?: ExactDecimal;
  anchor?: SampleId;
  reset?: { from: NativeSample; to: NativeSample };
}

interface RecoveredCounterValue {
  basis: RecoveredCounterBasis;
  value: number;
  absolute?: true;
}

const zeroOffset = exactDecimal(0);

function differenceOfOffsets(left: ExactDecimal, right: ExactDecimal): ExactDecimal {
  return left === right ? zeroOffset : addExact(left, { coefficient: -right.coefficient, scale: right.scale });
}

function counterNumber(value: ExactDecimal): number {
  return Number(`${value.coefficient}e${-value.scale}`);
}

/** Subtract the selected counter anchor in its original frame. Same-frame
 * values subtract directly; different frames apply one exact net adjustment. */
function counterValueInBasis(value: number, anchor: number, frame?: RecoveredCounterValue, anchorFrame?: RecoveredCounterValue): number | undefined {
  const relative = frame?.absolute ? undefined : frame, relativeAnchor = anchorFrame?.absolute ? undefined : anchorFrame;

  if (!relative && !relativeAnchor) return value - anchor;

  if (relative && relativeAnchor && relative.basis === relativeAnchor.basis) return relative.value - relativeAnchor.value;
  const sampleOffset = relative ? relative.basis.offset : zeroOffset, anchorOffset = relativeAnchor ? relativeAnchor.basis.offset : zeroOffset;

  if (!sampleOffset || !anchorOffset) return undefined;
  const sampleValue = relative?.value ?? value, anchorValue = relativeAnchor?.value ?? anchor;
  const offsetDifference = differenceOfOffsets(sampleOffset, anchorOffset);

  if (offsetDifference.coefficient === BigInt(0)) return sampleValue - anchorValue;
  const adjustment = addExact(offsetDifference, exactDecimal(-anchorValue));

  if (adjustment.coefficient === BigInt(0)) return sampleValue;

  return counterNumber(addExact(exactDecimal(sampleValue), adjustment));
}

function rebasedCounter(sample: NativeSample, offset: number | undefined, rebased: boolean, resetBefore = false, previousBasis?: RecoveredCounterValue, anchorBasis?: RecoveredCounterValue): NativeSample | undefined {
  if (offset === undefined && !resetBefore && !sample.evidence?.counterResetBefore) return sample;

  const sourceValue = sample.evidence?.cropBoundary ? undefined : sample.evidence?.sourceValue ?? (!rebased && Number.isFinite(sample.value) ? sample.value! : undefined);

  const relativeCounterValue = rebased && sample.origin === 'edited' && sourceValue === undefined && !sample.evidence?.cropBoundary && eligibleCumulativeSample(sample) ?
    sample.evidence?.relativeCounterValue ?? sample.value : undefined;

  const evidence = { ...sample.evidence, sourceValue, relativeCounterValue, counterResetBefore: resetBefore ? true as const : undefined };

  const value = offset === undefined ? sample.value : counterValueInBasis(sample.value!, offset, previousBasis, anchorBasis);

  return value === undefined ? undefined : { ...sample, value, evidence };
}

/** Retaining raw distance does not turn a reset into a negative counter or
 * connect the last point before a reset to its newly rebased start. */
interface CounterRebaseOptions {
  resolved?: ReadonlyMap<SampleId, number>;
  boundarySamples?: readonly NativeSample[];
  rebased?: boolean;
  recoveredValues?: ReadonlyMap<SampleId, RecoveredCounterValue>;
  recoveredBases?: ReadonlyMap<SampleId, RecoveredCounterBasis>;
  prior?: { samples: readonly NativeSample[]; position: (sample: NativeSample) => number; boundaryOwners?: ReadonlyMap<SampleId, SampleId> };
}

export function rebaseCounterSections(retained: readonly NativeSample[], source: CounterSource, position: (sample: NativeSample) => number,
  options: CounterRebaseOptions = {}): NativeSample[] {
  const { resolved } = options;
  const ordered = retained.filter(sample => !resolved || resolved.has(sample.id) || sample.evidence?.cropBoundary).sort((a, b) => position(a) - position(b));
  const prior = options.prior;

  if (prior) {
    // These are current relative readings, including interpolated endpoints
    // in the frame that already owned their original supported interval.
    const recoveredBases = previousCounterBases(prior.samples, source, prior.position);

    for (const [id, owner] of prior.boundaryOwners ?? []) {
      const basis = recoveredBases.get(owner);

      if (basis) recoveredBases.set(id, basis);
    }

    const recoveredValues = new Map<SampleId, RecoveredCounterValue>();

    for (const sample of ordered) {
      const basis = recoveredBases.get(sample.id);

      if (basis && sample.validity === 'valid' && sample.value !== null && Number.isFinite(sample.value)) recoveredValues.set(sample.id, { basis, value: sample.value });
    }

    options = { ...options, recoveredValues, recoveredBases };
  }

  const rebased = rebaseOrderedCounterSections(ordered, source, position, options);

  return retained.map(sample => rebased?.get(sample.id) ?? sample);
}

/** The current numeric origin can survive an unavailable anchor while the
 * preceding eligible observation still independently governs interval support. */
interface CounterOrigin {
  sample: NativeSample;
  value?: number;
  frame?: RecoveredCounterValue;
  basis?: RecoveredCounterBasis;
  retainedAnchor?: SampleId;
}

function rebaseOrderedCounterSections(ordered: readonly NativeSample[], source: CounterSource, position: (sample: NativeSample) => number,
  { boundarySamples = [], rebased: previouslyRebased = false, recoveredValues, recoveredBases }: CounterRebaseOptions): Map<SampleId, NativeSample> | undefined {
  const boundaries = new Set(boundarySamples.map(sample => sample.id));

  const eligible = (sample?: NativeSample): sample is NativeSample & { value: number } => eligibleCumulativeSample(sample) ||
    !!sample && boundaries.has(sample.id) && sample.validity === 'valid' && sample.value !== null;

  const rebased = new Map<SampleId, NativeSample>();
  let previous: NativeSample & { value: number } | undefined;
  let origin: CounterOrigin | undefined;
  let pendingOrigins: CounterOrigin[] = [];

  for (const { first, next, owner, resetCarrier } of counterGroups(ordered, source, position)) {
    const basis = counterGroupBasis(ordered, first, next, owner, eligible);

    if (eligible(basis)) {
      const same = previous && sameCounterSource(previous, basis, source);
      const originalA = previous?.evidence?.sourceValue, originalB = basis.evidence?.sourceValue;
      const previousFrame = previous && recoveredValues?.get(previous.id), currentFrame = recoveredValues?.get(basis.id);
      const sameBasis = currentFrame && previousFrame && currentFrame.basis === previousFrame.basis;
      const establishedReset = currentFrame?.basis.reset;
      let reset = false;

      if (same) {
        // A retained reset separates frames whose original difference may
        // no longer be recoverable from rounded, rebased observations.
        const sameBoundary = establishedReset && previousFrame && previous?.id === establishedReset.from.id && basis.id === establishedReset.to.id &&
          previousFrame.value === establishedReset.from.value && currentFrame.value === establishedReset.to.value;

        // A shared recovered frame already contains the represented values.
        // Converting an edited relative reading to an absolute counter can
        // round it below an exactly equal neighboring reading.
        if (sameBoundary) reset = true;
        else if (sameBasis) reset = currentFrame.value < previousFrame.value;
        else if (originalA !== undefined && originalB !== undefined) reset = originalB < originalA;
        else {
          const change = counterValueInBasis(basis.value, previous!.value, currentFrame, previousFrame);

          // Unrelated frames without a recoverable offset cannot establish a
          // continuous cumulative measurement between them.
          reset = change === undefined || change < 0 || !!resetCarrier;
        }
      }

      const declaredBreak = !!ordered[first].evidence?.discontinuityBefore;

      // An omitted anchor can retain an independent numeric frame. If the
      // adjacent supplied measurements establish a continuous counter, its
      // inferred boundary can still be removed and the new values reconciled.
      if (pendingOrigins.length) {
        if (!same || reset || declaredBreak) {
          origin = pendingOrigins[pendingOrigins.length - 1];
          reset = false;
        } else for (const pending of pendingOrigins) {
          rebased.set(pending.sample.id, rebasedCounter(pending.sample, undefined, previouslyRebased)!);
        }

        pendingOrigins = [];
      }

      // An interruption removes interval support without moving the numeric
      // origin of the next retained reading in the same recovered frame.
      const resumesFrame = !previous && origin && (currentFrame ? currentFrame.basis === origin.basis : origin.value === undefined && sameCounterSource(origin.sample, basis, source));
      const startsFrame = !same && !resumesFrame || declaredBreak || reset;
      // A new numeric origin after an interruption must remain distinguishable
      // from an unchanged relative frame, even after its raw anchor is edited.
      const separated = startsFrame && !previous && origin?.value !== undefined && sameCounterSource(origin.sample, basis, source);

      if (startsFrame) origin = { sample: basis, value: basis.value, frame: currentFrame, basis: currentFrame?.basis,
        retainedAnchor: currentFrame?.value === 0 && currentFrame.basis.anchor === basis.id ? basis.id : undefined };

      let markReset = !declaredBreak && (reset || separated);

      for (let index = first; index < next; index++) {
        const sample = ordered[index], supplied = sample.validity !== 'missing';
        const frame = recoveredValues?.get(sample.id);
        const unchanged = eligible(sample) && origin?.retainedAnchor !== undefined && frame?.basis.anchor === origin.retainedAnchor;

        const updated = unchanged ? rebasedCounter({ ...sample, value: frame.value }, undefined, previouslyRebased, supplied && markReset) :
          rebasedCounter(sample, eligible(sample) ? origin?.value : undefined, previouslyRebased, supplied && markReset, frame, origin?.frame);

        if (!updated) return undefined;

        rebased.set(sample.id, updated);

        if (supplied) markReset = false;
      }

      previous = basis;
    } else if (owner || ordered[first].evidence?.discontinuityBefore || resetCarrier) {
      const row = ordered[first];
      const declared = row.evidence?.discontinuityBefore || origin && !sameCounterSource(origin.sample, row, source);
      const carrier = declared ? row : resetCarrier;
      const frame = carrier && recoveredBases?.get(carrier.id);
      const nextOrigin = carrier && { sample: carrier, basis: frame, retainedAnchor: frame?.anchor };

      if (!owner && !declared && nextOrigin) pendingOrigins.push(nextOrigin);
      else {
        previous = undefined;
        origin = nextOrigin ?? pendingOrigins[pendingOrigins.length - 1] ?? origin;
        pendingOrigins = [];
      }
    }
  }

  return rebased;
}

export function rebaseUnsegmentedCounter(retained: readonly NativeSample[], position: (sample: NativeSample) => number, rebased: boolean): NativeSample[] {
  let first: NativeSample & { value: number } | undefined;

  for (const sample of retained) if (eligibleCumulativeSample(sample) && (!first || position(sample) < position(first))) first = sample;

  return first ? retained.map(sample => rebasedCounter(sample, eligibleCumulativeSample(sample) ? first!.value : undefined, rebased) ?? sample) : [...retained];
}

/** Group the same original source sections for edits and restoration of their
 * previous numeric offsets. Invalid owners and inferred resets separated the
 * old basis, but only explicit source breaks delimit reconciliation. */
function* counterSections(ordered: readonly NativeSample[], source: CounterSource, position: (sample: NativeSample) => number, previousBasis: boolean) {
  let section: NativeSample[] = [], previous: NativeSample | undefined;
  let anchor: NativeSample | undefined, previousOwner: NativeSample | undefined, resetFrom: NativeSample | undefined;
  let afterInterruption = false, boundaryAnchor: SampleId | undefined;

  for (const { first, next, owner, resetCarrier } of counterGroups(ordered, source, position)) {
    const row = ordered[first];

    const declared = row.evidence?.discontinuityBefore || previous && !sameCounterSource(previous, row, source);
    const inferred = previousBasis && resetCarrier;

    if (section.length && (declared || inferred)) {
      yield { section, anchor, resetFrom, afterInterruption, boundaryAnchor };
      section = [];
      anchor = undefined;
      resetFrom = inferred && !declared ? previousOwner : undefined;
      boundaryAnchor = undefined;

      if (declared) previousOwner = undefined;
    }

    if (declared || inferred) afterInterruption = false;

    if (declared) boundaryAnchor = row.id;
    else if (inferred) boundaryAnchor = inferred.id;

    if (previousBasis) {
      const basis = counterGroupBasis(ordered, first, next, owner);

      anchor ??= basis;

      if (basis) previousOwner = basis;
      else if (owner || declared) previousOwner = undefined;
    }

    for (let index = first; index < next; index++) section.push(ordered[index]);
    previous = row;

    if (previousBasis && cumulativeContinuity(owner) === 'interruption') {
      yield { section, anchor, resetFrom, afterInterruption, boundaryAnchor };
      section = [];
      anchor = undefined;
      previousOwner = undefined;
      resetFrom = undefined;
      boundaryAnchor = undefined;
      afterInterruption = true;
    }
  }

  if (section.length) yield { section, anchor, resetFrom, afterInterruption, boundaryAnchor };
}

function previousCounterBases(original: readonly NativeSample[], source: CounterSource, position: (sample: NativeSample) => number): Map<SampleId, RecoveredCounterBasis> {
  const ordered = [...original].sort((a, b) => position(a) - position(b));
  const offsets = new Map<SampleId, RecoveredCounterBasis>();
  let previous: RecoveredCounterBasis | undefined;

  for (const { section, anchor, resetFrom, afterInterruption, boundaryAnchor } of counterSections(ordered, source, position, true)) {
    const originalValue = section.find(sample => eligibleCumulativeSample(sample) && sample.evidence?.sourceValue !== undefined);

    const offset = originalValue ? differenceOfOffsets(exactDecimal(originalValue.evidence!.sourceValue!), exactDecimal(originalValue.value!)) : undefined;

    // An invalid owner ends interval support, not the numeric frame. A
    // separate rebased origin requires evidence: a source or reset boundary,
    // or an original value whose representation establishes a different basis.
    // Original counter rebasing can use ordinary represented subtraction.
    // Recovering its offset from that rounded result is not always exact.
    const sameOffset = offset && previous?.offset && (differenceOfOffsets(offset, previous.offset).coefficient === BigInt(0) ||
      originalValue!.evidence!.sourceValue! - counterNumber(previous.offset) === originalValue!.value);

    const basis = previous && afterInterruption && (!offset || sameOffset || !previous.offset && previous.anchor !== undefined) ? previous :
      { offset, anchor: anchor?.value === 0 ? anchor.id : boundaryAnchor, reset: resetFrom && anchor ? { from: resetFrom, to: anchor } : undefined };

    // A surviving original can resolve the offset of an unavailable anchor
    // without replacing the section's established identity.
    basis.offset ??= offset;

    for (const sample of section) offsets.set(sample.id, basis);
    previous = basis;
  }

  return offsets;
}

/** Work in one recovered basis. A newly inserted relative value can use the
 * offset from neighboring evidence only when that offset is unambiguous. */
function restoredCounterSection(section: readonly NativeSample[], offsets: ReadonlyMap<SampleId, RecoveredCounterBasis>) {
  const following: (RecoveredCounterBasis | undefined)[] = new Array(section.length);
  let offset: RecoveredCounterBasis | undefined;

  for (let index = section.length - 1; index >= 0; index--) {
    offset = offsets.get(section[index].id) ?? offset;
    following[index] = offset;
  }

  const restored: NativeSample[] = [], recoveredValues = new Map<SampleId, RecoveredCounterValue>();
  let preceding: RecoveredCounterBasis | undefined;

  for (const [index, sample] of section.entries()) {
    const previousBasis = offsets.get(sample.id);
    preceding = previousBasis ?? preceding;

    let value = sample.value;
    const originalValue = sample.evidence?.sourceValue;

    if (originalValue !== undefined) {
      value = originalValue;

      if (previousBasis && eligibleCumulativeSample(sample)) recoveredValues.set(sample.id, { basis: previousBasis, value: sample.value, absolute: true });
    }
    else if (eligibleCumulativeSample(sample)) {
      const next = following[index];
      const sameBasis = preceding === next || preceding?.offset && next?.offset && differenceOfOffsets(preceding.offset, next.offset).coefficient === BigInt(0);
      const basis = previousBasis ?? (preceding === undefined || next === undefined || sameBasis ? preceding ?? next : undefined);

      if (basis === undefined) return undefined;
      recoveredValues.set(sample.id, { basis, value: sample.value });
      value = basis.offset ? counterNumber(addExact(exactDecimal(sample.value), basis.offset)) : sample.value;
    }

    const relativeCounterValue = sample.origin === 'edited' && originalValue === undefined && !sample.evidence?.cropBoundary && eligibleCumulativeSample(sample) ?
      sample.evidence?.relativeCounterValue ?? sample.value : undefined;

    restored.push({ ...sample, value, evidence: sample.evidence || relativeCounterValue !== undefined ? { ...sample.evidence, relativeCounterValue, counterResetBefore: eligibleCumulativeSample(sample) ? undefined : sample.evidence?.counterResetBefore } : undefined });
  }

  return { samples: restored, recoveredValues };
}

/** An explicit source boundary belongs to its surviving tied group. Deleting
 * the row that first carried it must not connect that group to its predecessor. */
function retainDeclaredCounterBreaks(samples: readonly NativeSample[], original: readonly NativeSample[], source: CounterSource,
  position: (sample: NativeSample) => number): readonly NativeSample[] {
  const ordered = [...original].sort((a, b) => position(a) - position(b)), currentIndices = new Map(samples.map((sample, index) => [sample.id, index]));
  const replacements = new Map<SampleId, NativeSample>();

  for (const { first, next } of counterGroups(ordered, source, position)) {
    const carrier = ordered[first];

    if (!carrier.evidence?.discontinuityBefore || next - first < 2) continue;
    let earliest = Infinity;

    for (let index = first; index < next; index++) {
      const prior = ordered[index], current = currentIndices.get(prior.id);

      if (current !== undefined && samples[current].time === prior.time) earliest = Math.min(earliest, current);
    }

    if (!Number.isFinite(earliest)) continue;
    const survivor = samples[earliest], carrierIndex = currentIndices.get(carrier.id);

    if (survivor.id === carrier.id) continue;

    if (!survivor.evidence?.discontinuityBefore) replacements.set(survivor.id, { ...survivor, evidence: { ...survivor.evidence, discontinuityBefore: true, counterResetBefore: undefined } });

    if (carrierIndex !== undefined) {
      const previousCarrier = samples[carrierIndex];
      replacements.set(carrier.id, { ...previousCarrier, evidence: { ...previousCarrier.evidence, discontinuityBefore: undefined } });
    }
  }

  return replacements.size ? samples.map(sample => replacements.get(sample.id) ?? sample) : samples;
}

/** Inferred resets and offsets separated by a previously invalid owner can
 * change when original owners are edited. Independently supplied breaks are
 * preserved, and an unresolved section cannot block other safe sections. */
export function reconcileCounterResets(samples: readonly NativeSample[], original: readonly NativeSample[], timing: NativeTimingEvidence | undefined, clockChanged: boolean): readonly NativeSample[] {
  const preserveBreaks = clockChanged && original.some(sample => sample.evidence?.discontinuityBefore);

  const reconcile = original.some(sample => sample.evidence?.sourceValue !== undefined || sample.evidence?.relativeCounterValue !== undefined || sample.evidence?.cropBoundary || sample.evidence?.counterResetBefore) &&
    (clockChanged || original.some(sample => sample.evidence?.counterResetBefore || cumulativeContinuity(sample) === 'interruption'));

  if (!preserveBreaks && !reconcile) return samples;
  const source = timing ?? {};

  const verifiedPosition = (sample: NativeSample) => {
    const projection = sample.evidence?.movementCropRole !== 'clock-conflict' && acquisitionProjection(sample, timing);

    return projection && projection.agrees ? projection.expected : sample.time;
  };

  if (preserveBreaks) samples = retainDeclaredCounterBreaks(samples, original, source, verifiedPosition);

  if (!reconcile) return samples;

  const position = clockChanged ? (sample: NativeSample) => sample.time : verifiedPosition;
  const offsets = previousCounterBases(original, source, verifiedPosition);
  const previous = new Map(original.map(sample => [sample.id, sample]));
  const ordered = samples.filter(sample => sample.evidence?.movementCropRole !== 'non-owner').sort((a, b) => position(a) - position(b));
  const replacements = new Map<SampleId, NativeSample>();

  for (const { section } of counterSections(ordered, source, position, false)) {
    const restored = restoredCounterSection(section, offsets);

    if (!restored) continue;

    const updated = rebaseOrderedCounterSections(restored.samples, source, position, {
      rebased: true, recoveredValues: restored.recoveredValues, recoveredBases: offsets, boundarySamples: restored.samples.filter(sample => sample.evidence?.cropBoundary)
    });

    if (!updated) continue;
    const rebased = restored.samples.map(sample => updated.get(sample.id) ?? sample);

    const changedBoundary = rebased.some((sample, index) => sample.evidence?.counterResetBefore !== section[index].evidence?.counterResetBefore ||
      cumulativeContinuity(section[index]) !== cumulativeContinuity(previous.get(sample.id)));

    if (clockChanged || changedBoundary) for (const sample of rebased) replacements.set(sample.id, sample);
  }

  return samples.map(sample => replacements.get(sample.id) ?? sample);
}
