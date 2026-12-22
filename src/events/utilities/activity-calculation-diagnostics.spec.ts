import { Activity } from '../../activities/activity';
import { ActivityTypes } from '../../activities/activity.types';
import { Creator } from '../../creators/creator';
import { Stream } from '../../streams/stream';
import { ActivityUtilities } from './activity.utilities';
import { getCalculationDiagnostics } from './activity-calculation-diagnostics';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';

const start = 40000.125, end = 70000.125;

function recording(coordinateSpeed: number): Activity {
  const activity = new Activity(new Date(0), new Date(120000), ActivityTypes.Running, new Creator('synthetic'));

  const signal = (type: string, before: number, during: number, after: number, sourceId: string) => {
    const samples = [[0, start, before], [start, end, during], [end, 120000, after]].flatMap(([left, right, value]) => {
      const rows = [];

      for (let time = left; time < right; time += 1000) rows.push({ time, value,
        evidence: { interval: { direction: 'starting' as const, durationMs: Math.min(1000, right - time) } } });

      return rows;
    });

    return Stream.fromSamples(type, samples, { sourceId });
  };

  activity.addStreams([signal('Speed', 3.5, 16, 3.5, 'wheel'), signal('Cadence', 80, 0, 80, 'stride')]);
  const locations = Array.from({ length: 28 }, (_, second) => start + second * 1000);
  activity.addStreams([Stream.fromSamples('Latitude', locations.map(time => ({ time, value: 0 })), { sourceId: 'gps' }),
    Stream.fromSamples('Longitude', locations.map(time => ({ time, value: (time - start) * coordinateSpeed * 180 / (1000 * Math.PI * 6378137) })), { sourceId: 'gps' })]);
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
