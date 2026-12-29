---
title: Export and persist data
summary: Export positional activities as GPX and round-trip native JSON safely.
---

# Export and persist data

Use the public exporters for event output. `EventExporterGPX` writes activities with positional data as GPX; activities without positional data do not contribute tracks to the result.

```ts
import { EventExporterGPX, SportsLib } from '@sports-alliance/sports-lib';

const event = await SportsLib.importFromFit(fitArrayBuffer);
const exporter = new EventExporterGPX({ timing: 'second' });
const gpxText = await exporter.getAsString(event);

const file = new Blob([gpxText], { type: exporter.fileType });
```

### Event recording timing

`EventExporterGPX()` defaults to `timing: 'second'`. For each activity-relative one-second bucket within a recording segment,
it exports the last valid atomic latitude/longitude pair at that pair's actual timestamp and uses the last eligible
reading for each supported sensor in that same bucket. It never carries a reading from an adjacent second or across a
segment break. `new EventExporterGPX({ timing: 'exact' })` uses distinct original coordinate timestamps and includes only
sensor readings at that identical native time in the same segment. Tied observations keep the last eligible point/field within each uninterrupted recording segment, including a break between tied observations.
For example, GPS at 10.100 s, HR at 10.400 s and power at 10.750 s appear together at 10.100 s in second mode;
exact mode emits that GPS point without the unmatched HR or power. Original fractional milliseconds are retained in UTC, including after value-only edits. Intentional timestamp edits retain their own precision.

Both modes preserve recorded zero values and valid intentional edits, including zero elevation, temperature, cadence,
power, speed and coordinates. They include qualifying Suunto IBI-derived HR and exclude prepared chart fills, invalid
observations, automatic repairs and unrelated calculated measurements. Historical one-second source grids remain
supported with their known timing. Export does not change stream membership, data or filters. GPX is a portable
position-centred projection; use versioned native JSON to retain every independent observation and source identity.
The event option does not change route GPX export.

GPX represents both cadence and stroke rate through its cadence extension. `EventExporterGPX` writes the canonical
`Stroke Rate` stream there for supported stroke-rate activities so the values survive a GPX round trip.

Activity exports declare Garmin TrackPointExtension/v2, whose schema defines speed in metres/second. They preserve
finite, nonnegative canonical `Speed` readings, including zero, and omit missing or invalid readings. Sensor fields
follow the v2 schema sequence; independent power/distance extensions retain their existing behavior. Importing the
result restores recorded speed rather than deriving a replacement from coordinates. Native JSON names and units
are unchanged. Some recognized legacy GPX exports used v1 and omitted zero speeds: the importer recognizes their metadata for
legacy m/s compatibility, but cannot invent observations absent from the exported file. Re-export from a source that
retains those readings to recover them. See [recorded GPX speed](importing-activities.md#gpx).

## Native JSON round trips

Native JSON is the persistence format for the Sports Lib model. Call `toJSON()` to obtain the typed contract and restore
it with the corresponding `SportsLib` method. Versioned event and activity JSON, including nested laps, preserves
explicit nonfinite scalar summaries (`Infinity`, `-Infinity`, and `NaN`) through `nonFiniteStats` tags. For example,
a stopped pace can retain its explicit infinite value. Legacy exports, standalone lap JSON, and route and route-file
JSON omit nonfinite scalar summaries. Finite zero and negative values, imported TSS and its method, structured stats,
and stream null gaps retain their meanings.

Event/activity/lap restoration skips untagged null, undefined, and nonfinite scalar stats before canonicalizing aliases;
a valid legacy alias can survive an invalid canonical entry. Full native restoration also restores tagged values and
preserves absent pace summaries until regeneration. Historical event/activity/lap JSON hydration fills eligible missing
speed-derived pace summaries. Route and route-file restoration also skip null, undefined, and nonfinite scalar stats.
If no valid route-file summaries remain, they are regenerated from the child routes using the existing aggregation policy.
Restoration preserves other explicit stats except terrain summaries excluded
for the Diving activity group, canonicalizes compatible legacy keys, and applies activity-aware cadence-to-stroke-rate
normalization without requiring the original source file.

Native lap JSON retains nonnegative safe-integer `lapId` values, including zero and nonconsecutive IDs. These are
source identifiers, not display row numbers. Missing or invalid legacy IDs receive deterministic one-based fallbacks;
activity hydration avoids collisions with saved IDs. Existing duplicate source IDs remain unchanged. Already-renumbered
saved IDs cannot be recovered without the original file. This correction adds no JSON fields and changes no lap timing,
rest classification, order, or measurements.

For lazy list and dashboard reads, `EventSummary.fromJSON` uses a summary projection that can derive display pace
from eligible speed and honors saved positive-infinite pace tags. Full native restoration of an event preserves its
saved summary presence and reconstructs recording and overlap evidence. See [Read event summaries](json-summaries.md).

Starting with 20.0.2, restoring older Diving-group JSON also removes terrain ascent/descent, altitude min/max/avg,
and grade min/max/avg summaries from events, activities, and laps. The restored model needs no source-file reparse;
re-serializing it intentionally writes the corrected summary set while retaining any raw source streams.

```ts
import { EventExporterJSON, SportsLib } from '@sports-alliance/sports-lib';

const eventJson = event.toJSON();
const restoredEvent = SportsLib.importFromJSON(eventJson);

const jsonText = await EventExporterJSON.getAsString(event);
const restoredFromText = SportsLib.importFromJSON(JSON.parse(jsonText));

const routeJson = routeFile.toJSON();
const restoredRouteFile = SportsLib.importRoutesFromJSON(routeJson);
```

The `EventJSONInterface` and `RouteFileJSONInterface` API pages describe the JSON shapes. Use native route JSON when route metadata must be retained beyond FIT Course capabilities.

The public `EventImporterJSON` class is also available from the package root. `getEventFromJSON` accepts the same event
representation as `SportsLib.importFromJSON`; `getActivityFromJSON` restores an individual activity, and
`getStreamFromJSON` restores a standalone stream, accepting its native or historical representation.

### Activity recording schema version 1

Sports Lib 24's event and activity JSON defaults to the independent `schemaVersion: 1` recording schema. `JSON.stringify(event)`, `event.toJSON()` and `EventExporterJSON` use the same schema. The schema version is independent of the library release. Reopening version 1 retains full available timestamp precision, ordered tied observations, original identities and edit revisions, source validity, provenance, interval and acquisition evidence, detached source alternatives, and precise activity, lap and pool bounds. Raw beat-ending IBI, historical cumulative beats and one-second IBI charts remain distinguishable. Use the activity's stream APIs for display and calculations; native `data` contains the original recording values. Regular observations use a declared start and interval, while irregular observations carry explicit timestamps. Sparse metadata holds identity, validity and source overrides. Source context and disfavored recordings are contained inside `activity.streams` and do not become independent stream channels. Display projections, original recording evidence, and generated authority have distinct fields. Finite summaries retain their canonical `stats` keys. Explicit nonfinite summaries use `nonFiniteStats`; absent native summaries stay absent. Unversioned historical inputs continue to reconstruct recoverable pace summaries.

Standalone `stream.toJSON()` retains its historical representation. To save a standalone original recording, call
`stream.toJSON({ format: 'native' })` and restore with `EventImporterJSON.getStreamFromJSON`.

Version 1 rejects unsupported versions, malformed or oversized recording arrays, inconsistent interval and sample metadata, and unusable recording clocks. The individual recording array limit is 10,000,000 entries and the aggregate native event recording payload limit is 30,000,000 array entries. Stored original measurements do not include active display filters or custom sampled caches. Prepared sensor fills can be regenerated from the original eligible occupancy. Parser-only physiological calibration and evaluation diagnostics remain outside JSON. An estimated or restored FTP alone cannot establish independently calibrated power TSS.

```ts
import { ActivityParsingOptions, SportsLib, type LegacyJSONWarning } from '@sports-alliance/sports-lib';

const native = event.toJSON();
const selected = SportsLib.importFromJSON(native, new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } }));
const warnings: LegacyJSONWarning[] = [];
const legacy = event.toJSON({ format: 'legacy', onWarning: warning => warnings.push(warning) });
```

Import remains synchronous. Selection returns the requested stream types with the same eligible source evidence and compatibility behavior as selecting them from the complete saved event. A legacy consumer that previously received one-second arrays should explicitly request `format: 'legacy'` for export and use ordinary `data` and `Time` fields. The optional warning callback reports applicable timing, identity, source evidence, invalidity, interval and generated calculation losses; the legacy output maintains its published payload shape. Legacy warning codes provide a stable way for consumers to explain losses. Use `EventExporterJSON.export(event, options)` or `EventExporterJSON.getAsString(event, options)` for the equivalent explicit file export.

Summary-only consumers can use `EventSummary.fromJSON` on separately stored projections without `activities`.
For full event restoration, retain the native `activities` order and its associated `observationOverlaps` evidence when
present. Overlap associations refer to activity indices, so keep activity membership and order stable throughout
serialization, including custom serializers and callbacks. To reduce a recording, use the supported import selection
(`streams.includeTypes`) and serialize the selected event. Manually deleting stream entries or removing `activity.streams`
can invalidate overlap associations and prevent full restoration even when activity order and references are retained.
Other stripped documents can still expose saved summaries and report no stale calculations while silently losing confirmed
pace exclusions and calculation evidence.

Unversioned sports-lib JSON remains readable in its historical stream array and dictionary forms. Recovered one-second values have unknown measurement provenance where original source identities or support were unavailable. Reopening old filled arrays cannot recover lost duplicates, sub-second times, independent HR coverage or missing invalid boundaries. Reparse the original file to recover that evidence. Route JSON keeps its existing separate format.

## Sparse distance and calculated intervals

Activity Distance streams preserve missing readings as `null`; zero and repeated distances are retained. Other sensors
keep their own timestamps. `Activity.toJSON({ format: 'legacy' })` exports exactly one Time stream based on the union of regular stream timestamps, so a sparse Distance stream cannot remove HR or power readings from the exported clock. IBI-only legacy exports retain their existing projected time behavior. Native JSON preserves the individual recording clocks and eligible source context; it does not persist a generated Time chart as measurements.

Consumers must check for finite numeric readings before converting values: `Number(null)` produces zero and loses
the distinction between missing and stationary distance. Distance cursors should match only finite distance/time
pairs and return unavailable when no such pair exists.

Generated interval-rate streams may include the additive `StreamJSONInterface.intervalSupport` field:

```json
{
  "type": "Speed",
  "data": [null, null, 2],
  "intervalSupport": { "direction": "ending", "durations": [null, null, 2] }
}
```

This example represents 2 m/s over the two-second interval ending at index 2. `starting` is used for calculated grade.
The duration array is parallel to `data`; null means no supported interval at that sample. Values are positive integer
seconds, bounded by the stream and nonoverlapping. Historical hydration omits malformed legacy interval evidence; versioned native hydration rejects inconsistent supplied weights. Legacy streams
without the field remain readable, with their existing summary policy. Retain the complete stream object when storing
JSON to preserve duration-weighted recalculation. Older consumers can read the ordinary values but may discard the
additional field when writing JSON again.

For ordinary sensor streams, `Stream.setData()` deliberately replaces the entire recording with a one-second grid and
invalidates its old interval evidence. Built-in unfiltered compatibility grids and custom sampled views are immutable.
Use `Activity.addDataToStream()` only for legacy grid edits, which also invalidate interval evidence; explicitly
timestamped streams and raw IBI require identity-based sample edits. The legacy grid setter edits original values
while read filters remain active. Filtered display values are never persisted by that setter. Legacy filtered reads
disable their interval weights, while serialization still exports unfiltered data and evidence.

Legacy time cropping retains weights only for intervals wholly inside the crop; a retained boundary sample does not imply
that the full interval belongs to the crop. Both boundaries are inclusive, including one-sided crops. The range is
bounded by the original activity, and a fractional start advances to the first retained sample on the original
one-second grid. Invalid ranges or ranges containing no sample slot throw before changing the activity; omitted
bounds leave it unchanged. Cropping also rebases retained events and preserves a pause already active at the crop
start, without mutating shared event objects or dropping retained event payloads. A legacy crop can invalidate affected
generated results. Recalculate before relying on them; independently supplied former-window summaries remain available
under the legacy crop contract.

Raw `IBIStream` arrays use irregular beat timing. Native JSON preserves optional elapsed end times as `sampleTimes`;
time cropping selects overlapping intervals by these times (or legacy cumulative times), rebases them and retains
boundary intervals for clipped coverage without treating them as full beats. A regular one-second IBI chart stream
instead serializes `sampling: '1Hz'` and remains ineligible for HRV after reload. Preserve these fields when copying
stream JSON. Legacy raw arrays remain readable; old resampled arrays without timing metadata require source reparse
to recover the actual beats. See [activity R–R analysis](metrics-and-calculations.md#activity-rr-analysis).

Existing persisted summaries are not automatically overwritten on JSON hydration. Historical filled distance streams
require an original-file reparse: neither JSON hydration nor summary regeneration can reconstruct their missing-value
mask. After adopting this version, regenerate affected summaries/Training snapshots from corrected imports as needed.
Canonical metric names, units, recorded statistics, swim lengths/rests, and route JSON contracts remain unchanged.
The optional interval evidence is calculation metadata, not a new numeric metric or an MCP response field.

## Missing power

FIT, TCX and GPX power now preserves missing values as `null` and keeps recorded zero watts. Native JSON preserves
those gaps, original measurement timestamps and source-row omission evidence. Generated Time uses eligible original
sensor observations for native recordings and the historical prepared display for legacy recordings. Canonical power
metric names and units are unchanged.
`ActivityUtilities.getPowerCoverage(activity)` calculates observed duration, average and work on demand without
changing the activity. Derived left/right power also retains explicit nulls where total power or balance is missing.
GPX exports retain genuine zero watts and omit missing power, without adding or removing activity streams.
Supplied summaries and imported TSS retain priority. Missing power extrema, side watts and balance summaries are
calculated from original samples rather than attached stream-filter views. If older code persisted summaries or side
streams calculated from filtered inputs, a native JSON parse preserves those saved values; reparse the original file to
rebuild them. Ordinary imports without attached filters need no extra migration for this correction.
Calculated lap power extrema also include a leading reading with active support across a fractional lap start,
consistent with the lap's power average. Native JSON keeps saved lap statistics; reparse originals to replace
earlier calculated extrema. Original readings, activity summaries and supplied lap summaries remain unchanged.

Old zero-filled power streams cannot distinguish missing readings from real coasting. Correcting them requires the
retained original FIT/TCX/GPX file, not simply another native JSON parse. Systems that reparse originals on demand need
no separate stored-stream migration. Persist refreshed summaries/evaluations and rebuild affected power curves or
capacity snapshots through the application's normal workflow. No automatic migration or reparse is triggered.

FIT session/lap balance corrections require an original-file reparse: older native JSON did not retain those source
summaries. Invalid FIT record balance also requires source reparsing to replace impossible percentages and derived
side watts with missing observations while retaining total recorded power. Valid 0–100% balances are preserved. These
corrections do not add serialized fields or alter metric keys or units. Stored balance statistics remain readable and
are not overwritten during JSON restoration. To correct a multisport event's generated average/maximum power and W/kg, call
`EventUtilities.reGenerateStatsForEvent(event)` with its existing leg
statistics, then persist the refreshed event summary. Independent event summaries retain their authority. To replace a
previously stored unmarked aggregate with a newly generated field, explicitly remove that event statistic first. This
does not need an original-file reparse or change leg data.
Saved power curves and FTP summaries are not replaced by JSON hydration. To apply the timer-boundary correction,
refresh affected calculated snapshots from original files or retained power streams and timer events; keep supplied
summaries authoritative. There are no new metric names, units, serialized fields or MCP schemas.

See [Power coverage and observed work](metrics-and-calculations.md#power-coverage-and-observed-work) for formulas,
partial-result handling and the computed-power TSS coverage gate. Routes are unchanged.
