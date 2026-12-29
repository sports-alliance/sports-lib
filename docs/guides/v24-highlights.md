---
title: What's new in v24
summary: Preserve original measurements and choose how to display them.
---

# What's new in v24

## Keep original timestamps and draw a one-second chart

FIT, GPX, TCX, Suunto DeviceLog JSON and Suunto SML activity imports can retain native measurements at their original
available precision. A stream can contain multiple observations in one second. Existing chart reads continue to use
the nearest-second compatibility grid.

This synthetic power example uses activity-relative milliseconds and watts.

```ts
import { DataPower, Stream } from '@sports-alliance/sports-lib';

const power = Stream.fromSamples(DataPower.type, [
  { time: 100.125, value: 200 },
  { time: 400, value: 180 },
  { time: 850, value: 0 },
  { time: 2100, value: null },
  { time: 2600, value: 122 }
]);

const samples = power.getSamples(); // All five original observations
const chart = power.getData(); // [180, 0, null, 122]
const buckets = power.getData({ resolution: 1000, aggregation: 'last', fill: 'none' }); // [0, null, 122]
```

The five observations remain available through `samples`, including their timestamps, stable IDs, validity and origin.

| Original elapsed time (ms) | 100.125 | 400 | 850 | 2,100 | 2,600 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Power (W) | 200 | 180 | 0 | null | 122 |
| Validity | valid | valid | valid | missing | valid |

| Elapsed time (ms) | 0 | 1,000 | 2,000 | 3,000 |
| --- | ---: | ---: | ---: | ---: |
| Nearest-second chart (W) | 180 | 0 | null | 122 |
| Last value per 1-second bucket (W) | 0 | null | 122 | — |

The compatibility grid places the 850 ms zero at the nearest second, 1,000 ms. The explicit view selects the last valid
reading in each half-open bucket aligned to elapsed zero. That puts zero in `[0, 1000)`, leaves `[1000, 2000)` empty,
and selects 122 W in `[2000, 3000)`. The bucket view has three entries. A genuine zero is distinct from a missing
measurement, and the original null at 2,100 ms remains available in the original sample list.

A 500 ms view of the same original observations is `[180, 0, null, null, null, 122]`. Call
`power.getData({ resolution: 500, aggregation: 'last', fill: 'none' })` to obtain it. Both unfiltered chart grids and
custom views are read-only. Changing the view leaves the original measurements intact.

See the [Stream API](https://sports-alliance.github.io/sports-lib/classes/API.Stream.html), the
[native stream guide](native-streams.md#compatibility-and-custom-views) for sampling options and
[read ownership and migration](native-streams.md#read-ownership-and-migration) for identity-based editing.

For further details on how original observations affect calculations and persistence, see
[power coverage and observed work](metrics-and-calculations.md#power-coverage-and-observed-work) and
[native JSON round trips](exporting.md#native-json-round-trips).

## Trace geographic distance and moving time

Sports Lib calculates geographic movement from original paired coordinates. Raw geometry is the default.
Experimental fitting is available through `streams.smooth.geographicSmoothing` in `ActivityParsingOptions`.
The 5% and 10% options are path-excess thresholds used to evaluate local fitting. The actual change in distance
depends on the recording and its evidence.

![Synthetic GPS track in metres, with a stationary hold, northward turn and gap between recording sections](images/v24-geographic-track.svg)

The synthetic track starts near the equator. It moves east for 3 seconds, holds at the same position for 0.75 seconds,
turns north for 3 seconds, then has a 1.5-second recording break before a final 1-second eastward section.
The plotted points are the original coordinates, expressed in local east/north metres to make the jitter visible.
The two recording sections remain disconnected.

The following example constructs those 33 paired observations at 250 ms spacing within the recording sections.
It converts metres to small latitude and longitude offsets in degrees and supplies the same synthetic quality
and recording-break evidence to both coordinate streams.

```ts
import {
  ActivityParsingOptions, ActivityTypes, ActivityUtilities, DataLatitudeDegrees, DataLongitudeDegrees,
  DataTimerTime, FileType, Privacy, SportsLib, Stream, type GeographicSmoothing
} from '@sports-alliance/sports-lib';

const points = [
  ...Array.from({ length: 13 }, (_, i) => ({ time: i * 250, east: i, north: i % 2 ? 0.18 : -0.18 })),
  ...[3250, 3500, 3750].map(time => ({ time, east: 12, north: -0.18 })),
  ...Array.from({ length: 12 }, (_, i) => ({
    time: 4000 + i * 250, east: 12 + (i % 2 ? -0.5 : 0.5), north: i + 0.82
  })),
  ...Array.from({ length: 5 }, (_, i) => ({ time: 8250 + i * 250, east: 20 + i, north: 15 }))
];
const degrees = (metres: number) => metres * 180 / (6378137 * Math.PI);
const discontinuities = [{ start: 6750, end: 8250 }];

const coordinate = (type: string, axis: 'east' | 'north') => Stream.fromSamples(type,
  points.map((point, id) => ({
    id, time: point.time, value: degrees(point[axis]),
    evidence: { sourceRecordId: id, coordinateQuality: { horizontalAccuracy: 2, hdop: 0.8, fix: '3d' } }
  })), { sensorId: 'synthetic-gps', discontinuities });

function createTrack(policy?: GeographicSmoothing) {
  const options = new ActivityParsingOptions({
    generateUnitStreams: false, streams: { smooth: { geographicSmoothing: policy } }
  });
  const activity = SportsLib.importFromJSON({
    name: 'Synthetic track', description: null, srcFileType: FileType.GPX, isMerge: false,
    privacy: Privacy.Private, startDate: 0, endDate: 9250, stats: {},
    activities: [{
      name: 'Synthetic track', type: ActivityTypes.Running, startDate: 0, endDate: 9250,
      powerMeter: false, trainer: false, creator: { name: 'Synthetic', devices: [] },
      stats: {}, streams: [], laps: [], intensityZones: [], events: []
    }]
  }, options).getFirstActivity();
  activity.setTimer(new DataTimerTime(9.25));
  activity.addStreams([
    coordinate(DataLatitudeDegrees.type, 'north'),
    coordinate(DataLongitudeDegrees.type, 'east')
  ]);
  return activity;
}

const policies = [undefined, 0.05, 0.1] as const;
const tracks = policies.map(policy => {
  const activity = createTrack(policy);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
  return activity;
});

const results = tracks.map(activity => ({
  distanceMetres: activity.getDistance()?.getValue(),
  movingSeconds: activity.getMovingTime()?.getValue()
}));
```

The calculated results use 7.75 seconds of eligible geographic support, including the 0.75-second stationary hold.
The 1.5-second recording break contributes no distance or moving time, while the supplied timer remains 9.25 seconds.

| Geographic policy | Calculated distance (m) | Calculated moving time (s) |
| --- | ---: | ---: |
| Raw default | 33.43 | 7 |
| Experimental 5% | 29.15 | 7 |
| Experimental 10% | 29.71 | 7 |

All three runs retain the same 33 original coordinate pairs, with identical timestamps and values. The reported
distances illustrate the different selected paths, with no change to the original recording or its available precision.

If the same track also supplies an independent speed recording (4 m/s when moving and 0 m/s during the hold) and
device totals of 40 m distance and 7.25 seconds moving time, those summaries are retained in all three runs.
The separate generated `GNSS Distance` summary still reports the results in the table. The original speed samples
remain unchanged. For example, with 5% fitting:

```ts
import { DataDistance, DataGNSSDistance, DataMovingTime, DataSpeed } from '@sports-alliance/sports-lib';

const withDevice = createTrack(0.05);
withDevice.addStream(Stream.fromSamples(DataSpeed.type,
  points.map(point => ({ time: point.time, value: point.time >= 3000 && point.time < 3750 ? 0 : 4 })),
  { sensorId: 'synthetic-speed', discontinuities }));
withDevice.setDistance(new DataDistance(40));
withDevice.setMovingTime(new DataMovingTime(7.25));
ActivityUtilities.generateMissingStreamsAndStatsForActivity(withDevice);

withDevice.getDistance()?.getValue(); // 40 m
withDevice.getMovingTime()?.getValue(); // 7.25 s
withDevice.getStat(DataGNSSDistance.type)?.getValue(); // 29.15 m
```

Use `getCalculationDiagnostics(activity, { geography: true })` to compare the raw and selected distances,
supported duration and recording discontinuities independently of a supplied distance summary.

See the [ActivityParsingOptions API](https://sports-alliance.github.io/sports-lib/classes/API.ActivityParsingOptions.html),
[geographic smoothing type](https://sports-alliance.github.io/sports-lib/types/API.GeographicSmoothing.html),
[diagnostics API](https://sports-alliance.github.io/sports-lib/functions/API.getCalculationDiagnostics.html),
[calculation rules](metrics-and-calculations.md) and
[geographic diagnostics](metrics-and-calculations.md#geographic-diagnostics) for the applicable evidence,
calculation limits and recalculation behavior.
