import type { DataPositionInterface } from '../../data/data.position.interface';
import { cumulativeSampleOwner, type NativeSample, type NativeTimingEvidence, type SampleId } from '../../streams/native-stream';

/** Crop-only association of an excluded original field with the supplied owners that displaced it. */
export type MovementAlternativeOwners = Map<SampleId, readonly SampleId[]>;

export interface MovementSample extends NativeSample {
  /** Calculation-only section around unresolved clock groups. */
  clockSection?: number;
  /** Calculation-only identity of an original tied coordinate row. */
  coordinateRow?: number;
  rawTime?: number;
}

export interface Endpoint {
  time: number;
  sample: MovementSample;
  source?: string;
  sensor?: string;
  breakBefore?: boolean;
  position?: DataPositionInterface;
  longitudeSample?: MovementSample;
  pairedInvalid?: true;
}

export interface CoordinateTiming {
  latitudeTiming?: NativeTimingEvidence;
  longitudeTiming?: NativeTimingEvidence;
}

interface CoordinateRows extends CoordinateTiming {
  latitude: readonly MovementSample[];
  longitude: readonly MovementSample[];
}

/** The importer field paths identify two scalar components of one coordinate source. */
function coordinateSource(source?: string): string | undefined {
  return source?.replace(/(?:\/(?:lat|lon|LatitudeDegrees|LongitudeDegrees)|:(?:position_lat|position_long|Latitude|Longitude))$/, '');
}

export function coordinateValue(sample: NativeSample, maximum: number): sample is NativeSample & { value: number } {
  const value = sample.value, fix = sample.evidence?.coordinateQuality?.fix;

  return sample.validity === 'valid' && (sample.origin === 'recorded' || sample.origin === 'unknown' || sample.origin === 'edited' || sample.origin === 'calculated' && sample.evidence?.cropBoundary === true) &&
    value !== null && Number.isFinite(value) && Math.abs(value) <= maximum && String(fix).toLowerCase() !== 'none';
}

function pairCoordinate(latitude: MovementSample | undefined, longitude: MovementSample | undefined, recording: CoordinateTiming, includeOmitted = false): Endpoint | undefined {
  const sample = latitude ?? longitude;

  if (!sample || !includeOmitted && (!latitude || latitude.validity === 'missing') && (!longitude || longitude.validity === 'missing') && !latitude?.evidence?.discontinuityBefore && !longitude?.evidence?.discontinuityBefore) return undefined;
  const source = coordinateSource(latitude?.evidence?.sourceId ?? recording.latitudeTiming?.sourceId);
  const otherSource = coordinateSource(longitude?.evidence?.sourceId ?? recording.longitudeTiming?.sourceId);
  const left = latitude?.evidence, right = longitude?.evidence;
  const sensor = left?.sensorId ?? recording.latitudeTiming?.sensorId;
  const otherSensor = right?.sensorId ?? recording.longitudeTiming?.sensorId;

  const matched = latitude && longitude && source === otherSource && left?.sourceRecordId === right?.sourceRecordId &&
    left?.segmentId === right?.segmentId && sensor === otherSensor && latitude.clockSection === longitude.clockSection && !!left?.cropBoundary === !!right?.cropBoundary &&
    (latitude.rawTime ?? latitude.time) === (longitude.rawTime ?? longitude.time) && latitude.coordinateRow === longitude.coordinateRow;

  const position = matched && coordinateValue(latitude, 90) && coordinateValue(longitude, 180) ?
    { latitudeDegrees: latitude.value, longitudeDegrees: longitude.value } : undefined;

  const point: Endpoint = { time: sample.time, sample, source, sensor, breakBefore: !!left?.discontinuityBefore || !!right?.discontinuityBefore, position, longitudeSample: longitude };

  if (includeOmitted && matched && latitude.validity === 'invalid' && longitude.validity === 'invalid' && latitude.value === null && longitude.value === null) point.pairedInvalid = true;

  return point;
}

type CoordinateRow = [MovementSample | undefined, MovementSample | undefined];

type RowMembers = [MovementSample[], MovementSample[]];

interface RawRow {
  order: number;
  recordId?: number;
  members: RowMembers;
  owner: CoordinateRow;
}

function alternative(sample: NativeSample): boolean {
  return sample.validity === 'missing' || sample.origin === 'repaired';
}

function fieldOwner(samples: readonly MovementSample[]): MovementSample | undefined {
  const owner = samples.reduce<MovementSample | undefined>(cumulativeSampleOwner, undefined) ?? samples[0];

  if (!owner || owner.evidence?.discontinuityBefore || !samples.some(sample => sample.evidence?.discontinuityBefore && sample.evidence.acquisitionPosition === owner.evidence?.acquisitionPosition)) return owner;

  return { ...owner, evidence: { ...owner.evidence, discontinuityBefore: true } };
}

/** Pair once on the original raw timestamp and row order. Identified records
 * match by source identity. Unidentified equal-sized groups retain ordinal
 * slots, including holes occupied by identified rows. Only an independently
 * located acquisition can resolve an unequal unidentified group. */
function rawRows(latitude: readonly MovementSample[], longitude: readonly MovementSample[]): RawRow[] {
  const ordinal = latitude.length === longitude.length;
  const groups = new Map<string, RawRow>();

  for (const [component, samples] of [latitude, longitude].entries()) for (const [index, sample] of samples.entries()) {
    const record = sample.evidence?.sourceRecordId, position = sample.evidence?.acquisitionPosition;
    const key = record !== undefined ? `record:${record}` : ordinal ? `ordinal:${index}` : position !== undefined ? `position:${position}` : `unpaired:${component}:${index}`;
    let row = groups.get(key);

    if (!row) groups.set(key, row = { order: index, recordId: record, members: [[], []], owner: [undefined, undefined] });
    row.order = Math.min(row.order, index);
    row.members[component].push(sample);
  }

  const rows: RawRow[] = [];

  for (const [key, row] of groups) {
    if (key.startsWith('position:') && (row.members.every(side => side.length > 1) || row.members.some(side => side.filter(sample => !alternative(sample)).length > 1))) {
      // Independent complementary half rows are ambiguous even if the scalar
      // acquisition positions agree. Retain them as incomplete original rows.
      for (const [component, side] of row.members.entries()) for (const sample of side) {
        const members: RowMembers = component === 0 ? [[sample], []] : [[], [sample]];

        rows.push({ order: row.order, members, owner: [members[0][0], members[1][0]] });
      }
    } else rows.push({ ...row, owner: [fieldOwner(row.members[0]), fieldOwner(row.members[1])] });
  }

  if (rows.every(row => row.recordId !== undefined)) rows.sort((a, b) => a.recordId! - b.recordId!);
  else rows.sort((a, b) => a.order - b.order);

  return rows;
}

function componentKey(sample: NativeSample | undefined, timing: NativeTimingEvidence | undefined, position: boolean): string {
  return sample ? JSON.stringify([sample.evidence?.segmentId, sample.evidence?.sourceId ?? timing?.sourceId, sample.evidence?.sensorId ?? timing?.sensorId,
    position ? sample.evidence?.acquisitionPosition : undefined]) : '';
}

/** Retire only nonauthoritative alternatives to a complete source row. The
 * original sample collection remains unchanged. Each surviving tied member
 * receives the same calculation row identity across clock refinement. */
function prepareRows(rows: readonly RawRow[], timing: CoordinateTiming, alternatives?: readonly [MovementAlternativeOwners, MovementAlternativeOwners]): [MovementSample[], MovementSample[]] {
  const sources = [timing.latitudeTiming, timing.longitudeTiming];
  const complete = new Map<string, RawRow[]>();
  const ownerIds = new Map<string, readonly [readonly SampleId[], readonly SampleId[]]>();
  const retained: [MovementSample[], MovementSample[]] = [[], []];
  const breaks = [new Set<SampleId>(), new Set<SampleId>()];
  const discarded = [new Set<SampleId>(), new Set<SampleId>()];

  for (const row of rows) {
    if (row.owner.some(sample => sample?.evidence?.cropBoundary) || !pairCoordinate(row.owner[0], row.owner[1], timing)?.position) continue;
    const keys = row.owner.map((sample, component) => new Set(['', componentKey(sample, sources[component], false), componentKey(sample, sources[component], true)]));

    for (const a of keys[0]) for (const b of keys[1]) {
      const key = JSON.stringify([a, b]);

      const matches = complete.get(key);

      if (matches) matches.push(row);
      else complete.set(key, [row]);
    }
  }

  for (const row of rows) {
    const key = JSON.stringify(row.owner.map((sample, component) => componentKey(sample, sources[component], sample?.evidence?.acquisitionPosition !== undefined)));
    const matches = complete.get(key), owner = matches?.length === 1 ? matches[0] : undefined;
    const hasAlternative = row.members.some(side => side.some(alternative));

    const replaceable = row.members.every((side, component) => side.every(sample => alternative(sample) ||
      owner?.owner[component]?.value === sample.value && coordinateValue(sample, component === 0 ? 90 : 180)));

    const broken = row.members.some(side => side.some(sample => sample.evidence?.discontinuityBefore));

    if (owner !== row && hasAlternative && replaceable && matches && (!!owner || !broken)) {
      let ids = ownerIds.get(key);

      if (alternatives && !ids) {
        ids = [matches.map(match => match.owner[0]!.id), matches.map(match => match.owner[1]!.id)];
        ownerIds.set(key, ids);
      }

      for (const [component, members] of row.members.entries()) for (const sample of members) {
        discarded[component].add(sample.id);

        if (alternatives && ids) alternatives[component].set(sample.id, ids[component]);

        if (sample.evidence?.discontinuityBefore && owner?.owner[component]) breaks[component].add(owner.owner[component]!.id);
      }

      continue;
    }

    // Within an identified row only discard a missing or repaired field when
    // the same acquisition has an eligible original field on that component.
    if (!pairCoordinate(row.owner[0], row.owner[1], timing)?.position) continue;

    for (const [component, members] of row.members.entries()) for (const sample of members) {
      const field = row.owner[component]!;

      if (field.id === sample.id || !alternative(sample) || componentKey(sample, sources[component], false) !== componentKey(field, sources[component], false) || sample.evidence?.acquisitionPosition !== undefined && sample.evidence.acquisitionPosition !== field.evidence?.acquisitionPosition) continue;
      discarded[component].add(sample.id);

      alternatives?.[component].set(sample.id, [field.id]);

      if (sample.evidence?.discontinuityBefore) breaks[component].add(field.id);
    }
  }

  rows.forEach((row, coordinateRow) => row.members.forEach((members, component) => {
    for (const sample of members) {
      if (discarded[component].has(sample.id)) continue;
      const evidence = breaks[component].has(sample.id) ? { ...sample.evidence, discontinuityBefore: true } : sample.evidence;

      retained[component].push({ ...sample, coordinateRow, evidence });
    }
  }));

  return retained;
}

export function coordinateClockCandidates(latitude: readonly NativeSample[], longitude: readonly NativeSample[], timing: CoordinateTiming, alternatives?: readonly [MovementAlternativeOwners, MovementAlternativeOwners]): [readonly MovementSample[], readonly MovementSample[]] {
  if (latitude.some(sample => sample.evidence?.movementCropRole === 'non-owner')) latitude = latitude.filter(sample => sample.evidence?.movementCropRole !== 'non-owner');

  if (longitude.some(sample => sample.evidence?.movementCropRole === 'non-owner')) longitude = longitude.filter(sample => sample.evidence?.movementCropRole !== 'non-owner');
  const hasTies = (samples: readonly NativeSample[]) => samples.some((sample, index) => samples[index - 1]?.time === sample.time);

  if (!hasTies(latitude) && !hasTies(longitude)) return [latitude, longitude];
  const retained: [MovementSample[], MovementSample[]] = [[], []];
  let left = 0, right = 0;

  while (left < latitude.length || right < longitude.length) {
    const time = Math.min(latitude[left]?.time ?? Infinity, longitude[right]?.time ?? Infinity);
    let nextLeft = left, nextRight = right;

    while (latitude[nextLeft]?.time === time) nextLeft++;

    while (longitude[nextRight]?.time === time) nextRight++;

    if (nextLeft - left > 1 || nextRight - right > 1) {
      const rows = prepareRows(rawRows(latitude.slice(left, nextLeft), longitude.slice(right, nextRight)), timing, alternatives);

      for (const [component, samples] of rows.entries()) for (const sample of samples) retained[component].push(sample);
    } else {
      if (nextLeft > left) retained[0].push(latitude[left]);

      if (nextRight > right) retained[1].push(longitude[right]);
    }

    left = nextLeft;
    right = nextRight;
  }

  return retained;
}

/** Refined positions only meet members of the same original row. */
function refinedRows(latitude: readonly MovementSample[], longitude: readonly MovementSample[]): CoordinateRow[] {
  const rows = new Map<string, { time: number; order: number; members: RowMembers }>();

  for (const [component, samples] of [latitude, longitude].entries()) for (const sample of samples) {
    const time = sample.rawTime ?? sample.time, order = sample.coordinateRow ?? 0;
    const key = `${time}:${order}`;
    let row = rows.get(key);

    if (!row) rows.set(key, row = { time, order, members: [[], []] });
    row.members[component].push(sample);
  }

  return [...rows.values()].sort((a, b) => a.time - b.time || a.order - b.order).map(({ members }) => [fieldOwner(members[0]), fieldOwner(members[1])]);
}

export function sameSection(left: Endpoint, right: Endpoint): boolean {
  return left.source === right.source && left.sample.evidence?.segmentId === right.sample.evidence?.segmentId &&
    left.sensor === right.sensor && left.sample.clockSection === right.sample.clockSection;
}

/** Pair each original row before resolving duplicate ownership. At a shared
 * track boundary the closing and opening coordinates remain distinct. */
export function visitCoordinates(recording: CoordinateRows, visit: (point: Endpoint) => void, includeOmitted = false): void {
  const { latitude, longitude } = recording;
  let left = 0, right = 0;

  while (left < latitude.length || right < longitude.length) {
    const time = Math.min(latitude[left]?.time ?? Infinity, longitude[right]?.time ?? Infinity);
    let nextLeft = left, nextRight = right;

    while (latitude[nextLeft]?.time === time) nextLeft++;

    while (longitude[nextRight]?.time === time) nextRight++;

    if (nextLeft === left + 1 && nextRight === right + 1) {
      const point = pairCoordinate(latitude[left++], longitude[right++], recording, includeOmitted);

      if (point) visit(point);
      continue;
    }

    let pending: Endpoint | undefined;

    const emit = (point: Endpoint | undefined) => {
      if (!point) return;

      if (pending && (!sameSection(pending, point) || point.breakBefore)) visit(pending);
      else if (pending?.breakBefore) point.breakBefore = true;
      pending = point;
    };

    for (const [a, b] of refinedRows(latitude.slice(left, nextLeft), longitude.slice(right, nextRight))) emit(pairCoordinate(a, b, recording, includeOmitted));

    if (pending) visit(pending);
    left = nextLeft;
    right = nextRight;
  }
}
