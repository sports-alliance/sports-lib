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
    let resetBefore = !!ordered[first].evidence?.counterResetBefore;

    while (next < ordered.length && position(ordered[next]) === position(ordered[first]) && sameCounterSource(ordered[first], ordered[next], source) && !ordered[next].evidence?.discontinuityBefore) {
      const sample = ordered[next++];

      owner = cumulativeSampleOwner(owner, sample);
      resetBefore ||= !!sample.evidence?.counterResetBefore;
    }

    yield { first, next, owner, resetBefore };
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
  offset: ExactDecimal;
  anchor?: SampleId;
  reset?: { from: NativeSample; to: NativeSample };
}

interface RecoveredCounterValue extends RecoveredCounterBasis {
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
function counterValueInBasis(value: number, anchor: number, frame?: RecoveredCounterValue, anchorFrame?: RecoveredCounterValue): number {
  const relative = frame?.absolute ? undefined : frame, relativeAnchor = anchorFrame?.absolute ? undefined : anchorFrame;

  if (!relative && !relativeAnchor) return value - anchor;
  const sample = relative ?? { value, offset: zeroOffset }, basis = relativeAnchor ?? { value: anchor, offset: zeroOffset };
  const offsetDifference = differenceOfOffsets(sample.offset, basis.offset);

  if (offsetDifference.coefficient === BigInt(0)) return sample.value - basis.value;
  const adjustment = addExact(offsetDifference, exactDecimal(-basis.value));

  if (adjustment.coefficient === BigInt(0)) return sample.value;

  return counterNumber(addExact(exactDecimal(sample.value), adjustment));
}

function rebasedCounter(sample: NativeSample, offset: number | undefined, rebased: boolean, resetBefore = false, previousBasis?: RecoveredCounterValue, anchorBasis?: RecoveredCounterValue): NativeSample {
  if (offset === undefined && !resetBefore && !sample.evidence?.counterResetBefore) return sample;

  const sourceValue = sample.evidence?.cropBoundary ? undefined : sample.evidence?.sourceValue ?? (!rebased && Number.isFinite(sample.value) ? sample.value! : undefined);

  const relativeCounterValue = rebased && sample.origin === 'edited' && sourceValue === undefined && !sample.evidence?.cropBoundary && eligibleCumulativeSample(sample) ?
    sample.evidence?.relativeCounterValue ?? sample.value : undefined;

  const evidence = { ...sample.evidence, sourceValue, relativeCounterValue, counterResetBefore: resetBefore ? true as const : undefined };

  const value = offset === undefined ? sample.value : counterValueInBasis(sample.value!, offset, previousBasis, anchorBasis);

  return { ...sample, value, evidence };
}

/** Retaining raw distance does not turn a reset into a negative counter or
 * connect the last point before a reset to its newly rebased start. */
interface CounterRebaseOptions {
  resolved?: ReadonlyMap<SampleId, number>;
  boundarySamples?: readonly NativeSample[];
  rebased?: boolean;
  recoveredValues?: ReadonlyMap<SampleId, RecoveredCounterValue>;
}

export function rebaseCounterSections(retained: readonly NativeSample[], source: CounterSource, position: (sample: NativeSample) => number,
  options: CounterRebaseOptions = {}): NativeSample[] {
  const { resolved } = options;
  const ordered = retained.filter(sample => !resolved || resolved.has(sample.id) || sample.evidence?.cropBoundary).sort((a, b) => position(a) - position(b));
  const rebased = rebaseOrderedCounterSections(ordered, source, position, options);

  return retained.map(sample => rebased.get(sample.id) ?? sample);
}

function rebaseOrderedCounterSections(ordered: readonly NativeSample[], source: CounterSource, position: (sample: NativeSample) => number,
  { boundarySamples = [], rebased: previouslyRebased = false, recoveredValues }: CounterRebaseOptions): Map<SampleId, NativeSample> {
  const boundaries = new Set(boundarySamples.map(sample => sample.id));

  const eligible = (sample?: NativeSample): sample is NativeSample & { value: number } => eligibleCumulativeSample(sample) ||
    !!sample && boundaries.has(sample.id) && sample.validity === 'valid' && sample.value !== null;

  const rebased = new Map<SampleId, NativeSample>();
  let previous: NativeSample & { value: number } | undefined, offset = 0;
  let anchorBasis: RecoveredCounterValue | undefined;
  let retainedAnchor: SampleId | undefined;

  for (const { first, next, owner, resetBefore } of counterGroups(ordered, source, position)) {
    const basis = counterGroupBasis(ordered, first, next, owner, eligible);

    if (eligible(basis)) {
      const same = previous && sameCounterSource(previous, basis, source);
      const originalA = previous?.evidence?.sourceValue, originalB = basis.evidence?.sourceValue;
      const previousFrame = previous && recoveredValues?.get(previous.id), currentFrame = recoveredValues?.get(basis.id);
      const sameBasis = currentFrame && previousFrame && currentFrame.offset === previousFrame.offset;
      const establishedReset = currentFrame?.reset;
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
        else reset = counterValueInBasis(basis.value, previous!.value, currentFrame, previousFrame) < 0 || resetBefore;
      }

      const declaredBreak = !!ordered[first].evidence?.discontinuityBefore;

      if (!same || declaredBreak || reset) {
        offset = basis.value;
        anchorBasis = currentFrame;
        retainedAnchor = currentFrame?.value === 0 && currentFrame.anchor === basis.id ? basis.id : undefined;
      }

      let markReset = reset && !declaredBreak;

      for (let index = first; index < next; index++) {
        const sample = ordered[index], supplied = sample.validity !== 'missing';
        const frame = recoveredValues?.get(sample.id);
        const unchanged = eligible(sample) && retainedAnchor !== undefined && frame?.anchor === retainedAnchor;

        if (unchanged) rebased.set(sample.id, rebasedCounter({ ...sample, value: frame.value }, undefined, previouslyRebased, supplied && markReset));
        else rebased.set(sample.id, rebasedCounter(sample, eligible(sample) ? offset : undefined, previouslyRebased, supplied && markReset, frame, anchorBasis));

        if (supplied) markReset = false;
      }

      previous = basis;
    } else if (owner || ordered[first].evidence?.discontinuityBefore) previous = undefined;
  }

  return rebased;
}

export function rebaseUnsegmentedCounter(retained: readonly NativeSample[], position: (sample: NativeSample) => number, rebased: boolean): NativeSample[] {
  let first: NativeSample & { value: number } | undefined;

  for (const sample of retained) if (eligibleCumulativeSample(sample) && (!first || position(sample) < position(first))) first = sample;

  return first ? retained.map(sample => rebasedCounter(sample, eligibleCumulativeSample(sample) ? first!.value : undefined, rebased)) : [...retained];
}

/** Group the same original source sections for edits and restoration of their
 * previous numeric offsets. Invalid owners and inferred resets separated the
 * old basis, but only explicit source breaks delimit reconciliation. */
function* counterSections(ordered: readonly NativeSample[], source: CounterSource, position: (sample: NativeSample) => number, previousBasis: boolean) {
  let section: NativeSample[] = [], previous: NativeSample | undefined;
  let anchor: NativeSample | undefined, previousOwner: NativeSample | undefined, resetFrom: NativeSample | undefined;

  for (const { first, next, owner, resetBefore } of counterGroups(ordered, source, position)) {
    const row = ordered[first];

    const declared = row.evidence?.discontinuityBefore || previous && !sameCounterSource(previous, row, source);
    const inferred = previousBasis && resetBefore;

    if (section.length && (declared || inferred)) {
      yield { section, anchor, resetFrom };
      section = [];
      anchor = undefined;
      resetFrom = inferred && !declared ? previousOwner : undefined;

      if (declared) previousOwner = undefined;
    }

    if (previousBasis) {
      const basis = counterGroupBasis(ordered, first, next, owner);

      anchor ??= basis;

      if (basis) previousOwner = basis;
      else if (owner || declared) previousOwner = undefined;
    }

    for (let index = first; index < next; index++) section.push(ordered[index]);
    previous = row;

    if (previousBasis && cumulativeContinuity(owner) === 'interruption') {
      yield { section, anchor, resetFrom };
      section = [];
      anchor = undefined;
      previousOwner = undefined;
      resetFrom = undefined;
    }
  }

  if (section.length) yield { section, anchor, resetFrom };
}

function previousCounterOffsets(original: readonly NativeSample[], source: CounterSource, position: (sample: NativeSample) => number): ReadonlyMap<SampleId, RecoveredCounterBasis> {
  const ordered = [...original].sort((a, b) => position(a) - position(b));
  const offsets = new Map<SampleId, RecoveredCounterBasis>();

  for (const { section, anchor, resetFrom } of counterSections(ordered, source, position, true)) {
    const originalValue = section.find(sample => eligibleCumulativeSample(sample) && sample.evidence?.sourceValue !== undefined);

    if (!originalValue) continue;
    const offset = differenceOfOffsets(exactDecimal(originalValue.evidence!.sourceValue!), exactDecimal(originalValue.value!));
    const basis = { offset, anchor: anchor?.value === 0 ? anchor.id : undefined, reset: resetFrom && anchor ? { from: resetFrom, to: anchor } : undefined };

    for (const sample of section) offsets.set(sample.id, basis);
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
    const previousOffset = offsets.get(sample.id);
    preceding = previousOffset ?? preceding;

    let value = sample.value;
    const originalValue = sample.evidence?.sourceValue;

    if (originalValue !== undefined) {
      value = originalValue;

      if (previousOffset && eligibleCumulativeSample(sample)) recoveredValues.set(sample.id, { ...previousOffset, value: sample.value, absolute: true });
    }
    else if (eligibleCumulativeSample(sample)) {
      const next = following[index];
      const basis = previousOffset ?? (preceding === undefined || next === undefined || differenceOfOffsets(preceding.offset, next.offset).coefficient === BigInt(0) ? preceding ?? next : undefined);

      if (basis === undefined) return undefined;
      recoveredValues.set(sample.id, { ...basis, value: sample.value });
      value = counterNumber(addExact(exactDecimal(sample.value), basis.offset));
    }

    const relativeCounterValue = sample.origin === 'edited' && originalValue === undefined && !sample.evidence?.cropBoundary && eligibleCumulativeSample(sample) ?
      sample.evidence?.relativeCounterValue ?? sample.value : undefined;

    restored.push({ ...sample, value, evidence: sample.evidence || relativeCounterValue !== undefined ? { ...sample.evidence, relativeCounterValue, counterResetBefore: undefined } : undefined });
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

  const reconcile = original.some(sample => sample.evidence?.sourceValue !== undefined) &&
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
  const offsets = previousCounterOffsets(original, source, verifiedPosition);
  const previous = new Map(original.map(sample => [sample.id, sample]));
  const ordered = samples.filter(sample => sample.evidence?.movementCropRole !== 'non-owner').sort((a, b) => position(a) - position(b));
  const replacements = new Map<SampleId, NativeSample>();

  for (const { section } of counterSections(ordered, source, position, false)) {
    const restored = restoredCounterSection(section, offsets);

    if (!restored) continue;

    const updated = rebaseOrderedCounterSections(restored.samples, source, position, {
      rebased: true, recoveredValues: restored.recoveredValues, boundarySamples: restored.samples.filter(sample => sample.evidence?.cropBoundary)
    });

    const rebased = restored.samples.map(sample => updated.get(sample.id) ?? sample);

    const changedBoundary = rebased.some((sample, index) => sample.evidence?.counterResetBefore !== section[index].evidence?.counterResetBefore ||
      cumulativeContinuity(section[index]) !== cumulativeContinuity(previous.get(sample.id)));

    if (clockChanged || changedBoundary) for (const sample of rebased) replacements.set(sample.id, sample);
  }

  return samples.map(sample => replacements.get(sample.id) ?? sample);
}
