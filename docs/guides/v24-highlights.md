---
title: What's new in v24
summary: Preserve original measurements and choose how to display them.
---

# What's new in v24

For upgrade guidance, see [Migrate to Sports Lib v24](v24-migration.md).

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

## Calculate observed power work and coverage

Consider four explicit one-second power intervals with readings of 200 W, 0 W, missing and 100 W. The two positive
readings contribute 300 joules (0.3 kJ) of observed work. The middle zero contributes one second of coverage and no
work. The missing interval contributes unknown work and leaves the coverage at 75%.

These examples share a helper that creates a synthetic activity and one-second native measurement intervals:

```ts
import {
  ActivityParsingOptions, ActivityTypes, ActivityUtilities, DataPower, DataPowerWork,
  DataTimerTime, FileType, Privacy, SportsLib, Stream
} from '@sports-alliance/sports-lib';

function createActivity(type: ActivityTypes, seconds: number,
  options = new ActivityParsingOptions({ generateUnitStreams: false })) {
  const endDate = seconds * 1000;
  const activity = SportsLib.importFromJSON({
    name: 'Synthetic recording', description: null, srcFileType: FileType.GPX, isMerge: false,
    privacy: Privacy.Private, startDate: 0, endDate, stats: {},
    activities: [{
      name: 'Synthetic recording', type, startDate: 0, endDate, powerMeter: false, trainer: false,
      creator: { name: 'Synthetic', devices: [] }, stats: {}, streams: [], laps: [], intensityZones: [], events: []
    }]
  }, options).getFirstActivity();
  activity.setTimer(new DataTimerTime(seconds));
  return activity;
}

function oneSecondStream(type: string, values: readonly (number | null)[], sensorId: string) {
  return Stream.fromSamples(type, values.map((value, i) => ({
    time: i * 1000, value, evidence: { interval: { direction: 'starting', durationMs: 1000 } }
  })), { sensorId });
}

function powerActivity(values: readonly (number | null)[]) {
  const activity = createActivity(ActivityTypes.Cycling, 4);
  activity.addStream(oneSecondStream(DataPower.type, values, 'synthetic-power'));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
  return activity;
}

const partial = powerActivity([200, 0, null, 100]);
const complete = powerActivity([200, 0, 0, 100]);
const partialCoverage = ActivityUtilities.getPowerCoverage(partial);
const completeCoverage = ActivityUtilities.getPowerCoverage(complete);
```

The coverage denominator is the larger of the located active span and the resolved scoring duration. Both are four
seconds in this example. The weighted mean uses only eligible observed seconds.

| Result | 200, 0, missing, 100 W | 200, 0, 0, 100 W |
| --- | ---: | ---: |
| Covered time / denominator (s) | 3 / 4 | 4 / 4 |
| Coverage | 75% | 100% |
| Observed average (W) | 100 | 75 |
| Observed work (kJ) | 0.3 | 0.3 |
| Calculated complete `Power Work` (kJ) | unavailable | 0.3 |

`partial.getStat(DataPowerWork.type)` is absent, while the complete recording has a calculated 0.3 kJ total.
File-supplied work remains authoritative. Power TSS based on calculated NP (normalized power) requires at least 80%
observed coverage and a complete 30-second NP window. Positive device-supplied NP can support calculated TSS with
sparse power samples. Both cases require independent FTP and eligible scoring duration.
The four-second example demonstrates work and coverage.

See the [PowerCoverage API](https://sports-alliance.github.io/sports-lib/interfaces/API.PowerCoverage.html),
[observed work and power eligibility](metrics-and-calculations.md#power-coverage-and-observed-work) and
[HR timing and scoring options](parsing-options.md#training-stress-evaluations) for the handling of gaps, pauses and calibration.

## Inspect a suspicious running segment before confirming an exclusion

A synthetic 120-second running activity has recorded speed of 3.5 m/s and cadence of 80 rpm outside a 30-second segment.
From elapsed 40 to 70 seconds, speed is 16 m/s, cadence is recorded as zero, and an independent GPS recording supports
the corresponding 480 m of movement. Flat grade is supplied throughout and independent threshold speed is 3.5 m/s.
The experimental sport-consistency diagnostic can describe the evidence and its hypothetical scoring impact.

Using the activity and stream helpers above:

```ts
import {
  DataCadence, DataGradeSmooth, DataLatitudeDegrees, DataLongitudeDegrees, DataSpeed,
  DataTrainingStressScore, getCalculationDiagnostics, type ActivityInterface, type ConfirmedPaceExclusion
} from '@sports-alliance/sports-lib';

const fast = (second: number) => second >= 40 && second < 70;
const seconds = Array.from({ length: 120 }, (_, i) => i);
const coordinateSeconds = Array.from({ length: 121 }, (_, i) => i);
const distanceAt = (second: number) => 3.5 * second + 12.5 * Math.max(0, Math.min(second - 40, 30));

function createRun(suppliedScore?: number) {
  const run = createActivity(ActivityTypes.Running, 120, new ActivityParsingOptions({
    generateUnitStreams: false,
    tss: { enableHeuristicFallbacks: false, overrides: { functionalThresholdPace: 3.5 } }
  }));
  run.addStreams([
    oneSecondStream(DataSpeed.type, seconds.map(i => fast(i) ? 16 : 3.5), 'synthetic-speed'),
    oneSecondStream(DataCadence.type, seconds.map(i => fast(i) ? 0 : 80), 'synthetic-cadence'),
    oneSecondStream(DataGradeSmooth.type, seconds.map(() => 0), 'synthetic-terrain'),
    Stream.fromSamples(DataLatitudeDegrees.type, coordinateSeconds.map(i => ({ time: i * 1000, value: 0 })),
      { sensorId: 'synthetic-gps' }),
    Stream.fromSamples(DataLongitudeDegrees.type, coordinateSeconds.map(i => ({
      time: i * 1000, value: distanceAt(i) * 180 / (6378137 * Math.PI)
    })), { sensorId: 'synthetic-gps' })
  ]);
  if (suppliedScore !== undefined) run.addStat(new DataTrainingStressScore(suppliedScore));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(run);
  return run;
}

const run = createRun();
const savedScore = run.getStat(DataTrainingStressScore.type)?.getValue(); // 28.7
const inspection = getCalculationDiagnostics(run, { sportConsistency: true, scoring: true });
const candidate = inspection.sportConsistency?.candidates[0];
const scoreAfterInspection = run.getStat(DataTrainingStressScore.type)?.getValue(); // 28.7
```

The candidate is `strong` and `unconfirmed`, with matching independent coordinate support and 90 seconds of positive
cadence elsewhere. Strong means the signal-evidence requirements were met. The interpretation of the activity still
requires consumer review. The stored score and recording remain intact during inspection.

| Result | Current calculation | Hypothetical exclusion of 40–70 s |
| --- | ---: | ---: |
| Represented complete pace windows (s) | 120 | 90 |
| Full scoring and active duration (s) | 120 | 120 |
| Representative coverage | 100% | 75% |
| Meets 90% minimum | yes | no |
| Running pace TSS | 28.7 | unavailable |

The values are available through `candidate.hypotheticalRunningPace`. Assume the consumer explicitly reviews and
confirms this specific interval. Pass the full reviewed set of half-open elapsed-millisecond ranges to an atomic edit:

```ts
function confirmPaceRange(activity: ActivityInterface, approved: ConfirmedPaceExclusion) {
  if (!activity.editAndRecalculate || !activity.setConfirmedPaceExclusions) {
    throw new Error('Confirmed pace exclusions require activity editing support');
  }
  activity.editAndRecalculate(() => activity.setConfirmedPaceExclusions!([approved]));
}

const approved = { start: 40000, end: 70000 };
confirmPaceRange(run, approved);
const confirmed = getCalculationDiagnostics(run, { sportConsistency: true, scoring: true });
const paceAfterConfirmation = confirmed.scoring?.evaluations.runningPace?.score; // null

const withImportedScore = createRun(42);
confirmPaceRange(withImportedScore, approved);
const imported = getCalculationDiagnostics(withImportedScore, { scoring: true });
// imported.scoring?.applied: score 42, method 'IMPORTED', provenance 'imported'
```

After confirmation, the calculated pace score is unavailable because its representative coverage is 75%. This example
has no eligible fallback. The full route, original recorded speed, sport and 795 m distance remain intact.
The separate activity with a supplied score of 42 retains its `IMPORTED` result even though its calculated pace
coverage would also fail. Inspect `scoring.evaluations` for method evaluations and `scoring.applied` for the stored
score and provenance. An unavailable evaluation uses `null` and a genuine calculated zero remains a valid result.

See [terrain-adjusted pace and TSS calculations](metrics-and-calculations.md#calculations-derivations),
[sport consistency diagnostics](metrics-and-calculations.md#sport-consistency-diagnostics),
[scoring diagnostics](metrics-and-calculations.md#scoring-diagnostics),
[diagnostic options](https://sports-alliance.github.io/sports-lib/interfaces/API.CalculationDiagnosticsOptions.html),
[running pace eligibility](https://sports-alliance.github.io/sports-lib/functions/API.supportsRunningPaceTrainingStressScore.html),
and the [NativeRunningPaceCoverage API](https://sports-alliance.github.io/sports-lib/interfaces/API.NativeRunningPaceCoverage.html)
for the exact coverage gate, supported sport types and calibration and evidence requirements.

## Edit, crop and reopen native recordings safely

Sample IDs identify original observations within a recording. The following synthetic four-second ride supplies a
40 m distance total and four power measurements with explicit ending intervals, including fractional millisecond
timestamps. Its calculated average power is 175 W and complete work is 0.7 kJ.

```ts
import {
  ActivityParsingOptions, ActivityTypes, DataDistance, DataPower, DataPowerAvg, DataPowerWork,
  DataTimerTime, EventUtilities, FileType, Privacy, SportsLib, Stream
} from '@sports-alliance/sports-lib';

const event = SportsLib.importFromJSON({
  name: 'Synthetic edit', description: null, srcFileType: FileType.GPX, isMerge: false,
  privacy: Privacy.Private, startDate: 0, endDate: 4000, stats: {},
  activities: [{
    name: 'Synthetic edit', type: ActivityTypes.Cycling, startDate: 0, endDate: 4000,
    powerMeter: false, trainer: false, creator: { name: 'Synthetic', devices: [] },
    stats: {}, streams: [], laps: [], intensityZones: [], events: []
  }]
}, new ActivityParsingOptions({ generateUnitStreams: false }));

const activity = event.getFirstActivity();
const power = Stream.fromSamples(DataPower.type, [
  { id: 'a', time: 1000.125, value: 100, evidence: { interval: { direction: 'ending', durationMs: 1000.125 } } },
  { id: 'b', time: 2000.125, value: 200, evidence: { interval: { direction: 'ending', durationMs: 1000 } } },
  { id: 'c', time: 3000.125, value: 300, evidence: { interval: { direction: 'ending', durationMs: 1000 } } },
  { id: 'd', time: 4000, value: 100, evidence: { interval: { direction: 'ending', durationMs: 999.875 } } }
]);
activity.addStream(power);
activity.setTimer(new DataTimerTime(4));
activity.setDistance(new DataDistance(40));
EventUtilities.generateStatsForAll(event);

if (!activity.editAndRecalculate) throw new Error('Atomic editing requires a built-in activity');

try {
  activity.editAndRecalculate(() => {
    power.updateSample('b', 0);
    power.updateSample('missing-id', 250); // Throws: unknown sample identity
  });
} catch (error) {
  if (!(error instanceof RangeError) || error.message !== 'Unknown sample identity') throw error;
}
const meanAfterFailure = activity.getStat(DataPowerAvg.type)?.getValue(); // 175 W

activity.editAndRecalculate(() => {
  power.updateSample('b', 0);
  power.updateSample('c', 100);
});
const meanAfterBatch = activity.getStat(DataPowerAvg.type)?.getValue(); // 75 W
```

The first attempt rolls back both the earlier valid edit and its effects on statistics and cached views. The successful
synchronous batch changes two identified readings and recalculates dependent results together. Their original times,
IDs and ending-interval evidence remain, and their origin becomes `edited`.

| State | Recording revision | Average power (W) | Work (kJ) | Supplied distance (m) |
| --- | ---: | ---: | ---: | ---: |
| Before editing | 0 | 175 | 0.7 | 40 |
| After rolled-back attempt | 0 | 175 | 0.7 | 40 |
| After successful batch | 2 | 75 | 0.3 | 40 |

An individual edit outside a batch invalidates affected generated summaries and leaves calculations stale until
recalculation. Native JSON preserves pending calculation state, so a saved stale recording can be reopened and
recalculated when the required original measurements are available.

```ts
power.updateSample('b', 100);
const staleBeforeSave = activity.hasStaleCalculations?.(); // true
const meanBeforeSave = activity.getStat(DataPowerAvg.type); // undefined

const pendingEvent = SportsLib.importFromJSON(JSON.parse(JSON.stringify(event)));
const pendingActivity = pendingEvent.getFirstActivity();
const staleOnReopen = pendingActivity.hasStaleCalculations?.(); // true
if (!pendingActivity.recalculate || !pendingActivity.cropPrecise) {
  throw new Error('Recalculation and precise crop require a built-in activity');
}
pendingActivity.recalculate();
const recalculatedMean = pendingActivity.getStat(DataPowerAvg.type)?.getValue(); // 100 W

pendingActivity.cropPrecise({ start: 1000.25, end: 3000.125 });
const croppedPower = pendingActivity.getStream(DataPower.type);
if (!(croppedPower instanceof Stream)) throw new Error('Expected the native power stream');
const croppedSamples = croppedPower.getSamples();
const croppedWork = pendingActivity.getStat(DataPowerWork.type)?.getValue(); // 0.1999875 kJ

const saved = pendingEvent.toJSON(); // schemaVersion: 1
const restored = SportsLib.importFromJSON(JSON.parse(JSON.stringify(saved))).getFirstActivity();
const restoredPower = restored.getStream(DataPower.type);
if (!(restoredPower instanceof Stream)) throw new Error('Expected the reopened native stream');
const restoredSamples = restoredPower.getSamples();
const restoredMean = restored.getStat(DataPowerAvg.type)?.getValue(); // 100 W
const restoredStale = restored.hasStaleCalculations?.(); // false
```

The precise crop uses the activity's elapsed-millisecond clock and retains 1,999.875 ms of recording time, with an
`originFractionMs` of 0.25. The two remaining measurements preserve their IDs and are rebased onto the cropped clock.
The supported portion of the first ending interval is clipped to 999.875 ms, and the second retains its full 1,000 ms support.

| Retained sample ID | Rebased elapsed time (ms) | Power (W) | Supported interval (ms) |
| --- | ---: | ---: | ---: |
| b | 999.875 | 100 | 999.875 |
| c | 1,999.875 | 100 | 1,000 |

The crop recalculates generated average power and work. The original, independently supplied 40 m full-activity
distance is unavailable for this partial window because no distance-producing recording was supplied. The cropped
native JSON retains the precise timeline, sample IDs, values, evidence, edit revision and current summaries. Reopening
this recalculated snapshot has settled calculations. Recalculate after later changes to calculation inputs. If a
necessary original recording was omitted from storage, recover it before recalculating results that depend on it.

See the [ActivityInterface API](https://sports-alliance.github.io/sports-lib/interfaces/API.ActivityInterface.html),
[Stream API](https://sports-alliance.github.io/sports-lib/classes/API.Stream.html),
[PreciseCropOptions API](https://sports-alliance.github.io/sports-lib/interfaces/API.PreciseCropOptions.html),
[activity editing and recalculation](native-streams.md#activity-editing-and-recalculation),
and the [native JSON round-trip and schema guide](exporting.md#activity-recording-schema-version-1) for the full contracts.
