import { Activity } from '../../activities/activity';
import { ActivityTypes } from '../../activities/activity.types';
import { Creator } from '../../creators/creator';
import { Stream } from '../../streams/stream';
import type { NativeTimingEvidence } from '../../streams/native-stream';
import { ActivityUtilities } from './activity.utilities';
import { getCalculationDiagnostics } from './activity-calculation-diagnostics';
import { nativeGeographicDistance } from './native-movement';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';

const start = 40000.125, end = 70000.125;

interface RecordingOptions {
  coordinateDurationMs?: number;
  coordinateHz?: number;
  longitudeOffset?: number;
  direction?: 'starting' | 'ending';
  speed?: NativeTimingEvidence;
  latitude?: NativeTimingEvidence;
  longitude?: NativeTimingEvidence;
}

function recording(coordinateSpeed: number, options: RecordingOptions = {}): Activity {
  const activity = new Activity(new Date(0), new Date(120000), ActivityTypes.Running, new Creator('synthetic'));

  const signal = (type: string, before: number, during: number, after: number, timing: NativeTimingEvidence) => {
    const direction = options.direction ?? 'starting';

    const samples = [[0, start, before], [start, end, during], [end, 120000, after]].flatMap(([left, right, value]) => {
      const rows = [];

      for (let time = left; time < right; time += 1000) rows.push({ time: direction === 'starting' ? time : Math.min(time + 1000, right), value,
        evidence: { interval: { direction, durationMs: Math.min(1000, right - time) } } });

      return rows;
    });

    return Stream.fromSamples(type, samples, timing);
  };

  activity.addStreams([signal('Speed', 3.5, 16, 3.5, options.speed ?? { sourceId: 'wheel' }), signal('Cadence', 80, 0, 80, { sourceId: 'stride' })]);
  const hz = options.coordinateHz ?? 1, duration = options.coordinateDurationMs ?? 27000;

  const locations = Array.from({ length: duration * hz / 1000 + 1 }, (_, index) => {
    const elapsed = index * 1000 / hz;

    return { time: start + elapsed, value: (options.longitudeOffset ?? 0) + elapsed * coordinateSpeed * 180 / (1000 * Math.PI * 6378137) };
  });

  activity.addStreams([Stream.fromSamples('Latitude', locations.map(({ time }) => ({ time, value: 0 })), options.latitude ?? { sourceId: 'gps' }),
    Stream.fromSamples('Longitude', locations, options.longitude ?? { sourceId: 'gps' })]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

  return activity;
}

it.each([[11.6, 'strong'], [10.8, 'weak'], [21.6, 'weak']] as const)('compares coordinate speed on matched 90%% support (%s m/s)', (gpsSpeed, classification) => {
  const original = recording(gpsSpeed);

  for (const activity of [original, original.clone(), EventImporterJSON.getActivityFromJSON(original.toJSON())]) {
    const before = activity.toJSON();
    const result = getCalculationDiagnostics(activity, { sportConsistency: true, thresholdRunningSpeed: 3.5 });
    const candidate = result.sportConsistency?.candidates[0];

    expect(candidate).toMatchObject({ start, end, durationMs: 30000, distanceMeters: 480, classification, confirmation: 'unconfirmed' });
    expect(candidate?.coordinates.coverageRatio).toBe(0.9);
    expect(candidate?.coordinates.differenceRatio).toBeCloseTo(Math.abs(gpsSpeed - 16) / 16, 5);
    expect(candidate?.hypotheticalRunningPace.excluded.coverage?.representedDurationMs).toBeLessThan(108000);
    expect(activity.toJSON()).toEqual(before);
    expect(getCalculationDiagnostics(activity)).toEqual({ version: 1 });
  }
});


it.each([
  ['fit:record:speed', 'fit:record:position_lat', 'fit:record:position_long'],
  ['gpx:extensions:TrackPointExtension/speed', 'gpx:trkpt/lat', 'gpx:trkpt/lon'],
  ['tcx:Trackpoint/Extensions/TPX/Speed', 'tcx:Trackpoint/Position/LatitudeDegrees', 'tcx:Trackpoint/Position/LongitudeDegrees'],
  ['suunto:Speed', 'suunto:Latitude', 'suunto:Longitude']
])('treats importer field paths as source locations; preserves explicit sensor identities (%s)', (speedSource, latitudeSource, longitudeSource) => {
  for (const [speedSensor, gpsSensor, classification] of [[undefined, undefined, 'weak'], ['1', undefined, 'weak'], ['1', '1', 'weak'], ['1', '2', 'strong']] as const) {
    const original = recording(16, { speed: { sourceId: speedSource, sensorId: speedSensor },
      latitude: { sourceId: latitudeSource, sensorId: gpsSensor }, longitude: { sourceId: longitudeSource, sensorId: gpsSensor } });

    for (const activity of [original, original.clone(), EventImporterJSON.getActivityFromJSON(original.toJSON())]) {
      const before = activity.toJSON();
      const candidate = getCalculationDiagnostics(activity, { sportConsistency: true }).sportConsistency?.candidates[0];

      expect(candidate).toMatchObject({ classification, coordinates: { independence: classification === 'strong' ? 'independent' : 'potentially-dependent' } });
      expect(activity.toJSON()).toEqual(before);
    }
  }
});

it.each([0.6999999999, 0.7, 0.7000000001, 1.2999999999, 1.3, 1.3000000001])('uses inclusive compensated matched-speed agreement (%s)', ratio => {
  for (const coordinateHz of [1, 6]) for (const longitudeOffset of [0, 0.0001]) for (const direction of ['starting', 'ending'] as const) {
    const original = recording(16 * ratio, { coordinateDurationMs: 30000, coordinateHz, longitudeOffset, direction });
    // The existing raw geographic calculation is the independent reference.
    // Finite coordinates can represent a distance immediately outside a nominal limit.
    const distance = nativeGeographicDistance(original)!;
    const strong = distance >= 336 && distance <= 624;
    const target = new Activity(new Date(0), new Date(122000), ActivityTypes.Running, new Creator('synthetic'));

    target.transferStreamsFrom(original, { alignment: { offsetMs: 1500.125 } });

    if (ratio !== 0.7 && ratio !== 1.3) expect(strong).toBe(ratio >= 0.7 && ratio <= 1.3);

    if (ratio === 0.7 && coordinateHz === 6 && longitudeOffset === 0) expect(distance).toBe(336);

    if (ratio === 1.3 && coordinateHz === 1 && longitudeOffset === 0) expect(distance).toBe(624);

    for (const activity of [original, original.clone(), EventImporterJSON.getActivityFromJSON(original.toJSON()), target, EventImporterJSON.getActivityFromJSON(target.toJSON())]) {
      const before = activity.toJSON();
      const candidate = getCalculationDiagnostics(activity, { sportConsistency: true }).sportConsistency?.candidates[0];

      expect(candidate?.classification).toBe(strong ? 'strong' : 'weak');
      expect(candidate?.coordinates.distanceMeters).toBe(distance);
      expect(candidate?.reasons.includes('coordinate-disagreement')).toBe(!strong);
      expect(candidate?.coordinates.differenceRatio).toBeCloseTo(Math.abs(1 - ratio), 10);
      expect(activity.toJSON()).toEqual(before);
    }
  }
});

it('compares valid fractional diagnostic thresholds directly', () => {
  const activity = recording(11.6);
  const atLimit = getCalculationDiagnostics(activity, { sportConsistency: { minimumCoordinateCoveragePercent: 89.5, maximumCoordinateDifferencePercent: 27.5 } });
  const outside = getCalculationDiagnostics(activity, { sportConsistency: { minimumCoordinateCoveragePercent: 90.5, maximumCoordinateDifferencePercent: 27.4999 } });

  expect(atLimit.sportConsistency?.candidates[0]?.classification).toBe('strong');
  expect(outside.sportConsistency?.candidates[0]?.reasons).toEqual(expect.arrayContaining(['insufficient-coordinate-coverage', 'coordinate-disagreement']));
});
