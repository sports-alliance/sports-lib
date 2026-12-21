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
import { DataSpeedAvg } from '../data/data.speed-avg';
import { DataSpeedMin } from '../data/data.speed-min';
import { DataSpeedMax } from '../data/data.speed-max';
import { DataMovingTime } from '../data/data.moving-time';
import { isGeneratedStat } from '../stats/generated-stat-ownership';
import { speedDependentStreams } from './activity-edit-dependencies';
import { activeRecordingDurationMs, activeRecordingSegments } from './active-recording-timeline';
import { lapMovingSummary, movingTimeLimit } from '../events/utilities/lap-moving-time';

export const movementFamilies = [DataDistance.type, DataGNSSDistance.type, DataSpeed.type];
const coordinates = [DataLatitudeDegrees.type, DataLongitudeDegrees.type];
const speedSummaries = [DataSpeedAvg.type, DataSpeedMin.type, DataSpeedMax.type, DataMovingTime.type];
const summaryFields = [DataDistance.type, DataGNSSDistance.type, ...speedSummaries];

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
}

export interface MovementBeforeEdit {
  attached: ReadonlySet<string>;
  generated: ReadonlySet<string>;
  cleared?: boolean;
}

type GeneratedOutput = DataInterface<unknown> | StreamInterface;

export function movementSummaryFields(type: string): readonly string[] {
  return type === DataSpeed.type ? speedSummaries : [type];
}

export function dependentMovementStream(family: string, type: string): boolean {
  return family === DataSpeed.type ? speedDependentStreams.has(type) : family === type;
}

function movementFamily(type: string): string | undefined {
  return speedDependentStreams.has(type) || speedSummaries.includes(type) ? DataSpeed.type : movementFamilies.includes(type) ? type : undefined;
}

/** Inspect actual current generated results at both scopes in one pass. */
export function* generatedMovementOutputs(activity: ActivityInterface, owner: MovementOwner): Iterable<[string, GeneratedOutput]> {
  for (const stream of activity.getAllStreams()) {
    const family = movementFamily(stream.type);

    if (family && owner.generatedStreams.has(stream.type)) yield [family, stream];
  }

  for (const target of [activity, ...activity.getLaps()]) for (const type of summaryFields) {
    if (!isGeneratedStat(target, type)) continue;

    if (target === activity && type === DataMovingTime.type && lapMovingSummary(activity, movingTimeLimit(activity, activeRecordingDurationMs(activeRecordingSegments(activity))))?.independent) continue;
    yield [movementFamily(type)!, target.getStat(type)!];
  }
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
}

export function reconcileMovementOwnership(ownership: MovementOwnership | undefined, { families, independent, actualInputs }: MovementReconciliation): MovementOwnership | undefined {
  const sources = new Map<string, string>();

  for (const type of families) {
    const source = ownership?.sources?.get(type);

    if (type === DataDistance.type && ownership?.counter?.kind === 'geographic' && (actualInputs.has(type) || source === 'coordinates')) sources.set(type, 'coordinates');
    else if (independent.has(type)) sources.set(type, type);
    else if (source && source !== type) sources.set(type, source);
  }

  const counter = ownership?.counter;
  const policy = [...sources.values()].includes('coordinates') ? ownership?.policy : undefined;

  return sources.size || counter ? { sources, counter, policy } : undefined;
}

/** Actual incoming generated streams replace their associated output families. */
export function transferredGeneratedMovementFamilies(streams: readonly StreamInterface[], generated: ReadonlySet<string>): Set<string> {
  const families = new Set<string>();

  for (const stream of streams) {
    const family = movementFamily(stream.type);

    if (family && generated.has(stream.type)) families.add(family);
  }

  return families;
}

/** A transfer has already removed or replaced the destination's actual inputs.
 * Preserve surviving generated families and attach source associations only
 * for incoming measurements or calculated recording outputs. A source's
 * detached summary alone cannot become destination measurement ownership. */
export function transferredMovementOwnership(activity: ActivityInterface, owner: MovementOwner, incoming: MovementOwnership | undefined,
  generated: ReadonlySet<string>, incomingOutputs: ReadonlySet<string>): MovementOwnership | undefined {
  const streams = activity.getAllStreams(), attached = new Set(streams.map(stream => stream.type));
  const actualInputs = independentMovementInputs(streams, generated);
  const surviving = generatedMovementFamilies(activity, owner);
  const sources = new Map(owner.movement?.sources);
  let receivedGeography = false;

  for (const family of movementFamilies) {
    const source = incoming?.sources?.get(family);
    const input = source === 'coordinates' ? coordinates.every(type => attached.has(type)) : !!source && actualInputs.has(source);

    if (!actualInputs.has(family) && !incomingOutputs.has(family) && (surviving.has(family) || !input)) continue;

    if (source) sources.set(family, source);
    else if (actualInputs.has(family)) sources.set(family, family);
    else sources.delete(family);

    receivedGeography ||= source === 'coordinates';
  }

  const speedSource = incoming?.sources?.get(DataSpeed.type);

  const receivedCounter = actualInputs.has(DataDistance.type) || incomingOutputs.has(DataSpeed.type) &&
    (speedSource === DataDistance.type || speedSource === 'coordinates' && incoming?.counter?.kind === 'geographic');

  const combined = { sources, counter: receivedCounter ? incoming?.counter : owner.movement?.counter, policy: receivedGeography ? incoming?.policy : owner.movement?.policy };
  const families = generatedMovementFamilies(activity, { generatedStreams: generated });
  const independent = declaredIndependentInputs(combined);

  for (const type of actualInputs) independent.add(type);

  return reconcileMovementOwnership(combined, { families, independent, actualInputs });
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

export function nativeMovementRateSource({ counter, fixes, rejected, geographicDistance }: { counter: boolean; fixes: boolean; rejected: boolean; geographicDistance: boolean }): 'counter' | 'coordinates' {
  return rejected || !counter || geographicDistance && fixes ? 'coordinates' : 'counter';
}

function available(owner: MovementOwner, attached: ReadonlySet<string>, source: string, changed: ReadonlySet<string>): boolean {
  return source === 'coordinates' ? coordinates.every(type => attached.has(type)) :
    attached.has(source) && (!owner.generatedStreams.has(source) || changed.has(source));
}

function removed(attached: ReadonlySet<string>, source: string, before?: MovementBeforeEdit): boolean {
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
  attached?: ReadonlySet<string>;
}

export function movementSourceDecisions(activity: ActivityInterface, owner: MovementOwner,
  { changed = new Set(), before, attached = new Set(activity.getAllStreams().map(stream => stream.type)) }: MovementDecisionOptions = {}) {
  const results = generatedMovementFamilies(activity, owner);
  const counterEdited = changed.has(DataDistance.type) && available(owner, attached, DataDistance.type, changed);
  const cleared = !!before?.cleared;
  const families: MovementFamilyDecision[] = [];

  for (const family of movementFamilies) {
    const hasOutputs = results.has(family);
    const source = owner.movement?.sources?.get(family);
    const sourceRemoved = !!source && removed(attached, source, before);

    const replacement = changed.has(family) && available(owner, attached, family, changed) ? family :
      family === DataSpeed.type && source !== DataSpeed.type && counterEdited ? DataDistance.type : undefined;

    const disposed = cleared || sourceRemoved;
    const nextSource = replacement === family ? family : replacement || disposed ? undefined : source;
    const retain = hasOutputs && !!source && !replacement && !disposed && !available(owner, attached, source, changed);
    const missing = retain ? `Changing movement support requires the original native ${source === 'coordinates' ? 'coordinates' : source === DataDistance.type ? 'distance' : source === DataGNSSDistance.type ? 'GNSS distance' : 'speed'}` : undefined;

    families.push({ family, source, retain, nextSource, disposed, missing });
  }

  const dependent = !!owner.movement?.counter || families.some(item => !!item.source || results.has(item.family) &&
    (item.family === DataSpeed.type || available(owner, attached, item.family, changed)));

  return { families, dependent, missing: families.find(item => item.missing)?.missing };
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
