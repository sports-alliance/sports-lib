import type { CounterMovementAssociation } from './native-counter-association';
import { nativeSpeedRecording, type NativeSpeedRecording } from './native-speed';
import type { ActivityInterface } from '../../activities/activity.interface';
import { activeRecordingSegments, explicitSourcePauses, readAppliedTimerSupport, sourcePauseRanges } from '../../activities/active-recording-timeline';
import { compatibilityGridLength, recordingTimeline } from '../../activities/activity-recording-timeline';
import { DataDistance } from '../../data/data.distance';
import { DataGNSSDistance } from '../../data/data.gnss-distance';
import { DataLatitudeDegrees } from '../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../data/data.longitude-degrees';
import type { DataPositionInterface } from '../../data/data.position.interface';
import { DataSpeed } from '../../data/data.speed';
import { rememberRecordingBreak, sameSampleEvidence, type NativeRecordingBreak, type NativeSample, type NativeTimingEvidence, type SampleId } from '../../streams/native-stream';
import { Stream, type StreamJSONInterface } from '../../streams/stream';
import type { StreamInterface } from '../../streams/stream.interface';
import { projectIntervalSupport } from '../../streams/stream-internal';
import { isLengthDerivedSample } from '../../streams/pool-length-projection';
import { calculatedMeasurementInterval, exactDecimal, secondsFromMilliseconds, shiftRecordingTime } from '../../streams/recording-clock';
import type { MovementCrop, RecordingWindow } from '../../streams/recording-transform';
import { geographicCounterInput, hasChartLengthInputs, hasLengthDerivedSamples, legacyMovementOriginalAvailable, nativeMovementInputs, nativeMovementSources } from './native-movement-source';
import { coordinateRecording, nativeMovementRecording, nativeMovementStream, resolvedMovementSamples, withinSource, type CoordinateRecording, type NativeMovementStream } from './native-movement-clock';
import { cumulativeSteps, geographicMovement, selectedGeometry, distanceWithinSteps, nativeDistanceWithin, type CounterSteps, type GeographicMovement, type MovementStep, type NativeDistanceRecording } from './native-movement-intervals';
import { movementSupportChanged, refreshesGeneratedSummaries, retireGeneratedMovementOutputs } from '../../activities/activity-editing';
import { isGeneratedActivityStream } from '../../activities/activity-calculation-state';
import { ownsGeographicOutput, recordGeographicCalculation, recordCounterSpeedCalculation, counterMovementSource, recordCounterAssessment, selectedGeographicPolicy, retainedMovementOutputs, retainsMovementOutput } from '../../activities/activity-movement-ownership';
import { GEOGRAPHIC_DISTANCE_SOURCE, BRIDGED_GNSS_DISTANCE_SOURCE, STRICT_GNSS_COUNTER_EVIDENCE, GEOGRAPHIC_SPEED_SOURCE, GEOGRAPHIC_COUNTER_FALLBACK_SOURCE, geographicStreamPolicy, geographicStreamSource, isBridgedGnssSource } from '../../activities/geographic-policy';
import type { GeographicSmoothing } from '../../activities/activity-parsing-options';
import { sameGeographicPosition } from './geographic-smoothing';
import { gnssDropoutDisplacements, gnssSamplesWithDropouts } from './native-gnss-distance';
import { retainImportedNativeSamples, clearStrictGnssCounterEvidence } from './imported-source-evidence';
import { clipMeasurementWindow } from './native-measurement-support';
import { visitCoordinates, type Endpoint, type MovementSample, type MovementAlternativeOwners } from './native-coordinate-rows';

/** Original first and last valid paired positions, even at subsecond times. */
export function nativePositionEndpoints(activity: ActivityInterface): { first?: DataPositionInterface; last?: DataPositionInterface } | undefined {
  const latitude = nativeMovementStream(activity, DataLatitudeDegrees.type), longitude = nativeMovementStream(activity, DataLongitudeDegrees.type);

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

export function nativeGeographicDistance(activity: ActivityInterface, range?: RecordingWindow, requireSourceInterval = false): number | undefined {
  const latitude = nativeMovementStream(activity, DataLatitudeDegrees.type), longitude = nativeMovementStream(activity, DataLongitudeDegrees.type);

  if (!latitude || !longitude) return !requireSourceInterval && (latitude || longitude) ? 0 : undefined;
  const policy = selectedGeographicPolicy(activity), bounds = recordingTimeline(activity);
  const partial = !!range && (range.start > bounds.start || range.end < bounds.end);
  const raw = geographicMovement(coordinateRecording(latitude, longitude), activeRecordingSegments(activity), { range: bounds, retainSteps: partial && policy === 'raw', retainSamples: false, captureSections: policy !== 'raw' });
  const selected = selectedGeometry(raw, policy, partial);

  if (requireSourceInterval && !selected.sourceInterval) return undefined;

  return partial ? distanceWithinSteps(selected.steps, range!) ?? 0 : selected.distance;
}

/** Total over eligible cumulative intervals, independent of the chart. */
export function nativeCumulativeDistance(activity: ActivityInterface, type: string): number | undefined {
  const source = nativeMovementStream(activity, type);

  if (!source) return undefined;

  // Transferred geographic counters may encounter additional destination
  // gaps. Use the same supported endpoints as the canonical distance path.
  const timing = source.getNativeTimingEvidence();
  const geographic = ownsGeographicOutput(activity, type) && geographicStreamPolicy(timing?.sourceId) !== undefined;
  const lengthDerived = hasLengthDerivedSamples(activity, source);

  if (type === DataDistance.type && counterMovementSource(activity) === 'geographic') {
    const recording = nativeDistanceRecording(activity);

    return recording?.sourceInterval ? nativeDistanceWithin(recording) ?? 0 : undefined;
  }

  if (!lengthDerived) {
    const counter = cumulativeSteps(source, activeRecordingSegments(activity), { retainSteps: false, range: recordingTimeline(activity) });
    let distance = counter.sourceInterval ? counter.distance : undefined;

    // A generated geographic counter may split every step at located pauses.
    // The retained original coordinates can still establish a path excluded by the timer.
    if (distance === undefined && geographic) distance = nativeGeographicDistance(activity, undefined, true);

    return distance !== undefined && geographic ? Math.round(distance * 100) / 100 : distance;
  }

  const range = recordingTimeline(activity);
  let first: number | undefined, last: number | undefined, pending: number | undefined, position: number | undefined;

  const close = () => {
    if (pending !== undefined) {
      first ??= pending;
      last = pending;
    }
  };

  source.forEachSample((value, time, _id, validity, origin, evidence) => {
    if (time < range.start || time > range.end || validity === 'missing' || !isLengthDerivedSample(origin, evidence, timing?.sourceId)) return;

    if (time !== position) close();
    position = time;
    pending = validity === 'valid' && origin !== 'repaired' && value !== null && Number.isFinite(value) && value >= 0 ? value : undefined;
  });
  close();

  return first !== undefined && last !== undefined ? last - first : 0;
}

/** Interpolate along the same spherical arc used for raw displacement. A
 * truly coincident point stays stationary; an antipodal pair has no unique arc. */
function clippedPosition(left: DataPositionInterface, right: DataPositionInterface, fraction: number): DataPositionInterface | undefined {
  const longitudeDelta = Math.abs(left.longitudeDegrees - right.longitudeDegrees);

  if (sameGeographicPosition(left, right)) return left;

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
export function nativeMovementCropBoundaries(activity: ActivityInterface, window: RecordingWindow, rejected = counterMovementSource(activity) === 'geographic') {
  const inputs = nativeMovementInputs(activity), sources = nativeMovementSources(activity, inputs, rejected);
  const { latitude, longitude } = inputs;
  const active = activeRecordingSegments(activity);
  const candidates = new Map<string, MovementCrop>();
  const support = { counter: false, gnss: false, strictGnss: false, coordinates: false };
  const enhancedGnss = ownsGeographicOutput(activity, DataGNSSDistance.type) && isBridgedGnssSource(inputs.gnss?.getNativeTimingEvidence()?.sourceId);
  const detachedGnssKey = STRICT_GNSS_COUNTER_EVIDENCE;
  const strictCuts = enhancedGnss ? new Set<string>() : undefined;
  const range = recordingTimeline(activity);
  const whole = range.start === window.start && range.end === window.end;
  const boundaries = [...new Set([window.start, window.end])];
  const issuedIds = new Map<string, Set<SampleId>>();

  const crop = (type: string): MovementCrop => {
    let candidate = candidates.get(type);

    if (!candidate) candidates.set(type, candidate = { boundarySamples: [] });

    return candidate;
  };

  const resolve = (stream: NativeMovementStream, samples: readonly MovementSample[], alternatives: MovementAlternativeOwners, type = stream.type) => {
    if (!stream.getNativeTimingEvidence()?.acquisitionClock?.verified) return;
    const result = crop(type);

    const resolved = new Map(samples.map(sample => [sample.id, sample.time]));
    result.resolvedTimes = resolved;
    const retainedOwners = new Map<readonly SampleId[], boolean>();
    const nonOwners = new Set<SampleId>();

    for (const [id, owners] of alternatives) {
      let retained = retainedOwners.get(owners);

      if (retained === undefined) {
        retained = owners.some(owner => {
          const time = resolved.get(owner);

          return time !== undefined && time >= window.start && time <= window.end;
        });
        retainedOwners.set(owners, retained);
      }

      if (!retained) nonOwners.add(id);
    }

    if (nonOwners.size) result.nonOwners = nonOwners;
    const conflicts = samples.filter(sample => sample.clockSection !== undefined && sample.clockSection % 2 === 1);

    if (conflicts.length) result.conflicted = new Set(conflicts.map(sample => sample.id));
    let previous: MovementSample | undefined;

    for (const sample of samples) {
      if (sample.evidence?.discontinuityBefore || previous && previous.evidence?.segmentId === sample.evidence?.segmentId && previous.clockSection !== sample.clockSection)
        (result.discontinuities ??= []).push({ start: sample.time, end: sample.time });
      previous = sample;
    }
  };

  const append = (source: NativeMovementStream, time: number, value: number, sample: NativeSample, type = source.type) => {
    const candidate = crop(type);
    const rows = candidate.boundarySamples;
    let issued = issuedIds.get(type);

    if (!issued) issuedIds.set(type, issued = new Set(source.getSamples().map(item => item.id)));
    const prefix = `crop:${source.getRecordingRevision()}:${time}`;
    let id = prefix, suffix = 0;

    while (issued.has(id)) id = `${prefix}:${++suffix}`;
    issued.add(id);
    const { sourceId, sensorId, segmentId } = sample.evidence ?? {};

    rows.push({ id, time, value, validity: 'valid', origin: 'calculated', evidence: { sourceId, sensorId, segmentId, cropBoundary: true } });

    if (candidate.counterSource) (candidate.counterBoundaryOwners ??= new Map()).set(id, sample.id);
  };

  const fraction = (left: Endpoint, right: Endpoint, time: number) => shiftRecordingTime(time, -left.time) / shiftRecordingTime(right.time, -left.time);

  const counters = new Map<string, NativeMovementStream | undefined>([[DataDistance.type, inputs.distance]]);

  // Cropping the enhanced public counter cannot materialize an inferred fix at
  // a cut through a dropout. The separate strict fallback follows the original
  // counter crop path and retains its exact values and breaks.
  if (enhancedGnss) counters.set(detachedGnssKey, sources.strictGnss ?? geographicCounterInput(inputs.gnss, activity));
  counters.set(DataGNSSDistance.type, inputs.gnss);

  for (const [type, stream] of counters) {
    if (!stream) continue;
    const alternatives: MovementAlternativeOwners = new Map();
    const resolved = resolvedMovementSamples(stream, alternatives), timing = stream.getNativeTimingEvidence();

    resolve(stream, resolved, alternatives, type);

    if (type === DataDistance.type && sources.rejected) {
      crop(type).preserveDistance = true;
      continue;
    }

    if (type !== detachedGnssKey && !ownsGeographicOutput(activity, type) && !(type === DataDistance.type ? inputs.lengthDerived : hasLengthDerivedSamples(activity, stream)))
      crop(type).counterSource = { sourceId: timing?.sourceId, sensorId: timing?.sensorId };

    if (whole) continue;
    cumulativeSteps(stream, active, { retainSteps: false, resolved, visitStep: (left, right) => {
      const cut = left.time < window.start && window.start < right.time || left.time < window.end && window.end < right.time;

      if (type === detachedGnssKey && cut) strictCuts?.add(`${left.time}:${right.time}`);
      const inferredCut = type === DataGNSSDistance.type && enhancedGnss && cut && !strictCuts?.has(`${left.time}:${right.time}`);
      const overlap = Math.max(left.time, window.start) < Math.min(right.time, window.end);

      if (overlap && !inferredCut) {
        if (type === DataDistance.type) support.counter = true;
        else if (type === detachedGnssKey) support.strictGnss = true;
        else {
          support.gnss = true;

          if (!enhancedGnss) support.strictGnss = true;
        }
      }

      if (inferredCut) return;

      for (const time of boundaries) if (left.time < time && time < right.time) {
        const start = left.sample.value!, end = right.sample.value!;

        append(stream, time, start + (end - start) * fraction(left, right, time), right.sample, type);
      }
    } });
  }

  if (sources.rejected && !sources.retainedDistance)
    throw new RangeError('Cropping rejected counter movement requires the original native coordinates or retained generated movement');

  if (latitude && longitude) {
    const alternatives: [MovementAlternativeOwners, MovementAlternativeOwners] = [new Map(), new Map()];
    const recording = coordinateRecording(latitude, longitude, alternatives);

    resolve(latitude, recording.latitude, alternatives[0]);
    resolve(longitude, recording.longitude, alternatives[1]);

    if (whole) return { candidates, strictGnssCrop: candidates.get(detachedGnssKey), replacementSupport: new Set<string>(), retainedSupport: new Set<string>() };
    geographicMovement(recording, active, { range, retainSteps: false, retainSamples: false, visitStep: (left, right) => {
      let usable = Math.max(left.time, window.start) < Math.min(right.time, window.end);

      for (const time of boundaries) if (left.time < time && time < right.time) {
        const position = clippedPosition(left.position!, right.position!, fraction(left, right, time));

        if (!position || !right.longitudeSample) {
          usable = false;
          continue;
        }

        append(latitude, time, position.latitudeDegrees, right.sample);
        append(longitude, time, position.longitudeDegrees, right.longitudeSample);
      }

      support.coordinates ||= usable;
    } });
  }

  const replacementSupport = new Set<string>(), retainedSupport = new Set<string>();

  if (sources.rate === 'counter' ? support.counter : support.coordinates) replacementSupport.add(DataSpeed.type);

  if (sources.rate === 'coordinates' && support.coordinates || sources.rate === 'counter' && support.counter && !isGeneratedActivityStream(activity, DataDistance.type)) replacementSupport.add(DataDistance.type);

  if (support.coordinates) replacementSupport.add(DataGNSSDistance.type);

  if (support.counter && isGeneratedActivityStream(activity, DataDistance.type)) retainedSupport.add(DataDistance.type);

  if (support.gnss && isGeneratedActivityStream(activity, DataGNSSDistance.type)) retainedSupport.add(DataGNSSDistance.type);

  if (sources.retainedDistance === 'gnss' && support.strictGnss) retainedSupport.add(DataDistance.type);

  if (isGeneratedActivityStream(activity, DataSpeed.type) && !replacementSupport.has(DataSpeed.type) || sources.retainedDistance === 'fallback-speed') {
    const speed = nativeSpeedRecording(activity, active);
    const usable = speed?.timing.intervals.some(interval => Math.max(interval.start, window.start) < Math.min(interval.end, window.end));

    if (usable) {
      retainedSupport.add(DataSpeed.type);

      if (sources.retainedDistance === 'fallback-speed') retainedSupport.add(DataDistance.type);
    }
  }

  return { candidates, strictGnssCrop: candidates.get(detachedGnssKey), replacementSupport, retainedSupport };
}

/** Resolve a terrain path on a retained clock. A coordinate-only selection
 * may require its original geographic path before a counter is generated. */
export function nativeTerrainDistanceRecording(activity: ActivityInterface, active: readonly RecordingWindow[]): NativeDistanceRecording | null {
  const retained = nativeDistanceRecording(activity, active);

  if (retained) return retained;
  const inputs = nativeMovementInputs(activity);
  const { distance, latitude, longitude } = inputs;

  if (distance || !latitude || !longitude || retainsMovementOutput(activity, DataDistance.type)) return null;
  const bounds = recordingTimeline(activity), policy = selectedGeographicPolicy(activity);
  const raw = geographicMovement(coordinateRecording(latitude, longitude), active, { range: bounds, retainSamples: false, captureSections: policy !== 'raw' });
  const { steps } = selectedGeometry(raw, policy, true);

  return steps.length ? { steps, bounds, geographic: true, sourceInterval: true } : null;
}

/** Retain ordered credible cumulative intervals for missing activity/lap totals. */
interface OriginalCounterDistance {
  bounds: RecordingWindow;
  visitStep: (left: Endpoint, right: Endpoint) => void;
}

export function nativeDistanceRecording(activity: ActivityInterface, active: readonly RecordingWindow[] = activeRecordingSegments(activity), speed?: NativeSpeedRecording | null, originalCounter?: OriginalCounterDistance): NativeDistanceRecording | null {
  const inputs = nativeMovementInputs(activity);
  const { distance, latitude, longitude, lengthDerived } = inputs;

  if (!distance && retainsMovementOutput(activity, DataDistance.type)) return null;
  const bounds = originalCounter?.bounds ?? recordingTimeline(activity);
  const { retainedDistance, strictGnss } = nativeMovementSources(activity, inputs);

  if (originalCounter && (retainedDistance !== 'counter' || lengthDerived || isGeneratedActivityStream(activity, DataDistance.type) || ownsGeographicOutput(activity, DataDistance.type))) return null;

  if (retainedDistance === 'gnss' && strictGnss) {
    const { steps, sourceInterval } = cumulativeSteps(strictGnss, active, { range: bounds });

    return { steps, bounds, geographic: true, sourceInterval };
  }

  if (retainedDistance === 'fallback-speed') {
    const recording = speed ?? nativeSpeedRecording(activity, active);

    const steps = recording?.timing.intervals.map(({ start, end, sample, run }, index, intervals) => ({ start, end, id: sample.id,
      meters: sample.value! * secondsFromMilliseconds(shiftRecordingTime(end, -start)), breakBefore: index > 0 && run !== intervals[index - 1].run }));

    return steps?.length ? { steps, bounds, geographic: true, sourceInterval: true } : null;
  }

  if (retainedDistance === 'coordinates' && latitude && longitude) {
    const policy = selectedGeographicPolicy(activity);
    const raw = geographicMovement(coordinateRecording(latitude, longitude), active, { range: bounds, retainSamples: false, captureSections: policy !== 'raw' });
    const { steps, sourceInterval } = selectedGeometry(raw, policy, true);

    return { steps, bounds, geographic: true, sourceInterval };
  }

  if (retainedDistance !== 'counter' || !distance) return null;
  const { steps, sourceInterval } = cumulativeSteps(distance, lengthDerived ? [bounds] : active, { lengthOnly: lengthDerived, range: bounds, visitStep: originalCounter?.visitStep });

  return { steps, bounds, geographic: ownsGeographicOutput(activity, DataDistance.type), lengthDerived, sourceInterval };
}

/** Cheap necessary-condition check before an independent full recording
 * comparison. Two different positive values already disprove a front-loaded
 * total on an unambiguous regular counter clock. */
function mayHaveCounterPlateau(source: NativeMovementStream): boolean {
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

/** Confirm a front-loaded counter only when independent geometry accounts for
 * the reported total and establishes continuing movement after the jump. */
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

function assessCounterGeometry(distance: NativeMovementStream, latitude: NativeMovementStream,
  longitude: NativeMovementStream, range: RecordingWindow,
  { counter, retainSamples = false, captureSections = false }: CounterAssessmentOptions = {}) {
  const proof = counter ?? (mayHaveCounterPlateau(distance) ? cumulativeSteps(distance, [range], { retainSteps: false }) : undefined);

  if (!proof?.plateau) return { rejected: false };
  const recording = coordinateRecording(latitude, longitude);
  const raw = geographicMovement(recording, [range], { range, retainSamples, captureSections });

  return { rejected: confirmedCounterDefect(proof.plateau, raw), raw, recording };
}

/** Assess uncropped independent sources before their original corroboration is lost. */
export function assessCounterBeforeCrop(activity: ActivityInterface): boolean | undefined {
  if (counterMovementSource(activity)) return undefined;
  const { distance, latitude, longitude, lengthDerived } = nativeMovementInputs(activity);

  if (!distance || !latitude || !longitude || lengthDerived || ownsGeographicOutput(activity, DataDistance.type)) return undefined;

  return assessCounterGeometry(distance, latitude, longitude, recordingTimeline(activity)).rejected;
}

/** Full original native recordings can verify the assessment independently.
 * A retained crop uses its validated source association because its original
 * pre-crop counter or corroborating positions may no longer be present. */
export function verifyOriginalCounterAssessment(activity: ActivityInterface, association?: CounterMovementAssociation,
  original?: (type: string) => StreamInterface | undefined): void {
  if (association?.retained || !association && !original) return;
  const inputs = nativeMovementInputs(activity);
  const distance = inputs.distance;

  if (!distance || inputs.lengthDerived || ownsGeographicOutput(activity, DataDistance.type)) return;
  const latitude = inputs.latitude ?? nativeMovementRecording(original?.(DataLatitudeDegrees.type));
  const longitude = inputs.longitude ?? nativeMovementRecording(original?.(DataLongitudeDegrees.type));

  if (!latitude || !longitude) return;
  const assessment = assessCounterGeometry(distance, latitude, longitude, recordingTimeline(activity));

  if (association && assessment.rejected !== (association.kind === 'geographic')) throw new RangeError('Native counter movement assessment does not match the original recording');

  if (!association && assessment.rejected) recordCounterAssessment(activity, true);
}

/** Derived movement owns the common support of its actual counter or paired
 * axes. Raw acquisition clocks and sensor identities do not apply to it. */
function movementSourceSupport(range: RecordingWindow, sources: readonly (NativeTimingEvidence | undefined)[]): NativeTimingEvidence {
  let start = range.start, end = range.end;
  const breaks = new Map<string, NativeRecordingBreak>(), stops = new Set<number>();

  for (const source of sources) {
    if (source?.activityBounds) {
      start = Math.max(start, source.activityBounds.start);
      end = Math.min(end, source.activityBounds.end);
    }

    for (const gap of source?.discontinuities ?? []) rememberRecordingBreak(breaks, gap);

    for (const time of source?.inheritedTimerStopsMs ?? []) stops.add(time);
  }

  const inherited = [...stops].filter(time => time >= range.start && time <= range.end).sort((left, right) => left - right);

  return { activityBounds: { start, end: Math.max(start, end) }, discontinuities: breaks.size ? [...breaks.values()] : undefined,
    inheritedTimerStopsMs: inherited.length ? inherited : undefined };
}

function derivedMovementTiming(support: NativeTimingEvidence, sourceId: string, generatedBreaks: readonly NativeRecordingBreak[]): NativeTimingEvidence {
  if (!generatedBreaks.length) return { ...support, sourceId };
  const breaks = new Map<string, NativeRecordingBreak>();

  for (const gap of support.discontinuities ?? []) rememberRecordingBreak(breaks, gap);

  for (const gap of generatedBreaks) rememberRecordingBreak(breaks, gap);

  return { ...support, sourceId, discontinuities: [...breaks.values()] };
}

/** Counter samples keep intrinsic source breaks distinct from the timer gaps
 * that excluded whole geographic displacements. */
function geographicCounterBreaks(pauses: readonly NativeRecordingBreak[], geometry: GeographicMovement): NativeRecordingBreak[] {
  return [...pauses, ...[...geometry.sharedEndpoints].map(time => ({ start: time, end: time, sharedEndpoint: true as const }))];
}

/** A complete older native document can prove which calculated counter point
 * breaks were only timer exclusions. Preserve the counter's original identity,
 * values and declared structural gaps before either coordinate is selected out. */
export function restoreGeographicCounterPauses(activity: ActivityInterface,
  original: readonly StreamJSONInterface[], generated: readonly string[], pendingTimer?: string): { previous: StreamInterface; replacement: Stream }[] {
  const candidates = activity.getAllStreams().flatMap(previous => {
    if (![DataDistance.type, DataGNSSDistance.type].includes(previous.type) || !generated.includes(previous.type)) return [];
    const wire = original.find(item => item.role === undefined && item.type === previous.type);
    const timing = wire?.recording?.timing, observations = wire?.recording?.observations;
    const policy = geographicStreamPolicy(timing?.sourceId);

    return wire && timing && observations && policy !== undefined && timing.sourceId === geographicStreamSource(GEOGRAPHIC_DISTANCE_SOURCE, policy) &&
      observations.overrides?.some(item => item.evidence?.discontinuityBefore) ? [{ previous, wire, timing, observations, policy }] : [];
  });

  if (!candidates.length) return [];
  const coordinateWires = original.filter(item => item.role === undefined && [DataLatitudeDegrees.type, DataLongitudeDegrees.type].includes(item.type) && item.recording?.observations);

  if (coordinateWires.length !== 2) return [];
  const prior = pendingTimer === undefined ? undefined : readAppliedTimerSupport(pendingTimer);
  const range = recordingTimeline(activity), active = prior?.active ?? activeRecordingSegments(activity);
  const pauses = prior ? [] : explicitSourcePauses(activity, range, active) ?? [];
  const inherited = coordinateWires.flatMap(item => item.recording?.timing?.discontinuities?.filter(gap => gap.inheritedTimerPause || gap.sharedEndpoint) ?? []);

  if (!prior && !pauses.length && !inherited.length) return [];
  const coordinate = (type: string) => nativeMovementStream(activity, type) ?? nativeMovementRecording(Stream.fromNativeJSON(coordinateWires.find(item => item.type === type)!));
  const latitude = coordinate(DataLatitudeDegrees.type), longitude = coordinate(DataLongitudeDegrees.type);

  if (!latitude || !longitude) return [];
  const excluded = new Set<SampleId>();

  const raw = geographicMovement(coordinateRecording(latitude, longitude), active, { range, retainSteps: false,
    captureSections: candidates.some(item => item.policy !== 'raw'), visitTimerExcludedArrival: id => excluded.add(id) });

  if (!excluded.size) return [];
  const geometries = new Map<GeographicSmoothing, GeographicMovement>(), priorEndpoints = new Set(prior?.endpoints);

  return candidates.flatMap(({ previous, wire, timing, observations, policy }) => {
    const geometry = geometries.get(policy) ?? selectedGeometry(raw, policy, false);

    geometries.set(policy, geometry);
    const samples = nativeMovementRecording(previous)?.getSamples();
    const cleared = new Set<number>();

    if (!samples || samples.length !== geometry.samples.length || !samples.every((sample, index) => {
      const expected = geometry.samples[index];

      if (sample.id !== expected.id || sample.time !== expected.time || sample.value !== expected.value || sample.origin !== 'calculated' || sample.validity !== 'valid') return false;

      if (sameSampleEvidence(sample.evidence, expected.evidence)) return true;

      if (!excluded.has(sample.id) || expected.evidence || !sameSampleEvidence(sample.evidence, { discontinuityBefore: true })) return false;
      cleared.add(index);

      return true;
    }) || !cleared.size) return [];

    const overrides = observations.overrides?.flatMap(item => {
      if (!cleared.has(item.index)) return [item];
      const { evidence: _evidence, ...retained } = item;

      return retained.id !== undefined || retained.validity !== undefined || retained.origin !== undefined ? [retained] : [];
    });

    const sourceBounds = timing.activityBounds ?? { start: samples[0].time, end: samples[samples.length - 1].time };
    const from = { start: Math.max(range.start, sourceBounds.start), end: Math.min(range.end, sourceBounds.end) };
    const appliedPauses = prior ? sourcePauseRanges(from, clipMeasurementWindow(from, active), priorEndpoints) : pauses;

    const updated = { ...wire.recording!, observations: { ...observations, overrides: overrides?.length ? overrides : undefined },
      timing: derivedMovementTiming(timing, timing.sourceId!, geographicCounterBreaks([...inherited, ...appliedPauses], geometry)) };

    return [{ previous, replacement: Stream.fromNativeJSON({ ...wire, recording: updated }) }];
  });
}

function speedFromSteps(steps: readonly MovementStep[], sourceId: string, support: NativeTimingEvidence, sharedEndpoints?: ReadonlySet<number>, projection?: { length: number; end: number }): Stream {
  const discontinuities = steps.flatMap((step, index) => index > 0 && step.breakBefore && steps[index - 1].end === step.start ? [{ start: step.start, end: step.start, sharedEndpoint: sharedEndpoints?.has(step.start) ? true as const : undefined }] : []);

  const samples = steps.flatMap((step): NativeSample[] => {
    const durationMs = shiftRecordingTime(step.end, -step.start);
    const value = step.meters / secondsFromMilliseconds(durationMs);

    return Number.isFinite(value) && value >= 0 ? [{ id: step.id, time: step.end, value, origin: 'calculated', validity: 'valid',
      evidence: { interval: calculatedMeasurementInterval(step, 'ending') } }] : [];
  });

  const timing = derivedMovementTiming(support, sourceId, discontinuities);

  return projection ? Stream.fromImportedSamples(DataSpeed.type, samples, timing, projection.length, undefined, 3, projection.end,
    projectIntervalSupport(samples, projection.length, projection.end)) : Stream.fromSamples(DataSpeed.type, samples, timing);
}

function speedFromMovementPath(inputs: ReturnType<typeof nativeMovementInputs>, sources: ReturnType<typeof nativeMovementSources>, policy: GeographicSmoothing,
  range: RecordingWindow, path: CounterSteps | GeographicMovement, coordinateSupport?: NativeTimingEvidence, projection?: { length: number; end: number }): Stream {
  const geographic = sources.rate === 'coordinates';

  const sourceId = geographic ? geographicStreamSource(sources.rejected ? GEOGRAPHIC_COUNTER_FALLBACK_SOURCE : GEOGRAPHIC_SPEED_SOURCE, policy) :
    inputs.geographicDistance ? geographicStreamSource(GEOGRAPHIC_SPEED_SOURCE, policy) : 'calculated:cumulative-distance';

  const support = geographic && coordinateSupport ? coordinateSupport : movementSourceSupport(range, [inputs.distance?.getNativeTimingEvidence()]);

  return speedFromSteps(path.steps, sourceId, support, path.sharedEndpoints, projection);
}

interface MovementPathNeeds {
  speed: boolean;
  distance: boolean;
  geographicSamples: 'required' | 'unless-counter-proven' | 'none';
  sectionStarts?: boolean;
}

function needsCounterAssessment(activity: ActivityInterface, inputs: ReturnType<typeof nativeMovementInputs>): boolean {
  return !!(inputs.distance && inputs.latitude && inputs.longitude && !inputs.geographicDistance && !inputs.lengthDerived && !counterMovementSource(activity));
}

/** Prepare the original path and evidence once. Only generation records
 * the resulting association or publishes its derived streams. */
function prepareMovementPaths(activity: ActivityInterface, inputs: ReturnType<typeof nativeMovementInputs>, active: readonly RecordingWindow[], range: RecordingWindow,
  policy: GeographicSmoothing, needs: MovementPathNeeds) {
  const { distance, latitude, longitude, lengthDerived } = inputs;
  const whole = active.length === 1 && active[0].start === range.start && active[0].end === range.end;
  let counter: CounterSteps | undefined, recordedCoordinates: CoordinateRecording | undefined, raw: GeographicMovement | undefined, rejected: boolean | undefined;

  if (distance && latitude && longitude && needsCounterAssessment(activity, inputs)) {
    // Assess the uninterrupted original source clock independently of the
    // currently located timer. A timer edit cannot rehabilitate a bad counter.
    if (whole && (needs.speed || needs.distance)) counter = cumulativeSteps(distance, active, { captureSectionStarts: needs.sectionStarts, range });

    const assessment = assessCounterGeometry(distance, latitude, longitude, range, {
      counter, retainSamples: whole && needs.geographicSamples !== 'none', captureSections: whole && policy !== 'raw'
    });

    recordedCoordinates = assessment.recording;
    rejected = assessment.rejected;

    if (whole) raw = assessment.raw;
  }

  const sources = nativeMovementSources(activity, inputs, rejected);

  if (sources.rate === 'counter' && distance && (needs.speed || needs.distance && !lengthDerived))
    counter ??= cumulativeSteps(distance, active, { captureSectionStarts: needs.sectionStarts, range });

  const retainSteps = sources.rate === 'coordinates' && (needs.speed || needs.distance);

  // Only a fresh assessment of the uncropped recording can rule out a
  // geographic fallback. Keep the actual counter steps for terrain and pauses.
  const independentCounter = rejected === false && sources.rate === 'counter' &&
    sources.retainedDistance === 'counter' && !!counter?.steps.length;

  const retainSamples = needs.geographicSamples === 'required' || needs.geographicSamples === 'unless-counter-proven' && !independentCounter;
  const needGeometry = retainSamples || retainSteps;

  if (latitude && longitude && needGeometry) {
    recordedCoordinates ??= coordinateRecording(latitude, longitude);
    raw ??= geographicMovement(recordedCoordinates, active, { range, retainSteps, retainSamples, captureSections: policy !== 'raw' });
  }

  const geometry = raw && needGeometry ? selectedGeometry(raw, policy, retainSteps) : undefined;
  const coordinateSupport = geometry && recordedCoordinates ? movementSourceSupport(range, [recordedCoordinates.latitudeTiming, recordedCoordinates.longitudeTiming]) : undefined;

  return { sources, counter, geometry, coordinateSupport, recordedCoordinates, rejected };
}

/** Resolve an omitted derived speed from its surviving original native path
 * without projecting a compatibility grid or attaching it to the activity. */
export function nativeOriginalMovementSpeed(activity: ActivityInterface): NativeSpeedRecording | null {
  const { inputs, retained } = prepareNativeMovement(activity);

  if (inputs.streams.has(DataSpeed.type) || retained.has(DataSpeed.type) || !legacyMovementOriginalAvailable(activity, DataSpeed.type, inputs, retained.has(DataDistance.type))) return null;
  const active = activeRecordingSegments(activity), range = recordingTimeline(activity), policy = selectedGeographicPolicy(activity);
  const { sources, counter, geometry, coordinateSupport } = prepareMovementPaths(activity, inputs, active, range, policy, { speed: true, distance: false, geographicSamples: 'none' });

  if (sources.rate === 'counter' && (inputs.lengthDerived || isGeneratedActivityStream(activity, DataDistance.type))) return null;

  const path = sources.rate === 'coordinates' ? geometry : counter;

  return path?.steps.length ? nativeSpeedRecording(activity, active, speedFromMovementPath(inputs, sources, policy, range, path, coordinateSupport)) : null;
}

/** Generate native distance and ending speed before projection. A recorded
 * distance or speed stream retains its independent authority. Returns which
 * native inputs were available so legacy callers can preserve their grid path. */
export interface NativeMovementGeneration {
  geography: boolean;
  speed: boolean;
  distance: NativeDistanceRecording | null;
  /** Undefined when no original displacement source was reassessed. */
  rateSupported?: boolean;
  retainedTypes: ReadonlySet<string>;
  requalifiedTypes?: readonly string[];
}

/** Resolve the available original movement sources once. Earlier calculated
 * grid distance needs its native coordinates; earlier calculated speed needs
 * a real counter or native positions, never another detached legacy grid. */
export function prepareNativeMovement(activity: ActivityInterface) {
  const inputs = nativeMovementInputs(activity), { streams, latitude, longitude, distance } = inputs;
  const retained = new Set(retainedMovementOutputs(activity, streams));
  const requalify = new Set<string>();

  if (refreshesGeneratedSummaries(activity)) {
    const coordinates = !!latitude && !!longitude;
    const independentCounter = streams.has(DataDistance.type) && !isGeneratedActivityStream(activity, DataDistance.type) && !inputs.lengthDerived;
    const legacy = (type: string) => streams.has(type) && isGeneratedActivityStream(activity, type) && !nativeMovementRecording(streams.get(type));

    for (const type of [DataDistance.type, DataGNSSDistance.type, DataSpeed.type]) if (legacy(type)) {
      const available = legacyMovementOriginalAvailable(activity, type, inputs, retained.has(DataDistance.type));
      const native = available && (coordinates || type === DataSpeed.type && independentCounter && !!distance);

      if (native && !retained.has(type)) requalify.add(type);
      else if (!available) retained.add(type);
    }

    if (!streams.has(DataSpeed.type) && !retained.has(DataSpeed.type) &&
      legacyMovementOriginalAvailable(activity, DataSpeed.type, inputs, retained.has(DataDistance.type)) && (coordinates || independentCounter && !!distance)) requalify.add(DataSpeed.type);
  }

  const speedAvailable = !retained.has(DataSpeed.type) && (streams.has(DataSpeed.type) || requalify.has(DataSpeed.type));

  return { inputs, retained, requalify, speedAvailable };
}

export function generateNativeMovement(activity: ActivityInterface, captureDistance: boolean, policy: GeographicSmoothing, captureSectionStarts = false,
  { inputs, retained, requalify } = prepareNativeMovement(activity), excludeChartGnss = false): NativeMovementGeneration {
  const { latitude, longitude, distance: recordedDistance, geographicDistance, lengthDerived } = inputs;
  const coordinates = !!latitude && !!longitude;
  const types = inputs.streams;
  const retainSpeed = retained.has(DataSpeed.type);
  const rateSource = inputs.speed?.getNativeTimingEvidence()?.sourceId;

  const supportChanged = movementSupportChanged(activity);

  const refreshSpeed = requalify.has(DataSpeed.type) || supportChanged && !retainSpeed && isGeneratedActivityStream(activity, DataSpeed.type) && !lengthDerived &&
    (rateSource === 'calculated:cumulative-distance' || geographicStreamPolicy(rateSource) !== undefined);

  const refreshGeographic = (type: string) => requalify.has(type) || supportChanged && coordinates && ownsGeographicOutput(activity, type) && !retained.has(type);
  const refreshDistance = refreshGeographic(DataDistance.type), refreshGnss = refreshGeographic(DataGNSSDistance.type);

  captureDistance = (captureDistance || refreshDistance) && !retained.has(DataDistance.type);
  const needSpeed = (!types.has(DataSpeed.type) || refreshSpeed) && !retainSpeed;
  const needDistance = (!types.has(DataDistance.type) || refreshDistance && isGeneratedActivityStream(activity, DataDistance.type)) && !retained.has(DataDistance.type);
  const needGnss = (!types.has(DataGNSSDistance.type) || refreshGnss && isGeneratedActivityStream(activity, DataGNSSDistance.type)) && !retained.has(DataGNSSDistance.type);
  const nativeSpeed = needSpeed && (needDistance || !!recordedDistance);
  const assess = needsCounterAssessment(activity, inputs);

  if (recordedDistance && !coordinates && !geographicDistance && !lengthDerived && !counterMovementSource(activity)) recordCounterAssessment(activity, false);

  if ((!coordinates || !needDistance && !needGnss) && !needSpeed && !assess && !captureDistance)
    return { geography: !!latitude || !!longitude, speed: retainSpeed, distance: null, rateSupported: undefined, retainedTypes: retained };

  if (!coordinates && !recordedDistance) return { geography: !!latitude || !!longitude, speed: retainSpeed, distance: null, rateSupported: undefined, retainedTypes: retained };
  const active = activeRecordingSegments(activity), range = recordingTimeline(activity);
  const length = compatibilityGridLength(activity.startDate, activity.endDate), projectionEnd = Math.max(range.end + 1, +activity.endDate - +activity.startDate + 1);

  const optionalGnss = excludeChartGnss && needGnss && coordinates && !needDistance && !needSpeed &&
    !refreshGnss && !refreshDistance && !refreshSpeed && !lengthDerived && !geographicDistance && !!inputs.speed && !!recordedDistance &&
    !isGeneratedActivityStream(activity, DataDistance.type) && !isGeneratedActivityStream(activity, DataSpeed.type) &&
    !hasChartLengthInputs(activity, inputs.speed, recordedDistance);

  const { sources, counter, geometry, coordinateSupport, recordedCoordinates, rejected } = prepareMovementPaths(activity, inputs, active, range, policy, {
    speed: nativeSpeed, distance: captureDistance, sectionStarts: captureSectionStarts,
    geographicSamples: optionalGnss ? 'unless-counter-proven' : needDistance || needGnss ? 'required' : 'none'
  });

  if (rejected !== undefined) recordCounterAssessment(activity, rejected);

  const useGeography = sources.rate === 'coordinates';
  const outputs: string[] = [];

  if (refreshDistance) retireGeneratedMovementOutputs(activity, DataDistance.type);

  if (refreshGnss) {
    retireGeneratedMovementOutputs(activity, DataGNSSDistance.type);
    clearStrictGnssCounterEvidence(activity);
  }

  if (geometry?.samples.length && coordinateSupport && (needDistance || needGnss)) {
    const discontinuities = geographicCounterBreaks(explicitSourcePauses(activity, range, active) ?? [], geometry);

    const timing = derivedMovementTiming(coordinateSupport, geographicStreamSource(GEOGRAPHIC_DISTANCE_SOURCE, policy), discontinuities);

    const distance = Stream.fromImportedSamples(DataGNSSDistance.type, geometry.samples, timing, length, undefined, 2, projectionEnd);

    if (needDistance) {
      activity.addStream(distance.clone(DataDistance.type));
      outputs.push(DataDistance.type);
    }

    if (needGnss) {
      clearStrictGnssCounterEvidence(activity);
      const bridges = recordedCoordinates && gnssDropoutDisplacements(recordedCoordinates, active, range, geometry.sharedEndpoints);
      const gnss = bridges && gnssSamplesWithDropouts(geometry.samples, bridges);

      if (gnss) {
        retainImportedNativeSamples(activity, STRICT_GNSS_COUNTER_EVIDENCE, distance.getSamples(), timing);
        const gnssTiming = { ...timing, sourceId: geographicStreamSource(BRIDGED_GNSS_DISTANCE_SOURCE, policy) };
        activity.addStream(Stream.fromImportedSamples(DataGNSSDistance.type, gnss, gnssTiming, length, undefined, 2, projectionEnd));
      } else activity.addStream(distance);
      outputs.push(DataGNSSDistance.type);
    }
  }

  let rateSupported: boolean | undefined;

  if (nativeSpeed && (useGeography ? coordinates : recordedDistance)) {
    const path = useGeography ? geometry : counter;
    rateSupported = !!path?.steps.length;

    if (refreshSpeed || !rateSupported) retireGeneratedMovementOutputs(activity, DataSpeed.type);

    if (path?.steps.length) {
      const speed = speedFromMovementPath(inputs, sources, policy, range, path, coordinateSupport, { length, end: projectionEnd });

      activity.addStream(speed);

      if (useGeography || geographicDistance) outputs.push(DataSpeed.type);
      else recordCounterSpeedCalculation(activity);
    }
  }

  recordGeographicCalculation(activity, policy, outputs);
  const steps = captureDistance && !lengthDerived ? useGeography ? geometry?.steps : counter?.steps : undefined;

  const distance: NativeDistanceRecording | null = steps ? { steps, bounds: range, geographic: useGeography || geographicDistance,
    sourceInterval: (useGeography ? geometry?.sourceInterval : counter?.sourceInterval) === true,
    pathSource: useGeography ? 'coordinates' : 'counter', sectionStarts: useGeography ? undefined : counter?.sectionStarts } : null;

  return { geography: !!latitude || !!longitude, speed: retainSpeed || !!recordedDistance || nativeSpeed && !!geometry, distance, rateSupported, retainedTypes: retained, requalifiedTypes: requalify.size ? [...requalify] : undefined };
}
