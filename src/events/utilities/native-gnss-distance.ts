import { DataGNSSDistance } from '../../data/data.gnss-distance';
import { DataGNSSDistanceMiles } from '../../data/data.gnss-distance-miles';
import { DataLatitudeDegrees } from '../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../data/data.longitude-degrees';
import type { ActivityInterface } from '../../activities/activity.interface';
import { ownsGeographicOutput } from '../../activities/activity-movement-ownership';
import { isGeneratedActivityStream } from '../../activities/activity-calculation-state';
import type { NativeSampleInput, SampleId } from '../../streams/native-stream';
import type { RecordingWindow } from '../../streams/recording-transform';
import type { StreamJSONInterface } from '../../streams/stream';
import { GEOGRAPHIC_DISTANCE_SOURCE, STRICT_GNSS_COUNTER_EVIDENCE, geographicStreamPolicy, geographicStreamSource, isBridgedGnssSource } from '../../activities/geographic-policy';
import { CapacityFingerprint } from './capacity-fingerprint';
import { CompensatedSum } from './compensated-sum';
import { geographicDisplacement } from './geographic-smoothing';
import { visitCoordinates, type Endpoint } from './native-coordinate-rows';
import { nativeMovementStream, withinSource, type CoordinateRecording } from './native-movement-clock';
import { strictGnssCounterEvidence } from './imported-source-evidence';
import { firstOverlappingSegment } from './native-measurement-support';
import { continuousMovement } from './native-movement-intervals';
import { shiftRecordingTime } from '../../streams/recording-clock';

const maximumDropoutMs = 5000;
const maximumInferredRateMetersPerSecond = 100;

interface Displacement {
  arrival: SampleId;
  meters: number;
  rate: number;
  interrupted: boolean;
}

/** A brief explicit paired dropout can qualify only for the GNSS counter.
 * Retain the strict movement path and use nearby original fixes to bound the
 * inferred displacement. Missing, partial, tied and synthetic rows break the
 * candidate chain. The five-second limit is a conservative interval limit. */
export function gnssDropoutDisplacements(recording: CoordinateRecording, active: readonly RecordingWindow[], range: RecordingWindow, sharedEndpoints: ReadonlySet<number>): ReadonlyMap<SampleId, number> | undefined {
  const original = (sample: NativeSampleInput) => sample.origin === 'recorded' || sample.origin === 'unknown';
  const invalid = (sample: NativeSampleInput) => original(sample) && sample.validity === 'invalid' && sample.value === null;

  // Ordinary tracks need neither a second pairing pass nor a candidate list.
  if (!recording.latitude.some(invalid) || !recording.longitude.some(invalid)) return undefined;
  const bridges = new Map<SampleId, number>();
  let previous: Endpoint | undefined, fix: Endpoint | undefined, interrupted = false;
  let first: Displacement | undefined, second: Displacement | undefined, third: Displacement | undefined;

  const admit = (candidate: Displacement, a: Displacement, b: Displacement) => {
    // Two neighboring displacements must corroborate the candidate. A single
    // anomalous high rate cannot raise the bound, and an isolated pair never
    // establishes it. All three intervals are short and independently located.
    if (candidate.interrupted && candidate.rate <= 2 * Math.min(a.rate, b.rate)) bridges.set(candidate.arrival, candidate.meters);
  };

  const append = (step: Displacement) => {
    if (second && third) {
      if (!first) admit(second, third, step);
      admit(third, second, step);
    }

    first = second;
    second = third;
    third = step;
  };

  const close = () => {
    if (first && second && third) admit(third, first, second);
    first = second = third = undefined;
    fix = undefined;
    interrupted = false;
  };

  visitCoordinates(recording, point => {
    if (point.time < range.start || point.time > range.end) return;
    const longitude = point.longitudeSample;

    const unambiguous = longitude && point.sample !== longitude && original(point.sample) && original(longitude) &&
      point.sample.coordinateRow === undefined && longitude.coordinateRow === undefined && (point.sample.clockSection ?? 0) % 2 === 0 &&
      !point.sample.evidence?.cropBoundary && !longitude.evidence?.cropBoundary &&
      withinSource(point.time, point.sample, recording.latitudeTiming, recording.latitudeExtents) && withinSource(point.time, longitude, recording.longitudeTiming, recording.longitudeExtents);

    if (!unambiguous || !point.position && !point.pairedInvalid) {
      close();
      previous = undefined;

      return;
    }

    if (previous && !continuousMovement(previous, point, active, recording.breaks)) close();
    previous = point;

    if (!point.position) {
      if (sharedEndpoints.has(point.time)) close();
      else interrupted ||= !!fix;

      return;
    }

    if (fix?.position) {
      const span = shiftRecordingTime(point.time, -fix.time);

      if (span <= maximumDropoutMs && continuousMovement(fix, point, active, recording.breaks)) {
        const meters = geographicDisplacement(fix.position, point.position);
        const rate = meters * 1000 / span;

        if (rate <= maximumInferredRateMetersPerSecond) append({ arrival: point.sample.id, meters, rate, interrupted });
        else close();
      } else close();
    }

    // A real shared endpoint belongs to both sections, but observations on
    // opposite sides cannot corroborate an inferred displacement.
    if (sharedEndpoints.has(point.time)) close();
    fix = point;
    interrupted = false;
  }, true);
  close();

  return bridges;
}

/** Add only the independently qualified displacements to the strict counter.
 * Sample IDs, timestamps and the established non-dropout geographic path stay
 * unchanged. The strict samples remain available to canonical movement. */
export function gnssSamplesWithDropouts(strict: readonly NativeSampleInput[], bridges: ReadonlyMap<SampleId, number>): NativeSampleInput[] | undefined {
  if (!bridges.size || !strict.some(sample => sample.id !== undefined && bridges.has(sample.id))) return undefined;
  const additional = new CompensatedSum();

  return strict.map(sample => {
    const bridge = sample.id === undefined ? undefined : bridges.get(sample.id);

    if (bridge !== undefined) additional.add(bridge);
    const value = sample.value === null ? null : sample.value + additional.value;

    return { ...sample, value, ...(bridge !== undefined && { evidence: undefined }) };
  });
}

/** A detached counter retains possible gap locations, but not the original
 * qualities and rates of all accepted and rejected candidates or their neighbors.
 * Require those sources when an edit alters a surviving gap's possible support. */
export function requireGnssEditSource(activity: ActivityInterface, before: readonly RecordingWindow[], after: readonly RecordingWindow[]): void {
  if (!ownsGeographicOutput(activity, DataGNSSDistance.type) ||
    nativeMovementStream(activity, DataLatitudeDegrees.type) && nativeMovementStream(activity, DataLongitudeDegrees.type)) return;

  const missing = 'Changing GNSS Distance support requires the original native coordinates. Reopen the original recording with both coordinate streams and any independent Distance before editing.';
  const gnss = nativeMovementStream(activity, DataGNSSDistance.type);

  if (!gnss) {
    // A selected generated miles grid has neither the original fixes nor the
    // native counter's possible gap locations. Its occupancy cannot prove them.
    const streams = activity.getAllStreams();

    if (!streams.some(stream => stream.type === DataGNSSDistance.type) && streams.some(stream => stream.type === DataGNSSDistanceMiles.type) &&
      isGeneratedActivityStream(activity, DataGNSSDistanceMiles.type)) throw new RangeError(missing);

    return;
  }

  const source = gnss.getNativeTimingEvidence()?.sourceId;
  const enhanced = isBridgedGnssSource(source);
  const strict = enhanced ? strictGnssCounterEvidence(activity) : undefined;
  const policy = geographicStreamPolicy(source);

  if (enhanced && (!strict || policy === undefined || strict.timing?.sourceId !== geographicStreamSource(GEOGRAPHIC_DISTANCE_SOURCE, policy)))
    throw new RangeError(missing);
  const samples = strict?.samples ?? gnss.getSamples();

  const contained = (start: number, end: number, sections: readonly RecordingWindow[]) => {
    const section = sections[firstOverlappingSegment(sections, start)];

    return !!section && section.start <= start && end <= section.end;
  };

  // Inference can use the two preceding, two following, or one neighbor on
  // each side of the gap. A whole triple must fit one active section.
  const neighborhoods = (arrival: number, sections: readonly RecordingWindow[]) => {
    let possible = 0;

    for (let first = Math.max(0, arrival - 3); first < arrival && first + 3 < samples.length; first++) {
      let short = true;

      for (let index = first + 1; index <= first + 3; index++) {
        const span = shiftRecordingTime(samples[index].time, -samples[index - 1].time);

        if (span <= 0 || span > maximumDropoutMs) short = false;
      }

      if (short && contained(samples[first].time, samples[first + 3].time, sections)) possible++;
    }

    return possible;
  };

  for (let index = 1; index < samples.length; index++) {
    const left = samples[index - 1], right = samples[index];

    // The strict path marks a break even for rejected or unknown paired
    // dropout evidence. A cut through the gap cannot retain that displacement.
    if (!right.evidence?.discontinuityBefore) continue;
    const span = shiftRecordingTime(right.time, -left.time);

    if (span <= 0 || span > maximumDropoutMs || !contained(left.time, right.time, after)) continue;
    const remaining = neighborhoods(index, after);

    // The edit only removes active support. A strict-only counter cannot gain
    // an estimate if no neighborhood remains, even if it lost possible ones.
    if ((enhanced || remaining > 0) && neighborhoods(index, before) !== remaining) throw new RangeError(missing);
  }
}

/** Bind the retained strict fallback to its generated public GNSS recording.
 * This association is independent of the optional rejected-counter proof. */
export function strictGnssAssociation(streams: readonly StreamJSONInterface[], generatedGnss: boolean): string | undefined {
  const primary = streams.find(stream => stream.type === DataGNSSDistance.type && stream.role === undefined);
  const strict = streams.find(stream => stream.type === STRICT_GNSS_COUNTER_EVIDENCE && stream.role === 'source-evidence');
  const source = primary?.recording?.timing?.sourceId;

  if (!primary || !generatedGnss || !isBridgedGnssSource(source)) {
    if (strict) throw new RangeError('Detached strict GNSS recording has no generated owner');

    return undefined;
  }

  const policy = geographicStreamPolicy(source);

  if (!strict || streams.some(stream => stream !== strict && stream.type === STRICT_GNSS_COUNTER_EVIDENCE && stream.role === 'source-evidence') ||
    primary.recording?.kind !== 'observations' || strict.recording?.kind !== 'observations' ||
    policy === undefined || strict.recording.timing?.sourceId !== geographicStreamSource(GEOGRAPHIC_DISTANCE_SOURCE, policy)) throw new RangeError('Missing or invalid strict GNSS recording');

  const hash = new CapacityFingerprint();

  for (const stream of [primary, strict]) {
    hash.add('type', stream.type);
    hash.add('values', JSON.stringify(stream.data));
    hash.add('recording', JSON.stringify(stream.recording, (_key, value) => Object.prototype.toString.call(value) === '[object Object]'
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value));
  }

  return hash.digest('strict-gnss-counter');
}

export function validateStrictGnssAssociation(streams: readonly StreamJSONInterface[] | undefined, generated: readonly string[], declared?: string): void {
  if (declared !== undefined && (String(declared) !== declared || !/^strict-gnss-counter:[0-9a-f]{16}$/.test(declared))) throw new RangeError('Invalid native strict GNSS association');
  // A summary-only document cannot provide a strict fallback. A subsequent
  // selected recording must carry both the original values and the association.

  if (!streams?.length) return;

  if (strictGnssAssociation(streams, generated.includes(DataGNSSDistance.type)) !== declared) throw new RangeError('Invalid native strict GNSS association');
}
