import { strict as assert } from 'node:assert';
import {
  ActivityParsingOptions,
  ActivityTypes,
  ActivityUtilities,
  DataDistance,
  DataGNSSDistance,
  DataLatitudeDegrees,
  DataLongitudeDegrees,
  DataMovingTime,
  DataSpeed,
  DataSpeedAvg,
  DataTimerTime,
  FileType,
  Privacy,
  SportsLib,
  Stream,
  getCalculationDiagnostics,
  type GeographicSmoothing
} from '@sports-alliance/sports-lib';

const points = [
  ...Array.from({ length: 13 }, (_, i) => ({ time: i * 250, east: i, north: i % 2 ? 0.18 : -0.18 })),
  ...[3250, 3500, 3750].map(time => ({ time, east: 12, north: -0.18 })),
  ...Array.from({ length: 12 }, (_, i) => ({
    time: 4000 + i * 250,
    east: 12 + (i % 2 ? -0.5 : 0.5),
    north: i + 0.82
  })),
  ...Array.from({ length: 5 }, (_, i) => ({ time: 8250 + i * 250, east: 20 + i, north: 15 }))
];

const degrees = (metres: number) => (metres * 180) / (6378137 * Math.PI);
const discontinuities = [{ start: 6750, end: 8250 }];

const coordinate = (type: string, axis: 'east' | 'north') =>
  Stream.fromSamples(
    type,
    points.map((point, id) => ({
      id,
      time: point.time,
      value: degrees(point[axis]),
      evidence: { sourceRecordId: id, coordinateQuality: { horizontalAccuracy: 2, hdop: 0.8, fix: '3d' } }
    })),
    { sensorId: 'synthetic-gps', discontinuities }
  );

function createTrack(policy?: GeographicSmoothing) {
  const options = new ActivityParsingOptions({
    generateUnitStreams: false,
    streams: { smooth: { geographicSmoothing: policy } }
  });

  const activity = SportsLib.importFromJSON(
    {
      name: 'Synthetic track',
      description: null,
      srcFileType: FileType.GPX,
      isMerge: false,
      privacy: Privacy.Private,
      startDate: 0,
      endDate: 9250,
      stats: {},
      activities: [
        {
          name: 'Synthetic track',
          type: ActivityTypes.Running,
          startDate: 0,
          endDate: 9250,
          powerMeter: false,
          trainer: false,
          creator: { name: 'Synthetic', devices: [] },
          stats: {},
          streams: [],
          laps: [],
          intensityZones: [],
          events: []
        }
      ]
    },
    options
  ).getFirstActivity();

  activity.setTimer(new DataTimerTime(9.25));

  activity.addStreams([coordinate(DataLatitudeDegrees.type, 'north'), coordinate(DataLongitudeDegrees.type, 'east')]);

  return activity;
}

const policies = [undefined, 0.05, 0.1] as const;
const expectedDistances = [33.43, 29.15, 29.71];

const tracks = policies.map(policy => {
  const activity = createTrack(policy);

  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

  return activity;
});

const results = tracks.map(activity => ({
  distanceMetres: activity.getDistance()?.getValue(),
  movingSeconds: activity.getMovingTime()?.getValue()
}));

assert.deepEqual(
  results,
  expectedDistances.map(distanceMetres => ({ distanceMetres, movingSeconds: 7 }))
);

for (const [index, activity] of tracks.entries()) {
  const geography = getCalculationDiagnostics(activity, { geography: true }).geography;

  assert.ok(geography);

  assert.equal(geography.policy.selected, policies[index] ?? 'raw');

  assert.equal(geography.coordinates.eligiblePairs, 33);

  assert.equal(geography.coordinates.supportedDurationMs, 7750);

  assert.equal(geography.coordinates.unsupportedActiveDurationMs, 1500);

  assert.equal(geography.coordinates.repeatedPositions?.durationMs, 750);

  assert.deepEqual(geography.coordinates.discontinuities, [{ ...discontinuities[0], kind: 'recording-discontinuity' }]);

  assert.equal(activity.getTimer()?.getValue(), 9.25);

  const latitude = activity.getStream(DataLatitudeDegrees.type);
  const longitude = activity.getStream(DataLongitudeDegrees.type);

  assert.ok(latitude instanceof Stream && longitude instanceof Stream);

  assert.deepEqual(latitude.getSamples(), coordinate(DataLatitudeDegrees.type, 'north').getSamples());

  assert.deepEqual(longitude.getSamples(), coordinate(DataLongitudeDegrees.type, 'east').getSamples());

  const withDevice = createTrack(policies[index]);

  const speed = Stream.fromSamples(
    DataSpeed.type,
    points.map(point => ({ time: point.time, value: point.time >= 3000 && point.time < 3750 ? 0 : 4 })),
    { sensorId: 'synthetic-speed', discontinuities }
  );

  const originalSpeed = speed.getSamples();

  withDevice.addStream(speed);

  withDevice.setDistance(new DataDistance(40));

  withDevice.setMovingTime(new DataMovingTime(7.25));

  ActivityUtilities.generateMissingStreamsAndStatsForActivity(withDevice);

  assert.equal(withDevice.getDistance()?.getValue(), 40);

  assert.equal(withDevice.getMovingTime()?.getValue(), 7.25);

  assert.equal(withDevice.getStat(DataGNSSDistance.type)?.getValue(), expectedDistances[index]);

  assert.equal(withDevice.getStat(DataSpeedAvg.type)?.getValue(), 28 / 7.75);

  const retainedSpeed = withDevice.getStream(DataSpeed.type);

  assert.ok(retainedSpeed instanceof Stream);

  assert.deepEqual(retainedSpeed.getSamples(), originalSpeed);
}
