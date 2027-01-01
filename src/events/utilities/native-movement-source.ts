import type { ActivityInterface } from '../../activities/activity.interface';
import { ActivityTypeGroups, ActivityTypesHelper } from '../../activities/activity.types';
import { isGeneratedActivityStream } from '../../activities/activity-calculation-state';
import { counterMovementSource, ownsGeographicOutput, retainsMovementOutput } from '../../activities/activity-movement-ownership';
import { GEOGRAPHIC_COUNTER_FALLBACK_SOURCE, GEOGRAPHIC_DISTANCE_SOURCE, geographicStreamPolicy, geographicStreamSource, isBridgedGnssSource } from '../../activities/geographic-policy';
import { DataDistance } from '../../data/data.distance';
import { DataGNSSDistance } from '../../data/data.gnss-distance';
import { DataLatitudeDegrees } from '../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../data/data.longitude-degrees';
import { DataSpeed } from '../../data/data.speed';
import type { StreamInterface } from '../../streams/stream.interface';
import { isLengthDerivedSample } from '../../streams/pool-length-projection';
import { strictGnssCounterEvidence } from './imported-source-evidence';
import { Stream } from '../../streams/stream';
import { nativeMovementRecording, type NativeMovementStream } from './native-movement-clock';

/** Pool speed and distance may combine recorded values and calculated lengths
 * under one recording clock. The individual observations identify the source. */
function containsLengthSamples(source: NativeMovementStream): boolean {
  const sourceId = source.getNativeTimingEvidence()?.sourceId;
  let lengthDerived = false;

  source.forEachSample((_value, _time, _id, _validity, origin, evidence) => {
    lengthDerived ||= isLengthDerivedSample(origin, evidence, sourceId);
  });

  return lengthDerived;
}

export function hasLengthDerivedSamples(activity: ActivityInterface, source: NativeMovementStream): boolean {
  return ActivityTypesHelper.getActivityGroupForActivityType(activity.type) === ActivityTypeGroups.SwimmingGroup && containsLengthSamples(source);
}

/** FIT assigns lengths by lap ownership, even with no declared sport. Only
 * inspect both streams for these legs, leaving ordinary movement rules intact. */
export function hasChartLengthInputs(activity: ActivityInterface, speed: NativeMovementStream, distance: NativeMovementStream): boolean {
  if (!activity.getSwimLengths().length) return hasLengthDerivedSamples(activity, speed);

  return containsLengthSamples(speed) || containsLengthSamples(distance);
}

/** Native inputs and their current source ownership. A detached calculated
 * stream does not become an independent recording by being attached. */
export function nativeMovementInputs(activity: ActivityInterface) {
  const streams = new Map(activity.getAllStreams().map(stream => [stream.type, stream]));
  const distance = nativeMovementRecording(streams.get(DataDistance.type));
  const gnss = nativeMovementRecording(streams.get(DataGNSSDistance.type));

  return {
    streams,
    distance,
    latitude: nativeMovementRecording(streams.get(DataLatitudeDegrees.type)),
    longitude: nativeMovementRecording(streams.get(DataLongitudeDegrees.type)),
    gnss,
    speed: nativeMovementRecording(streams.get(DataSpeed.type)),
    geographicDistance: ownsGeographicOutput(activity, DataDistance.type) && geographicStreamPolicy(distance?.getNativeTimingEvidence()?.sourceId) !== undefined,
    lengthDerived: !!distance && hasLengthDerivedSamples(activity, distance)
  };
}

/** An earlier generated grid can retain its original displacement association
 * even when the actual coordinates or independent counter were selected out. */
export function legacyMovementOriginalAvailable(activity: ActivityInterface, type: string, inputs = nativeMovementInputs(activity),
  detachedDistance = retainsMovementOutput(activity, DataDistance.type, inputs.streams)): boolean {
  const { streams, lengthDerived } = inputs;
  const coordinates = streams.has(DataLatitudeDegrees.type) && streams.has(DataLongitudeDegrees.type);
  const independentCounter = streams.has(DataDistance.type) && !isGeneratedActivityStream(activity, DataDistance.type) && !lengthDerived;

  return coordinates && !detachedDistance || type === DataSpeed.type && independentCounter && counterMovementSource(activity) !== 'geographic';
}

/** A retained path carries geographic source provenance on the canonical counter. */
export function geographicCounterInput(stream: StreamInterface | undefined, activity?: ActivityInterface): NativeMovementStream | undefined {
  const native = nativeMovementRecording(stream);
  const source = native?.getNativeTimingEvidence()?.sourceId, policy = geographicStreamPolicy(source);

  if (!native || policy === undefined) return undefined;

  if (!isBridgedGnssSource(source)) return native;
  // Enhanced counter values can never be used to reconstruct ordinary movement.
  const strict = activity && strictGnssCounterEvidence(activity);

  return strict?.timing?.sourceId === geographicStreamSource(GEOGRAPHIC_DISTANCE_SOURCE, policy)
    ? Stream.fromSamples(DataGNSSDistance.type, strict.samples, strict.timing) : undefined;
}

type NativeDistanceSource = 'counter' | 'gnss' | 'fallback-speed' | 'coordinates';

/** The original rate source is used for regeneration and crop interpolation.
 * If generation does not materialize a new path, the current canonical counter
 * or its applicable geographic replacement supplies the retained distance. */
export function nativeMovementSources(activity: ActivityInterface, inputs: ReturnType<typeof nativeMovementInputs>, rejected = counterMovementSource(activity) === 'geographic') {
  const { distance, latitude, longitude, gnss, speed, geographicDistance, lengthDerived } = inputs;
  const fixes = !!latitude && !!longitude;
  const rejectedCounter = rejected && !lengthDerived;
  const rate = rejectedCounter || !distance || geographicDistance && fixes ? 'coordinates' : 'counter';
  const useCounter = !!distance && !rejectedCounter;
  const strictGnss = !useCounter && gnss && ownsGeographicOutput(activity, DataGNSSDistance.type) ? geographicCounterInput(gnss, activity) : undefined;
  let retainedDistance: NativeDistanceSource | undefined;

  if (useCounter) retainedDistance = 'counter';
  else if (strictGnss) retainedDistance = 'gnss';
  else if (rejectedCounter) {
    if (speed?.getNativeTimingEvidence()?.sourceId?.startsWith(GEOGRAPHIC_COUNTER_FALLBACK_SOURCE) && ownsGeographicOutput(activity, DataSpeed.type)) retainedDistance = 'fallback-speed';
    else if (fixes) retainedDistance = 'coordinates';
  }

  return { rate, retainedDistance, strictGnss, rejected: rejectedCounter } as const;
}
