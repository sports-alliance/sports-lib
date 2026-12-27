import type { ActivityInterface } from './activity.interface';
import type { GeographicSmoothing } from './activity-parsing-options';
import type { CounterMovementSource, CounterMovementState } from '../events/utilities/native-counter-association';
import type { DataInterface } from '../data/data.interface';
import type { StreamInterface } from '../streams/stream.interface';
import { DataDistance } from '../data/data.distance';
import { DataGNSSDistance } from '../data/data.gnss-distance';
import { DataLatitudeDegrees } from '../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../data/data.longitude-degrees';
import { DataSpeed } from '../data/data.speed';
import { DataGradeSmooth } from '../data/data.grade-smooth';
import { DataGradeAdjustedSpeed } from '../data/data.grade-adjusted-speed';
import { dependentMovementStream, isGradeAdjustedOutput, movementFamilies, movementFamilyOfSummary, movementFamilyOfStream, summaryUnitConversion } from './activity-movement-families';
import { DataMovingTime } from '../data/data.moving-time';
import { generatedStatOwnership, isGeneratedStat } from '../stats/generated-stat-ownership';
import type { StatsClassInterface } from '../stats/stats.class.interface';
import { isIndependentSpeedDerivedStat } from '../stats/speed-derived-stats';
import { currentLapMovingSummary, type LapMovingSummary } from '../events/utilities/lap-moving-time';

const coordinates = [DataLatitudeDegrees.type, DataLongitudeDegrees.type];

type CounterAssessment = Omit<CounterMovementState, 'kind'> & { kind: 'counter' | 'geographic' };

/** A family has one current upstream source. Counter credibility and the
 * selected geographic path are properties of those inputs, not ownership of
 * the speed family. The existing native wire associations encode this state. */
export interface MovementOwnership {
  readonly sources?: ReadonlyMap<string, string>;
  readonly counter?: CounterAssessment;
  readonly policy?: GeographicSmoothing;
}

export interface MovementOwner {
  readonly generatedStreams: ReadonlySet<string>;
  readonly movement?: MovementOwnership;
  readonly summaryOnlySpeed?: true;
  readonly gradeAdjustmentSource?: 'terrain' | 'supplied';
}

export interface MovementBeforeEdit {
  attached: ReadonlySet<string>;
  generated: ReadonlySet<string>;
  cleared?: boolean;
}

type GeneratedOutput = DataInterface<unknown> | StreamInterface;

/** Only recording-dependent results require the original measured source. A
 * value reproducible from an independent summary can be regenerated alone. */
export function independentMovementConversion(target: StatsClassInterface, type: string): boolean {
  const unit = summaryUnitConversion(type);

  if (!unit) return isIndependentSpeedDerivedStat(target, type);
  const value = target.getStat<number>(unit.source)?.getValue();

  return value !== undefined && (Number.isFinite(value) || value === Infinity || value === -Infinity) && Object.is(target.getStat(type)?.getValue(), unit.convert(value)) &&
    (!isGeneratedStat(target, unit.source) || independentMovementConversion(target, unit.source));
}

/** Current independent lap input or the previously transferred aggregate
 * whose original lap rows are no longer part of this recording. */
export function independentLapMoving(activity: ActivityInterface, owner: MovementOwner, summary?: LapMovingSummary | null): { seconds: number; detached: boolean } | undefined {
  if (!isGeneratedStat(activity, DataMovingTime.type) || owner.movement?.sources?.has(DataMovingTime.type)) return undefined;

  if (generatedStatOwnership(activity)?.get(DataMovingTime.type)?.method === 'laps')
    return { seconds: activity.getStat<number>(DataMovingTime.type)!.getValue(), detached: true };

  const current = summary === undefined ? currentLapMovingSummary(activity) : summary;

  return current?.independent ? { seconds: current.seconds, detached: false } : undefined;
}

export type MovingTimeSource = { kind: 'laps'; seconds: number } | { kind: 'recording'; source: string; seconds?: number } | { kind: 'refresh' };

/** A whole transferred moving-time result uses the current lap aggregate or
 * the recording-dependent result that can still be established. */
export function movingTimeSource(activity: ActivityInterface, owner: MovementOwner, readMoving?: () => number | undefined): MovingTimeSource | undefined {
  if (!isGeneratedStat(activity, DataMovingTime.type)) return undefined;
  const transferred = owner.movement?.sources?.get(DataMovingTime.type);

  if (transferred) return { kind: 'recording', source: transferred };
  const method = generatedStatOwnership(activity)?.get(DataMovingTime.type)?.method;
  const summary = method === 'laps' ? null : currentLapMovingSummary(activity);
  const laps = independentLapMoving(activity, owner, summary);

  if (laps) return { kind: 'laps', seconds: laps.seconds };

  const source = owner.movement?.sources?.get(DataSpeed.type);

  if (summary || method === 'recording-laps' || method === 'attached-laps') {
    const seconds = readMoving ? readMoving() : summary?.seconds;

    if (seconds !== undefined) return { kind: 'recording', source: source ?? DataSpeed.type, seconds };

    if (method === 'recording-laps' || summary) {
      if (activity.hasStreamData(DataSpeed.type)) throw new RangeError('Cannot transfer unresolved lap movement support');

      throw new RangeError('Changing movement support requires the original native speed');
    }

    return { kind: 'refresh' };
  }

  return source ? { kind: 'recording', source } : undefined;
}

/** Inspect actual current generated results at both scopes in one pass. */
export function* generatedMovementOutputs(activity: ActivityInterface, owner: MovementOwner): Iterable<[string, GeneratedOutput]> {
  for (const stream of activity.getAllStreams()) {
    const family = movementFamilyOfStream(stream.type);

    if (family && owner.generatedStreams.has(stream.type)) yield [family, stream];
  }

  for (const target of [activity, ...activity.getLaps()]) for (const type of generatedStatOwnership(target)?.keys() ?? []) {
    const moving = target === activity && type === DataMovingTime.type;
    const family = moving && owner.movement?.sources?.has(DataMovingTime.type) ? DataMovingTime.type : movementFamilyOfSummary(type);

    if (!family || !isGeneratedStat(target, type) || independentMovementConversion(target, type)) continue;

    if (moving && family !== DataMovingTime.type && (generatedStatOwnership(activity)?.get(type)?.method === 'attached-laps' || independentLapMoving(activity, owner))) continue;
    yield [family, target.getStat(type)!];
  }
}

/** Unlike independently supplied adjusted summaries, generated adjustments
 * may require the terrain source even after their recording was selected out. */
export function hasRecordingDerivedAdjustment(activity: ActivityInterface, owner: MovementOwner): boolean {
  for (const type of owner.generatedStreams) if (isGradeAdjustedOutput(type)) return true;

  for (const target of [activity, ...activity.getLaps()]) for (const type of generatedStatOwnership(target)?.keys() ?? []) {
    if (isGradeAdjustedOutput(type) && isGeneratedStat(target, type) && !independentMovementConversion(target, type)) return true;
  }

  return false;
}

export function generatedMovementFamilies(activity: ActivityInterface, owner: MovementOwner): Set<string> {
  const families = new Set<string>();

  for (const [family] of generatedMovementOutputs(activity, owner)) families.add(family);

  return families;
}

/** Direct independent recording types, regardless of counter credibility. */
export function independentMovementInputs(streams: readonly StreamInterface[], generated: ReadonlySet<string>): Set<string> {
  return new Set(streams.flatMap(stream => movementFamilies.includes(stream.type) && !generated.has(stream.type) ? [stream.type] : []));
}

/** Finalize associations only for surviving generated results. A confirmed
 * defective raw counter uses geographic evidence. All other independent
 * inputs are owned directly; derived outputs retain their explicit source.
 * Selection and native hydration supply the same independent associations as
 * generation, without inferring generated output ownership from an assessment. */
interface MovementReconciliation {
  families: ReadonlySet<string>;
  independent: ReadonlySet<string>;
  actualInputs: ReadonlySet<string>;
  summaryOnlySpeed?: true;
}

export function reconcileMovementOwnership(ownership: MovementOwnership | undefined, { families, independent, actualInputs, summaryOnlySpeed }: MovementReconciliation): MovementOwnership | undefined {
  const sources = new Map<string, string>();

  for (const type of families) {
    const source = ownership?.sources?.get(type);

    if (type === DataDistance.type && ownership?.counter?.kind === 'geographic' && (actualInputs.has(type) || source === 'coordinates')) sources.set(type, 'coordinates');
    else if (independent.has(type)) sources.set(type, type);
    else if (source && source !== type) sources.set(type, source);
  }

  // The replacement also suppresses the original lap fallback when all of
  // its calculated outputs are deliberately omitted by stream selection.
  if (summaryOnlySpeed && !sources.has(DataSpeed.type)) {
    const source = ownership?.sources?.get(DataSpeed.type) ?? (independent.has(DataSpeed.type) ? DataSpeed.type : undefined);

    if (source) sources.set(DataSpeed.type, source);
  }

  const counter = ownership?.counter;
  const policy = [...sources.values()].includes('coordinates') ? ownership?.policy : undefined;

  return sources.size || counter ? { sources, counter, policy } : undefined;
}

/** Actual incoming generated streams replace their associated output families. */
export function transferredGeneratedMovementFamilies(streams: readonly StreamInterface[], generated: ReadonlySet<string>): Set<string> {
  const families = new Set<string>();

  for (const stream of streams) {
    const family = movementFamilyOfStream(stream.type);

    if (family && generated.has(stream.type)) families.add(family);
  }

  return families;
}

/** A transfer has already removed or replaced the destination's actual inputs.
 * Preserve surviving generated families and attach source associations only
 * for incoming measurements or calculated recording outputs. A source's
 * detached summary alone cannot become destination measurement ownership. */
export function transferredMovementOwnership(activity: ActivityInterface, owner: MovementOwner & { readonly changed: ReadonlySet<string> }, incoming: MovementOwnership | undefined,
  generated: ReadonlySet<string>, incomingOutputs: ReadonlySet<string>, { wholeTransfer, movingSource }: { wholeTransfer: boolean; movingSource?: string }): MovementOwnership | undefined {
  const streams = activity.getAllStreams(), attached = new Set(streams.map(stream => stream.type));
  const actualInputs = independentMovementInputs(streams, generated);
  const sources = new Map(owner.movement?.sources);

  // Whole transfer copies the duration, not its other speed summaries.
  if (wholeTransfer) {
    if (movingSource) sources.set(DataMovingTime.type, movingSource);
    else sources.delete(DataMovingTime.type);
  }

  const surviving = generatedMovementFamilies(activity, { generatedStreams: owner.generatedStreams, movement: { ...owner.movement, sources } });
  let receivedGeography = movingSource === 'coordinates' && ![...sources].some(([family, source]) => family !== DataMovingTime.type && source === 'coordinates');

  for (const family of movementFamilies) {
    const source = incoming?.sources?.get(family);
    const input = source === 'coordinates' ? coordinates.every(type => attached.has(type)) : !!source && actualInputs.has(source);

    if (!actualInputs.has(family) && !incomingOutputs.has(family) && (surviving.has(family) || !input)) {
      // Whole transfer now includes the incoming timing fields. A removed
      // dependent group cannot retain the former source once its last result
      // has actually been replaced. Selection alone changes no stream type.
      if (!surviving.has(family) && [...owner.changed].some(type => dependentMovementStream(family, type))) sources.delete(family);
      continue;
    }

    if (source) sources.set(family, source);
    else if (actualInputs.has(family)) sources.set(family, family);
    else sources.delete(family);

    receivedGeography ||= source === 'coordinates';
  }

  const speedSource = incoming?.sources?.get(DataSpeed.type);

  const receivedCounter = actualInputs.has(DataDistance.type) || incomingOutputs.has(DataSpeed.type) &&
    (speedSource === DataDistance.type || speedSource === 'coordinates' && incoming?.counter?.kind === 'geographic');

  const combined = { sources, counter: receivedCounter ? incoming?.counter : owner.movement?.counter, policy: receivedGeography ? incoming?.policy : owner.movement?.policy };
  const families = generatedMovementFamilies(activity, { generatedStreams: generated, movement: combined });
  const independent = declaredIndependentInputs(combined);

  for (const type of actualInputs) independent.add(type);

  return reconcileMovementOwnership(combined, { families, independent, actualInputs, summaryOnlySpeed: owner.summaryOnlySpeed });
}

/** Own-source associations that can be retained during selection or persisted
 * with the same generated outputs. */
export function declaredIndependentInputs(ownership?: MovementOwnership): Set<string> {
  return new Set([...ownership?.sources ?? []].flatMap(([family, source]) => family === source ? [family] : []));
}

export function counterMovementSourceOf(ownership?: MovementOwnership): CounterMovementSource | undefined {
  const counter = ownership?.counter;

  if (counter?.kind === 'geographic') return 'geographic';

  if (counter && ownership?.sources?.get(DataSpeed.type) === DataDistance.type) return 'counter-speed';

  return counter?.kind;
}

export function counterMovementForWire(ownership?: MovementOwnership): CounterMovementState | undefined {
  const kind = counterMovementSourceOf(ownership) ?? (ownership?.sources?.get(DataSpeed.type) === DataDistance.type ? 'counter-speed' : undefined);

  return kind ? { kind, retained: ownership?.counter?.retained } : undefined;
}

export function geographicFamilies(ownership?: MovementOwnership): string[] {
  return [...ownership?.sources ?? []].flatMap(([family, source]) => source === 'coordinates' ? [family] : []);
}

export function ownsMovementSource(ownership: MovementOwnership | undefined, family: string): string | undefined {
  return ownership?.sources?.get(family);
}

function available(owner: MovementOwner, attached: Pick<ReadonlySet<string>, 'has'>, source: string, changed: ReadonlySet<string>): boolean {
  return source === 'coordinates' ? coordinates.every(type => attached.has(type)) :
    attached.has(source) && (!owner.generatedStreams.has(source) || changed.has(source));
}

function removed(attached: Pick<ReadonlySet<string>, 'has'>, source: string, before?: MovementBeforeEdit): boolean {
  return !!before && (source === 'coordinates' ? coordinates.every(type => before.attached.has(type)) && !coordinates.every(type => attached.has(type)) :
    before.attached.has(source) && !before.generated.has(source) && !attached.has(source));
}

interface MovementFamilyDecision {
  family: string;
  source?: string;
  /** Retain the current derived group only when its input is genuinely detached. */
  retain: boolean;
  /** Explicit measurement replacement or disposal retires the preceding source. */
  nextSource?: string;
  disposed: boolean;
  missing?: string;
}

/** One scoped decision from the present inputs, the preceding source and the
 * actual generated output group. An unrelated input cannot dispose another
 * family's retained calculation. */
interface MovementDecisionOptions {
  changed?: ReadonlySet<string>;
  before?: MovementBeforeEdit;
  attached?: Pick<ReadonlySet<string>, 'has'>;
}

export function movementSourceDecisions(activity: ActivityInterface, owner: MovementOwner,
  { changed = new Set(), before, attached = new Set(activity.getAllStreams().map(stream => stream.type)) }: MovementDecisionOptions = {}) {
  const results = generatedMovementFamilies(activity, owner);
  const counterEdited = changed.has(DataDistance.type) && available(owner, attached, DataDistance.type, changed);
  const cleared = !!before?.cleared;
  const families: MovementFamilyDecision[] = [];

  const familiesToCheck = owner.movement?.sources?.has(DataMovingTime.type) ? [...movementFamilies, DataMovingTime.type] : movementFamilies;

  for (const family of familiesToCheck) {
    const hasOutputs = results.has(family);
    const moving = family === DataMovingTime.type;

    if (moving && !hasOutputs) continue;
    const source = owner.movement?.sources?.get(family);
    const sourceRemoved = !!source && removed(attached, source, before);

    const replacement = changed.has(family) && available(owner, attached, family, changed) ? family :
      moving && changed.has(DataSpeed.type) && available(owner, attached, DataSpeed.type, changed) ? DataSpeed.type :
        (family === DataSpeed.type || moving) && source !== DataSpeed.type && counterEdited ? DataDistance.type : undefined;

    const outputRemoved = !hasOutputs && !!before && [...before.generated].some(type => dependentMovementStream(family, type) && before.attached.has(type) && !attached.has(type));
    const disposed = cleared || sourceRemoved || outputRemoved && !!source && !available(owner, attached, source, changed);
    const nextSource = replacement === family ? family : replacement || disposed ? undefined : source;
    const retain = hasOutputs && !!source && !replacement && !disposed && !available(owner, attached, source, changed);
    const missing = retain ? `Changing movement support requires the original native ${source === 'coordinates' ? 'coordinates' : source === DataDistance.type ? 'distance' : source === DataGNSSDistance.type ? 'GNSS distance' : 'speed'}` : undefined;

    families.push({ family, source, retain, nextSource, disposed, missing });
  }

  return { families, missing: families.find(item => item.missing)?.missing };
}

/** Actual inputs of the adjustment, independently of other speed summaries.
 * A selected generated rate is usable while its original source is detached. */
export function gradeAdjustedInputsChanged(owner: MovementOwner, { changed, affected, attached, speed }: {
  changed: ReadonlySet<string>; affected: ReadonlySet<string>; attached: ReadonlySet<string>; speed?: MovementFamilyDecision;
}): boolean {
  if ([...changed].some(isGradeAdjustedOutput)) return true;

  const speedChanged = changed.has(DataSpeed.type) || !speed?.retain && affected.has(DataSpeed.type) &&
    (owner.generatedStreams.has(DataSpeed.type) || !attached.has(DataSpeed.type) && !!speed?.source);

  const terrainGrade = owner.gradeAdjustmentSource === 'terrain' || owner.gradeAdjustmentSource === undefined && owner.generatedStreams.has(DataGradeSmooth.type);
  const gradeChanged = changed.has(DataGradeSmooth.type) || terrainGrade && affected.has(DataGradeSmooth.type);

  const independentAdjusted = attached.has(DataGradeAdjustedSpeed.type) && !owner.generatedStreams.has(DataGradeAdjustedSpeed.type);

  // Adjusted pace comparisons also depend on the unadjusted speed summaries,
  // even when the adjusted speed recording itself was supplied.
  return speedChanged || gradeChanged && !independentAdjusted;
}

/** Keep one association per output family, independent of wire projections.
 * A previous assessment is reconsidered only on a real input change. */
export function editedMovementOwnership(owner: MovementOwner, decisions: ReturnType<typeof movementSourceDecisions>, attached: ReadonlySet<string>, changed: ReadonlySet<string>, before?: MovementBeforeEdit): MovementOwnership | undefined {
  const sources = new Map<string, string>();

  for (const item of decisions.families) if (item.nextSource) sources.set(item.family, item.nextSource);
  const prior = owner.movement;
  const counter = prior?.counter;
  const coordinatesChanged = coordinates.some(type => changed.has(type));
  const counterChanged = changed.has(DataDistance.type) && (available(owner, attached, DataDistance.type, changed) || removed(attached, DataDistance.type, before));

  const reassess = counterChanged || coordinatesChanged && available(owner, attached, DataDistance.type, changed) &&
    (counter?.kind !== 'geographic' || !counter.retained && available(owner, attached, 'coordinates', changed));

  const retainCounter = counter && !reassess && !before?.cleared;
  const policy = [...sources.values()].includes('coordinates') ? prior?.policy : undefined;

  return sources.size || retainCounter ? { sources, counter: retainCounter ? counter : undefined, policy } : undefined;
}
