import type { CounterMovementAssociation } from './native-counter-association';
import { nativeSpeedRecording, type NativeSpeedRecording } from './native-speed';
import type { ActivityInterface } from '../../activities/activity.interface';
import { ActivityTypeGroups, ActivityTypesHelper } from '../../activities/activity.types';
import { activeRecordingSegments } from '../../activities/active-recording-timeline';
import { compatibilityGridLength, recordingTimeline } from '../../activities/activity-recording-timeline';
import { DataDistance } from '../../data/data.distance';
import { DataGNSSDistance } from '../../data/data.gnss-distance';
import { DataLatitudeDegrees } from '../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../data/data.longitude-degrees';
import type { DataPositionInterface } from '../../data/data.position.interface';
import { DataSpeed } from '../../data/data.speed';
import { GeoLibAdapter } from '../../geodesy/adapters/geolib.adapter';
import { cumulativeSampleOwner, type NativeSample, type NativeSampleInput, type NativeTimingEvidence, type SampleId } from '../../streams/native-stream';
import { Stream } from '../../streams/stream';
import { projectIntervalSupport } from '../../streams/stream-internal';
import { isLengthDerivedSample } from '../../streams/pool-length-projection';
import { hasNativeRecording, isNativeStream } from '../../streams/stream-views';
import { exactDecimal, secondsFromMilliseconds, shiftRecordingTime } from '../../streams/recording-clock';
import type { MovementCrop, RecordingWindow } from '../../streams/recording-transform';
import { acquisitionPoint, type NativeTimingIssue } from './native-point-timing';
import { firstOverlappingSegment, mergeRecordingWindows } from './native-measurement-support';
import { CompensatedSum } from './compensated-sum';
import { ownsGeographicOutput, prepareGeographicCalculation, recordGeographicCalculation, recordCounterSpeedCalculation, counterMovementSource, recordCounterAssessment, selectedGeographicPolicy } from '../../activities/activity-editing';
import { GEOGRAPHIC_DISTANCE_SOURCE, GEOGRAPHIC_SPEED_SOURCE, GEOGRAPHIC_COUNTER_FALLBACK_SOURCE, geographicStreamPolicy, geographicStreamSource } from '../../activities/geographic-policy';
import type { GeographicSmoothing } from '../../activities/activity-parsing-options';
import { smoothGeographicSection, type GeographicCoordinate } from './geographic-smoothing';

const geodesy = new GeoLibAdapter();


interface MovementSample extends NativeSample {
  /** Calculation-only section around unresolved clock groups. */
  clockSection?: number;
  /** Calculation-only identity of an original tied coordinate row. */
  coordinateRow?: number;
  rawTime?: number;
}

interface Endpoint {
  time: number;
  sample: MovementSample;
  source?: string;
  sensor?: string;
  breakBefore?: boolean;
  position?: DataPositionInterface;
  longitudeSample?: MovementSample;
}

interface CoordinateRecording {
  latitude: readonly MovementSample[];
  longitude: readonly MovementSample[];
  latitudeTiming?: NativeTimingEvidence;
  longitudeTiming?: NativeTimingEvidence;
  breaks: RecordingWindow[];
  latitudeExtents: ReadonlyMap<SampleId, RecordingWindow>;
  longitudeExtents: ReadonlyMap<SampleId, RecordingWindow>;
}

function nativeStream(activity: ActivityInterface, type: string) {
  const stream = activity.getAllStreams().find(item => item.type === type);

  return stream && isNativeStream(stream) && hasNativeRecording(stream) ? stream : undefined;
}

interface MovementClock {
  original: readonly NativeSample[];
  refined: readonly NativeSample[];
  conflicted: ReadonlyMap<SampleId | undefined, ReadonlySet<number>>;
  issues: readonly NativeTimingIssue[];
}

/** Missing field rows and compatibility repairs do not contradict an original
 * supplied acquisition at the same time. Independently positioned observations
 * and explicit breaks still participate in clock resolution. */
function movementClockCandidates(samples: readonly NativeSample[], timing: NativeTimingEvidence): readonly NativeSample[] {
  const alternative = (sample: NativeSample) => sample.validity === 'missing' || sample.origin === 'repaired';

  if (!samples.some((sample, index) => alternative(sample) && (samples[index - 1]?.time === sample.time || samples[index + 1]?.time === sample.time))) return samples;
  const retained: NativeSample[] = [];
  const sourceKey = (sample: NativeSample) => JSON.stringify([sample.evidence?.segmentId, sample.evidence?.sourceId ?? timing.sourceId, sample.evidence?.sensorId ?? timing.sensorId]);
  let first = 0;

  while (first < samples.length) {
    let next = first + 1;

    while (samples[next]?.time === samples[first].time) next++;

    if (next === first + 1) retained.push(samples[first]);
    else {
      const group = samples.slice(first, next), supplied = new Map<string, Map<number | undefined, NativeSample[]>>();
      const discarded = new Set<SampleId>(), breaks = new Set<SampleId>();

      for (const sample of group) {
        if (alternative(sample) || sample.evidence?.cropBoundary) continue;
        const source = sourceKey(sample), position = sample.evidence?.acquisitionPosition;
        let positions = supplied.get(source);

        if (!positions) supplied.set(source, positions = new Map());
        const owners = positions.get(position) ?? [];

        owners.push(sample);
        positions.set(position, owners);
      }

      for (const sample of group) {
        if (!alternative(sample)) continue;
        const positions = supplied.get(sourceKey(sample)), position = sample.evidence?.acquisitionPosition;

        if (!positions || position !== undefined && !positions.has(position)) continue;
        // Missing-field breaks belong to a uniquely located original acquisition.
        // They are independent of whether the alternative owns a source record ID.
        const owners = position === undefined ? positions.size === 1 ? positions.values().next().value : undefined : positions.get(position);

        if (sample.evidence?.discontinuityBefore) {
          if (!owners) continue;

          for (const owner of owners) breaks.add(owner.id);
        }

        discarded.add(sample.id);
      }

      for (const sample of group) if (!discarded.has(sample.id)) retained.push(breaks.has(sample.id) ?
        { ...sample, evidence: { ...sample.evidence, discontinuityBefore: true } } : sample);
    }

    first = next;
  }

  return retained;
}

/** A contrary declaration invalidates refinement of its original tied group.
 * Retain those wall-clock observations while resolving unaffected groups. */
function movementClock(stream: NonNullable<ReturnType<typeof nativeStream>>, paired?: readonly NativeSample[]): MovementClock {
  const samples = paired ?? stream.getSamples(), timing = stream.getNativeTimingEvidence();
  const original = paired ?? (timing?.acquisitionClock?.verified ? movementClockCandidates(samples, timing) : samples);
  const issues: NativeTimingIssue[] = [], conflicted = new Map<SampleId | undefined, Set<number>>();

  const conflict = (sample: NativeSample) => {
    const section = sample.evidence?.segmentId;
    let times = conflicted.get(section);

    if (!times) conflicted.set(section, times = new Set());
    times.add(sample.time);
  };

  if (!timing?.acquisitionClock?.verified) return { original, refined: original, conflicted, issues };
  const acquisitions = new Map<SampleId | undefined, Map<number, NativeSample>>();

  const refined = original.map(sample => {
    if (sample.evidence?.cropBoundary) return sample;
    const before = issues.length;
    const { time, position } = acquisitionPoint(sample, timing, issues);
    const section = sample.evidence?.segmentId;

    if (position !== undefined && sample.evidence?.acquisitionPosition !== undefined) {
      let known = acquisitions.get(section);

      if (!known) acquisitions.set(section, known = new Map());
      const earlier = known.get(position);

      if (earlier && (earlier.time !== sample.time || earlier.evidence?.sourceRecordId !== sample.evidence.sourceRecordId)) {
        conflict(earlier);
        issues.push({ kind: 'source-conflict', start: Math.min(earlier.time, sample.time), end: Math.max(earlier.time, sample.time) });
      }

      known.set(position, sample);
    }

    if (issues.length !== before) conflict(sample);

    return time === sample.time ? sample : { ...sample, time, rawTime: sample.time };
  });

  return { original, refined, conflicted, issues };
}

function conflictGroups(clocks: readonly MovementClock[]): Map<SampleId | undefined, number[]> {
  const groups = new Map<SampleId | undefined, Set<number>>();

  for (const clock of clocks) for (const [section, times] of clock.conflicted) {
    let group = groups.get(section);

    if (!group) groups.set(section, group = new Set());

    for (const time of times) group.add(time);
  }

  return new Map(Array.from(groups, ([section, times]) => [section, [...times].sort((a, b) => a - b)]));
}

/** An unresolved group retains its real wall-clock points without granting
 * displacement across it. Adjacent verified groups keep their refined times.
 * Both coordinate components share these calculation-only boundaries. */
function clockSamples(clock: MovementClock, groups = conflictGroups([clock])): readonly MovementSample[] {
  if (!groups.size && clock.refined === clock.original) return clock.original;
  const cursors = new Map<SampleId | undefined, number>();

  const samples = groups.size ? clock.refined.map((sample, index): MovementSample => {
    const original = clock.original[index], section = original.evidence?.segmentId, times = groups.get(section);

    if (!times) return sample;
    let cursor = cursors.get(section) ?? 0;

    while (cursor < times.length && times[cursor] < original.time) cursor++;
    cursors.set(section, cursor);
    const unresolved = times[cursor] === original.time;

    return { ...(unresolved ? original : sample), clockSection: 2 * cursor + Number(unresolved) };
  }) : clock.refined;

  return samples.some((sample, index) => index > 0 && sample.time < samples[index - 1].time) ? [...samples].sort((a, b) => a.time - b.time) : samples;
}

/** Deferred movement diagnostics can report the original conflicting
 * acquisition declarations without retaining per-observation cache state. */
export function nativeMovementClockIssues(activity: ActivityInterface, type: string): readonly NativeTimingIssue[] {
  const stream = nativeStream(activity, type);

  if (stream && (type === DataLatitudeDegrees.type || type === DataLongitudeDegrees.type)) {
    const latitude = nativeStream(activity, DataLatitudeDegrees.type), longitude = nativeStream(activity, DataLongitudeDegrees.type);

    if (latitude && longitude) {
      const { left, right } = coordinateClocks(latitude, longitude);

      return (type === DataLatitudeDegrees.type ? left : right).issues;
    }
  }

  return stream ? movementClock(stream).issues : [];
}

function sourceExtents(timing?: NativeTimingEvidence): Map<SampleId, RecordingWindow> {
  return new Map(timing?.recordingSegments?.map(segment => [segment.id, segment]));
}

function coordinateClocks(latitude: NonNullable<ReturnType<typeof nativeStream>>, longitude: NonNullable<ReturnType<typeof nativeStream>>) {
  const latitudeTiming = latitude.getNativeTimingEvidence(), longitudeTiming = longitude.getNativeTimingEvidence();
  const [latitudeRows, longitudeRows] = coordinateClockCandidates(latitude.getSamples(), longitude.getSamples(), { latitudeTiming, longitudeTiming });
  const left = movementClock(latitude, latitudeRows), right = movementClock(longitude, longitudeRows);

  return { latitudeTiming, longitudeTiming, left, right };
}

function coordinateRecording(latitude: NonNullable<ReturnType<typeof nativeStream>>, longitude: NonNullable<ReturnType<typeof nativeStream>>): CoordinateRecording {
  const { latitudeTiming, longitudeTiming, left, right } = coordinateClocks(latitude, longitude);
  const conflicted = conflictGroups([left, right]);

  return { latitude: clockSamples(left, conflicted), longitude: clockSamples(right, conflicted), latitudeTiming, longitudeTiming,
    breaks: mergeRecordingWindows([...(latitudeTiming?.discontinuities ?? []), ...(longitudeTiming?.discontinuities ?? [])]),
    latitudeExtents: sourceExtents(latitudeTiming), longitudeExtents: sourceExtents(longitudeTiming) };
}

/** The importer field paths identify two scalar components of one coordinate source. */
function coordinateSource(source?: string): string | undefined {
  return source?.replace(/(?:\/(?:lat|lon|LatitudeDegrees|LongitudeDegrees)|:(?:position_lat|position_long|Latitude|Longitude))$/, '');
}

function coordinateValue(sample: NativeSample, maximum: number): sample is NativeSample & { value: number } {
  const value = sample.value, fix = sample.evidence?.coordinateQuality?.fix;

  return sample.validity === 'valid' && (sample.origin === 'recorded' || sample.origin === 'unknown' || sample.origin === 'edited' || sample.origin === 'calculated' && sample.evidence?.cropBoundary === true) &&
    value !== null && Number.isFinite(value) && Math.abs(value) <= maximum && String(fix).toLowerCase() !== 'none';
}

function pairCoordinate(latitude: MovementSample | undefined, longitude: MovementSample | undefined, recording: Pick<CoordinateRecording, 'latitudeTiming' | 'longitudeTiming'>): Endpoint | undefined {
  const sample = latitude ?? longitude;

  if (!sample || (!latitude || latitude.validity === 'missing') && (!longitude || longitude.validity === 'missing') && !latitude?.evidence?.discontinuityBefore && !longitude?.evidence?.discontinuityBefore) return undefined;
  const source = coordinateSource(latitude?.evidence?.sourceId ?? recording.latitudeTiming?.sourceId);
  const otherSource = coordinateSource(longitude?.evidence?.sourceId ?? recording.longitudeTiming?.sourceId);
  const left = latitude?.evidence, right = longitude?.evidence;
  const sensor = left?.sensorId ?? recording.latitudeTiming?.sensorId;
  const otherSensor = right?.sensorId ?? recording.longitudeTiming?.sensorId;

  const matched = latitude && longitude && source === otherSource && left?.sourceRecordId === right?.sourceRecordId &&
    left?.segmentId === right?.segmentId && sensor === otherSensor && latitude.clockSection === longitude.clockSection && !!left?.cropBoundary === !!right?.cropBoundary &&
    (left?.sourceRecordId !== undefined || (latitude.rawTime ?? latitude.time) === (longitude.rawTime ?? longitude.time) && latitude.coordinateRow === longitude.coordinateRow);

  const position = matched && coordinateValue(latitude, 90) && coordinateValue(longitude, 180) ?
    { latitudeDegrees: latitude.value, longitudeDegrees: longitude.value } : undefined;

  return { time: sample.time, sample, source, sensor, breakBefore: !!left?.discontinuityBefore || !!right?.discontinuityBefore, position, longitudeSample: longitude };
}

type CoordinateRow = [MovementSample | undefined, MovementSample | undefined];

/** Pair tied rows using the same evidence before and after clock refinement.
 * Without row identities, equal-sized timestamp groups preserve their ordinal
 * association. Unequal groups require an independent matching identity. */
function pairedCoordinateRows(a: readonly MovementSample[], b: readonly MovementSample[],
  onResolved?: (row: CoordinateRow, members: readonly [MovementSample[], MovementSample[]]) => void): CoordinateRow[] {
  const unidentified = (sample: MovementSample) => sample.evidence?.sourceRecordId === undefined && sample.coordinateRow === undefined;
  const leftUnidentified = a.filter(unidentified), rightUnidentified = b.filter(unidentified);
  const ordinal = leftUnidentified.length === rightUnidentified.length;
  const unpaired: CoordinateRow[] = ordinal ? leftUnidentified.map((sample, index) => [sample, rightUnidentified[index]]) : [];
  const known = new Map<string, [MovementSample[], MovementSample[]]>();

  for (const [component, samples] of [a, b].entries()) for (const sample of samples) {
    if (ordinal && unidentified(sample)) continue;
    const record = sample.evidence?.sourceRecordId, position = sample.evidence?.acquisitionPosition;

    const key = record !== undefined ? `record:${record}` : sample.coordinateRow !== undefined ? `row:${sample.rawTime ?? sample.time}:${sample.coordinateRow}` :
      position !== undefined ? `position:${position}` : undefined;

    if (key === undefined) {
      unpaired.push(component === 0 ? [sample, undefined] : [undefined, sample]);
      continue;
    }

    const pair = known.get(key) ?? [[], []];
    pair[component].push(sample);
    known.set(key, pair);
  }

  const rows: CoordinateRow[] = [];
  const keys = [...known.keys()];

  if (keys.every(key => key.startsWith('record:'))) keys.sort((left, right) => Number(left.slice(7)) - Number(right.slice(7)));

  for (const key of keys) {
    const members = known.get(key)!;
    const identifiedRow = !key.startsWith('position:');

    const componentOwner = (samples: MovementSample[]): MovementSample | undefined => {
      if (!samples.length) return undefined;
      const supplied = samples.filter(sample => sample.validity !== 'missing' && sample.origin !== 'repaired');

      const owner = identifiedRow ? samples.reduce<MovementSample | undefined>(cumulativeSampleOwner, undefined) ?? samples[0] :
        samples.length === 1 ? samples[0] : supplied.length === 1 ? supplied[0] : undefined;

      if (!owner || owner.evidence?.discontinuityBefore || !samples.some(sample => sample.evidence?.discontinuityBefore)) return owner;

      return { ...owner, evidence: { ...owner.evidence, discontinuityBefore: true } };
    };

    // Without an identified row, multiple candidates on both components can
    // be complementary half rows. Never synthesize a complete pair from them.
    const a = componentOwner(members[0]), b = componentOwner(members[1]);

    if (a && b && (identifiedRow || members[0].length === 1 || members[1].length === 1)) {
      const row: CoordinateRow = [a, b];
      rows.push(row);
      onResolved?.(row, members);
    } else {
      for (const sample of members[0]) rows.push([sample, undefined]);

      for (const sample of members[1]) rows.push([undefined, sample]);
    }
  }

  return [...rows, ...unpaired];
}

/** Remove an omitted/repaired alternative only when a complete original pair
 * in the same tied group already owns its acquisition. Filtering each scalar
 * separately could combine complementary fields from different original rows. */
function coordinateClockCandidates(latitude: readonly NativeSample[], longitude: readonly NativeSample[],
  timing: Pick<CoordinateRecording, 'latitudeTiming' | 'longitudeTiming'>): [readonly NativeSample[], readonly NativeSample[]] {
  const alternative = (sample?: NativeSample) => sample?.validity === 'missing' || sample?.origin === 'repaired';
  const hasTies = (samples: readonly NativeSample[]) => samples.some((sample, index) => samples[index - 1]?.time === sample.time);

  if (!(timing.latitudeTiming?.acquisitionClock?.verified || timing.longitudeTiming?.acquisitionClock?.verified) ||
    !hasTies(latitude) && !hasTies(longitude)) return [latitude, longitude];
  const removed = [new Set<SampleId>(), new Set<SampleId>()];
  const paired = [new Map<SampleId, number>(), new Map<SampleId, number>()];
  const inheritedBreaks = [new Set<SampleId>(), new Set<SampleId>()];
  let left = 0, right = 0;

  const componentKey = (sample: NativeSample | undefined, source: NativeTimingEvidence | undefined, includePosition: boolean) => sample ?
    JSON.stringify([sample.evidence?.segmentId, sample.evidence?.sourceId ?? source?.sourceId, sample.evidence?.sensorId ?? source?.sensorId,
      includePosition ? sample.evidence?.acquisitionPosition : undefined]) : '';

  const candidateKey = (row: CoordinateRow) => JSON.stringify([
    componentKey(row[0], timing.latitudeTiming, row[0]?.evidence?.acquisitionPosition !== undefined),
    componentKey(row[1], timing.longitudeTiming, row[1]?.evidence?.acquisitionPosition !== undefined)
  ]);

  while (left < latitude.length || right < longitude.length) {
    const time = Math.min(latitude[left]?.time ?? Infinity, longitude[right]?.time ?? Infinity);
    let nextLeft = left, nextRight = right;

    while (latitude[nextLeft]?.time === time) nextLeft++;

    while (longitude[nextRight]?.time === time) nextRight++;

    if (nextLeft - left > 1 || nextRight - right > 1) {
      const rows = pairedCoordinateRows(latitude.slice(left, nextLeft), longitude.slice(right, nextRight), (row, members) => {
        if (!pairCoordinate(row[0], row[1], timing)?.position) return;

        for (const [component, samples] of members.entries()) for (const sample of samples) {
          const owner = row[component]!;

          if (sample.id === owner.id || !alternative(sample) || sample.evidence?.acquisitionPosition !== undefined && sample.evidence.acquisitionPosition !== owner.evidence?.acquisitionPosition) continue;
          removed[component].add(sample.id);

          if (sample.evidence?.discontinuityBefore) inheritedBreaks[component].add(owner.id);
        }
      });

      const suppliedKeys = new Map<string, CoordinateRow | null>();

      if (rows.some(row => row.some(alternative))) for (const row of rows) {
        if (row[0]?.evidence?.cropBoundary || row[1]?.evidence?.cropBoundary || !pairCoordinate(row[0], row[1], timing)?.position) continue;

        const keys = [row[0], row[1]].map((sample, component) => {
          const source = component === 0 ? timing.latitudeTiming : timing.longitudeTiming;

          return ['', componentKey(sample, source, false), componentKey(sample, source, true)];
        });

        for (const a of new Set(keys[0])) for (const b of new Set(keys[1])) {
          const key = JSON.stringify([a, b]);

          suppliedKeys.set(key, suppliedKeys.has(key) ? null : row);
        }
      }

      rows.forEach((row, index) => {
        const replaceable = row.some(alternative) && !row.some(sample => sample?.validity === 'invalid');
        const key = candidateKey(row), owner = suppliedKeys.get(key);
        const covered = replaceable && suppliedKeys.has(key) && (!!owner || !row.some(sample => sample?.evidence?.discontinuityBefore));

        row.forEach((sample, component) => {
          if (!sample) return;

          if (covered) {
            removed[component].add(sample.id);

            if (sample.evidence?.discontinuityBefore && owner?.[component]) inheritedBreaks[component].add(owner[component]!.id);
          } else if (sample.evidence?.sourceRecordId === undefined) paired[component].set(sample.id, index);

          if (sample.evidence?.discontinuityBefore) inheritedBreaks[component].add(sample.id);
        });
      });
    }

    left = nextLeft;
    right = nextRight;
  }

  const candidateRows = (samples: readonly NativeSample[], component: number): readonly MovementSample[] => {
    const retained: MovementSample[] = [];

    for (const sample of samples) {
      if (removed[component].has(sample.id)) continue;
      const coordinateRow = paired[component].get(sample.id);

      const evidence = inheritedBreaks[component].has(sample.id) ? { ...sample.evidence, discontinuityBefore: true } : sample.evidence;

      retained.push(coordinateRow === undefined && evidence === sample.evidence ? sample : { ...sample, coordinateRow, evidence });
    }

    return retained;
  };

  return [candidateRows(latitude, 0), candidateRows(longitude, 1)];
}

function sameSection(left: Endpoint, right: Endpoint): boolean {
  return left.source === right.source && left.sample.evidence?.segmentId === right.sample.evidence?.segmentId &&
    left.sensor === right.sensor && left.sample.clockSection === right.sample.clockSection;
}

/** Pair each original row before resolving duplicate ownership. At a shared
 * track boundary the closing and opening coordinates remain distinct. */
function visitCoordinates(recording: CoordinateRecording, visit: (point: Endpoint) => void): void {
  const { latitude, longitude } = recording;
  let left = 0, right = 0;

  while (left < latitude.length || right < longitude.length) {
    const time = Math.min(latitude[left]?.time ?? Infinity, longitude[right]?.time ?? Infinity);
    let nextLeft = left, nextRight = right;

    while (latitude[nextLeft]?.time === time) nextLeft++;

    while (longitude[nextRight]?.time === time) nextRight++;

    if (nextLeft === left + 1 && nextRight === right + 1) {
      const point = pairCoordinate(latitude[left++], longitude[right++], recording);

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

    for (const [a, b] of pairedCoordinateRows(latitude.slice(left, nextLeft), longitude.slice(right, nextRight))) emit(pairCoordinate(a, b, recording));

    if (pending) visit(pending);
    left = nextLeft;
    right = nextRight;
  }
}

function withinSource(time: number, sample: NativeSample, timing: NativeTimingEvidence | undefined, extents: ReadonlyMap<SampleId, RecordingWindow>): boolean {
  const bounds = timing?.activityBounds;
  const extent = sample.evidence?.segmentId === undefined ? undefined : extents.get(sample.evidence.segmentId);

  return (!bounds || time >= bounds.start && time <= bounds.end) && (!extent || time >= extent.start && time <= extent.end);
}

/** Cumulative endpoints own a whole observed displacement or none. A timer or
 * structural break cannot be proportionally interpolated from two positions. */
function continuous(left: Endpoint, right: Endpoint, active: readonly RecordingWindow[], breaks: readonly RecordingWindow[]): boolean {
  if (right.time <= left.time || !sameSection(left, right) || right.breakBefore) return false;
  const segment = active[firstOverlappingSegment(active, left.time)];

  if (!segment || left.time < segment.start || right.time > segment.end) return false;
  const gap = breaks[firstOverlappingSegment(breaks, left.time)];

  return !gap || gap.start > right.time || gap.start === right.time && gap.end > gap.start;
}

interface MovementStep extends RecordingWindow {
  meters: number;
  id: NativeSample['id'];
  breakBefore?: boolean;
  calculatedBoundary?: true;
}

interface GeographicMovement {
  samples: NativeSampleInput[];
  steps: MovementStep[];
  distance: number;
  sections?: GeographicCoordinate[][];
}

interface GeographicMovementOptions {
  range?: RecordingWindow;
  retainSteps?: boolean;
  retainSamples?: boolean;
  captureSections?: boolean;
  visitStep?: (left: Endpoint, right: Endpoint) => void;
}

function geographicMovement(activity: ActivityInterface, recording: CoordinateRecording, active: readonly RecordingWindow[],
  { range = recordingTimeline(activity), retainSteps = true, retainSamples = true, captureSections = false, visitStep }: GeographicMovementOptions = {}): GeographicMovement {
  const sum = new CompensatedSum(), samples: NativeSampleInput[] = [], steps: MovementStep[] = [];
  const sections: GeographicCoordinate[][] | undefined = captureSections ? [] : undefined;
  let previous: Endpoint | undefined, previousConnected = false;

  visitCoordinates(recording, point => {
    if (point.time < range.start || point.time > range.end) return;

    if (!point.position || !withinSource(point.time, point.sample, recording.latitudeTiming, recording.latitudeExtents) || !withinSource(point.time, point.sample, recording.longitudeTiming, recording.longitudeExtents)) {
      previous = undefined;
      previousConnected = false;

      return;
    }

    const connected = previous && continuous(previous, point, active, recording.breaks);

    if (connected && previous?.position) {
      const meters = geodesy.getDistance([previous.position, point.position], false, 0);
      sum.add(meters);
      visitStep?.(previous, point);

      if (retainSteps) steps.push({ start: previous.time, end: point.time, meters, id: point.sample.id, breakBefore: !previousConnected,
        calculatedBoundary: previous.sample.evidence?.cropBoundary || point.sample.evidence?.cropBoundary ? true : undefined });
    }

    if (retainSamples || captureSections) samples.push({ id: point.sample.id, time: point.time, value: sum.value, origin: 'calculated',
      evidence: samples.length && !connected ? { discontinuityBefore: true } : undefined });

    if (sections) {
      if (!connected) sections.push([]);
      sections[sections.length - 1].push({ time: point.time, position: point.position, distance: sum.value });
    }

    previous = point;
    previousConnected = !!connected;
  });

  return { samples, steps, distance: sum.value, sections };
}

/** Re-evaluate displacement on fitted coordinates without modifying the source
 * positions, timestamps or the recording boundaries used by the default path. */
function selectedGeometry(raw: GeographicMovement, policy: GeographicSmoothing, retainSteps: boolean): GeographicMovement {
  if (policy === 'raw' || !raw.sections) return raw;
  const sum = new CompensatedSum(), samples: NativeSampleInput[] = [], steps: MovementStep[] = [];
  let sampleIndex = 0;

  for (const section of raw.sections) {
    const positions = smoothGeographicSection(section, policy);

    for (let index = 0; index < section.length; index++) {
      const sample = raw.samples[sampleIndex++];

      if (index > 0) {
        const meters = geodesy.getDistance([positions[index - 1], positions[index]], false, 0);
        sum.add(meters);

        if (retainSteps) steps.push({ start: section[index - 1].time, end: sample.time, meters, id: sample.id!, breakBefore: index === 1 });
      }

      samples.push({ ...sample, value: sum.value });
    }
  }

  return { samples, steps, distance: sum.value };
}

/** Original first and last valid paired positions, even at subsecond times. */
export function nativePositionEndpoints(activity: ActivityInterface): { first?: DataPositionInterface; last?: DataPositionInterface } | undefined {
  const latitude = nativeStream(activity, DataLatitudeDegrees.type), longitude = nativeStream(activity, DataLongitudeDegrees.type);

  if (!latitude || !longitude) return latitude || longitude ? {} : undefined;
  const recording = coordinateRecording(latitude, longitude);
  const bounds = recordingTimeline(activity);
  let first: DataPositionInterface | undefined, last: DataPositionInterface | undefined;

  visitCoordinates(recording, point => {
    if (point.position && !point.sample.evidence?.cropBoundary && point.time >= bounds.start && point.time <= bounds.end && withinSource(point.time, point.sample, recording.latitudeTiming, recording.latitudeExtents) && withinSource(point.time, point.sample, recording.longitudeTiming, recording.longitudeExtents)) {
      first ??= point.position;
      last = point.position;
    }
  });

  return { first, last };
}

export function nativeGeographicDistance(activity: ActivityInterface, range?: RecordingWindow): number | undefined {
  const latitude = nativeStream(activity, DataLatitudeDegrees.type), longitude = nativeStream(activity, DataLongitudeDegrees.type);

  if (!latitude || !longitude) return latitude || longitude ? 0 : undefined;
  const policy = selectedGeographicPolicy(activity);
  const raw = geographicMovement(activity, coordinateRecording(latitude, longitude), activeRecordingSegments(activity), { range, retainSteps: false, retainSamples: false, captureSections: policy !== 'raw' });

  return selectedGeometry(raw, policy, false).distance;
}

function hasLengthDistance(activity: ActivityInterface, source: NonNullable<ReturnType<typeof nativeStream>>): boolean {
  if (ActivityTypesHelper.getActivityGroupForActivityType(activity.type) !== ActivityTypeGroups.SwimmingGroup) return false;
  const sourceId = source.getNativeTimingEvidence()?.sourceId;
  let lengthDerived = false;

  source.forEachSample((_value, _time, _id, _validity, origin, evidence) => {
    lengthDerived ||= isLengthDerivedSample(origin, evidence, sourceId);
  });

  return lengthDerived;
}

/** First and last original cumulative observations, independent of the chart. */
export function nativeCumulativeDistance(activity: ActivityInterface, type: string): number | undefined {
  const source = nativeStream(activity, type);

  if (!source) return undefined;

  // The geographic stream already accumulates the selected eligible path;
  // a raw counter needs the same supported endpoints as its derived rates.
  const timing = source.getNativeTimingEvidence();
  const geographic = ownsGeographicOutput(activity, type) && geographicStreamPolicy(timing?.sourceId) !== undefined;
  const lengthDerived = hasLengthDistance(activity, source);

  if (type === DataDistance.type && counterMovementSource(activity) === 'geographic') {
    const recording = nativeDistanceRecording(activity);

    return recording ? nativeDistanceWithin(recording) ?? 0 : 0;
  }

  if (!geographic && !lengthDerived) return cumulativeSteps(source, activeRecordingSegments(activity), { retainSteps: false }).distance;
  const range = recordingTimeline(activity);
  let first: number | undefined, last: number | undefined, pending: number | undefined, position: number | undefined, edited = false;

  const close = () => {
    if (pending !== undefined) {
      first ??= pending;
      last = pending;
    }
  };

  source.forEachSample((value, time, _id, validity, origin, evidence) => {
    if (time < range.start || time > range.end || validity === 'missing' || lengthDerived && !isLengthDerivedSample(origin, evidence, timing?.sourceId)) return;

    if (time !== position) close();
    position = time;
    pending = validity === 'valid' && origin !== 'repaired' && value !== null && Number.isFinite(value) && value >= 0 ? value : undefined;
    edited ||= origin === 'edited';
  });
  close();
  const total = first !== undefined && last !== undefined ? last - first : 0;

  if (lengthDerived) return total;

  return edited ? cumulativeSteps(source, activeRecordingSegments(activity), { retainSteps: false }).distance : Math.round(total * 100) / 100;
}

interface CounterSteps {
  steps: MovementStep[];
  distance: number;
  plateau?: { start: number; end: number; total: number; jumpEnd: number };
}

interface CounterOptions {
  retainSteps?: boolean;
  visitStep?: (left: Endpoint, right: Endpoint) => void;
  resolved?: readonly MovementSample[];
  lengthOnly?: boolean;
}

function cumulativeSteps(source: NonNullable<ReturnType<typeof nativeStream>>, active: readonly RecordingWindow[],
  { retainSteps = true, visitStep, resolved = clockSamples(movementClock(source)), lengthOnly = false }: CounterOptions = {}): CounterSteps {
  const timing = source.getNativeTimingEvidence(), breaks = mergeRecordingWindows([...(timing?.discontinuities ?? [])]), extents = sourceExtents(timing);
  const points: Endpoint[] = [];
  let pendingBreak: Endpoint | undefined;

  for (const sample of resolved) {
    if (isLengthDerivedSample(sample.origin, sample.evidence, timing?.sourceId) !== lengthOnly) continue;

    const point = { time: sample.time, sample, source: sample.evidence?.sourceId ?? timing?.sourceId,
      sensor: sample.evidence?.sensorId ?? timing?.sensorId, breakBefore: sample.evidence?.discontinuityBefore };

    if (sample.validity === 'missing') {
      if (point.breakBefore) pendingBreak = point;
      continue;
    }

    if (pendingBreak && sameSection(pendingBreak, point)) point.breakBefore = true;
    pendingBreak = undefined;
    const last = points[points.length - 1];

    if (last && last.time === point.time && sameSection(last, point) && !point.breakBefore) {
      if (cumulativeSampleOwner(last.sample, sample) === last.sample) continue;
      point.breakBefore = last.breakBefore;
      points[points.length - 1] = point;
    } else points.push(point);
  }

  const steps: MovementStep[] = [], sum = new CompensatedSum();
  let previous: Endpoint | undefined, first: NativeSample | undefined, positive = 0, continuousRecord = true, previousConnected = false;
  let firstStep: MovementStep | undefined, lastEnd = 0, lastMeters = 0, stepCount = 0;

  for (const point of points) {
    const sample = point.sample;

    if (sample.validity !== 'valid' || sample.origin === 'repaired' || sample.value === null || !Number.isFinite(sample.value) || sample.value < 0 || !withinSource(sample.time, sample, timing, extents)) {
      previous = undefined;
      continuousRecord = false;
      previousConnected = false;
      continue;
    }

    first ??= sample;
    const connected = previous && sample.value >= previous.sample.value! && continuous(previous, point, active, breaks);

    if (connected && previous) {
      const meters = sample.value - previous.sample.value!;

      if (meters > 0) positive++;
      sum.add(meters);
      visitStep?.(previous, point);
      stepCount++;
      lastEnd = point.time;
      lastMeters = meters;

      if (!firstStep) firstStep = { start: previous.time, end: point.time, meters, id: sample.id, calculatedBoundary: previous.sample.evidence?.cropBoundary || sample.evidence?.cropBoundary ? true : undefined };

      if (retainSteps) steps.push({ start: previous.time, end: point.time, meters, id: sample.id, breakBefore: !previousConnected });
    } else if (previous) continuousRecord = false;

    previous = point;
    previousConnected = !!connected;
  }

  const plateau = continuousRecord && positive === 1 && first?.value === 0 && (first.origin === 'edited' || !first.evidence?.sourceValue) && firstStep && !firstStep.calculatedBoundary && firstStep.meters > 0 && stepCount >= 3 && lastMeters === 0 ?
    { start: firstStep.start, end: lastEnd, total: firstStep.meters, jumpEnd: firstStep.end } : undefined;

  return { steps, plateau, distance: sum.value };
}

/** Interpolate along the same spherical arc used for raw displacement. A
 * truly coincident point stays stationary; an antipodal pair has no unique arc. */
function clippedPosition(left: DataPositionInterface, right: DataPositionInterface, fraction: number): DataPositionInterface | undefined {
  const longitudeDelta = Math.abs(left.longitudeDegrees - right.longitudeDegrees);

  if (left.latitudeDegrees === right.latitudeDegrees && (longitudeDelta === 0 || longitudeDelta === 360)) return left;

  if (left.latitudeDegrees === -right.latitudeDegrees && longitudeDelta === 180) return undefined;
  const radians = Math.PI / 180;

  const vector = ({ latitudeDegrees, longitudeDegrees }: DataPositionInterface) => {
    const lat = latitudeDegrees * radians, lon = longitudeDegrees * radians;

    return [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)];
  };

  const [ax, ay, az] = vector(left), [bx, by, bz] = vector(right);
  const angle = Math.atan2(Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx), ax * bx + ay * by + az * bz);

  if (angle === 0) return left;
  const a = Math.sin((1 - fraction) * angle), b = Math.sin(fraction * angle);
  const x = a * ax + b * bx, y = a * ay + b * by, z = a * az + b * bz;

  return { latitudeDegrees: Math.atan2(z, Math.hypot(x, y)) / radians, longitudeDegrees: Math.atan2(y, x) / radians };
}

/** Retain only the calculated boundary positions of already credible movement
 * intervals. The source stream retains all surviving original sample identities. */
export function nativeMovementCropBoundaries(activity: ActivityInterface, window: RecordingWindow, rejected = counterMovementSource(activity) === 'geographic'): ReadonlyMap<string, MovementCrop> {
  const active = activeRecordingSegments(activity);
  const candidates = new Map<string, MovementCrop>();
  const range = recordingTimeline(activity);
  const whole = range.start === window.start && range.end === window.end;
  const boundaries = [...new Set([window.start, window.end])];
  const issuedIds = new Map<string, Set<SampleId>>();

  const crop = (type: string): MovementCrop => {
    let candidate = candidates.get(type);

    if (!candidate) candidates.set(type, candidate = { boundarySamples: [] });

    return candidate;
  };

  const resolve = (stream: NonNullable<ReturnType<typeof nativeStream>>, samples: readonly MovementSample[]) => {
    if (stream.getNativeTimingEvidence()?.acquisitionClock?.verified)
      crop(stream.type).resolvedTimes = new Map(samples.map(sample => [sample.id, sample.time]));
  };

  const append = (type: string, time: number, value: number, sample: NativeSample) => {
    const source = nativeStream(activity, type)!;
    const rows = crop(type).boundarySamples;
    let issued = issuedIds.get(type);

    if (!issued) issuedIds.set(type, issued = new Set(source.getSamples().map(item => item.id)));
    const prefix = `crop:${source.getRecordingRevision()}:${time}`;
    let id = prefix, suffix = 0;

    while (issued.has(id)) id = `${prefix}:${++suffix}`;
    issued.add(id);
    const { sourceId, sensorId, segmentId } = sample.evidence ?? {};

    rows.push({ id, time, value, validity: 'valid', origin: 'calculated', evidence: { sourceId, sensorId, segmentId, cropBoundary: true } });
  };

  const fraction = (left: Endpoint, right: Endpoint, time: number) => shiftRecordingTime(time, -left.time) / shiftRecordingTime(right.time, -left.time);

  for (const type of [DataDistance.type, DataGNSSDistance.type]) {
    const stream = nativeStream(activity, type);

    if (!stream) continue;
    const resolved = clockSamples(movementClock(stream)), timing = stream.getNativeTimingEvidence();

    resolve(stream, resolved);

    if (type === DataDistance.type && rejected) {
      crop(type).preserveDistance = true;
      continue;
    }

    if (!ownsGeographicOutput(activity, type) && !hasLengthDistance(activity, stream))
      crop(type).counterSource = { sourceId: timing?.sourceId, sensorId: timing?.sensorId };

    if (whole) continue;
    cumulativeSteps(stream, active, { retainSteps: false, resolved, visitStep: (left, right) => {
      for (const time of boundaries) if (left.time < time && time < right.time) {
        const start = left.sample.value!, end = right.sample.value!;

        append(type, time, start + (end - start) * fraction(left, right, time), right.sample);
      }
    } });
  }

  const latitude = nativeStream(activity, DataLatitudeDegrees.type), longitude = nativeStream(activity, DataLongitudeDegrees.type);

  if (rejected && !(latitude && longitude) && !ownsRetainedGeographicDistance(activity) && !ownsRetainedFallbackSpeed(activity))
    throw new RangeError('Cropping rejected counter movement requires the original native coordinates or retained generated movement');

  if (latitude && longitude) {
    const recording = coordinateRecording(latitude, longitude);

    resolve(latitude, recording.latitude);
    resolve(longitude, recording.longitude);

    if (whole) return candidates;
    geographicMovement(activity, recording, active, { range, retainSteps: false, retainSamples: false, visitStep: (left, right) => {
      for (const time of boundaries) if (left.time < time && time < right.time) {
        const position = clippedPosition(left.position!, right.position!, fraction(left, right, time));

        if (!position || !right.longitudeSample) continue;
        append(DataLatitudeDegrees.type, time, position.latitudeDegrees, right.sample);
        append(DataLongitudeDegrees.type, time, position.longitudeDegrees, right.longitudeSample);
      }
    } });
  }

  return candidates;
}

export interface NativeDistanceRecording {
  steps: readonly MovementStep[];
  bounds: RecordingWindow;
  geographic: boolean;
  lengthDerived?: boolean;
}

function ownsRetainedGeographicDistance(activity: ActivityInterface): boolean {
  const gnss = nativeStream(activity, DataGNSSDistance.type);

  return !!gnss && ownsGeographicOutput(activity, DataGNSSDistance.type) && geographicStreamPolicy(gnss.getNativeTimingEvidence()?.sourceId) !== undefined;
}

function ownsRetainedFallbackSpeed(activity: ActivityInterface): boolean {
  const source = nativeStream(activity, DataSpeed.type)?.getNativeTimingEvidence()?.sourceId;

  return !!source?.startsWith(GEOGRAPHIC_COUNTER_FALLBACK_SOURCE) && ownsGeographicOutput(activity, DataSpeed.type);
}

/** Retain ordered credible cumulative intervals for missing activity/lap totals. */
export function nativeDistanceRecording(activity: ActivityInterface, active: readonly RecordingWindow[] = activeRecordingSegments(activity), speed?: NativeSpeedRecording | null): NativeDistanceRecording | null {
  const distance = nativeStream(activity, DataDistance.type);
  const bounds = recordingTimeline(activity), lengthDerived = !!distance && hasLengthDistance(activity, distance);
  const rejected = !lengthDerived && counterMovementSource(activity) === 'geographic';

  if ((!distance || rejected) && ownsRetainedGeographicDistance(activity)) {
    const { steps } = cumulativeSteps(nativeStream(activity, DataGNSSDistance.type)!, active);

    return steps.length ? { steps, bounds, geographic: true } : null;
  }

  if (rejected) {
    if (ownsRetainedFallbackSpeed(activity)) {
      const recording = speed ?? nativeSpeedRecording(activity, active);
      const steps = recording?.timing.intervals.map(({ start, end, sample }) => ({ start, end, id: sample.id, meters: sample.value! * secondsFromMilliseconds(shiftRecordingTime(end, -start)) }));

      return steps?.length ? { steps, bounds, geographic: true } : null;
    }

    const latitude = nativeStream(activity, DataLatitudeDegrees.type), longitude = nativeStream(activity, DataLongitudeDegrees.type);

    if (!latitude || !longitude) return null;
    const policy = selectedGeographicPolicy(activity);
    const raw = geographicMovement(activity, coordinateRecording(latitude, longitude), active, { retainSamples: false, captureSections: policy !== 'raw' });
    const { steps } = selectedGeometry(raw, policy, true);

    return steps.length ? { steps, bounds, geographic: true } : null;
  }

  if (!distance) return null;
  const { steps } = cumulativeSteps(distance, lengthDerived ? [bounds] : active, { lengthOnly: lengthDerived });

  return steps.length ? { steps, bounds, geographic: ownsGeographicOutput(activity, DataDistance.type), lengthDerived } : null;
}

export function nativeDistanceWithin(recording: NativeDistanceRecording, range = recording.bounds): number | null {
  const sum = new CompensatedSum(), { steps } = recording;
  let covered = false;

  for (let index = firstOverlappingSegment(steps, range.start); index < steps.length && steps[index].start < range.end; index++) {
    const step = steps[index];
    const overlap = shiftRecordingTime(Math.min(range.end, step.end), -Math.max(range.start, step.start));

    if (overlap <= 0) continue;
    covered = true;
    sum.add(step.meters * (overlap / shiftRecordingTime(step.end, -step.start)));
  }

  return covered ? recording.geographic ? Math.round(sum.value * 100) / 100 : sum.value : null;
}

/** Confirm a front-loaded counter only when independent geometry accounts for
 * the reported total at its represented decimal resolution and establishes
 * continuing movement after the jump. A plateau alone remains ambiguous. */
/** Cheap necessary-condition check before an independent full recording
 * comparison. Two different positive values already disprove a front-loaded
 * total on an unambiguous regular counter clock. */
function mayHaveCounterPlateau(source: NonNullable<ReturnType<typeof nativeStream>>): boolean {
  const sampling = source.getNativeSampling();

  if (sampling.kind === 'regular') {
    const early = source.getSamples({ end: sampling.start + 3 * sampling.interval });
    const positive = new Set(early.filter(sample => sample.validity === 'valid' && sample.origin !== 'repaired' && sample.value !== null && sample.value > 0).map(sample => sample.value));

    return positive.size <= 1;
  }

  // Irregular source clocks may have independently positioned ties. A full
  // comparison remains necessary for those; ordinary unique rows can cheaply
  // disprove the one-positive-value shape without constructing intervals.
  let previous: number | undefined, plateau: number | undefined, varied = false, tied = false;

  source.forEachSample((value, time, _id, validity, origin) => {
    tied ||= time === previous;
    previous = time;

    if (varied || validity !== 'valid' || origin === 'repaired' || value === null || value <= 0) return;

    if (plateau === undefined) plateau = value;
    else varied ||= value !== plateau;
  });

  return tied || !varied;
}

function confirmedCounterDefect(plateau: NonNullable<CounterSteps['plateau']>, geo: GeographicMovement): boolean {
  if (geo.steps[0]?.start !== plateau.start || geo.steps[geo.steps.length - 1]?.end !== plateau.end) return false;
  const scale = Math.max(0, exactDecimal(plateau.total).scale), factor = 10 ** scale;

  if (!Number.isSafeInteger(Math.round(plateau.total * factor)) || Math.round(geo.distance * factor) !== Math.round(plateau.total * factor)) return false;
  let distanceAfter = 0, movingAfter = 0, boundary = plateau.start;

  for (const step of geo.steps) {
    if (step.start !== boundary) return false;
    boundary = step.end;

    if (step.start >= plateau.jumpEnd && step.meters > 0) {
      distanceAfter += step.meters;

      if (!step.calculatedBoundary) movingAfter++;
    }
  }

  return movingAfter >= 2 && distanceAfter > geo.distance - distanceAfter;
}

interface CounterAssessmentOptions {
  counter?: CounterSteps;
  retainSamples?: boolean;
  captureSections?: boolean;
}

function assessCounterGeometry(activity: ActivityInterface, distance: NonNullable<ReturnType<typeof nativeStream>>, latitude: NonNullable<ReturnType<typeof nativeStream>>,
  longitude: NonNullable<ReturnType<typeof nativeStream>>, range: RecordingWindow,
  { counter, retainSamples = false, captureSections = false }: CounterAssessmentOptions = {}) {
  const proof = counter ?? (mayHaveCounterPlateau(distance) ? cumulativeSteps(distance, [range], { retainSteps: false }) : undefined);

  if (!proof?.plateau) return { rejected: false };
  const recording = coordinateRecording(latitude, longitude);
  const raw = geographicMovement(activity, recording, [range], { retainSamples, captureSections });

  return { rejected: confirmedCounterDefect(proof.plateau, raw), raw, recording };
}

/** Assess uncropped independent sources before their original corroboration is lost. */
export function assessCounterBeforeCrop(activity: ActivityInterface): boolean | undefined {
  if (counterMovementSource(activity)) return undefined;
  const distance = nativeStream(activity, DataDistance.type), latitude = nativeStream(activity, DataLatitudeDegrees.type), longitude = nativeStream(activity, DataLongitudeDegrees.type);

  if (!distance || !latitude || !longitude || hasLengthDistance(activity, distance) || ownsGeographicOutput(activity, DataDistance.type)) return undefined;

  return assessCounterGeometry(activity, distance, latitude, longitude, recordingTimeline(activity)).rejected;
}

/** Full original native recordings can verify the assessment independently.
 * A retained crop uses its validated source association because its original
 * pre-crop counter or corroborating positions may no longer be present. */
export function verifyOriginalCounterAssessment(activity: ActivityInterface, association?: CounterMovementAssociation): void {
  if (!association || association.retained) return;
  const distance = nativeStream(activity, DataDistance.type), latitude = nativeStream(activity, DataLatitudeDegrees.type), longitude = nativeStream(activity, DataLongitudeDegrees.type);

  if (!distance || !latitude || !longitude || hasLengthDistance(activity, distance) || ownsGeographicOutput(activity, DataDistance.type)) return;
  const assessment = assessCounterGeometry(activity, distance, latitude, longitude, recordingTimeline(activity));

  if (assessment.rejected !== (association.kind === 'geographic')) throw new RangeError('Native counter movement assessment does not match the original recording');
}

function speedFromSteps(steps: readonly MovementStep[], sourceId: string, range: RecordingWindow, length: number, projectionEnd: number): Stream {
  const discontinuities = steps.flatMap((step, index) => index > 0 && step.breakBefore && steps[index - 1].end === step.start ? [{ start: step.start, end: step.start }] : []);

  const samples = steps.flatMap((step): NativeSample[] => {
    const durationMs = shiftRecordingTime(step.end, -step.start);
    const value = step.meters / secondsFromMilliseconds(durationMs);

    return Number.isFinite(value) && value >= 0 ? [{ id: step.id, time: step.end, value, origin: 'calculated', validity: 'valid',
      evidence: { interval: { direction: 'ending', durationMs } } }] : [];
  });

  return Stream.fromImportedSamples(DataSpeed.type, samples, { sourceId, activityBounds: range, discontinuities: discontinuities.length ? discontinuities : undefined },
    length, undefined, 3, projectionEnd, projectIntervalSupport(samples, length, projectionEnd));
}

/** Generate native distance and ending speed before projection. A recorded
 * distance or speed stream retains its independent authority. Returns which
 * native inputs were available so legacy callers can preserve their grid path. */
export function generateNativeMovement(activity: ActivityInterface, captureDistance = false) {
  const policy = prepareGeographicCalculation(activity);
  const latitude = nativeStream(activity, DataLatitudeDegrees.type), longitude = nativeStream(activity, DataLongitudeDegrees.type);
  const coordinates = !!latitude && !!longitude;
  const recordedDistance = nativeStream(activity, DataDistance.type);
  const types = new Set(activity.getAllStreams().map(stream => stream.type));
  const needSpeed = !types.has(DataSpeed.type);
  const needDistance = !types.has(DataDistance.type), needGnss = !types.has(DataGNSSDistance.type);
  const nativeSpeed = needSpeed && (needDistance || !!recordedDistance);
  const geographicDistance = ownsGeographicOutput(activity, DataDistance.type) && geographicStreamPolicy(recordedDistance?.getNativeTimingEvidence()?.sourceId) !== undefined;
  const lengthDerived = !!recordedDistance && hasLengthDistance(activity, recordedDistance);
  const assess = !!recordedDistance && coordinates && !geographicDistance && !lengthDerived && !counterMovementSource(activity);

  if ((!coordinates || !needDistance && !needGnss) && !needSpeed && !assess && !captureDistance)
    return { geography: !!latitude || !!longitude, speed: false, distance: null };

  if (!coordinates && !recordedDistance) return { geography: !!latitude || !!longitude, speed: false, distance: null };
  const active = activeRecordingSegments(activity), range = recordingTimeline(activity);
  const whole = active.length === 1 && active[0].start === range.start && active[0].end === range.end;
  const length = compatibilityGridLength(activity.startDate, activity.endDate), projectionEnd = Math.max(range.end + 1, +activity.endDate - +activity.startDate + 1);
  let counter: CounterSteps | undefined, recordedCoordinates: CoordinateRecording | undefined, raw: GeographicMovement | undefined;

  if (assess && recordedDistance && latitude && longitude) {
    // Assess the uninterrupted original source clock independently of the
    // currently located timer. A timer edit cannot rehabilitate a bad counter.
    if (whole && (nativeSpeed || captureDistance)) counter = cumulativeSteps(recordedDistance, active);

    const assessment = assessCounterGeometry(activity, recordedDistance, latitude, longitude, range, {
      counter, retainSamples: whole && (needDistance || needGnss), captureSections: whole && policy !== 'raw'
    });

    recordedCoordinates = assessment.recording;

    if (whole) raw = assessment.raw;
    recordCounterAssessment(activity, assessment.rejected);
  }

  const rejected = counterMovementSource(activity) === 'geographic';

  if (!rejected && recordedDistance && (!geographicDistance || !coordinates) && (nativeSpeed || captureDistance && !lengthDerived))
    counter ??= cumulativeSteps(recordedDistance, active);

  const useGeography = rejected || !recordedDistance || geographicDistance && coordinates;
  const needGeographicSpeed = nativeSpeed && useGeography;
  const needGeographicDistance = captureDistance && useGeography;
  const retainSteps = needGeographicSpeed || needGeographicDistance;

  if (latitude && longitude && (needDistance || needGnss || retainSteps)) {
    recordedCoordinates ??= coordinateRecording(latitude, longitude);
    raw ??= geographicMovement(activity, recordedCoordinates, active, { retainSteps, retainSamples: needDistance || needGnss, captureSections: policy !== 'raw' });
  }

  const geometry = raw && (needDistance || needGnss || retainSteps) ? selectedGeometry(raw, policy, retainSteps) : undefined;
  const outputs: string[] = [];

  if (geometry?.samples.length && (needDistance || needGnss)) {
    const timing = { sourceId: geographicStreamSource(GEOGRAPHIC_DISTANCE_SOURCE, policy), activityBounds: range };
    const distance = Stream.fromImportedSamples(DataGNSSDistance.type, geometry.samples, timing, length, undefined, 2, projectionEnd);

    if (needDistance) {
      activity.addStream(distance.clone(DataDistance.type));
      outputs.push(DataDistance.type);
    }

    if (needGnss) {
      activity.addStream(distance);
      outputs.push(DataGNSSDistance.type);
    }
  }

  if (nativeSpeed) {
    const steps = useGeography ? geometry?.steps ?? [] : counter?.steps ?? [];

    const sourceId = useGeography ? geographicStreamSource(rejected ? GEOGRAPHIC_COUNTER_FALLBACK_SOURCE : GEOGRAPHIC_SPEED_SOURCE, policy) :
      geographicDistance ? geographicStreamSource(GEOGRAPHIC_SPEED_SOURCE, policy) : 'calculated:cumulative-distance';

    if (steps.length) {
      activity.addStream(speedFromSteps(steps, sourceId, range, length, projectionEnd));

      if (useGeography || geographicDistance) outputs.push(DataSpeed.type);
      else recordCounterSpeedCalculation(activity);
    }
  }

  recordGeographicCalculation(activity, policy, outputs);
  const steps = captureDistance && !lengthDerived ? useGeography ? geometry?.steps : counter?.steps : undefined;
  const distance = steps ? { steps, bounds: range, geographic: useGeography || geographicDistance } : null;

  return { geography: !!latitude || !!longitude, speed: !!recordedDistance || nativeSpeed && !!geometry, distance };
}
