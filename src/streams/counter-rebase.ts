import { acquisitionProjection } from './recording-clock';
import { cumulativeSampleOwner, eligibleCumulativeSample, type NativeSample, type NativeTimingEvidence, type SampleId } from './native-stream';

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

    while (next < ordered.length && position(ordered[next]) === position(ordered[first]) && sameCounterSource(ordered[first], ordered[next], source) && !ordered[next].evidence?.discontinuityBefore)
      owner = cumulativeSampleOwner(owner, ordered[next++]);

    yield { first, next, owner };
    first = next;
  }
}

function rebasedCounter(sample: NativeSample, offset: number | undefined, boundary?: 'source' | 'reset'): NativeSample {
  if (offset === undefined && !boundary && !sample.evidence?.counterResetBefore) return sample;

  const evidence = { ...sample.evidence, sourceValue: sample.evidence?.cropBoundary ? undefined : sample.evidence?.sourceValue ?? sample.value ?? undefined,
    counterResetBefore: boundary === 'reset' ? true as const : undefined };

  if (boundary === 'source') evidence.discontinuityBefore = true;

  return { ...sample, value: offset === undefined ? sample.value : sample.value! - offset, evidence };
}

/** Retaining raw distance does not turn a reset into a negative counter or
 * connect the last point before a reset to its newly rebased start. */
export function rebaseCounterSections(retained: readonly NativeSample[], source: CounterSource, position: (sample: NativeSample) => number,
  resolved?: ReadonlyMap<SampleId, number>, boundarySamples: readonly NativeSample[] = []): NativeSample[] {
  const ordered = retained.filter(sample => !resolved || resolved.has(sample.id) || sample.evidence?.cropBoundary).sort((a, b) => position(a) - position(b));
  const boundaries = new Set(boundarySamples.map(sample => sample.id));

  const eligible = (sample?: NativeSample): sample is NativeSample & { value: number } => eligibleCumulativeSample(sample) ||
    !!sample && boundaries.has(sample.id) && sample.validity === 'valid' && sample.value !== null;

  const rebased = new Map<SampleId, NativeSample>();
  let previous: NativeSample & { value: number } | undefined, offset = 0;

  for (const { first, next, owner } of counterGroups(ordered, source, position)) {
    let basis = owner;

    if (!eligible(basis)) for (let index = first; index < next; index++) {
      if (eligible(ordered[index])) basis = ordered[index];
    }

    if (eligible(basis)) {
      const same = previous && sameCounterSource(previous, basis, source);
      const originalA = previous?.evidence?.sourceValue, originalB = basis.evidence?.sourceValue;
      const reset = !!same && (originalA !== undefined && originalB !== undefined ? originalB < originalA : basis.value < previous!.value || !!ordered[first].evidence?.counterResetBefore);
      const boundary = ordered[first].evidence?.discontinuityBefore ? 'source' : reset ? 'reset' : undefined;

      if (!same || boundary) offset = basis.value;
      let mark: 'source' | 'reset' | undefined = boundary;

      for (let index = first; index < next; index++) {
        const sample = ordered[index], supplied = sample.validity !== 'missing';

        rebased.set(sample.id, rebasedCounter(sample, eligible(sample) ? offset : undefined, supplied ? mark : undefined));

        if (supplied) mark = undefined;
      }

      previous = basis;
    } else if (owner || ordered[first].evidence?.discontinuityBefore) previous = undefined;
  }

  return retained.map(sample => rebased.get(sample.id) ?? sample);
}

export function rebaseUnsegmentedCounter(retained: readonly NativeSample[], position: (sample: NativeSample) => number): NativeSample[] {
  let first: NativeSample & { value: number } | undefined;

  for (const sample of retained) if (eligibleCumulativeSample(sample) && (!first || position(sample) < position(first))) first = sample;

  return first ? retained.map(sample => rebasedCounter(sample, eligibleCumulativeSample(sample) ? first!.value : undefined)) : [...retained];
}

/** Recover the original counter basis for each previously rebased section.
 * Calculated crop endpoints and newly edited values still use that section's
 * relative coordinate system. Original observations already carry their value. */
function previousCounterOffsets(original: readonly NativeSample[], source: CounterSource, position: (sample: NativeSample) => number): ReadonlyMap<SampleId, number> {
  const ordered = [...original].sort((a, b) => position(a) - position(b));
  const offsets = new Map<SampleId, number>();
  let section: NativeSample[] = [], anchor: NativeSample | undefined, previous: NativeSample | undefined;

  const finish = () => {
    if (anchor?.value != null && anchor.evidence?.sourceValue !== undefined) {
      const offset = anchor.evidence.sourceValue - anchor.value;

      for (const sample of section) offsets.set(sample.id, offset);
    }

    section = [];
    anchor = undefined;
  };

  for (const { first, next, owner } of counterGroups(ordered, source, position)) {
    const row = ordered[first];

    if (row.evidence?.discontinuityBefore || ordered.slice(first, next).some(sample => sample.evidence?.counterResetBefore) || previous && !sameCounterSource(previous, row, source)) finish();

    if (!anchor && eligibleCumulativeSample(owner) && owner.evidence?.sourceValue !== undefined) anchor = owner;

    for (let index = first; index < next; index++) section.push(ordered[index]);
    previous = row;

    if (owner && !eligibleCumulativeSample(owner)) finish();
  }

  finish();

  return offsets;
}

/** An inferred reset is not independently supplied structural evidence. After
 * an ownership edit, restore the authentic counter basis and use the same
 * section reconciliation as cropping. Retain the current representation if
 * the basis of an additional edited observation cannot be established. */
export function reconcileCounterResets(samples: readonly NativeSample[], original: readonly NativeSample[], timing: NativeTimingEvidence | undefined, clockChanged: boolean): readonly NativeSample[] {
  if (!original.some(sample => sample.evidence?.counterResetBefore)) return samples;
  const source = timing ?? {};

  const verifiedPosition = (sample: NativeSample) => {
    const projection = sample.evidence?.movementCropRole !== 'clock-conflict' && acquisitionProjection(sample, timing);

    return projection && projection.agrees ? projection.expected : sample.time;
  };

  const position = clockChanged ? (sample: NativeSample) => sample.time : verifiedPosition;
  const offsets = previousCounterOffsets(original, source, verifiedPosition);
  const restored: NativeSample[] = [];
  const resolved = new Map<SampleId, number>();

  for (const sample of samples) {
    if (sample.evidence?.movementCropRole === 'non-owner') {
      restored.push(sample);
      continue;
    }

    let value = sample.value;
    const originalValue = sample.evidence?.sourceValue;

    if (originalValue !== undefined) value = originalValue;
    else if (eligibleCumulativeSample(sample)) {
      const offset = offsets.get(sample.id);

      if (offset === undefined) return samples;
      value = sample.value + offset;
    }

    restored.push({ ...sample, value, evidence: sample.evidence && { ...sample.evidence, counterResetBefore: undefined } });
    resolved.set(sample.id, position(sample));
  }

  const rebased = rebaseCounterSections(restored, source, position, resolved, restored.filter(sample => sample.evidence?.cropBoundary));

  if (!clockChanged) {
    const before = original.flatMap(sample => sample.evidence?.counterResetBefore ? [sample.id] : []);
    const after = rebased.flatMap(sample => sample.evidence?.counterResetBefore ? [sample.id] : []);

    if (before.length === after.length && before.every((id, index) => id === after[index])) return samples;
  }

  return rebased;
}
