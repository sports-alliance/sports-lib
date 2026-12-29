---
title: Migrate to Sports Lib v24
summary: Adapt chart reads, editing, stream transfer, persistence and calculation consumers.
---

# Migrate to Sports Lib v24

Existing chart consumers can continue reading the familiar one-second projection. Native APIs provide the original
available measurement timestamps, sample identities, validity and evidence for calculations and editing.
The four code blocks below form one synthetic example. Run them in order using imports from `@sports-alliance/sports-lib`.

## Read and edit identified observations

Replace the old direct array assignment `stream.getData()[10] = 190` with an identity-based edit. Built-in unfiltered
compatibility grids and custom sampled views are frozen. The legacy boolean overload retains its historical array type
for compatibility. Treat its contents as read-only.

```ts
import { DataPower, Stream } from '@sports-alliance/sports-lib';

const stream = Stream.fromSamples(DataPower.type, [
  { id: 'a', time: 100.125, value: 120 },
  { id: 'b', time: 100.125, value: 140 },
  { id: 'c', time: 400.25, value: 160 },
  { id: 'd', time: 850, value: 0 },
  { id: 'e', time: 1250.125, value: null },
  { id: 'f', time: 1600, value: 100 }
]);

const samples = stream.getSamples(); // Six observations, including the two tied at 100.125 ms
const chart = stream.getData(); // [160, 0, 100]
const quarterSecond = stream.getData({ resolution: 250, aggregation: 'last', fill: 'none' });
// [140, 160, null, 0, null, null, 100]

stream.updateSample('b', 190); // 'a' still has 120 W

const replacement = stream.clone();
replacement.setData([180, 190]); // Intentionally replace the whole recording with a one-second grid
```

`getSamples()` reads observations in nondecreasing elapsed milliseconds, with stable order and separate IDs for
equal timestamps. Keep the actual ID of the observation that the consumer selected for editing. A chart slot or
timestamp alone cannot identify it. In this example `b` is an explicitly supplied ID, so the first observation at
100.125 ms remains untouched. `setData()` intentionally discards the old recording layout when replacing an ordinary
sensor stream. An IBI beat stream has its own historical cumulative-beat replacement behavior.

`getData()` and `activity.getStreamData(type)` retain the nearest-second compatibility read. Custom resolution is in
milliseconds. Explicit sampling uses half-open buckets aligned to elapsed zero, with independent aggregation and fill
options. Use `getSampledData(options)` on a legacy constructor or subclass that retains the historical boolean override.
The factory and its clones expose a `NativeStream` with the readonly sampling overload. Structural `StreamInterface`
providers can keep their existing contract, and `NativeStreamInterface` describes the additional capabilities.
For native and raw IBI measurements, compatibility index writes through `setDataAtIndex` or `addDataToStream` are
rejected. Legacy grid writes and deliberate recording replacement remain available.

See [native sampling options](native-streams.md#compatibility-and-custom-views) and
[read ownership and migration](native-streams.md#read-ownership-and-migration) for other editing operations and validation.

## Edit and recalculate an attached activity

Use a synchronous `editAndRecalculate` callback to apply a batch of edits to library-owned recordings. Invalid sample
IDs or calculation failures reject the batch and restore the prior recording, revision, derived results and cached
views. A direct single edit invalidates affected generated summaries and leaves calculations stale until recalculation.
Applicable independently supplied totals retain their authority.

```ts
import {
  ActivityParsingOptions, ActivityTypes, DataPowerAvg, DataTimerTime, DataLatitudeDegrees,
  DataLongitudeDegrees, EventUtilities, FileType, Privacy, SportsLib
} from '@sports-alliance/sports-lib';

function createRecording(startDate: number, endDate: number) {
  const event = SportsLib.importFromJSON({
    name: 'Synthetic migration', description: null, srcFileType: FileType.GPX, isMerge: false,
    privacy: Privacy.Private, startDate, endDate, stats: {},
    activities: [{
      name: 'Synthetic migration', type: ActivityTypes.Running, startDate, endDate,
      powerMeter: false, trainer: false, creator: { name: 'Synthetic', devices: [] },
      stats: {}, streams: [], laps: [], intensityZones: [], events: []
    }]
  }, new ActivityParsingOptions({ generateUnitStreams: false }));
  const activity = event.getFirstActivity();
  activity.setTimer(new DataTimerTime((endDate - startDate) / 1000));
  return { event, activity };
}

const { event: sourceEvent, activity: source } = createRecording(10000, 14000);
const sourcePower = Stream.fromSamples(DataPower.type, [
  { id: 'p0', time: 1000.125, value: 200, evidence: { interval: { direction: 'ending', durationMs: 1000.125 } } },
  { id: 'p1', time: 2000.125, value: 200, evidence: { interval: { direction: 'ending', durationMs: 1000 } } },
  { id: 'p2', time: 3000.125, value: 200, evidence: { interval: { direction: 'ending', durationMs: 1000 } } },
  { id: 'p3', time: 4000, value: 200, evidence: { interval: { direction: 'ending', durationMs: 999.875 } } }
], { sensorId: 'synthetic-power' });
const positions = [100.125, 1100.125, 2100.125, 3100.125];
source.addStreams([
  sourcePower,
  Stream.fromSamples(DataLatitudeDegrees.type, positions.map(time => ({ time, value: 0 })), { sensorId: 'synthetic-gps' }),
  Stream.fromSamples(DataLongitudeDegrees.type, positions.map((time, i) => ({ time, value: i * 0.00001 })),
    { sensorId: 'synthetic-gps' })
]);
EventUtilities.generateStatsForAll(sourceEvent);

if (!source.editAndRecalculate || !source.recalculate || !source.hasStaleCalculations) {
  throw new Error('Editing requires activity lifecycle support');
}

try {
  source.editAndRecalculate(() => {
    sourcePower.updateSample('p1', 0);
    sourcePower.updateSample('missing-id', 250);
  });
} catch (error) {
  if (!(error instanceof RangeError) || error.message !== 'Unknown sample identity') throw error;
}
const meanAfterFailure = source.getStat(DataPowerAvg.type)?.getValue(); // 200 W

source.editAndRecalculate(() => {
  sourcePower.updateSample('p1', 0);
  sourcePower.updateSample('p2', 100);
});
const meanAfterBatch = source.getStat(DataPowerAvg.type)?.getValue(); // 125 W

sourcePower.updateSample('p1', 100);
const stale = source.hasStaleCalculations(); // true
const pendingMean = source.getStat(DataPowerAvg.type); // undefined
source.recalculate();
const currentMean = source.getStat(DataPowerAvg.type)?.getValue(); // 150 W
```

The failed edit keeps the 200 W mean, both successful edits recalculate to 125 W, and the final standalone edit
requires explicit recalculation to obtain 150 W. Lifecycle methods are optional on the structural `ActivityInterface`.
Check their availability before using native editing, precise cropping or transfer. For a fractional crop, stale
native save and full rollback example, see the [editing walkthrough](v24-highlights.md#edit-crop-and-reopen-native-recordings-safely)
and the [ActivityUtilities API](https://sports-alliance.github.io/sports-lib/classes/API.ActivityUtilities.html).

## Transfer recordings on an explicit clock

An identical exact activity timeline can accept a transfer with default alignment. For a different timeline,
`alignment: 'absolute'` preserves absolute recording time, `alignment: 'relative'` matches the activity starts,
and `alignment: { offsetMs }` places the source start relative to the destination start. The complete source timeline
must fit. For overlap-only transfer, explicitly crop a copy first. A transfer validates the timeline, recordings and
replacement evidence before changing the destination. A failed transfer preserves its former recordings and summaries.

These are separate targets. The first has exactly the source's four-second timeline. The second has a different,
six-second timeline with a prior power stream.

```ts
const compatible = createRecording(10000, 14000).activity;
if (!compatible.transferStreamsFrom) throw new Error('Transfer requires activity lifecycle support');
compatible.transferStreamsFrom(source); // Replaces this target immediately

const { event: targetEvent, activity: target } = createRecording(20000, 26000);
const prior = new Stream(DataPower.type, [90, 90, 90, 90, 90, 90]);
target.addStream(prior);
EventUtilities.generateStatsForAll(targetEvent);
if (!target.transferStreamsFrom || !target.getRecordingTimeline || !source.getRecordingTimeline) {
  throw new Error('Transfer requires exact timeline support');
}

try {
  target.transferStreamsFrom(source); // Fails: different timelines require alignment
} catch (error) {
  if (!(error instanceof RangeError) || !error.message.includes('alignment')) throw error;
}
try {
  target.transferStreamsFrom(source, { alignment: { offsetMs: 3000 } }); // Fails: exceeds six seconds
} catch (error) {
  if (!(error instanceof RangeError) || !error.message.includes('alignment')) throw error;
}
const unchangedTarget = target.getStream(DataPower.type) === prior; // true

const from = source.getRecordingTimeline();
const to = target.getRecordingTimeline();
const offsetMs = 1000.125;
const placedStart = to.start + offsetMs;
const placedEnd = placedStart + (from.end - from.start);
if (!Number.isFinite(offsetMs) || placedStart < to.start || placedEnd > to.end) {
  throw new RangeError('Source exceeds the destination window');
}
target.transferStreamsFrom(source, { alignment: { offsetMs } });
const received = target.getStream(DataPower.type);
if (!(received instanceof Stream)) throw new Error('Expected the transferred native recording');
const receivedSamples = received.getSamples();
```

The proposed 1,000.125 ms offset leaves the full four-second source inside the six-second target. A span check is a
preliminary check on these known clocks. The transfer itself validates exact alignment and applicable evidence.
Both rejected calls leave the prior 90 W recording intact. The successful transfer creates an independent recording.
Sample `p0` moves from 1,000.125 ms on the source to 2,000.25 ms on the destination, retaining its ID and 200 W value.
A whole-timeline transfer can replace timing evidence, while a partial transfer retains the destination timer timeline. Recalculation can change
generated results. See [cropping and transfer](native-streams.md#cropping-cloning-merging-and-transfer).

## Save native JSON and request legacy or GPX output explicitly

`event.toJSON()`, `activity.toJSON()` and `JSON.stringify(event)` default to native schema version 1. Its independent
schema version identifies the recording format rather than the package version. Native JSON preserves available
original timestamps, IDs, provenance, validity, support, precise timelines and saved calculation evidence. Explicit
nonfinite summaries are tagged under `nonFiniteStats`. Historical unversioned activity JSON remains readable and
hydration follows its historical rules. Unsupported native versions and contradictory recording evidence are rejected.

For the example below, assume the consumer has independently reviewed and approved a specific elapsed running pace
exclusion. The instructions are half-open millisecond ranges and represent the full reviewed set.

```ts
import { EventExporterGPX, EventImporterJSON, type EventInterface, type LegacyJSONWarning } from '@sports-alliance/sports-lib';

if (!source.setConfirmedPaceExclusions || !source.editAndRecalculate) {
  throw new Error('Confirmed pace exclusions require activity editing support');
}
source.editAndRecalculate(() => source.setConfirmedPaceExclusions!([{ start: 1000.125, end: 2000.125 }]));

const nativeEvent = sourceEvent.toJSON();
const nativeActivity = source.toJSON();
const reopened = SportsLib.importFromJSON(JSON.parse(JSON.stringify(nativeEvent)));
const reopenedActivity = EventImporterJSON.getActivityFromJSON(nativeActivity);

const warnings: LegacyJSONWarning[] = [];
const legacyEvent = sourceEvent.toJSON({ format: 'legacy', onWarning: warning => warnings.push(warning) });

const standalone = sourcePower.toJSON(); // Historical stream shape
const standaloneNative = sourcePower.toJSON({ format: 'native' });
const reopenedStream = EventImporterJSON.getStreamFromJSON(standaloneNative);

async function exportGpxPair(event: EventInterface) {
  const second = await new EventExporterGPX({ timing: 'second' }).getAsString(event);
  const exact = await new EventExporterGPX({ timing: 'exact' }).getAsString(event);
  return { second, exact };
}
const gpxPair = exportGpxPair(sourceEvent);
```

The event and activity both save `schemaVersion: 1`. A standalone `Stream.toJSON()` keeps its historical representation;
request `format: 'native'` to preserve its original recording. The native reopen above retains the confirmed range;
the legacy export reports a `confirmed-exclusions` loss. Applicable legacy warnings also identify timing, sample
identity, source evidence, invalid observations, interval support and calculation evidence. Use the warning codes to
explain loss before handing the result to a legacy consumer.

Use supported import stream selection when saving a reduced recording. Manual deletion of stream fields from native
JSON can invalidate retained evidence. Keep child activity membership and order stable throughout a full event save, because overlap associations refer
to activity indices. This serialization requirement coexists with order-independent calculation of eligible event
aggregates. `EventSummary.fromJSON` is suitable for list/display projections without reconstructing the child recordings
or overlap evidence. See [native persistence and selection](exporting.md#activity-recording-schema-version-1).

GPX is a position-centred export. `timing: 'second'` is the default and selects eligible coordinate and sensor readings
within a one-second bucket without carrying them across a recording break. `timing: 'exact'` emits distinct original
coordinate timestamps with only same-time eligible sensor readings. In this synthetic recording the second-mode GPX
contains three power readings; exact mode contains none because the power and GPS times differ. Both retain the actual
selected GPS timestamps. Use native JSON for complete observation identity and evidence. See [GPX timing policies](exporting.md#event-recording-timing).

## Understand changed calculations and historical data

v24 can produce different generated values when original measurement evidence is retained. The following differences
describe the calculation rules and prerequisites.

| Area | Expected effect |
| --- | --- |
| Measurement coverage and work | Original null gaps and real zero readings remain distinct. Duration-weighted integrals use fractional eligible support. Observed work may be available while a complete total is unavailable. See [power work and coverage](v24-highlights.md#calculate-observed-power-work-and-coverage). |
| Heart rate | Original HR coverage and gap boundaries are retained, independently of chart filling. Explicit invalidity and located timer pauses interrupt eligible integration. See [HR timing and scoring options](parsing-options.md#training-stress-evaluations). |
| GPS, distance and speed | Eligible paired original positions use full-precision native displacement, respecting breaks and pauses. Raw geometry is the default and fitting is experimental. Recorded speed and applicable device totals retain priority. See [geographic movement](v24-highlights.md#trace-geographic-distance-and-moving-time). |
| Fractional timing and efforts | Active support uses precise timer boundaries. Best-effort and rolling-window calculations use eligible continuous measurement support and exact placement, including fractional endpoints. See [calculation and evidence rules](metrics-and-calculations.md). |
| Running pace TSS | The union of complete represented pace windows must cover at least 90% of both located active duration and the independently resolved scoring duration. A diagnostic suspicion leaves scoring intact. Explicit consumer-confirmed exclusions can reduce eligible coverage without deleting measurements or reducing the full scoring factor. See [running score walkthrough](v24-highlights.md#inspect-a-suspicious-running-segment-before-confirming-an-exclusion). |
| Event statistics | Eligible generated aggregates use actual measurement support and denominators, independent of leg order. Duplicate overlapping support is reconciled, and unresolved conflicting contributions may leave a combined field unavailable. Independently supplied event and activity stats retain authority. See [event aggregation diagnostics](metrics-and-calculations.md#event-aggregation-diagnostics). |

An unavailable calculation is distinct from a measured or independently supplied zero. Under strict TypeScript null
checking, distance, duration, timer, moving time and pause getters can return `undefined`. Scoring evaluations use `null`
for unavailable scores. Read distance with `const distance = activity.getDistance()?.getValue()` and check
`distance !== undefined` before displaying or storing it, so a valid zero remains available.

| Consumer data | What to do |
| --- | --- |
| Complete native recordings | Reopen with `SportsLib.importFromJSON`; regenerate affected dependent summaries when calculation inputs or policy change. Private file calibration and transient evaluation state require their original or independently supplied inputs for a new evaluation. |
| Historical one-second or filled streams | Reopen using historical compatibility rules. Recover lost duplicates, subsecond timestamps, original missing-value masks, independent HR coverage or missing boundaries from retained original files before relying on calculations that require them. Refresh affected summaries when deliberately reparsing. |
| Saved summaries without required recordings | Preserve the saved result and evidence limitations. A new calculation may require retained native recordings or the original file. Reopening does not establish missing evidence. |

There is no automatic historical reprocessing when installing the package. Aim for targeted recalculation or source
reparsing based on the feature and data retained. Keep persisted summary and application migration decisions explicit.

Native recordings can contain many more observations than their chart projections. Use the existing compatibility grid
for existing charts, request custom views when needed, and use `forEachSample` when traversing originals without
constructing complete sample rows. `releaseCachedViews()` releases derived view caches while retaining original measurements.
Supported import selection can limit retained streams. See [native stream ownership and sampling](native-streams.md).
